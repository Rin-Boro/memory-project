import ts from 'typescript';
import { lineOf, literal, parse, readText, sourceFiles, TEST_RE, type Context } from '../../context.js';

export interface Route {
  kind: 'page' | 'endpoint' | 'action';
  // GET, POST… for endpoints; ANY when the handler checks req.method itself
  method?: string;
  path: string;
  file: string;
  line?: number;
  // for app router route.ts: the exported handler, so a database call can be pinned to its method
  handler?: string;
  framework: string;
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

// app/(shop)/orders/[id]/page.tsx → /orders/:id
function nextPath(segments: string[]): string {
  const out: string[] = [];
  for (const s of segments) {
    if (/^\(.*\)$/.test(s) || s.startsWith('@')) continue;
    const dyn = /^\[{1,2}(\.\.\.)?([^\]]+)\]{1,2}$/.exec(s);
    out.push(dyn ? `:${dyn[2]}${dyn[1] ? '*' : ''}` : s);
  }
  return `/${out.join('/')}`;
}

function exportedNames(sf: ts.SourceFile): Map<string, number> {
  const names = new Map<string, number>();
  for (const st of sf.statements) {
    const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) {
      // export { handler as GET, handler as POST }
      if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause))
        for (const el of st.exportClause.elements) names.set(el.name.text, lineOf(sf, el.getStart()));
      continue;
    }
    if (ts.isFunctionDeclaration(st) && st.name) names.set(st.name.text, lineOf(sf, st.getStart()));
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.set(d.name.text, lineOf(sf, d.getStart()));
        // export const { GET, POST } = handlers (next-auth)
        else if (ts.isObjectBindingPattern(d.name))
          for (const el of d.name.elements) if (ts.isIdentifier(el.name)) names.set(el.name.text, lineOf(sf, el.getStart()));
      }
  }
  return names;
}

// 'use server' as the first statement, after any comments. A loop, not a regex: a lazy match over
// several block comments backtracks exponentially and hung on a file with a dozen of them
function hasUseServer(text: string): boolean {
  let i = 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text.startsWith('//', i)) i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    else if (text.startsWith('/*', i)) i = text.indexOf('*/', i + 2) < 0 ? text.length : text.indexOf('*/', i + 2) + 2;
    else break;
  }
  return /^['"]use server['"]/.test(text.slice(i, i + 13));
}

