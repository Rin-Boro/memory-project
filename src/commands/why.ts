import { existsSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createContext, matcher } from '../context.js';
import { run } from '../exec.js';
import { scanComments, type Note } from '../scan/comments.js';
import { resolver, scanDecisions } from '../scan/decisions.js';
import { blameLine, commitBody, fileHistory, lineHistory, type Blame, type LineChange } from '../scan/git.js';
import { scanRoutes } from '../scan/product/routes.js';

export interface WhyDecision {
  id: string;
  title: string;
  status: string;
  file?: string;
  // how we know it applies here
  via: 'anchor' | 'affects' | 'link' | 'commit';
  text?: string;
  // the decision that replaced this one
  supersededBy?: string;
}

export interface WhyResult {
  root: string;
  file: string;
  line?: number;
  code?: string;
  last?: Blame & { body: string; why: string[] };
  history: LineChange[];
  notes: Pick<Note, 'marker' | 'line' | 'text' | 'status' | 'why'>[];
  decisions: WhyDecision[];
  routes: string[];
  owners: { author: string; commits: number }[];
}

// "src/a.ts:12", "C:\repo\src\a.ts:12", "src/a.ts"
export function parseTarget(arg: string): { path: string; line?: number } {
  const m = /^(.*?):(\d+)$/.exec(arg);
  return m ? { path: m[1], line: Number(m[2]) } : { path: arg };
}

// the project a file belongs to: the nearest package.json inside the repo, so a package of a monorepo
// (or a fixture inside a repo) is read with its own dependencies and decisions
export async function projectRoot(path: string): Promise<string> {
  const start = existsSync(path) && statSync(path).isDirectory() ? path : dirname(path);
  const r = await run('git', ['rev-parse', '--show-toplevel'], { cwd: existsSync(start) ? start : process.cwd() });
  const top = r.code === 0 ? resolve(r.stdout.trim()) : undefined;
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, 'package.json'))) return d;
    if ((top && d.toLowerCase() === top.toLowerCase()) || dirname(d) === d) break;
  }
  return top ?? process.cwd();
}

// the paragraphs of a commit message that explain, without the trailers
function explanation(body: string): string {
  return body
    .split(/\r?\n/)
    .filter((l) => !/^[\w-]+:\s/.test(l.trim()) && !/^This reverts commit/i.test(l))
    .join('\n')
    .trim();
}

export async function why(arg: string): Promise<WhyResult> {
  const target = parseTarget(arg);
  const abs = isAbsolute(target.path) ? target.path : resolve(target.path);
  const root = await projectRoot(abs);
  const file = relative(root, abs).replace(/\\/g, '/');
  const ctx = await createContext(root);
  if (!ctx.files.includes(file)) throw new Error(`${file} is not a file of ${root}`);

  const [last, history, owners] = await Promise.all([
    target.line && ctx.git ? blameLine(root, file, target.line) : Promise.resolve(null),
    !ctx.git ? Promise.resolve([]) : target.line ? lineHistory(root, file, target.line) : fileHistory(root, file),
    ctx.git ? run('git', ['log', '--format=%an', '--', file], { cwd: root }) : Promise.resolve({ stdout: '' }),
  ]);

  const bodies = new Map<string, Awaited<ReturnType<typeof commitBody>>>();
  const hashes = [...new Set([last?.uncommitted ? '' : (last?.hash ?? ''), ...history.map((h) => h.hash)].filter(Boolean))];
  await Promise.all(hashes.map(async (h) => bodies.set(h, await commitBody(root, h))));

  const comments = /\.(m|c)?(j|t)sx?$/.test(file) ? scanComments(ctx, [file]) : { notes: [], anchors: [], links: [], flows: [] };
  // with a line: what's written just above it (and on it); without: the whole file
  const notes = target.line
    ? comments.notes.filter((n) => n.line <= target.line! && n.line >= target.line! - 40).slice(-4)
    : comments.notes.slice(0, 12);

  const decisions: WhyDecision[] = [];
  const all = scanDecisions(ctx);
  const resolve_ = resolver(all);
  const add = (id: string | undefined, via: WhyDecision['via']) => {
    const d = id && all.find((x) => `decision:${x.slug}` === id);
    if (!d || decisions.some((x) => x.id === id)) return;
    const next = all.find((x) => x.supersedes.some((s) => resolve_(s) === id));
    decisions.push({ id: id!, title: d.title, status: d.status, file: d.file, via, text: d.summary, supersededBy: next?.title });
  };
  for (const a of comments.anchors) add(resolve_(a.ref), 'anchor');
  for (const n of notes) for (const m of n.text.matchAll(/\[\[([^\]]+)\]\]/g)) add(resolve_(m[1]), 'link');
  for (const d of all) if (d.affects.length && matcher(d.affects)(file)) add(`decision:${d.slug}`, 'affects');
  for (const h of hashes) {
    for (const t of bodies.get(h)?.trailers.decision ?? []) {
      const c = history.find((x) => x.hash === h) ?? last;
      decisions.push({
        id: `commit:${h.slice(0, 7)}`,
        title: t,
        status: 'accepted',
        via: 'commit',
        text: (bodies.get(h)?.trailers.why ?? []).join('; ') || c?.subject,
      });
    }
  }

  let here = scanRoutes(ctx).routes.filter((r) => r.file === file);
  // a line inside one handler of a route file belongs to that handler only
  if (target.line && here.length > 1 && here.every((r) => r.line)) {
    const before = here.filter((r) => r.line! <= target.line!).sort((a, b) => b.line! - a.line!);
    if (before.length) here = [before[0]];
  }
  const routes = here.map((r) =>
    r.kind === 'page' ? `page ${r.path}` : r.kind === 'action' ? `server action ${r.path}()` : `${r.method} ${r.path}`,
  );

  const counts = new Map<string, number>();
  for (const a of owners.stdout.split(/\r?\n/).filter(Boolean)) counts.set(a, (counts.get(a) ?? 0) + 1);

  const lastBody = last && !last.uncommitted ? bodies.get(last.hash) : undefined;
  return {
    root,
    file,
    line: target.line,
    code: last?.code,
    last: last ? { ...last, body: explanation(lastBody?.body ?? ''), why: lastBody?.trailers.why ?? [] } : undefined,
    history,
    notes: notes.map(({ marker, line, text, status, why }) => ({ marker, line, text, status, why })),
    decisions,
    routes,
    owners: [...counts].sort((a, b) => b[1] - a[1]).map(([author, commits]) => ({ author, commits })),
  };
}
