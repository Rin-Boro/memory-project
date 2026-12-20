import ts from 'typescript';
import { lineOf, literal, parse, sourceFiles, TEST_RE, urlOf, type Context } from '../../context.js';

export interface Call {
  file: string;
  line: number;
  method: string;
  url: string;
  // keys of the body we could read: JSON.stringify({ name, email }) or axios.post(url, { … })
  fields: string[];
}

const AXIOS_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head']);
const CLIENTS = /^(axios|api|http|client|ky|request|\$fetch|ofetch|instance)$/;

function keysOf(node: ts.Node | undefined): string[] {
  if (!node || !ts.isObjectLiteralExpression(node)) return [];
  const keys: string[] = [];
  for (const p of node.properties) {
    if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
      keys.push(p.name.text);
  }
  return keys;
}

function prop(obj: ts.Node | undefined, name: string): ts.Expression | undefined {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
  }
  return undefined;
}

// body: JSON.stringify({ … }), or a variable holding the object literal in the same function
function bodyFields(body: ts.Expression | undefined, sf: ts.SourceFile): string[] {
  if (!body) return [];
  if (ts.isCallExpression(body) && body.expression.getText(sf) === 'JSON.stringify') body = body.arguments[0];
  if (body && ts.isIdentifier(body)) {
    const name = body.text;
    let found: ts.Node | undefined;
    const visit = (n: ts.Node) => {
      if (!found && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) found = n.initializer;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return keysOf(found);
  }
  return keysOf(body);
}

export function scanCalls(ctx: Context): Map<string, Call[]> {
  const byFile = new Map<string, Call[]>();
  for (const file of sourceFiles(ctx)) {
    if (TEST_RE.test(file)) continue;
    const sf = parse(ctx, file);
    const calls: Call[] = [];
    const add = (node: ts.Node, method: string, url: string | undefined, fields: string[]) => {
      if (!url || !(url.startsWith('/') || /^https?:\/\//.test(url))) return;
      calls.push({ file, line: lineOf(sf, node.getStart()), method, url, fields });
    };
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const [a0, a1] = node.arguments;
        if (ts.isIdentifier(callee) && callee.text === 'fetch') {
          const method = (literal(prop(a1, 'method')) ?? 'GET').toUpperCase();
          add(node, method, urlOf(a0), bodyFields(prop(a1, 'body'), sf));
        } else if (ts.isIdentifier(callee) && /^use(SWR|SWRImmutable|SWRInfinite)$/.test(callee.text)) {
          add(node, 'GET', urlOf(a0), []);
        } else if (
          ts.isPropertyAccessExpression(callee) &&
          AXIOS_METHODS.has(callee.name.text) &&
          CLIENTS.test(callee.expression.getText(sf))
        ) {
          add(
            node,
            callee.name.text.toUpperCase(),
            urlOf(a0),
            ['post', 'put', 'patch'].includes(callee.name.text) ? bodyFields(a1, sf) : [],
          );
        } else if (ts.isIdentifier(callee) && callee.text === 'axios' && a0 && ts.isObjectLiteralExpression(a0)) {
          add(node, (literal(prop(a0, 'method')) ?? 'GET').toUpperCase(), urlOf(prop(a0, 'url')), bodyFields(prop(a0, 'data'), sf));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (calls.length) byFile.set(file, calls);
  }
  return byFile;
}

export interface NavLink {
  file: string;
  line: number;
  href: string;
}

const LINK_TAGS = new Set(['Link', 'a', 'NextLink', 'Button', 'NavLink']);
const NAV_CALLS = /^(router\.(push|replace)|redirect|permanentRedirect|navigate|window\.location\.assign)$/;

// <Link href="/orders">, router.push('/checkout'), redirect('/login'): how the user moves between pages
export function scanLinks(ctx: Context): Map<string, NavLink[]> {
  const byFile = new Map<string, NavLink[]>();
  for (const file of sourceFiles(ctx)) {
    if (TEST_RE.test(file) || !/\.(j|t)sx?$/.test(file)) continue;
    const sf = parse(ctx, file);
    const out: NavLink[] = [];
    const add = (node: ts.Node, href: string | undefined) => {
      if (href?.startsWith('/') && !href.startsWith('//') && !href.startsWith('/api/'))
        out.push({ file, line: lineOf(sf, node.getStart()), href });
    };
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && LINK_TAGS.has(node.tagName.getText(sf))) {
        for (const a of node.attributes.properties) {
          if (!ts.isJsxAttribute(a) || a.name.getText(sf) !== 'href' || !a.initializer) continue;
          add(
            node,
            ts.isStringLiteral(a.initializer)
              ? a.initializer.text
              : ts.isJsxExpression(a.initializer)
                ? urlOf(a.initializer.expression)
                : undefined,
          );
        }
      }
      if (ts.isCallExpression(node) && NAV_CALLS.test(node.expression.getText(sf))) add(node, urlOf(node.arguments[0]));
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (out.length) byFile.set(file, out);
  }
  return byFile;
}