const SERVER_LIBS =
  /from\s+['"](express|fastify|hono|koa-router|@koa\/router|h3|elysia)['"]|require\(['"](express|fastify|koa-router)['"]\)/;

// supabase/functions/send-invoice/index.ts answers /functions/v1/send-invoice; _shared is not a function
const EDGE_FN = /(?:^|\/)supabase\/functions\/([^/_.][^/]*)\/index\.(?:m?ts|m?js|tsx)$/;

export function scanRoutes(
  ctx: Context,
  resolve?: (from: string, spec: string) => string | undefined,
): { routes: Route[]; notes: string[] } {
  const routes: Route[] = [];
  const notes: string[] = [];
  const nestFiles: string[] = [];
  for (const file of sourceFiles(ctx)) {
    if (TEST_RE.test(file)) continue;
    const edge = EDGE_FN.exec(file);
    if (edge) {
      routes.push({ kind: 'endpoint', method: 'ANY', path: `/functions/v1/${edge[1]}`, file, line: 1, framework: 'supabase' });
      continue;
    }
    const parts = file.split('/');
    const app = parts.lastIndexOf('app');
    const base = parts[parts.length - 1];
    if (app >= 0 && /^(page|route)\.(m|c)?(j|t)sx?$/.test(base) && !parts.slice(app + 1, -1).some((s) => s.startsWith('_'))) {
      const path = nextPath(parts.slice(app + 1, -1));
      if (base.startsWith('page')) routes.push({ kind: 'page', path, file, framework: 'next' });
      else {
        const names = exportedNames(parse(ctx, file));
        for (const m of METHODS)
          if (names.has(m)) routes.push({ kind: 'endpoint', method: m, path, file, line: names.get(m), handler: m, framework: 'next' });
      }
      continue;
    }
    const pages = parts.lastIndexOf('pages');
    if (pages >= 0 && /\.(m|c)?(j|t)sx?$/.test(base) && !/^_(app|document|error)\./.test(base) && ctx.deps.next) {
      const segs = [...parts.slice(pages + 1, -1), base.replace(/\.(m|c)?(j|t)sx?$/, '')].filter((s) => s !== 'index');
      const path = nextPath(segs);
      if (segs[0] === 'api') {
        const methods = [...readText(ctx, file).matchAll(/method\s*===?\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/g)].map((m) => m[1]);
        for (const m of methods.length ? [...new Set(methods)] : ['ANY'])
          routes.push({ kind: 'endpoint', method: m, path, file, framework: 'next' });
      } else routes.push({ kind: 'page', path, file, framework: 'next' });
      continue;
    }
    const text = readText(ctx, file);
    if (hasUseServer(text)) {
      for (const [name, line] of exportedNames(parse(ctx, file)))
        routes.push({ kind: 'action', path: name, file, line, handler: name, framework: 'server action' });
      continue;
    }
    if (SERVER_LIBS.test(text)) routes.push(...expressRoutes(ctx, file));
    if (/['"]react-router(-dom)?['"]|@tanstack\/react-router/.test(text) && /<Route\b|\bpath:\s*['"`]/.test(text))
      routes.push(...reactRoutes(ctx, file, resolve));
    if (/@Controller\(/.test(text)) nestFiles.push(file);
  }
  for (const file of nestFiles) routes.push(...nestRoutes(ctx, file));
  if (routes.some((r) => r.framework === 'express'))
    notes.push('express: routers mounted with app.use("/prefix", router) are shown without the prefix');
  return { routes, notes };
}

// <Route path="/orders/:id" element={<Order />} /> and { path: 'orders', element: <Orders />, children: […] }.
// The page is the component's own file when the import can be followed, so what it calls is found from there.
function reactRoutes(ctx: Context, file: string, resolve?: (from: string, spec: string) => string | undefined): Route[] {
  const sf = parse(ctx, file);
  const specs = new Map<string, string>();
  const visitImports = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const c = node.importClause;
      if (c?.name) specs.set(c.name.text, spec);
      if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) specs.set(el.name.text, spec);
    }
    // const Orders = lazy(() => import('./pages/Orders'))
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const m = /import\(\s*['"`]([^'"`]+)['"`]\s*\)/.exec(node.initializer.getText(sf));
      if (m && /\blazy|loadable|lazyWithRetry|import\(/.test(node.initializer.getText(sf))) specs.set(node.name.text, m[1]);
    }
    ts.forEachChild(node, visitImports);
  };
  visitImports(sf);
  const fileOf = (name?: string) => {
    const spec = name && specs.get(name);
    return (spec && resolve?.(file, spec)) || file;
  };
  // the first component named in an element: <Guard><Orders /></Guard> is about Orders
  const componentIn = (node: ts.Node | undefined): string | undefined => {
    let found: string | undefined;
    const visit = (n: ts.Node) => {
      if (found) return;
      if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && ts.isIdentifier(n.tagName)) {
        const tag = n.tagName.text;
        if (/^[A-Z]/.test(tag) && specs.has(tag) && !/^(Navigate|Suspense|Fragment|Outlet)$/.test(tag)) found = tag;
      }
      if (ts.isIdentifier(n) && specs.has(n.text) && /^[A-Z]/.test(n.text)) found ??= n.text;
      ts.forEachChild(n, visit);
    };
    if (node) visit(node);
    return found;
  };
  const join = (base: string, p: string) => (p.startsWith('/') ? p : `${base.replace(/\/$/, '')}/${p}`).replace(/\/+/g, '/');
  const out: Route[] = [];
  const add = (path: string, comp: string | undefined, node: ts.Node, redirect: boolean) => {
    if (redirect || path.includes('*')) return;
    const clean = path.replace(/\/$/, '') || '/';
    if (out.some((r) => r.path === clean)) return;
    out.push({ kind: 'page', path: clean, file: fileOf(comp), line: lineOf(sf, node.getStart()), framework: 'react-router' });
  };
  const attr = (el: ts.JsxOpeningLikeElement, name: string) =>
    el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === name);
  const visit = (node: ts.Node, base: string) => {
    const el = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    if (el && el.tagName.getText(sf) === 'Route') {
      const pathAttr = attr(el, 'path');
      const path = pathAttr?.initializer && ts.isStringLiteral(pathAttr.initializer) ? pathAttr.initializer.text : undefined;
      const element = attr(el, 'element')?.initializer ?? attr(el, 'Component')?.initializer ?? attr(el, 'component')?.initializer;
      const full = path !== undefined ? join(base, path) : base;
      if (path !== undefined && element) add(full, componentIn(element), el, /<Navigate\b/.test(element?.getText(sf) ?? ''));
      if (ts.isJsxElement(node)) node.children.forEach((c) => visit(c, full));
      return;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const get = (k: string) =>
        node.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(sf) === k)?.initializer;
      const path = literal(get('path'));
      const element = get('element') ?? get('Component') ?? get('component') ?? get('lazy');
      if (path !== undefined && (element || get('children'))) {
        const full = join(base, path);
        if (element) add(full, componentIn(element), node, /<Navigate\b|redirect\(/.test(element.getText(sf)));
        const kids = get('children');
        if (kids) visit(kids, full);
        return;
      }
    }
    ts.forEachChild(node, (c) => visit(c, base));
  };
  visit(sf, '');
  return out;
}

function expressRoutes(ctx: Context, file: string): Route[] {
  const out: Route[] = [];
  const sf = parse(ctx, file);
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text.toUpperCase();
      const path = literal(node.arguments[0]);
      if ((METHODS.includes(method) || method === 'ALL') && path?.startsWith('/') && node.arguments.length > 1)
        out.push({
          kind: 'endpoint',
          method: method === 'ALL' ? 'ANY' : method,
          path,
          file,
          line: lineOf(sf, node.getStart()),
          framework: 'express',
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function decorator(node: ts.Node, names: string[]): { name: string; arg?: string } | undefined {
  for (const d of (ts.canHaveDecorators(node) && ts.getDecorators(node)) || []) {
    if (ts.isCallExpression(d.expression) && ts.isIdentifier(d.expression.expression) && names.includes(d.expression.expression.text))
      return { name: d.expression.expression.text, arg: literal(d.expression.arguments[0]) };
  }
  return undefined;
}

function nestRoutes(ctx: Context, file: string): Route[] {
  const out: Route[] = [];
  const sf = parse(ctx, file);
  const join = (...p: (string | undefined)[]) => `/${p.filter(Boolean).join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  for (const st of sf.statements) {
    if (!ts.isClassDeclaration(st)) continue;
    const ctrl = decorator(st, ['Controller']);
    if (!ctrl) continue;
    for (const m of st.members) {
      const d = decorator(m, ['Get', 'Post', 'Put', 'Patch', 'Delete', 'All']);
      if (d)
        out.push({
          kind: 'endpoint',
          method: d.name === 'All' ? 'ANY' : d.name.toUpperCase(),
          path: join(ctrl.arg, d.arg),
          file,
          line: lineOf(sf, m.getStart()),
          handler: m.name && ts.isIdentifier(m.name) ? m.name.text : undefined,
          framework: 'nest',
        });
    }
  }
  return out;
}

// /api/orders/:param matches /api/orders/:id; a catch-all eats the rest
export function matchRoute(routes: Route[], url: string, method: string, kind: Route['kind'] = 'endpoint'): Route | undefined {
  const clean =
    url
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/[?#].*$/, '')
      .replace(/\/$/, '') || '/';
  const want = clean.split('/');
  const fits = (r: Route) => {
    const have = r.path.split('/');
    for (let i = 0; i < have.length; i++) {
      if (have[i].endsWith('*')) return true;
      if (want[i] === undefined) return false;
      if (have[i].startsWith(':') || want[i].startsWith(':param')) continue;
      if (have[i] !== want[i]) return false;
    }
    return have.length === want.length;
  };
  const candidates = routes.filter((r) => r.kind === kind && fits(r));
  if (kind === 'page') return candidates.find((r) => !r.path.includes(':')) ?? candidates[0];
  return candidates.find((r) => r.method === method) ?? candidates.find((r) => r.method === 'ANY');
}
