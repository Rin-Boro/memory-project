import { run } from '../exec.js';
import type { Context } from '../context.js';
import type { GraphBuilder } from '../model.js';
import { fileNode } from './imports.js';

export interface Commit {
  hash: string;
  author: string;
  date: string;
  subject: string;
  body: string;
  files: string[];
  trailers: Record<string, string[]>;
}

export interface FileHistory {
  commits: number;
  last: string;
  first: string;
  authors: Map<string, number>;
}

export interface GitScan {
  commits: Commit[];
  files: Map<string, FileHistory>;
  truncated: boolean;
}

const LIMIT = 3000;
// trailers we read; anything else (Signed-off-by, Co-authored-by) is not project memory
const TRAILERS = /^(Decision|Why|Rejected|Refs|Agent|Context)\s*:\s*(.+)$/i;

export function parseLog(out: string): Commit[] {
  const commits: Commit[] = [];
  for (const chunk of out.split('\x1e')) {
    if (!chunk.trim()) continue;
    const [hash, author, date, subject, body = '', rest = ''] = chunk.split('\x1f');
    const trailers: Record<string, string[]> = {};
    for (const line of body.split(/\r?\n/)) {
      const m = TRAILERS.exec(line.trim());
      if (m) (trailers[m[1].toLowerCase()] ??= []).push(m[2].trim());
    }
    commits.push({
      hash: hash.trim(),
      author,
      date,
      subject,
      body: body.trim(),
      files: rest
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
      trailers,
    });
  }
  return commits;
}

export async function scanGit(ctx: Context): Promise<GitScan | null> {
  if (!ctx.git) return null;
  const r = await run('git', ['log', `-n${LIMIT}`, '--no-merges', '--name-only', '--format=%x1e%H%x1f%an%x1f%aI%x1f%s%x1f%b%x1f'], {
    cwd: ctx.root,
    timeout: 60_000,
  });
  if (r.code !== 0) return null;
  const commits = parseLog(r.stdout);
  // git paths are from the repo top; when we scan a subfolder they need the prefix cut
  const prefix = (await run('git', ['rev-parse', '--show-prefix'], { cwd: ctx.root })).stdout.trim();
  const files = new Map<string, FileHistory>();
  for (const c of commits) {
    c.files = c.files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
    for (const f of c.files) {
      let h = files.get(f);
      if (!h) files.set(f, (h = { commits: 0, last: c.date, first: c.date, authors: new Map() }));
      h.commits++;
      h.first = c.date;
      h.authors.set(c.author, (h.authors.get(c.author) ?? 0) + 1);
    }
  }
  return { commits, files, truncated: commits.length >= LIMIT };
}

const short = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function addGit(g: GraphBuilder, ctx: Context, scan: GitScan) {
  const known = new Set(ctx.files);
  // cards show who knows a file and how old it is; this is the cheap half of blame
  for (const [file, h] of scan.files) {
    const node = g.get(`file:${file}`);
    if (!node) continue;
    const top = [...h.authors].sort((a, b) => b[1] - a[1]);
    node.meta = {
      ...node.meta,
      commits: h.commits,
      lastChange: h.last.slice(0, 10),
      created: h.first.slice(0, 10),
      authors: top.map(([a]) => a).join(', '),
    };
  }
  for (const c of scan.commits) {
    const touched = c.files.filter((f) => known.has(f)).slice(0, 25);
    const add = (id: string, kind: 'decision' | 'rejected', label: string, text: string) => {
      g.node({
        id,
        kind,
        layer: 'knowledge',
        label: short(label),
        text,
        status: kind === 'rejected' ? 'warn' : undefined,
        meta: { commit: c.hash.slice(0, 7), date: c.date.slice(0, 10), author: c.author, source: 'git' },
      });
      for (const f of touched) {
        fileNode(g, f);
        g.edge(id, `file:${f}`, 'affects');
      }
    };
    for (const d of c.trailers.decision ?? [])
      add(`decision:commit:${c.hash.slice(0, 7)}:${d}`, 'decision', d, [d, ...(c.trailers.why ?? [])].join('\n'));
    for (const d of c.trailers.rejected ?? []) add(`rejected:commit:${c.hash.slice(0, 7)}:${d}`, 'rejected', `rejected: ${d}`, d);
    // a revert is a decision someone made without writing it down: we tried X and took it back
    const reverted = /^Revert "(.+)"$/.exec(c.subject)?.[1];
    if (reverted) {
      const why = c.body.replace(/This reverts commit [0-9a-f]+\.?/i, '').trim();
      add(`rejected:commit:${c.hash.slice(0, 7)}`, 'rejected', `reverted: ${reverted}`, why || 'reverted without a reason in the message');
    }
  }
}

export interface LineChange {
  hash: string;
  author: string;
  date: string;
  subject: string;
}

export interface Blame extends LineChange {
  uncommitted: boolean;
  // the line as it is now
  code: string;
}

// who last touched one line, and what the line says
export async function blameLine(root: string, file: string, line: number): Promise<Blame | null> {
  const r = await run('git', ['blame', '-L', `${line},${line}`, '--porcelain', '--', file], { cwd: root, timeout: 30_000 });
  if (r.code !== 0) return null;
  const lines = r.stdout.split(/\r?\n/);
  const hash = lines[0]?.split(' ')[0] ?? '';
  const field = (name: string) => lines.find((l) => l.startsWith(`${name} `))?.slice(name.length + 1) ?? '';
  const time = Number(field('author-time'));
  return {
    hash,
    author: field('author'),
    date: time ? new Date(time * 1000).toISOString() : '',
    subject: field('summary'),
    uncommitted: /^0+$/.test(hash),
    code: (lines.find((l) => l.startsWith('\t')) ?? '').slice(1),
  };
}

// every commit that changed this line, newest first: the line's own story
export async function lineHistory(root: string, file: string, line: number, max = 8): Promise<LineChange[]> {
  const r = await run('git', ['log', `-L${line},${line}:${file}`, `-n${max}`, '-s', '--format=%x1e%H%x1f%an%x1f%aI%x1f%s'], {
    cwd: root,
    timeout: 30_000,
  });
  return r.code === 0 ? changes(r.stdout) : [];
}

export async function fileHistory(root: string, file: string, max = 8): Promise<LineChange[]> {
  const r = await run('git', ['log', '--follow', `-n${max}`, '--format=%x1e%H%x1f%an%x1f%aI%x1f%s', '--', file], {
    cwd: root,
    timeout: 30_000,
  });
  return r.code === 0 ? changes(r.stdout) : [];
}

function changes(out: string): LineChange[] {
  return out
    .split('\x1e')
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const [hash, author, date, subject] = c.split('\x1f');
      return { hash, author, date, subject };
    });
}

export async function commitBody(root: string, hash: string): Promise<{ body: string; trailers: Record<string, string[]> }> {
  const r = await run('git', ['show', '-s', '--format=%x1e%H%x1f%an%x1f%aI%x1f%s%x1f%b%x1f', hash], { cwd: root });
  const [c] = parseLog(r.stdout);
  return { body: c?.body ?? '', trailers: c?.trailers ?? {} };
}
