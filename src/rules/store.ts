import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createContext, readJson } from '../context.js';
import { scanDecisions } from '../scan/decisions.js';
import { negated, parseRules, similarity, type Rule } from './parse.js';

export type Level = 'org' | 'repo';

// the key for rules that come from no single repo (the folder above them)
export const ALL = '*';

export interface MergedRule {
  text: string;
  topic: string;
  level: Level;
  applies?: string[];
  // every place it was written, "repo:file:line"
  sources: string[];
  repos: string[];
}

export interface Conflict {
  a: { text: string; source: string };
  b: { text: string; source: string };
}

export const BEGIN = '<!-- memory-project:begin -->';
export const END = '<!-- memory-project:end -->';
const BLOCK = new RegExp(`${BEGIN}[\\s\\S]*?${END}`);

// files AI tools read, and where they apply
const SOURCES: [RegExp, (file: string) => string[] | undefined][] = [
  [/(^|\/)(CLAUDE|AGENTS|GEMINI)\.md$/, (f) => (f.includes('/') ? [`${dirname(f)}/**`] : undefined)],
  [/^\.cursorrules$|^\.windsurfrules$/, () => undefined],
  [/^\.cursor\/rules\/.+\.mdc?$/, () => undefined],
  [/^\.github\/copilot-instructions\.md$/, () => undefined],
  [/^\.github\/instructions\/.+\.instructions\.md$/, () => undefined],
];

// Claude Code keeps per-project memory in ~/.claude/projects/<the path with separators as dashes>/memory
export function claudeMemoryDir(root: string): string | undefined {
  const base = join(homedir(), '.claude', 'projects');
  if (!existsSync(base)) return undefined;
  const want = resolve(root)
    .replace(/[:\\/]/g, '-')
    .toLowerCase();
  const hit = readdirSync(base).find((d) => d.toLowerCase() === want);
  return hit && existsSync(join(base, hit, 'memory')) ? join(base, hit, 'memory') : undefined;
}

const MEMORY_TOPICS: Record<string, string> = {
  feedback: 'How to work here',
  project: 'Project context',
  reference: 'References',
};

// Claude Code's memory for a folder: one fact per file; memories about the person stay out of the repo
export function memoryRules(root: string): Rule[] {
  const rules: Rule[] = [];
  const dir = claudeMemoryDir(root);
  for (const f of dir ? readdirSync(dir).filter((x) => x.endsWith('.md') && x !== 'MEMORY.md') : []) {
    // one memory is one fact; memories about the person themselves stay out of the repo
    const text = readFileSync(join(dir!, f), 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
    const type = /^\s*type:\s*(\w+)/m.exec(front)?.[1] ?? 'project';
    if (type === 'user') continue;
    const name = MEMORY_TOPICS[type] ?? 'Project context';
    const body = text.replace(/^---[\s\S]*?---\r?\n/, '').trim();
    const first = body
      .split(/\r?\n\s*\r?\n/)[0]
      .replace(/\s+/g, ' ')
      .trim();
    if (first) rules.push({ text: first, topic: name, source: `claude-memory/${f}`, line: 1 });
  }
  return rules;
}

export async function collectRules(root: string, opts: { claudeMemory?: boolean } = {}): Promise<Rule[]> {
  const ctx = await createContext(root);
  const rules: Rule[] = [];
  for (const file of ctx.files) {
    const kind = SOURCES.find(([re]) => re.test(file));
    if (!kind || file.startsWith('docs/rules/')) continue;
    // our own block is output, reading it back would loop
    const text = readFileSync(join(root, file), 'utf8').replace(BLOCK, '');
    // a rules file without headings is about what its name says: .cursor/rules/api.mdc
    const named = /^\.(?:cursor\/rules|github\/instructions)\/(.+?)(?:\.instructions)?\.mdc?$/.exec(file)?.[1];
    for (const r of parseRules(text, file, kind[1](file))) rules.push(named && !r.topic ? { ...r, topic: named } : r);
  }
  if (opts.claudeMemory) rules.push(...memoryRules(root));
  return rules;
}

// One list out of many files and repos: the same rule written twice becomes one rule with two
// sources; a rule every repo has is a rule of the whole organisation.
export function mergeRules(byRepo: Map<string, Rule[]>, workspace: boolean): { rules: MergedRule[]; conflicts: Conflict[] } {
  const merged: MergedRule[] = [];
  const conflicts: Conflict[] = [];
  for (const [repo, rules] of byRepo) {
    for (const r of rules) {
      const where = `${workspace ? `${repo}:` : ''}${r.source}:${r.line}`;
      const same = merged.find(
        (m) => similarity(m.text, r.text) >= 0.75 && negated(m.text) === negated(r.text) && String(m.applies) === String(r.applies),
      );
      if (same) {
        same.sources.push(where);
        if (!same.repos.includes(repo)) same.repos.push(repo);
        // keep the fuller wording
        if (r.text.length > same.text.length) same.text = r.text;
        continue;
      }
      const opposite = merged.find((m) => similarity(m.text, r.text) >= 0.6 && negated(m.text) !== negated(r.text));
      if (opposite) conflicts.push({ a: { text: opposite.text, source: opposite.sources[0] }, b: { text: r.text, source: where } });
      merged.push({ text: r.text, topic: r.topic || 'General', level: 'repo', applies: r.applies, sources: [where], repos: [repo] });
    }
  }
  if (workspace && byRepo.size > 1) for (const m of merged) if (m.repos.length > 1) m.level = 'org';
  return { rules: merged, conflicts };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\d]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50) || 'general';

