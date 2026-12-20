import ts from 'typescript';
import { lineOf, literal, parse, sourceFiles, TEST_RE, type Context } from '../../context.js';

export interface DbOp {
  file: string;
  line: number;
  // prisma client accessor (user, orderItem) or a table name (supabase)
  target: string;
  op: string;
  write: boolean;
  // columns given in data / create / update
  columns: string[];
  // literal values set on status-like columns, and the status the row had to have before (where)
  sets: { column: string; value: string; from?: string }[];
  // the exported function around the call: GET, POST, a server action's name
  handler?: string;
}

const PRISMA_OPS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);
const WRITE = /^(create|update|upsert|delete|insert)/;
const CLIENT = /^(prisma|db|client|tx|this\.prisma|this\.db|ctx\.prisma|ctx\.db|database)$/;
export const STATUS_COLUMN = /^(status|state|stage|phase|step)$/i;

function propOf(obj: ts.Expression | undefined, name: string): ts.Expression | undefined {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
  }
  return undefined;
}

// keys of { a, b: 1, ...(x && { c }) }: a conditional spread still names a column that can be written
function keys(obj: ts.Expression | undefined): string[] {
  if (!obj) return [];
  if (ts.isArrayLiteralExpression(obj)) return [...new Set(obj.elements.flatMap((e) => keys(e as ts.Expression)))];
  if (!ts.isObjectLiteralExpression(obj)) return [];
  const out: string[] = [];
  for (const p of obj.properties) {
    if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
      out.push(p.name.text);
    if (ts.isSpreadAssignment(p)) {
      let e: ts.Expression = p.expression;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isBinaryExpression(e)) e = e.right;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      out.push(...keys(e));
    }
  }
  return out;
}

function statusSets(data: ts.Expression | undefined, where: ts.Expression | undefined): DbOp['sets'] {
  const sets: DbOp['sets'] = [];
  for (const obj of [data, propOf(data, 'create'), propOf(data, 'update')]) {
    if (!obj || !ts.isObjectLiteralExpression(obj)) continue;
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || !STATUS_COLUMN.test(p.name.text))
        continue;
      let value = literal(p.initializer);
      // status: OrderStatus.PAID
      if (value === undefined && ts.isPropertyAccessExpression(p.initializer)) value = p.initializer.name.text;
      if (value === undefined) continue;
      const column = p.name.text;
      const before = propOf(where, column);
      const from = literal(before) ?? (before && ts.isPropertyAccessExpression(before) ? before.name.text : undefined);
      if (!sets.some((s) => s.column === column && s.value === value)) sets.push({ column, value, from });
    }
  }
  return sets;
}

function enclosingHandler(node: ts.Node): string | undefined {
  let name: string | undefined;
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) name = n.name.text;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) name = n.name.text;
    else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name)) name = n.name.text;
  }
  // the outermost name wins: export const POST = withAuth(async () => …) is POST, not the arrow inside
  return name;
}

