import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { run } from '../exec.js';
import type { GraphNode, MemoryGraph } from '../model.js';
import { scan } from '../scan/index.js';
import { fences, type Fence } from './fence.js';

// What a branch changes in the project's memory, for a pull request: decisions, broken things,
// product surface, personal data, deleted reasons. Compared against the merge base, so commits that
// landed on main meanwhile don't show up as this branch's work.
export interface GraphDiff {
  base: string;
  decisions: { added: GraphNode[]; removed: GraphNode[]; changed: { node: GraphNode; from: string }[] };
  rejected: GraphNode[];
  broken: GraphNode[];
  fixed: GraphNode[];
  endpoints: { added: GraphNode[]; removed: GraphNode[] };
  pages: { added: GraphNode[]; removed: GraphNode[] };
  personal: GraphNode[];
  todos: GraphNode[];
  contracts: GraphNode[];
  fences: Fence[];
  rules: string[];
}

// line numbers move with every edit: a note is the same note while its file and words stay
const key = (n: GraphNode): string =>
  ['note', 'todo', 'question'].includes(n.kind) ? `${n.kind}|${n.repo ?? ''}|${n.file}|${n.text ?? n.label}` : n.id;

export async function defaultBase(root: string): Promise<string> {
  for (const ref of ['origin/main', 'origin/master', 'main', 'master']) {
    const r = await run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: root });
    if (r.code === 0) return ref;
  }
  throw new Error('no main or master branch to compare with: pass --base');
}

export async function graphDiff(dir: string, opts: { base?: string } = {}): Promise<GraphDiff> {
  const root = resolve(dir);
  const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd: root });
  if (top.code !== 0) throw new Error(`${root} is not a git repository`);
  const gitRoot = resolve(top.stdout.trim());
  const base = opts.base ?? (await defaultBase(root));
  const mb = await run('git', ['merge-base', 'HEAD', base], { cwd: root });
  const sha = mb.code === 0 ? mb.stdout.trim() : base;

  // the base checked out next to us, scanned the same way
  const tmp = mkdtempSync(join(tmpdir(), 'memory-project-base-'));
  const wt = join(tmp, 'base');
  const add = await run('git', ['worktree', 'add', '--detach', wt, sha], { cwd: gitRoot, timeout: 120_000 });
  if (add.code !== 0) throw new Error(`could not check out ${base}: ${add.stderr.trim()}`);
  let before: MemoryGraph;
  let after: MemoryGraph;
  try {
    const sub = relative(gitRoot, root);
    [before, after] = await Promise.all([scan([join(wt, sub)]).then((r) => r.graph), scan([root]).then((r) => r.graph)]);
  } finally {
    await run('git', ['worktree', 'remove', '--force', wt], { cwd: gitRoot });
    rmSync(tmp, { recursive: true, force: true });
  }

  const old = new Map(before.nodes.map((n) => [key(n), n]));
  const now = new Map(after.nodes.map((n) => [key(n), n]));
  const added = (pred: (n: GraphNode) => boolean) => after.nodes.filter((n) => pred(n) && !old.has(key(n)));
  const removed = (pred: (n: GraphNode) => boolean) => before.nodes.filter((n) => pred(n) && !now.has(key(n)));
  const isDecision = (n: GraphNode) => n.kind === 'decision';

  const changed = after.nodes
    .filter((n) => isDecision(n) && old.has(key(n)) && old.get(key(n))!.meta?.status !== n.meta?.status)
    .map((n) => ({ node: n, from: String(old.get(key(n))!.meta?.status ?? '') }));
  const contract = (n: GraphNode) => /doesn't read it|doesn't send/.test(n.why ?? '');

  const rulesDiff = await run(
    'git',
    ['diff', '--name-only', sha, '--', 'docs/rules', 'CLAUDE.md', 'AGENTS.md', '.cursor/rules', '.github/copilot-instructions.md'],
    {
      cwd: root,
    },
  );

  return {
    base,
    decisions: { added: added(isDecision), removed: removed(isDecision), changed },
    rejected: added((n) => n.kind === 'rejected'),
    broken: after.nodes.filter((n) => n.status === 'bad' && old.get(key(n))?.status !== 'bad' && !contract(n)),
    fixed: before.nodes.filter((n) => n.status === 'bad' && now.has(key(n)) && now.get(key(n))!.status !== 'bad'),
    endpoints: {
      added: added((n) => n.kind === 'endpoint' || n.kind === 'action'),
      removed: removed((n) => n.kind === 'endpoint' || n.kind === 'action'),
    },
    pages: { added: added((n) => n.kind === 'page'), removed: removed((n) => n.kind === 'page') },
    personal: added((n) => n.kind === 'column' && !!n.sensitive),
    todos: added((n) => n.kind === 'todo'),
    contracts: after.nodes.filter((n) => contract(n) && !(old.get(key(n)) && contract(old.get(key(n))!))),
    fences: await fences(root, { base: sha }).catch(() => []),
    rules: rulesDiff.stdout.split(/\r?\n/).filter(Boolean),
  };
}