export function renderRuleFile(topic: string, level: Level, rules: MergedRule[]): string {
  const applies = rules[0]?.applies;
  const sources = [...new Set(rules.flatMap((r) => r.sources.map((s) => s.replace(/:\d+$/, ''))))];
  return [
    '---',
    `level: ${level}`,
    ...(applies ? [`applies: [${applies.map((a) => `"${a}"`).join(', ')}]`] : []),
    `imported-from: [${sources.map((s) => `"${s}"`).join(', ')}]`,
    '---',
    `# ${topic}`,
    '',
    ...rules.map((r) => `- ${r.text.replace(/\n/g, '\n  ')}`),
    '',
  ].join('\n');
}

export interface WritePlan {
  file: string;
  content: string;
}

// rules files per repo (and org rules in the shared repo when there is one)
export function planImport(rules: MergedRule[], roots: Map<string, string>, shared?: string): WritePlan[] {
  const out = new Map<string, MergedRule[]>();
  const put = (dir: string, r: MergedRule) => {
    const key = join(dir, 'docs', 'rules', `${slug(r.topic)}${r.applies ? `-${slug(r.applies[0].replace(/\/\*\*$/, ''))}` : ''}.md`);
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push(r);
  };
  for (const r of rules) {
    if (r.level === 'org' && shared) put(shared, r);
    // an org rule with no shared repo goes to every repo; a repo we don't have a folder for is skipped
    else for (const repo of r.level === 'org' ? [...roots.keys()] : r.repos) if (roots.has(repo)) put(roots.get(repo)!, r);
  }
  return [...out].map(([file, list]) => ({ file, content: renderRuleFile(list[0].topic, list[0].level, list) }));
}

export function writePlan(plan: WritePlan[]) {
  for (const p of plan) {
    mkdirSync(dirname(p.file), { recursive: true });
    if (existsSync(p.file)) {
      // add what's new to a file that's already there instead of overwriting someone's edits
      const old = readFileSync(p.file, 'utf8');
      const fresh = p.content
        .split('\n')
        .filter((l) => l.startsWith('- ') && !old.includes(l))
        .join('\n');
      if (fresh) writeFileSync(p.file, `${old.replace(/\n*$/, '\n')}${fresh}\n`);
    } else writeFileSync(p.file, p.content);
  }
}

export interface StoredRule {
  text: string;
  topic: string;
  level: Level;
  applies?: string[];
  file: string;
}

function readRuleDir(dir: string): StoredRule[] {
  const folder = join(dir, 'docs', 'rules');
  if (!existsSync(folder)) return [];
  const out: StoredRule[] = [];
  for (const f of readdirSync(folder).filter((x) => x.endsWith('.md'))) {
    const text = readFileSync(join(folder, f), 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
    const level = (/^level:\s*(\w+)/m.exec(front)?.[1] === 'org' ? 'org' : 'repo') as Level;
    const applies = /^applies:\s*\[(.+)\]/m
      .exec(front)?.[1]
      ?.split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''));
    for (const r of parseRules(text, `docs/rules/${f}`))
      out.push({ text: r.text, topic: r.topic || basename(f, '.md'), level, applies, file: join(folder, f) });
  }
  return out;
}

