import { run } from '../exec.js';
import type { Context } from '../context.js';
import type { GraphBuilder, GraphNode } from '../model.js';
import type { GitScan } from './git.js';

// kinds whose line matters more than their file: a WHY added last week in a file from 2023 is from last week
const BY_LINE = new Set(['note', 'todo', 'question', 'decision', 'column', 'field', 'endpoint', 'action']);

// date of every line of a file, from one blame
export async function lineDates(root: string, file: string): Promise<Map<number, string>> {
  const r = await run('git', ['blame', '--line-porcelain', '--', file], { cwd: root, timeout: 60_000 });
  const out = new Map<number, string>();
  if (r.code !== 0) return out;
  let line = 0;
  let uncommitted = false;
  const today = new Date().toISOString().slice(0, 10);
  for (const l of r.stdout.split('\n')) {
    const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
    if (head) {
      line = Number(head[2]);
      uncommitted = /^0+$/.test(head[1]);
      if (uncommitted) out.set(line, today);
    } else if (!uncommitted && l.startsWith('author-time ')) out.set(line, new Date(Number(l.slice(12)) * 1000).toISOString().slice(0, 10));
  }
  return out;
}

async function inBatches<T>(items: T[], size: number, fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

// Every node gets the day it appeared, so the graph can be played back like the project grew.
export async function addBirthdays(g: GraphBuilder, ctx: Context, git: GitScan | null) {
  const { nodes, edges } = g.build();
  const today = new Date().toISOString().slice(0, 10);
  const fileBorn = (file: string) => (git?.files.get(file)?.first ?? '').slice(0, 10) || (git ? today : undefined);

  if (git) {
    const byFile = new Map<string, GraphNode[]>();
    for (const n of nodes) {
      if (!n.file || !n.line || !BY_LINE.has(n.kind)) continue;
      if (!byFile.has(n.file)) byFile.set(n.file, []);
      byFile.get(n.file)!.push(n);
    }
    await inBatches([...byFile], 8, async ([file, list]) => {
      const dates = await lineDates(ctx.root, file);
      for (const n of list) n.born = dates.get(n.line!);
    });
  }

  for (const n of nodes) {
    if (n.born) continue;
    if (typeof n.meta?.date === 'string') n.born = n.meta.date.slice(0, 10);
    else if (n.file && n.kind !== 'folder' && n.kind !== 'repo') n.born = fileBorn(n.file);
  }
  // a folder is as old as its oldest file
  const files = nodes.filter((n) => n.kind === 'file' && n.born);
  for (const n of nodes) {
    if (n.kind !== 'folder' || n.born) continue;
    const inside = files.filter((f) => f.file!.startsWith(`${n.file}/`)).map((f) => f.born!);
    if (inside.length) n.born = inside.sort()[0];
  }
  // tags, packages, services, states: the first time something linked to them appeared
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (let pass = 0; pass < 2; pass++) {
    for (const e of edges) {
      const [a, b] = [byId.get(e.source)!, byId.get(e.target)!];
      for (const [x, y] of [
        [a, b],
        [b, a],
      ]) {
        if (!x.born && y.born && x.kind !== 'repo') x.born = y.born;
        else if (x.born && y.born && !x.file && x.kind !== 'repo' && y.born < x.born) x.born = y.born;
      }
    }
  }
  const all = nodes.map((n) => n.born).filter((d): d is string => Boolean(d));
  const repo = nodes.find((n) => n.kind === 'repo');
  if (repo && all.length) repo.born = all.sort()[0];
}
