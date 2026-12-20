import { readText, type Context } from '../../context.js';
import type { GraphBuilder } from '../../model.js';
import { fileNode, reachable, type Imports } from '../imports.js';
import { scanCalls, scanLinks, type Call } from './calls.js';
import { scanForms } from './forms.js';
import { scanDb, serviceUses, type DbOp } from './handlers.js';
import { addLifecycle, statesFrom, type StateSet } from './lifecycle.js';
import { sensitivity } from './pii.js';
import { modelByClient, scanPrisma, type Schema } from './prisma.js';
import { scanSql } from './sql.js';
import { scanBodyReads, type BodyRead } from './reads.js';
import { matchRoute, scanRoutes, type Route } from './routes.js';

export interface ProductScan {
  routes: Route[];
  schema: Schema | null;
  pages: number;
  endpoints: number;
  unmatched: Call[];
  // calls by a function's name that no route here answers: maybe another repo of the workspace does
  named: { from: string[]; call: Call }[];
}

const routeId = (r: Route) =>
  r.kind === 'page' ? `page:${r.path}` : r.kind === 'action' ? `action:${r.file}#${r.path}` : `endpoint:${r.method} ${r.path}`;
const mentions = (text: string, name: string) => new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`).test(text);

export function scanProduct(g: GraphBuilder, ctx: Context, imports: Imports, fnNames: Set<string> = new Set()): ProductScan {
  let t0 = Date.now();
  const lap = (n: string) => {
    if (process.env.MEMORY_PROJECT_DEBUG) console.error(`  product ${n} ${Date.now() - t0} ms`);
    t0 = Date.now();
  };
  const { routes, notes } = scanRoutes(ctx, imports.resolve);
  lap('routes');
  g.notes.push(...notes);
  const calls = scanCalls(ctx, fnNames);
  lap('calls');
  const forms = scanForms(ctx);
  const navLinks = scanLinks(ctx);
  const db = scanDb(ctx);
  lap('forms, links, db');
  const schema = scanPrisma(ctx) ?? scanSql(ctx);
  lap('schema');
  const states: StateSet[] = [];

  // data layer: tables and columns, with personal data marked
  for (const m of schema?.models ?? []) {
    g.node({ id: `model:${m.name}`, kind: 'model', layer: 'data', label: m.name, file: m.file, line: m.line });
    for (const c of m.columns) {
      if (c.relation) continue;
      const s = sensitivity(c.name, m.name);
      g.node({
        id: `col:${m.name}.${c.name}`,
        kind: 'column',
        layer: 'data',
        label: `${m.name}.${c.name}`,
        file: c.file ?? m.file,
        line: c.line,
        sensitive: s,
        meta: { type: `${c.type}${c.list ? '[]' : ''}${c.optional ? '?' : ''}`, ...(c.default ? { default: c.default } : {}) },
      });
      g.edge(`model:${m.name}`, `col:${m.name}.${c.name}`, 'contains');
    }
  }
  for (const m of schema?.models ?? [])
    for (const c of m.columns) if (c.relation) g.edge(`model:${m.name}`, `model:${c.relation}`, 'relation', c.name);

  const modelFor = (op: DbOp): string => {
    const known = schema && modelByClient(schema, op.target);
    if (known) return known.name;
    // a supabase table or a model from a schema we didn't find: shown as it's called
    g.node({ id: `model:${op.target}`, kind: 'model', layer: 'data', label: op.target, why: 'no schema found for it' });
    return op.target;
  };
  const columnFor = (model: string, col: string) => {
    const id = `col:${model}.${col}`;
    if (!g.has(id)) {
      if (schema && modelByClient(schema, model)) return undefined; // not a column: a relation write or a nested create
      g.node({ id, kind: 'column', layer: 'data', label: `${model}.${col}`, sensitive: sensitivity(col, model) });
      g.edge(`model:${model}`, id, 'contains');
    }
    return id;
  };

  // what one endpoint or action does: the database calls and services it reaches
  const written = new Map<string, Set<string>>();
  const hashes = new Set<string>();
  const effects = (r: Route, id: string) => {
    const routeText = readText(ctx, r.file);
    for (const f of reachable(imports, r.file, 2)) {
      for (const op of db.get(f) ?? []) {
        if (f === r.file && r.handler && op.handler && op.handler !== r.handler) continue;
        if (f !== r.file && op.handler && !mentions(routeText, op.handler)) continue;
        const model = modelFor(op);
        g.edge(id, `model:${model}`, op.write ? 'writes' : 'reads', op.op);
        if (op.write)
          for (const c of op.columns) {
            const col = columnFor(model, c);
            if (!col) continue;
            g.edge(id, col, 'writes');
            if (!written.has(id)) written.set(id, new Set());
            written.get(id)!.add(col);
          }
        states.push(...statesFrom(op, model, id));
      }
      for (const u of serviceUses(ctx, f)) {
        // in the route itself every use counts; in a helper only uses inside what the route calls
        if (f !== r.file && !u.in.has('*') && ![...u.in].some((n) => mentions(routeText, n))) continue;
        if (f === r.file && r.handler && !u.in.has(r.handler) && !u.in.has('*') && ![...u.in].some((n) => mentions(handlerText(r), n)))
          continue;
        useService(id, u.service, u.pkg);
        if (u.service === 'Password hashing') hashes.add(id);
      }
      for (const c of calls.get(f) ?? []) if (/^https?:\/\//.test(c.url)) external(id, c);
    }
  };
  const useService = (from: string, svc: string, pkg: string) => {
    g.node({ id: `svc:${svc}`, kind: 'service', layer: 'product', label: svc, meta: { package: pkg } });
    g.edge(from, `svc:${svc}`, 'uses');
  };
  // the code of one exported handler, to see which helpers it calls
  const handlerText = (r: Route): string => {
    const text = readText(ctx, r.file);
    const m = new RegExp(`export\\s+(?:async\\s+)?(?:function\\s+|const\\s+)${r.handler}\\b`).exec(text);
    if (!m) return text;
    const next = text.slice(m.index + m[0].length).search(/\nexport\s/);
    return next < 0 ? text.slice(m.index) : text.slice(m.index, m.index + m[0].length + next);
  };
  const external = (from: string, c: Call) => {
    const host = c.url.replace(/^https?:\/\//, '').split(/[/?#:]/)[0];
    if (!host || host === 'localhost') return;
    g.node({ id: `svc:${host}`, kind: 'service', layer: 'product', label: host });
    g.edge(from, `svc:${host}`, 'calls', c.method);
  };

  lap('data layer, effects setup');
  const readsIn = new Map<string, BodyRead[]>();
  // the body keys a handler reads, when every read could be listed: what the contract with callers is
  const bodyKeys = (r: Route): string | undefined => {
    if (r.kind !== 'endpoint' || ['GET', 'HEAD', 'OPTIONS'].includes(r.method ?? '')) return undefined;
    if (!readsIn.has(r.file)) readsIn.set(r.file, scanBodyReads(ctx, r.file));
    const mine = readsIn
      .get(r.file)!
      .filter((x) => (r.handler ? x.handler === r.handler : r.line && r.framework === 'express' ? x.routeLine === r.line : true));
    if (!mine.length || mine.some((x) => x.open)) return undefined;
    return [...new Set(mine.flatMap((x) => x.keys))].join(',');
  };

  for (const r of routes) {
    if (r.kind === 'page') continue;
    const id = routeId(r);
    const reads = bodyKeys(r);
    g.node({
      id,
      kind: r.kind === 'action' ? 'action' : 'endpoint',
      layer: 'product',
      label: r.kind === 'action' ? `${r.path}()` : `${r.method} ${r.path}`,
      file: r.file,
      line: r.line,
      meta: { framework: r.framework, ...(reads ? { reads } : {}) },
    });
    fileNode(g, r.file);
    g.edge(id, `file:${r.file}`, 'about');
    effects(r, id);
  }

  lap('endpoints');
  // pages: what the user sees and fills in, and where it goes
  const unmatched: Call[] = [];
  const actions = routes.filter((r) => r.kind === 'action');
  for (const r of routes.filter((r) => r.kind === 'page')) {
    const id = routeId(r);
    g.node({ id, kind: 'page', layer: 'product', label: r.path, file: r.file, meta: { framework: r.framework } });
    fileNode(g, r.file);
    g.edge(id, `file:${r.file}`, 'about');
    const near = reachable(imports, r.file, 3);
    // a field lives where it's written: a helper that sends { slug, type } is one set of fields for every page using it
    const fieldId = (name: string, file: string) => `field:${file}:${name}`;
    const addField = (name: string, file: string, line: number, type?: string) => {
      g.node({
        id: fieldId(name, file),
        kind: 'field',
        layer: 'product',
        label: name,
        file,
        line,
        sensitive: sensitivity(name, 'user'),
        meta: type ? { type } : undefined,
      });
      g.edge(id, fieldId(name, file), 'has-field');
    };
    for (const f of near) {
      for (const ff of forms.get(f) ?? []) addField(ff.name, ff.file, ff.line, ff.type);
      for (const c of calls.get(f) ?? []) {
        if (c.byName) continue;
        if (/^https?:\/\//.test(c.url) && !c.url.includes('localhost')) {
          external(id, c);
          continue;
        }
        const target = matchRoute(routes, c.url, c.method);
        let to: string;
        if (target) to = routeId(target);
        else {
          // maybe another repo of the workspace serves it, maybe it's gone: either way worth seeing
          to = `endpoint:${c.method} ${c.url}`;
          g.node({
            id: to,
            kind: 'endpoint',
            layer: 'product',
            label: `${c.method} ${c.url}`,
            status: 'warn',
            why: 'no route in this project answers this call',
            file: c.file,
            line: c.line,
          });
          unmatched.push(c);
        }
        g.edge(id, to, 'calls', c.method);
        for (const name of c.fields) {
          addField(name, c.file, c.line);
          g.edge(fieldId(name, c.file), to, 'sends');
          for (const col of written.get(to) ?? []) {
            if (col.split('.').pop()!.toLowerCase() !== name.toLowerCase()) continue;
            const secret = g.get(col)?.sensitive === 'secret';
            g.edge(fieldId(name, c.file), col, 'stored-as', secret && hashes.has(to) ? 'hashed' : undefined);
          }
        }
      }
    }
    // where the user can go from here: links and redirects in the page and its own components
    for (const f of reachable(imports, r.file, 1)) {
      for (const l of navLinks.get(f) ?? []) {
        const to = matchRoute(routes, l.href, 'GET', 'page');
        if (to && to.path !== r.path) g.edge(id, routeId(to), 'navigates');
      }
      for (const u of serviceUses(ctx, f))
        if (u.service === 'Auth' || u.service === 'Analytics' || u.service === 'Payments' || u.service === 'Stripe')
          useService(id, u.service, u.pkg);
    }
    // server actions: a file near the page imports the action's file and names the action
    for (const a of actions) {
      if (near.some((n) => n !== a.file && (imports.local.get(n) ?? []).includes(a.file) && mentions(readText(ctx, n), a.path)))
        g.edge(id, routeId(a), 'calls');
    }
  }

  lap('pages');
  // calls that only name a function: from the code that uses the helper they sit in
  const named: ProductScan['named'] = [];
  const near2 = new Map<string, Set<string>>();
  const reach = (file: string) => {
    if (!near2.has(file)) near2.set(file, new Set(reachable(imports, file, 2)));
    return near2.get(file)!;
  };
  for (const [file, list] of calls) {
    for (const c of list) {
      if (!c.byName) continue;
      let from = routes.filter((r) => r.kind !== 'page' && r.file === file).map(routeId);
      if (!from.length)
        from = routes
          .filter((r) => r.kind !== 'page' && reach(r.file).has(file) && (!c.via || mentions(readText(ctx, r.file), c.via)))
          .map(routeId);
      if (!from.length) {
        fileNode(g, file);
        from = [`file:${file}`];
      }
      const own = matchRoute(routes, c.url, c.method);
      if (own) for (const s of from) g.edge(s, routeId(own), 'calls', c.method);
      else named.push({ from, call: c });
    }
  }

  lap('named');
  addLifecycle(g, schema, states);
  lap('lifecycle');

  const pages = routes.filter((r) => r.kind === 'page').length;
  const endpoints = routes.length - pages;
  if (!routes.length)
    g.notes.push(
      'product: no pages or endpoints found (looked for Next.js app/pages, React Router, Express, Fastify, Hono, Nest, server actions, Supabase functions)',
    );
  if (!schema && db.size)
    g.notes.push('data: database calls found, but no Prisma schema or SQL migrations; tables are shown by the names the code uses');
  return { routes, schema, pages, endpoints, unmatched, named };
}