// the shared repo comes from --shared or from memory-project.json { "shared": "../platform" }
export function sharedDir(root: string, flag?: string): string | undefined {
  if (flag) return resolve(flag);
  const cfg = readJson<{ shared?: string }>(join(root, 'memory-project.json'));
  return cfg?.shared ? resolve(root, cfg.shared) : undefined;
}

export function loadRules(root: string, shared?: string): StoredRule[] {
  const org = shared && resolve(shared) !== resolve(root) ? readRuleDir(shared).filter((r) => r.level === 'org') : [];
  return [...org, ...readRuleDir(root)];
}

export const TARGETS = {
  claude: 'CLAUDE.md',
  agents: 'AGENTS.md',
  cursor: '.cursor/rules/memory-project.mdc',
  copilot: '.github/copilot-instructions.md',
} as const;
export type Target = keyof typeof TARGETS;

export function renderBlock(rules: StoredRule[], decisions: { title: string; summary: string; file: string }[], skip: string): string {
  const lines = [BEGIN, '<!-- generated by memory-project rules sync: edit docs/rules and docs/decisions, then sync again -->', ''];
  // a rule already written by hand in this file stays where it is, once
  const keep = rules.filter(
    (r) => !skip || !skip.split(/\r?\n/).some((l) => l.trim().length > 8 && similarity(l, r.text.split('\n')[0]) >= 0.85),
  );
  if (keep.length) {
    lines.push('## Project rules', '');
    const topics = new Map<string, StoredRule[]>();
    for (const r of keep) {
      const key = `${r.level === 'org' ? '0' : '1'}${r.topic}`;
      if (!topics.has(key)) topics.set(key, []);
      topics.get(key)!.push(r);
    }
    for (const [key, list] of [...topics].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`### ${key.slice(1)}${list[0].level === 'org' ? ' (all projects)' : ''}`, '');
      for (const r of list) lines.push(`- ${r.applies ? `In \`${r.applies.join('`, `')}\`: ` : ''}${r.text.replace(/\n/g, '\n  ')}`);
      lines.push('');
    }
  }
  if (decisions.length) {
    lines.push('## Decisions in force', '');
    for (const d of decisions) lines.push(`- ${d.title}${d.summary ? `: ${d.summary.split(/(?<=\.)\s/)[0]}` : ''} (\`${d.file}\`)`);
    lines.push('');
  }
  lines.push(END);
  return lines.join('\n');
}

export interface SyncResult {
  file: string;
  changed: boolean;
}

export async function sync(root: string, opts: { shared?: string; targets?: Target[]; check?: boolean } = {}): Promise<SyncResult[]> {
  const rules = loadRules(root, sharedDir(root, opts.shared));
  const ctx = await createContext(root);
  const decisions = scanDecisions(ctx)
    .filter((d) => ['accepted', 'proposed'].includes(d.status))
    .map((d) => ({ title: d.number ? `${d.number} ${d.title}` : d.title, summary: d.summary.replace(/\s+/g, ' '), file: d.file }));
  // write where the team already has instruction files; AGENTS.md when there are none
  let targets = opts.targets ?? (Object.keys(TARGETS) as Target[]).filter((t) => existsSync(join(root, TARGETS[t])));
  if (!targets.length) targets = ['agents'];
  const out: SyncResult[] = [];
  for (const t of targets) {
    const file = join(root, TARGETS[t]);
    const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const outside = old.replace(BLOCK, '');
    const block = renderBlock(rules, decisions, t === 'cursor' ? '' : outside);
    const empty = !block.includes('\n## ');
    let next: string;
    // nothing to add: leave the file alone, or take our old block out of it
    if (empty) next = BLOCK.test(old) ? old.replace(new RegExp(`\\n*${BLOCK.source}\\n?`), '\n') : old;
    else if (t === 'cursor') next = `---\ndescription: Project rules and decisions from docs/rules\nalwaysApply: true\n---\n${block}\n`;
    else next = BLOCK.test(old) ? old.replace(BLOCK, block) : `${old ? `${old.replace(/\n*$/, '\n')}\n` : ''}${block}\n`;
    const changed = next !== old;
    if (changed && !opts.check) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, next);
    }
    out.push({ file, changed });
  }
  return out;
}
