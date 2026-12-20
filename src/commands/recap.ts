import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createContext, readJson, type PackageJson } from '../context.js';
import { run } from '../exec.js';
import { scanComments } from '../scan/comments.js';
import { parseDecision } from '../scan/decisions.js';
import { parseLog, type Commit } from '../scan/git.js';
import { compareVersions, minVersion } from '../semver.js';

export interface DepChange {
  name: string;
  from?: string;
  to?: string;
  major?: boolean;
}

export interface RecapResult {
  root: string;
  since: string;
  // where the date came from: the last recap here, the flag, or the default
  sinceFrom: 'last visit' | 'flag' | 'default';
  branch: string;
  commits: number;
  authors: { author: string; commits: number }[];
  deps: { added: DepChange[]; removed: DepChange[]; changed: DepChange[] };
  decisions: { title: string; commit: string; why?: string }[];
  rejected: { title: string; commit: string; why?: string }[];
  newNotes: { marker: string; file: string; text: string }[];
  todos: {
    expired: { file: string; line: number; text: string; why?: string }[];
    soon: { file: string; line: number; text: string; why?: string }[];
  };
  hot: { file: string; commits: number }[];
  branches: { name: string; date: string; subject: string }[];
  uncommitted: number;
  stashes: number;
}

const VISITS = join(homedir(), '.memory-project', 'visits.json');

