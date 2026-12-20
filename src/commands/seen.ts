import { resolve } from 'node:path';
import { createContext } from '../context.js';
import { run } from '../exec.js';
import { scanComments } from '../scan/comments.js';
import { scanGit } from '../scan/git.js';

export interface SeenHit {
  kind: 'commit' | 'note';
  ref: string;
  title: string;
  date?: string;
  author?: string;
  score: number;
  // what made it match, so a person can judge the guess
  because: string[];
  files?: string[];
}

export interface Signals {
  message: string;
  words: string[];
  // names in quotes or backticks: 'map', `userId`, the most telling part of an error
  quoted: string[];
  files: { path: string; line?: number }[];
  functions: string[];
}

const STOP = new Set(
  'the and for with from that this into have has was were are not but you your can cannot could would should error errors exception failed fail node internal modules module object function line file read reading undefined null true false expected received at of to in on is it be as by an or if no new code type uncaught unhandled promise rejection after before out left when then than there some all any'.split(
    ' ',
  ),
);
const FIX = /\b(fix(e[sd])?|bug|hotfix|crash|regression|broken|error|исправ\p{L}*|баг\p{L}*|пада\p{L}*|ошибк\p{L}*|чин\p{L}*)\b/iu;

export function signals(text: string): Signals {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const head =
    lines.find((l) => /(error|exception|failed|panic|cannot|не удалось|ошибка)/i.test(l) && !/^at\s/.test(l)) ?? lines.find(Boolean) ?? '';
  const message = head.replace(/^.*?\b(\w*(Error|Exception))\s*:\s*/, '$1: ').slice(0, 300);
  const quoted = [...head.matchAll(/['"`]([^'"`]{2,60})['"`]/g)].map((m) => m[1]);
  const words = [
    ...new Set(
      message
        .toLowerCase()
        .replace(/['"`]/g, ' ')
        .split(/[^\p{L}\d_$]+/u)
        .filter((w) => w.length >= 3 && !STOP.has(w) && !/\d/.test(w)),
    ),
  ];
  const files: Signals['files'] = [];
  for (const m of text.matchAll(/([\w@./\\-]+\.(?:m|c)?[jt]sx?)(?::(\d+))?/g)) {
    if (/node_modules|node:internal/.test(m[1])) continue;
    const path = m[1].replace(/[\\/]+/g, '/').replace(/^.*?(?=(src|app|lib|pages|components|server)\/)/, '');
    if (!files.some((f) => f.path === path)) files.push({ path, line: m[2] ? Number(m[2]) : undefined });
  }
  const functions = [
    ...new Set(
      [...text.matchAll(/\bat\s+(?:async\s+)?([A-Za-z_$][\w$.]*)\s+\(/g)]
        .map((m) => m[1].split('.').pop()!)
        .filter(
          (f) => f.length > 2 && !/^(Object|Module|process|new|anonymous|Array|Promise|runMicrotasks|processTicksAndRejections)$/.test(f),
        ),
    ),
  ].slice(0, 5);
  return { message, words, quoted, files, functions };
}

export async function seen(dir: string, text: string): Promise<{ signals: Signals; hits: SeenHit[] }> {
  const root = resolve(dir);
  const ctx = await createContext(root);
  const sig = signals(text);
  // a file from the stack, matched to a project file by its end: /home/ci/app/src/a.ts → src/a.ts
  const projectFiles = sig.files.map((f) => ctx.files.find((p) => p === f.path || p.endsWith(`/${f.path}`) || f.path.endsWith(`/${p}`)));
  const stackFiles = projectFiles.filter((f): f is string => Boolean(f));

  const hits: SeenHit[] = [];
  const git = await scanGit(ctx);
  // commits whose code added or removed a function from the stack
  const touched = new Map<string, string[]>();
  for (const fn of sig.functions.slice(0, 3)) {
    const r = await run('git', ['log', `-S${fn}`, '--format=%H', '-n', '30'], { cwd: root, timeout: 30_000 });
    for (const h of r.stdout.split(/\r?\n/).filter(Boolean)) touched.set(h, [...(touched.get(h) ?? []), fn]);
  }
  const phrase = sig.message.toLowerCase().replace(/^\w*(error|exception):\s*/, '');
  for (const c of git?.commits ?? []) {
    const msg = `${c.subject}\n${c.body}`.toLowerCase();
    const because: string[] = [];
    let score = 0;
    if (phrase.length > 12 && msg.includes(phrase.slice(0, 60))) {
      score += 10;
      because.push('the error message is in the commit');
    }
    const words = sig.words.filter((w) => msg.includes(w));
    const quoted = sig.quoted.filter((q) => msg.includes(q.toLowerCase()));
    score += words.length * 1.5 + quoted.length * 3;
    if (words.length) because.push(`words: ${words.slice(0, 6).join(', ')}`);
    if (quoted.length) because.push(`names: ${quoted.join(', ')}`);
    const files = c.files.filter((f) => stackFiles.includes(f));
    if (files.length) {
      score += files.length * 3;
      because.push(`same files as the stack: ${files.join(', ')}`);
    }
    const fns = touched.get(c.hash) ?? [];
    if (fns.length) {
      score += fns.length * 3;
      because.push(`changed ${fns.join(', ')}`);
    }
    if (score > 0 && FIX.test(c.subject)) score *= 1.5;
    if (score >= 4.5)
      hits.push({
        kind: 'commit',
        ref: c.hash.slice(0, 7),
        title: c.subject,
        date: c.date.slice(0, 10),
        author: c.author,
        score: Math.round(score * 10) / 10,
        because,
        files: c.files.slice(0, 6),
      });
  }
  // a WHY or HACK that already talks about it
  const notes = scanComments(ctx, stackFiles.length ? stackFiles : undefined).notes;
  for (const n of notes) {
    const t = n.text.toLowerCase();
    const words = sig.words.filter((w) => t.includes(w));
    const quoted = sig.quoted.filter((q) => t.includes(q.toLowerCase()));
    // the comment just above the line the stack points at explains that very code
    const frame = sig.files.find(
      (f) => f.line && n.file === projectFiles[sig.files.indexOf(f)] && n.line <= f.line && f.line - n.line <= 15,
    );
    const because: string[] = [];
    if (frame) because.push(`right above line ${frame.line} from the stack`);
    if (words.length || quoted.length) because.push(`words: ${[...quoted, ...words].slice(0, 6).join(', ')}`);
    const score = words.length * 1.5 + quoted.length * 3 + (frame ? 5 : stackFiles.includes(n.file) ? 2 : 0);
    if (score >= 4.5 && because.length)
      hits.push({ kind: 'note', ref: `${n.file}:${n.line}`, title: `${n.marker === 'why' ? 'WHY' : n.marker}: ${n.text}`, score, because });
  }
  hits.sort((a, b) => b.score - a.score);
  return { signals: sig, hits: hits.slice(0, 8) };
}
