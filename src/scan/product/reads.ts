import ts from 'typescript';
import { lineOf, literal, parse, type Context } from '../../context.js';

// What a handler takes out of the request body. `open` means the body goes somewhere whole
// (into a function, a spread, a schema we can't see) and the keys can't be listed honestly.
export interface BodyRead {
  file: string;
  line: number;
  keys: string[];
  open: boolean;
  // export const POST = … for app router files
  handler?: string;
  // the line of app.post('/x', …) around it for express-like routers
  routeLine?: number;
}

const REQ = /^(req|request|ctx\.request|c\.req|event)$/;
const PARSE = new Set(['parse', 'safeParse', 'parseAsync', 'safeParseAsync']);

// await (req.json() as Body), req.json().catch(() => ({})), req.body ?? {}: all still the body
function unwrap(e: ts.Node): ts.Node {
  let n = e;
  for (;;) {
    const p = n.parent;
    if (!p) return n;
    if (
      ts.isAwaitExpression(p) ||
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isNonNullExpression(p) ||
      ts.isSatisfiesExpression(p)
    )
      n = p;
    else if (
      ts.isPropertyAccessExpression(p) &&
      p.expression === n &&
      ['catch', 'then', 'finally'].includes(p.name.text) &&
      ts.isCallExpression(p.parent)
    )
      n = p.parent;
    else if (
      ts.isBinaryExpression(p) &&
      p.left === n &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(p.operatorToken.kind)
    )
      n = p;
    else return n;
  }
}

// z.object({ a: …, b: … }) and z.object({…}).strict() etc.
function zodKeys(init: ts.Expression | undefined): string[] | undefined {
  let e = init;
  while (e && ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text !== 'object')
    e = e.expression.expression;
  if (!e || !ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression) || e.expression.name.text !== 'object')
    return undefined;
  const obj = e.arguments[0];
  if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined;
  return obj.properties.flatMap((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? [p.name.text] : []));
}

function bindingKeys(b: ts.ObjectBindingPattern): { keys: string[]; open: boolean } {
  const keys: string[] = [];
  let open = false;
  for (const el of b.elements) {
    if (el.dotDotDotToken) open = true;
    const name = el.propertyName ?? el.name;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) keys.push(name.text);
  }
  return { keys, open };
}

export function scanBodyReads(ctx: Context, file: string): BodyRead[] {
  const sf = parse(ctx, file);
  const schemas = new Map<string, string[]>();
  const bodies: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const keys = zodKeys(node.initializer);
      if (keys) schemas.set(node.name.text, keys);
    }
    // await req.json(), req.body
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'json' &&
      REQ.test(node.expression.expression.getText(sf))
    )
      bodies.push(node);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'body' && REQ.test(node.expression.getText(sf))) bodies.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);

  const viaSchema = (call: ts.Node): string[] | undefined => {
    const p = call.parent;
    if (!p || !ts.isCallExpression(p) || !ts.isPropertyAccessExpression(p.expression) || !PARSE.has(p.expression.name.text))
      return undefined;
    const name = p.expression.expression.getText(sf);
    return schemas.get(name) ?? zodKeys(p.expression.expression as ts.Expression) ?? [];
  };

  const out: BodyRead[] = [];
  for (const b of bodies) {
    const at = unwrap(b);
    const read: BodyRead = { file, line: lineOf(sf, b.getStart()), keys: [], open: false, ...where(b, sf) };
    const parent = at.parent;
    const schema = viaSchema(at);
    if (schema) {
      read.keys = schema;
      read.open = !schema.length;
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === at) read.keys = [parent.name.text];
    else if (ts.isElementAccessExpression(parent) && literal(parent.argumentExpression)) read.keys = [literal(parent.argumentExpression)!];
    else if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) Object.assign(read, bindingKeys(parent.name));
    else if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
      Object.assign(read, usesOf(parent.name.text, parent, sf, schemas));
    else read.open = true;
    out.push(read);
  }
  return out;
}

// const body = await req.json(); then body.x, const { y } = body, Schema.parse(body)
function usesOf(
  name: string,
  decl: ts.VariableDeclaration,
  sf: ts.SourceFile,
  schemas: Map<string, string[]>,
): { keys: string[]; open: boolean } {
  let scope: ts.Node = decl;
  while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  const keys = new Set<string>();
  let open = false;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === name && node.parent !== decl) {
      const p = node.parent;
      if (ts.isPropertyAccessExpression(p) && p.expression === node) keys.add(p.name.text);
      else if (ts.isElementAccessExpression(p) && literal(p.argumentExpression)) keys.add(literal(p.argumentExpression)!);
      else if (ts.isVariableDeclaration(p) && ts.isObjectBindingPattern(p.name)) {
        const b = bindingKeys(p.name);
        b.keys.forEach((k) => keys.add(k));
        open ||= b.open;
      } else if (
        ts.isCallExpression(p) &&
        ts.isPropertyAccessExpression(p.expression) &&
        PARSE.has(p.expression.name.text) &&
        schemas.has(p.expression.expression.getText(sf))
      )
        schemas.get(p.expression.expression.getText(sf))!.forEach((k) => keys.add(k));
      // typeof body, if (!body), body === null: not a use of its contents (body ?? {} passes it on, so it is)
      else if (
        ts.isTypeOfExpression(p) ||
        ts.isPrefixUnaryExpression(p) ||
        (ts.isBinaryExpression(p) &&
          ![
            ts.SyntaxKind.EqualsToken,
            ts.SyntaxKind.QuestionQuestionToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.AmpersandAmpersandToken,
          ].includes(p.operatorToken.kind))
      ) {
        /* no keys */
      } else open = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return { keys: [...keys], open };
}

function where(node: ts.Node, sf: ts.SourceFile): { handler?: string; routeLine?: number } {
  let handler: string | undefined;
  let routeLine: number | undefined;
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) handler = n.name.text;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) handler = n.name.text;
    else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name)) handler = n.name.text;
    if (routeLine === undefined && ts.isCallExpression(n) && literal(n.arguments[0])?.startsWith('/')) routeLine = lineOf(sf, n.getStart());
  }
  return { handler, routeLine };
}
