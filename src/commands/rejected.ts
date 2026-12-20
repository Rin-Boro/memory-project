import { resolve } from 'node:path';
import { createContext } from '../context.js';
import { run } from '../exec.js';
import { scanDecisions } from '../scan/decisions.js';
import { scanGit } from '../scan/git.js';

export interface Tried {
  title: string;
  why?: string;
  date?: string;
  source: 'decision record' | 'commit trailer' | 'revert' | 'abandoned branch';
  // file, commit or branch to look at
  ref: string;
}

// a branch nobody merged and nobody touched for a month is an attempt someone walked away from
const STALE_DAYS = 30;

// "react query" finds "react-query", "React Query" and "@tanstack/react-query"
function matches(item: Tried, query: string | undefined): boolean {
  if (!query) return true;
  const hay = `${item.title} ${item.why ?? ''} ${item.ref}`.toLowerCase().replace(/[-_/@.]/g, ' ');
  return query
    .toLowerCase()
    .replace(/[-_/@.]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export async function rejected(dir: string, query?: string): Promise<Tried[]> {
  const root = resolve(dir);
  const ctx = await createContext(root);
  const out: Tried[] = [];
  for (const d of scanDecisions(ctx))
    if (d.status === 'rejected') out.push({ title: d.title, why: d.summary, date: d.date, source: 'decision record', ref: d.file });
  const git = await scanGit(ctx);
  for (const c of git?.commits ?? []) {
    const date = c.date.slice(0, 10);
    for (const r of c.trailers.rejected ?? [])
      out.push({ title: r, why: c.trailers.why?.join('; ') ?? c.subject, date, source: 'commit trailer', ref: c.hash.slice(0, 7) });
    const reverted = /^Revert "(.+)"$/.exec(c.subject)?.[1];
    if (reverted)
      out.push({
        title: reverted,
        why: c.body.replace(/This reverts commit [0-9a-f]+\.?/i, '').trim() || undefined,
        date,
        source: 'revert',
        ref: c.hash.slice(0, 7),
      });
  }
  if (ctx.git) {
    const r = await run(
      'git',
      [
        'for-each-ref',
        '--sort=-committerdate',
        '--format=%(refname:short)%1f%(committerdate:iso-strict)%1f%(subject)',
        '--no-merged=HEAD',
        'refs/heads',
      ],
      { cwd: root },
    );
    const cutoff = Date.now() - STALE_DAYS * 86400_000;
    for (const line of r.stdout.split(/\r?\n/).filter(Boolean)) {
      const [name, date, subject] = line.split('\x1f');
      if (new Date(date).getTime() < cutoff)
        out.push({ title: name, why: subject, date: date.slice(0, 10), source: 'abandoned branch', ref: name });
    }
  }
  return out.filter((x) => matches(x, query)).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}
