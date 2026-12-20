import { contractDrift } from './contracts.js';
import { basename, resolve } from 'node:path';
import { createContext, type Context } from '../context.js';
import { toRu } from '../i18n.js';
import { GraphBuilder, type GraphEdge, type GraphNode, type MemoryGraph } from '../model.js';
import { addComments, scanComments } from './comments.js';
import { addDecisions, resolver, scanDecisions } from './decisions.js';
import { addGit, scanGit } from './git.js';
import { addImports, scanImports } from './imports.js';
import { scanProduct, type ProductScan } from './product/index.js';
import { addBirthdays } from './timeline.js';
import { matchRoute } from './product/routes.js';

export interface RepoSummary {
  name: string;
  root: string;
  files: number;
  sourceFiles: number;
  git: boolean;
  commits: number;
  decisions: number;
  notes: Record<string, number>;
  todos: { total: number; expired: number; soon: number };
  rejected: number;
  pages: number;
  endpoints: number;
  models: number;
  sensitive: { pii: string[]; secret: string[] };
  python: boolean;
}

export interface ScanResult {
  graph: MemoryGraph;
  repos: RepoSummary[];
  ms: number;
}

async function scanRepo(
  root: string,
  repo: string | undefined,
  opts: ScanOptions,
): Promise<{ g: GraphBuilder; ctx: Context; product: ProductScan; summary: RepoSummary }> {
  const ctx = await createContext(root);
  const g = new GraphBuilder(repo);
  const imports = scanImports(ctx);
  addImports(g, ctx, imports);

  const comments = scanComments(ctx);
  addComments(g, comments);
  const decisions = scanDecisions(ctx);
  addDecisions(g, ctx, decisions);
  const resolve = resolver(decisions);
  for (const l of comments.links) {
    const target = resolve(l.ref);
    if (target) g.edge(l.from, target, l.from.startsWith('file:') ? 'about' : 'links');
    else {
      // a link to a decision that isn't there is a broken promise in the code
      const node = g.get(l.from);
      if (node && node.kind !== 'file') {
        node.status = 'bad';
        node.why = `links to [[${l.ref}]], which doesn't exist`;
      } else g.notes.push(`${l.from.replace(/^file:/, '')}: @decision ${l.ref} points at a decision that doesn't exist`);
    }
  }

  const git = await scanGit(ctx);
  if (git) addGit(g, ctx, git);
  if (git?.truncated) g.notes.push('git: only the last 3000 commits were read');

  const product = scanProduct(g, ctx, imports);
  if (opts.timeline) await addBirthdays(g, ctx, git);

  const { nodes } = g.build();
  const count = (k: string) => nodes.filter((n) => n.kind === k).length;
  const notes: Record<string, number> = {};
  for (const n of nodes) if (n.meta?.marker && n.kind !== 'todo') notes[String(n.meta.marker)] = (notes[String(n.meta.marker)] ?? 0) + 1;
  const todos = nodes.filter((n) => n.kind === 'todo');
  const cols = nodes.filter((n) => n.kind === 'column');
  const python = !ctx.pkg && ctx.files.some((f) => f.endsWith('.py'));
  if (python) g.notes.push('python files found: only git history, comments in JS/TS and decisions are read for now');
  return {
    g,
    ctx,
    product,
    summary: {
      name: repo ?? ctx.name,
      root,
      files: ctx.files.length,
      sourceFiles: count('file'),
      git: ctx.git,
      commits: git?.commits.length ?? 0,
      decisions: count('decision'),
      notes,
      todos: {
        total: todos.length,
        expired: todos.filter((t) => t.status === 'bad').length,
        soon: todos.filter((t) => t.status === 'warn').length,
      },
      rejected: count('rejected'),
      pages: product.pages,
      endpoints: product.endpoints,
      models: count('model'),
      sensitive: {
        pii: cols.filter((c) => c.sensitive === 'pii').map((c) => c.label),
        secret: cols.filter((c) => c.sensitive === 'secret').map((c) => c.label),
      },
      python,
    },
  };
}

export interface ScanOptions {
  // dates for the timeline: one blame per file with notes, the slow part of a scan
  timeline?: boolean;
}

export async function scan(roots: string[], opts: ScanOptions = {}): Promise<ScanResult> {
  const started = Date.now();
  const abs = roots.map((r) => resolve(r));
  const workspace = abs.length > 1;
  // repo names prefix node ids in a workspace; two folders called "api" get a number
  const names: string[] = [];
  for (const r of abs) {
    let n = basename(r);
    for (let i = 2; names.includes(n); i++) n = `${basename(r)}-${i}`;
    names.push(n);
  }
  const results = await Promise.all(abs.map((r, i) => scanRepo(r, workspace ? names[i] : undefined, opts)));

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const notes: string[] = [];
  for (const r of results) {
    const built = r.g.build();
    nodes.push(...built.nodes);
    edges.push(...built.edges);
    notes.push(...r.g.notes.map((n) => (workspace ? `${r.summary.name}: ${n}` : n)));
  }

  if (workspace) {
    // a call no route in its own repo answers may be served by another repo: the frontend → API link of a SaaS
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const r of results) {
      for (const call of r.product.unmatched) {
        const own = `${r.summary.name}:endpoint:${call.method} ${call.url}`;
        for (const other of results) {
          if (other === r) continue;
          const hit = matchRoute(other.product.routes, call.url, call.method);
          if (!hit) continue;
          const target = `${other.summary.name}:endpoint:${hit.method} ${hit.path}`;
          if (!byId.has(target)) continue;
          for (const e of edges) if (e.target === own) e.target = target;
          const node = byId.get(own);
          if (node) node.status = 'ok';
          if (node) node.why = `served by ${other.summary.name}`;
          break;
        }
      }
    }
    // the unmatched placeholder nodes that found a home are now orphans
    const used = new Set(edges.flatMap((e) => [e.source, e.target]));
    for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].why?.startsWith('served by') && !used.has(nodes[i].id)) nodes.splice(i, 1);
    // dedupe edges that now point at the same target
    const seen = new Set<string>();
    for (let i = edges.length - 1; i >= 0; i--) {
      const k = `${edges[i].source}|${edges[i].target}|${edges[i].kind}`;
      if (seen.has(k)) edges.splice(i, 1);
      else seen.add(k);
    }
  }

  notes.push(...contractDrift(nodes, edges));
  for (const n of nodes) if (n.why && toRu(n.why) !== n.why) n.whyRu = toRu(n.why);
  return {
    graph: {
      name: workspace ? names.join(' + ') : results[0].summary.name,
      roots: abs,
      generatedAt: new Date().toISOString(),
      nodes,
      edges,
      notes,
      notesRu: notes.map(toRu),
    },
    repos: results.map((r) => r.summary),
    ms: Date.now() - started,
  };
}
