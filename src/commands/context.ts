import { existsSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import picomatch from 'picomatch';
import type { GraphEdge, GraphNode } from '../model.js';
import { loadRules, sharedDir } from '../rules/store.js';
import { scan } from '../scan/index.js';
import { parseTarget, projectRoot, why } from './why.js';

// What an agent (or a new person) should know before touching the project or one file of it,
// as Markdown: short enough to paste into a prompt, built only from what's in the repo.
export async function context(target?: string, opts: { dir?: string; shared?: string } = {}): Promise<string> {
  const parsed = target ? parseTarget(target) : undefined;
  const abs = parsed ? resolve(opts.dir ?? '.', parsed.path) : undefined;
  const root = abs ? await projectRoot(abs) : resolve(opts.dir ?? '.');
  const rel = abs ? relative(root, abs).replace(/\\/g, '/') : '';
  const isDir = !!abs && existsSync(abs) && statSync(abs).isDirectory();
  const res = await scan([root]);
  const { nodes, edges } = res.graph;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  // labels are cut for the graph; the text is whole
  const full = (n: GraphNode) => {
    const marker = n.meta?.marker;
    if (!n.text || !marker) return n.label.split('\n')[0];
    return marker === '?' ? `? ${n.text}` : `${String(marker).toUpperCase()}: ${n.text}`;
  };
  const reason = (n: GraphNode) => (n.why ? `: ${n.why}` : '');
  const at = (n: GraphNode) => `${n.file ?? ''}${n.line && n.line > 1 ? `:${n.line}` : ''}`;

  const inTarget = (file?: string) => !!file && (!rel || file === rel || (isDir && file.startsWith(`${rel}/`)));
  const touches = (e: GraphEdge, id: string) => e.source === id || e.target === id;

  out.push(rel ? `# Context: ${rel}${parsed?.line ? `:${parsed.line}` : ''}` : `# Context: ${res.graph.name}`, '');
  if (!rel) {
    const r = res.repos[0];
    const parts = [
      `${r.sourceFiles} source files`,
      r.git ? `${r.commits} commits` : '',
      r.pages ? `${r.pages} pages` : '',
      r.endpoints ? `${r.endpoints} endpoints` : '',
      r.models ? `${r.models} tables` : '',
    ].filter(Boolean);
    out.push(parts.join(' · '), '');
  }

  // rules: all of them for the project, the ones that apply for a file
  const rules = loadRules(root, sharedDir(root, opts.shared)).filter(
    (r) => !rel || !r.applies || r.applies.some((g) => picomatch(g, { dot: true })(rel) || (isDir && picomatch(g)(`${rel}/x`))),
  );
  if (rules.length) {
    out.push('## Rules', '');
    for (const r of rules) out.push(`- ${r.applies ? `(${r.applies.join(', ')}) ` : ''}${r.text.replace(/\n/g, '\n  ')}`);
    out.push('');
  }

  // decisions: in force, and for a file the ones about it
  const fileIds = new Set(nodes.filter((n) => n.kind === 'file' && inTarget(n.file)).map((n) => n.id));
  const nearIds = new Set(nodes.filter((n) => n.layer === 'knowledge' && n.kind !== 'decision' && inTarget(n.file)).map((n) => n.id));
  const related = (n: GraphNode) =>
    !rel ||
    edges.some(
      (e) => touches(e, n.id) && (fileIds.has(e.source) || fileIds.has(e.target) || nearIds.has(e.source) || nearIds.has(e.target)),
    );
  const superseded = new Set(edges.filter((e) => e.kind === 'supersedes').map((e) => e.target));
  const decisions = nodes.filter((n) => n.kind === 'decision' && !superseded.has(n.id) && n.meta?.status !== 'superseded' && related(n));
  if (decisions.length) {
    out.push('## Decisions', '');
    for (const d of decisions) {
      out.push(`- **${d.label}** (${d.meta?.status ?? 'accepted'}, ${d.file})${d.text ? `: ${firstSentence(d.text)}` : ''}`);
      if (d.status === 'bad' && d.why) out.push(`  - ⚠ ${d.why}`);
    }
    out.push('');
  }
  const tried = nodes.filter((n) => n.kind === 'rejected' && related(n));
  if (tried.length) {
    out.push(
      '## Tried and rejected',
      '',
      ...tried.map((n) => `- ${n.label}${n.text ? `: ${firstSentence(n.text)}` : ''}${n.file ? ` (${at(n)})` : ''}`),
      '',
    );
  }

  // for one line: who changed it last and why
  if (parsed?.line && !isDir) {
    const w = await why(abs! + `:${parsed.line}`).catch(() => undefined);
    if (w?.last) {
      out.push('## This line', '');
      out.push(`- last changed ${w.last.date.slice(0, 10)} by ${w.last.author}: ${w.last.subject}`);
      for (const y of w.last.why) out.push(`  - why: ${y}`);
      if (w.history.length > 1) out.push(`- changed ${w.history.length} times`);
      out.push('');
    }
  }

  // notes written next to the code
  const notes = nodes
    .filter((n) => ['note', 'todo', 'question'].includes(n.kind) && inTarget(n.file))
    .sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0));
  const shownNotes = rel ? notes : notes.filter((n) => n.meta?.marker !== 'why' || n.status);
  if (shownNotes.length) {
    out.push(rel ? '## Notes in the code' : '## Notes worth knowing', '');
    for (const n of shownNotes.slice(0, rel ? 40 : 25))
      out.push(`- ${at(n)} ${full(n).replace(/\n/g, ' ')}${n.status === 'bad' && n.why ? ` (${n.why})` : ''}`);
    if (shownNotes.length > (rel ? 40 : 25)) out.push(`- … ${shownNotes.length - (rel ? 40 : 25)} more`);
    out.push('');
  }

  // what this code does for the product: routes defined here, what they read and write
  const routes = nodes.filter((n) => ['page', 'endpoint', 'action'].includes(n.kind) && n.file && inTarget(n.file));
  if (rel && routes.length) {
    out.push('## What it does', '');
    for (const r of routes) {
      // writes Order (name, phone) instead of one line per column
      const grouped = new Map<string, Set<string>>();
      for (const e of edges.filter(
        (e) => e.source === r.id && ['writes', 'reads', 'calls', 'uses', 'navigates', 'sets'].includes(e.kind),
      )) {
        const t = byId.get(e.target);
        const label = e.kind === 'sets' ? `${t?.label ?? e.target}${e.label ? ` = ${e.label}` : ''}` : (t?.label ?? e.target);
        const [model, col] = t?.kind === 'column' && e.kind !== 'sets' ? label.split('.') : [label, ''];
        const key = `${e.kind} ${model}`;
        if (!grouped.has(key)) grouped.set(key, new Set());
        if (col) grouped.get(key)!.add(col);
      }
      const outs = [...grouped].map(([k, cols]) => (cols.size ? `${k} (${[...cols].join(', ')})` : k));
      out.push(
        `- ${r.label}${r.meta?.reads ? ` (body: ${String(r.meta.reads).replace(/,/g, ', ')})` : ''}${outs.length ? `: ${[...new Set(outs)].join('; ')}` : ''}`,
      );
    }
    out.push('');
  }

  // sensitive data the target touches
  const sensitive = nodes.filter(
    (n) => n.sensitive && n.kind === 'column' && (!rel || edges.some((e) => touches(e, n.id) && routes.some((r) => touches(e, r.id)))),
  );
  if (sensitive.length) {
    out.push('## Personal data and secrets', '', `- ${sensitive.map((n) => `${n.label} (${n.sensitive})`).join(', ')}`, '');
  }

  // what's broken here
  const broken = nodes.filter((n) => n.status === 'bad' && n.kind !== 'decision' && (!rel || inTarget(n.file)));
  const warn = nodes.filter((n) => n.status === 'warn' && n.why && rel && inTarget(n.file));
  if (broken.length || warn.length) {
    out.push('## Needs attention', '');
    for (const n of broken.slice(0, 20)) out.push(`- ✗ ${full(n)} (${at(n)})${reason(n)}`);
    for (const n of warn.filter((n) => n.why).slice(0, 20)) out.push(`- ! ${full(n)} (${at(n)})${reason(n)}`);
    out.push('');
  }

  // who knows this code
  const meta = rel && !isDir ? byId.get(`file:${rel}`)?.meta : undefined;
  if (meta?.commits) out.push('## History', '', `- commits: ${meta.commits}, last ${meta.lastChange}, by ${meta.authors}`, '');

  if (out.length <= 4) out.push('Nothing recorded about this yet.', '');
  return out.join('\n');
}

function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = /^(.{20,240}?[.!?])(\s|$)/.exec(flat);
  return m ? m[1] : flat.slice(0, 240);
}
