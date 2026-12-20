import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { run } from '../exec.js';

// Chesterton's fence: before you remove a fence, find out why it was put up.
// A deleted WHY, HACK or @decision usually means the reason went away, or nobody read it.

export interface Fence {
  file: string;
  // line in the old version of the file
  line: number;
  marker: string;
  text: string;
  author?: string;
  date?: string;
  // the whole file is being deleted
  fileDeleted: boolean;
}

const MARK = /(?:\/\/|\/\*|^\s*\*|#)\s*(WHY|HACK|DECISION|FIXME|@decision)\b(?:\([^)]*\))?\s*:?\s*(.*)$/;

export function parseRemoved(diff: string): Omit<Fence, 'author' | 'date'>[] {
  const out: Omit<Fence, 'author' | 'date'>[] = [];
  const added = new Set<string>();
  let file = '';
  let old = 0;
  let deleted = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('diff --git')) deleted = false;
    else if (line.startsWith('deleted file mode')) deleted = true;
    else if (line.startsWith('--- ')) file = line.replace(/^--- (a\/)?/, '');
    else if (line.startsWith('+++ ')) continue;
    else if (line.startsWith('@@')) old = Number(/^@@ -(\d+)/.exec(line)?.[1] ?? 0);
    else if (line.startsWith('-')) {
      const m = MARK.exec(line.slice(1));
      if (m && file !== '/dev/null')
        out.push({ file, line: old, marker: m[1], text: m[2].replace(/\*\/\s*$/, '').trim(), fileDeleted: deleted });
      old++;
    } else if (line.startsWith('+')) {
      const m = MARK.exec(line.slice(1));
      if (m) added.add(m[2].replace(/\*\/\s*$/, '').trim());
    } else if (line.startsWith(' ')) old++;
  }
  // a comment that moved, or was only re-indented, is still there
  return out.filter((f) => !added.has(f.text));
}

export async function fences(dir: string, opts: { staged?: boolean; base?: string } = {}): Promise<Fence[]> {
  const root = resolve(dir);
  const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd: root });
  if (top.code !== 0) throw new Error(`${root} is not a git repository`);
  const gitRoot = top.stdout.trim();
  const args = opts.staged
    ? ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff']
    : ['diff', opts.base ?? 'HEAD', '-U0', '--no-color', '--no-ext-diff'];
  const diff = await run('git', args, { cwd: gitRoot, timeout: 60_000 });
  const found = parseRemoved(diff.stdout);
  // who put the fence up: blame the old line in the last commit
  await Promise.all(
    found.map(async (f) => {
      const r = await run('git', ['blame', '-L', `${f.line},${f.line}`, '--porcelain', opts.base ?? 'HEAD', '--', f.file], {
        cwd: gitRoot,
      });
      if (r.code !== 0) return;
      const author = /^author (.+)$/m.exec(r.stdout)?.[1];
      const time = Number(/^author-time (\d+)$/m.exec(r.stdout)?.[1]);
      Object.assign(f, { author, date: time ? new Date(time * 1000).toISOString().slice(0, 10) : undefined });
    }),
  );
  return found;
}

const BEGIN = '# >>> memory-project';
const END = '# <<< memory-project';

async function hooksDir(root: string): Promise<string> {
  const r = await run('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root });
  if (r.code !== 0) throw new Error(`${root} is not a git repository`);
  const p = r.stdout.trim();
  return isAbsolute(p) ? p : join(root, p);
}

// husky keeps its hooks in .husky; everyone else has .git/hooks (or core.hooksPath)
export async function installHook(dir: string, opts: { strict?: boolean } = {}): Promise<string> {
  const root = resolve(dir);
  const husky = join(root, '.husky');
  const file = existsSync(husky) ? join(husky, 'pre-commit') : join(await hooksDir(root), 'pre-commit');
  const block = [
    BEGIN,
    opts.strict
      ? 'npx --no-install memory-project fence --staged --strict || exit 1'
      : '# warns about deleted WHY/HACK/@decision comments, never blocks the commit',
    opts.strict ? '' : 'npx --no-install memory-project fence --staged || true',
    END,
  ]
    .filter(Boolean)
    .join('\n');
  let text = existsSync(file) ? readFileSync(file, 'utf8') : '#!/bin/sh\n';
  text = text.includes(BEGIN) ? text.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}`), block) : `${text.replace(/\n*$/, '\n')}\n${block}\n`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  try {
    chmodSync(file, 0o755);
  } catch {}
  return file;
}

export async function uninstallHook(dir: string): Promise<string | null> {
  const root = resolve(dir);
  for (const file of [join(root, '.husky', 'pre-commit'), join(await hooksDir(root), 'pre-commit')]) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (!text.includes(BEGIN)) continue;
    writeFileSync(file, text.replace(new RegExp(`\\n?${BEGIN}[\\s\\S]*?${END}\\n?`), '\n'));
    return file;
  }
  return null;
}