export function scanDb(ctx: Context): Map<string, DbOp[]> {
  const byFile = new Map<string, DbOp[]>();
  for (const file of sourceFiles(ctx)) {
    if (TEST_RE.test(file)) continue;
    const sf = parse(ctx, file);
    const ops: DbOp[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const op = node.expression.name.text;
        const owner = node.expression.expression;
        // prisma.user.create({ data })
        if (PRISMA_OPS.has(op) && ts.isPropertyAccessExpression(owner) && CLIENT.test(owner.expression.getText(sf))) {
          const arg = node.arguments[0];
          const data = propOf(arg, 'data');
          const columns = op === 'upsert' ? [...keys(propOf(arg, 'create')), ...keys(propOf(arg, 'update'))] : keys(data);
          ops.push({
            file,
            line: lineOf(sf, node.getStart()),
            target: owner.name.text,
            op,
            write: WRITE.test(op),
            columns: [...new Set(columns)],
            sets: statusSets(op === 'upsert' ? arg : data, propOf(arg, 'where')),
            handler: enclosingHandler(node),
          });
        }
        // supabase.from('orders').insert({ … })
        if (
          ['insert', 'update', 'upsert', 'delete', 'select'].includes(op) &&
          ts.isCallExpression(owner) &&
          ts.isPropertyAccessExpression(owner.expression) &&
          owner.expression.name.text === 'from'
        ) {
          const table = literal(owner.arguments[0]);
          if (table)
            ops.push({
              file,
              line: lineOf(sf, node.getStart()),
              target: table,
              op,
              write: op !== 'select',
              columns: keys(node.arguments[0]),
              sets: op === 'select' ? [] : statusSets(node.arguments[0], undefined),
              handler: enclosingHandler(node),
            });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (ops.length) byFile.set(file, ops);
  }
  return byFile;
}

// packages that mean "the data leaves for somewhere else" or "something happens to it on the way"
export const SERVICES: [RegExp, string][] = [
  [/^stripe$|^@stripe\//, 'Stripe'],
  [/^@yookassa|^yookassa|^cloudpayments/, 'Payments'],
  [/^nodemailer$|^resend$|^@sendgrid\/mail$|^postmark$|^mailgun|^@react-email\//, 'Email'],
  [/^@aws-sdk\/client-s3$|^@vercel\/blob$|^@uploadthing|^cloudinary$/, 'File storage'],
  [/^@aws-sdk\/client-ses$/, 'Email'],
  [/^openai$/, 'OpenAI'],
  [/^@anthropic-ai\/sdk$/, 'Anthropic'],
  [/^telegraf$|^grammy$|^node-telegram-bot-api$/, 'Telegram'],
  [/^twilio$/, 'SMS'],
  [/^bcrypt$|^bcryptjs$|^argon2$|^@node-rs\/(argon2|bcrypt)$/, 'Password hashing'],
  [/^next-auth$|^@auth\/|^@clerk\/|^lucia$|^better-auth$/, 'Auth'],
  [/^@sentry\//, 'Sentry'],
  [/^posthog|^@amplitude|^mixpanel|^@segment\//, 'Analytics'],
  [/^bullmq$|^amqplib$|^kafkajs$|^@aws-sdk\/client-sqs$/, 'Queue'],
  [/^ioredis$|^redis$|^@upstash\/redis$/, 'Redis'],
];

export function serviceOf(pkg: string): string | undefined {
  return SERVICES.find(([re]) => re.test(pkg))?.[1];
}

export interface ServiceUse {
  service: string;
  pkg: string;
  // top-level names whose code uses the package; empty when a module-level statement does
  in: Set<string>;
}

// Which services a file really uses, and from which of its exports. A route that imports
// lib/auth.ts for auth() doesn't hash passwords just because the auth config does.
export function serviceUses(ctx: Context, file: string): ServiceUse[] {
  const sf = parse(ctx, file);
  const locals = new Map<string, { pkg: string; service: string }>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const pkg = st.moduleSpecifier.text.startsWith('@')
      ? st.moduleSpecifier.text.split('/').slice(0, 2).join('/')
      : st.moduleSpecifier.text.split('/')[0];
    const service = serviceOf(pkg);
    const clause = st.importClause;
    if (!service || !clause) continue;
    if (clause.name) locals.set(clause.name.text, { pkg, service });
    const nb = clause.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) locals.set(nb.name.text, { pkg, service });
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) locals.set(el.name.text, { pkg, service });
  }
  if (!locals.size) return [];
  const uses = new Map<string, ServiceUse>();
  const used = (node: ts.Node): string[] => {
    const hits = new Set<string>();
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n) && locals.has(n.text) && !ts.isImportSpecifier(n.parent) && !ts.isImportClause(n.parent)) hits.add(n.text);
      ts.forEachChild(n, visit);
    };
    visit(node);
    return [...hits];
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) continue;
    const names: string[] = [];
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) names.push(st.name.text);
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.push(d.name.text);
        else if (ts.isObjectBindingPattern(d.name))
          for (const el of d.name.elements) if (ts.isIdentifier(el.name)) names.push(el.name.text);
      }
    for (const local of used(st)) {
      const { pkg, service } = locals.get(local)!;
      let u = uses.get(service);
      if (!u) uses.set(service, (u = { service, pkg, in: new Set() }));
      for (const n of names) u.in.add(n);
      if (!names.length) u.in.add('*');
    }
  }
  return [...uses.values()];
}