export const MARKER = '<!-- memory-project:diff -->';

export function isEmpty(d: GraphDiff): boolean {
  return (
    !d.decisions.added.length &&
    !d.decisions.removed.length &&
    !d.decisions.changed.length &&
    !d.rejected.length &&
    !d.broken.length &&
    !d.fixed.length &&
    !d.endpoints.added.length &&
    !d.endpoints.removed.length &&
    !d.pages.added.length &&
    !d.pages.removed.length &&
    !d.personal.length &&
    !d.todos.length &&
    !d.contracts.length &&
    !d.fences.length &&
    !d.rules.length
  );
}

const where = (n: GraphNode) => (n.file ? ` \`${n.repo ? `${n.repo}/` : ''}${n.file}${n.line && n.line > 1 ? `:${n.line}` : ''}\`` : '');

export function diffMarkdown(d: GraphDiff): string {
  const out = [MARKER, '### Project memory', ''];
  if (isEmpty(d))
    return [...out, `Nothing changed in decisions, rules, product surface or notes compared with \`${d.base}\`.`, ''].join('\n');
  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push(`**${title}**`, '', ...lines, '');
  };
  section('Breaks', [
    ...d.broken.map((n) => `- ❌ ${n.label}${where(n)}: ${n.why}`),
    ...d.contracts.map((n) => `- ⚠️ ${n.label}${where(n)}: ${n.why}`),
  ]);
  section(
    'Removes the reasoning behind code',
    d.fences.map(
      (f) =>
        `- \`${f.file}:${f.line}\` ${f.marker.toUpperCase()}: ${f.text}${f.author ? ` (${f.author}${f.date ? `, ${f.date}` : ''})` : ''}`,
    ),
  );
  section(
    'Starts storing personal data or secrets',
    d.personal.map((n) => `- ${n.label} (${n.sensitive})${where(n)}`),
  );
  section('Decisions', [
    ...d.decisions.added.map((n) => `- ➕ ${n.label}${where(n)}${n.text ? `: ${n.text.split(/(?<=\.)\s/)[0]}` : ''}`),
    ...d.decisions.changed.map(({ node, from }) => `- ${node.label}: ${from} → ${node.meta?.status}`),
    ...d.decisions.removed.map((n) => `- ➖ ${n.label}`),
    ...d.rejected.map((n) => `- 🚫 tried and rejected: ${n.label}`),
  ]);
  section(
    'Rules for people and agents changed',
    d.rules.map((f) => `- \`${f}\``),
  );
  section('Product surface', [
    ...d.pages.added.map((n) => `- ➕ page ${n.label}`),
    ...d.endpoints.added.map((n) => `- ➕ ${n.label}${n.meta?.reads ? ` (body: ${String(n.meta.reads).replace(/,/g, ', ')})` : ''}`),
    ...d.pages.removed.map((n) => `- ➖ page ${n.label}`),
    ...d.endpoints.removed.map((n) => `- ➖ ${n.label}`),
  ]);
  section(
    'New TODOs',
    d.todos.map((n) => `- ${n.text ?? n.label}${where(n)}${n.why ? ` (${n.why})` : ''}`),
  );
  section(
    'Fixed',
    d.fixed.map((n) => `- ✅ ${n.label}`),
  );
  out.push(`<sub>compared with \`${d.base}\` by memory-project</sub>`, '');
  return out.join('\n');
}