function visits(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(VISITS, 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveVisit(root: string, when = new Date()) {
  const all = visits();
  all[resolve(root).toLowerCase()] = when.toISOString();
  mkdirSync(join(homedir(), '.memory-project'), { recursive: true });
  writeFileSync(VISITS, JSON.stringify(all, null, 2));
}

// "14d", "2w", "3m", "12h" or a date
export function parseSince(value: string, now = new Date()): Date | null {
  const m = /^(\d+)\s*([hdwm])$/i.exec(value.trim());
  if (m) {
    const n = Number(m[1]);
    const hours = { h: 1, d: 24, w: 24 * 7, m: 24 * 30 }[m[2].toLowerCase() as 'h' | 'd' | 'w' | 'm'];
    return new Date(now.getTime() - n * hours * 3600_000);
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const deps = (pkg: PackageJson | null) => ({ ...pkg?.devDependencies, ...pkg?.dependencies });

export function diffDeps(before: PackageJson | null, after: PackageJson | null): RecapResult['deps'] {
  const a = deps(before);
  const b = deps(after);
  const out: RecapResult['deps'] = { added: [], removed: [], changed: [] };
  for (const [name, to] of Object.entries(b)) {
    if (!(name in a)) out.added.push({ name, to });
    else if (a[name] !== to) {
      const x = minVersion(a[name]);
      const y = minVersion(to);
      const major = Boolean(x && y && Number(y.split('.')[0]) > Number(x.split('.')[0]));
      out.changed.push({ name, from: a[name], to, major: major && compareVersions(y!, x!) > 0 });
    }
  }
  for (const [name, from] of Object.entries(a)) if (!(name in b)) out.removed.push({ name, from });
  for (const list of Object.values(out)) list.sort((x, y) => x.name.localeCompare(y.name));
  return out;
}

const MARKER_LINE = /^\+.*?(?:\/\/|\/\*|\*|#)\s*(WHY|DECISION|HACK|FIXME|TODO)(?:\([^)]*\))?\s*:?\s*(.+)$/;

export async function recap(dir: string, opts: { since?: string; now?: Date } = {}): Promise<RecapResult> {
  const root = resolve(dir);
  const ctx = await createContext(root);
  if (!ctx.git) throw new Error(`${root} is not a git repository: recap reads the history`);
  const now = opts.now ?? new Date();
  const last = visits()[root.toLowerCase()];
  const flag = opts.since ? parseSince(opts.since, now) : null;
  if (opts.since && !flag) throw new Error(`can't read --since ${opts.since}: use 14d, 2w, 3m or a date`);
  const since = flag ?? (last ? new Date(last) : new Date(now.getTime() - 14 * 24 * 3600_000));
  const sinceFrom: RecapResult['sinceFrom'] = flag ? 'flag' : last ? 'last visit' : 'default';
  const git = (...args: string[]) => run('git', args, { cwd: root, timeout: 60_000 });
  const iso = since.toISOString();

  const prefix = (await git('rev-parse', '--show-prefix')).stdout.trim();
  const [log, branch, base, status, stash] = await Promise.all([
    git('log', `--since=${iso}`, '--no-merges', '--name-only', '--format=%x1e%H%x1f%an%x1f%aI%x1f%s%x1f%b%x1f', '--', '.'),
    git('rev-parse', '--abbrev-ref', 'HEAD'),
    git('rev-list', '-1', `--before=${iso}`, 'HEAD'),
    git('status', '--porcelain', '--', '.'),
    git('stash', 'list'),
  ]);
  const commits: Commit[] = parseLog(log.stdout);
  const baseHash = base.stdout.trim();

  const authors = new Map<string, number>();
  const hot = new Map<string, number>();
  for (const c of commits) {
    authors.set(c.author, (authors.get(c.author) ?? 0) + 1);
    for (const f of c.files) if (f.startsWith(prefix)) hot.set(f.slice(prefix.length), (hot.get(f.slice(prefix.length)) ?? 0) + 1);
  }

  // package.json then and now (the working copy: what you're about to run)
  let before: PackageJson | null = null;
  if (baseHash) {
    const r = await git('show', `${baseHash}:${prefix}package.json`);
    if (r.code === 0)
      try {
        before = JSON.parse(r.stdout) as PackageJson;
      } catch {}
  }
  const depsDiff = baseHash ? diffDeps(before, readJson<PackageJson>(join(root, 'package.json'))) : { added: [], removed: [], changed: [] };

  // comments people added since then, read from the diff instead of guessing from the tree
  const newNotes: RecapResult['newNotes'] = [];
  if (baseHash) {
    const d = await git('diff', '-U0', '--no-color', baseHash, '--', '.');
    let file = '';
    for (const line of d.stdout.split(/\r?\n/)) {
      if (line.startsWith('+++ '))
        file = line.replace(/^\+\+\+ (b\/)?/, '').replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`), '');
      const m = MARKER_LINE.exec(line);
      if (m && file && !file.endsWith('.md') && newNotes.length < 200)
        newNotes.push({ marker: m[1], file, text: m[2].replace(/\*\/\s*$/, '').trim() });
    }
  }

  const decisions: RecapResult['decisions'] = [];
  const rejected: RecapResult['rejected'] = [];
  for (const c of commits) {
    const why = c.trailers.why?.join('; ');
    for (const d of c.trailers.decision ?? []) decisions.push({ title: d, commit: c.hash.slice(0, 7), why });
    for (const d of c.trailers.rejected ?? []) rejected.push({ title: d, commit: c.hash.slice(0, 7), why });
    const reverted = /^Revert "(.+)"$/.exec(c.subject)?.[1];
    if (reverted)
      rejected.push({
        title: reverted,
        commit: c.hash.slice(0, 7),
        why: c.body.replace(/This reverts commit [0-9a-f]+\.?/i, '').trim() || undefined,
      });
    // a new decision record counts as a decision of that commit
    for (const f of c.files) {
      const local = f.slice(prefix.length);
      if (!/(^|\/)(decisions|adr)\/[^/]+\.md$/i.test(f) || !existsSync(join(root, local))) continue;
      const d = parseDecision(local, readFileSync(join(root, local), 'utf8'));
      decisions.push({
        title: d.number ? `${d.number} ${d.title}` : d.title,
        commit: c.hash.slice(0, 7),
        why: d.summary.split(/\r?\n/)[0] || undefined,
      });
    }
  }
  const uniq = <T extends { title: string }>(xs: T[]) => {
    const seen = new Set<string>();
    return xs.filter((x) => !seen.has(x.title) && seen.add(x.title));
  };

  const allNotes = scanComments(ctx).notes;
  // a marker in the diff counts only if it's a real comment now, not "// TODO" inside a string or a lesson
  const real = new Set(allNotes.map((n) => `${n.file}\0${n.text.slice(0, 40)}`));
  for (let i = newNotes.length - 1; i >= 0; i--) {
    const n = newNotes[i];
    if (
      /\.(m|c)?(j|t)sx?$/.test(n.file) &&
      ![...real].some((k) => k.startsWith(`${n.file}\0`) && k.slice(n.file.length + 1) === n.text.slice(0, 40))
    )
      newNotes.splice(i, 1);
  }
  const notes = allNotes.filter((n) => n.kind === 'todo');
  const pick = (n: (typeof notes)[number]) => ({ file: n.file, line: n.line, text: n.text, why: n.why });

  // branches with work that isn't in the current one, freshest first
  const unmerged = await git(
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname:short)%1f%(committerdate:iso-strict)%1f%(subject)',
    '--no-merged=HEAD',
    'refs/heads',
  );
  const branches = unmerged.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const [name, date, subject] = l.split('\x1f');
      return { name, date, subject };
    })
    .slice(0, 6);

  return {
    root,
    since: iso,
    sinceFrom,
    branch: branch.stdout.trim(),
    commits: commits.length,
    authors: [...authors].sort((a, b) => b[1] - a[1]).map(([author, n]) => ({ author, commits: n })),
    deps: depsDiff,
    decisions: uniq(decisions),
    rejected: uniq(rejected),
    newNotes,
    todos: { expired: notes.filter((n) => n.status === 'bad').map(pick), soon: notes.filter((n) => n.status === 'warn').map(pick) },
    hot: [...hot]
      .filter(([f]) => ctx.files.includes(f))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([file, n]) => ({ file, commits: n })),
    branches,
    uncommitted: status.stdout.split(/\r?\n/).filter(Boolean).length,
    stashes: stash.stdout.split(/\r?\n/).filter(Boolean).length,
  };
}
