import { join } from 'node:path';
import ts from 'typescript';
import { lineOf, parse, readJson, sourceFiles, TEST_RE, type Context } from '../context.js';
import type { GraphBuilder, NodeKind, Status } from '../model.js';
import { compareVersions, minVersion } from '../semver.js';
import { fileNode } from './imports.js';

export interface Note {
  marker: string;
  kind: NodeKind;
  file: string;
  line: number;
  text: string;
  // what's inside TODO(...)
  args?: string;
  status?: Status;
  why?: string;
}

export interface CommentScan {
  notes: Note[];
  // [[ref]] and @decision ref, resolved once decisions are known
  links: { from: string; ref: string }[];
  // @decision anchors: file → refs
  anchors: { file: string; line: number; ref: string }[];
  flows: { file: string; line: number; flow: string; step: string; next?: string }[];
}

const MARKER = /^(WHY|DECISION|HACK|FIXME|XXX|TODO|\?)(?:\(([^)]*)\))?\s*:?\s*(.*)$/;
// A plain comment that gives a reason is a WHY nobody tagged. Most real explanations look like this.
const REASON =
  /(?<!\p{L})(because|so that|so the|otherwise|to avoid|instead of|workaround|in order to|or else|else|needs?|can't|cannot|won't|doesn't|don't|isn't|wouldn't|would|never|must|breaks?|fails?|leaves|keeps|потому что|потому|чтобы|иначе|вместо|так как|т\.\s?к\.|из-за|без этого|не должн|нельзя|важно|обход|нужн\p{L}*|надо|никогда|должн\p{L}*|ломает|падает)(?!\p{L})/iu;
// commented-out code and tool directives are not explanations
const NOT_PROSE =
  /^(eslint|prettier|@ts-|istanbul|c8|biome|tslint|#region|#endregion)|[;{}]\s*$|^\s*(const|let|var|import|export|return|if|for|await)\b/;
const KIND: Record<string, NodeKind> = {
  WHY: 'note',
  DECISION: 'decision',
  HACK: 'note',
  FIXME: 'note',
  XXX: 'note',
  TODO: 'todo',
  '?': 'question',
};

// every comment in a file, once each, without the ones that only look like comments inside strings
function commentsOf(sf: ts.SourceFile): { pos: number; text: string }[] {
  const text = sf.getFullText();
  const seen = new Map<number, string>();
  const take = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) if (!seen.has(r.pos)) seen.set(r.pos, text.slice(r.pos, r.end));
  };
  const visit = (node: ts.Node) => {
    take(ts.getLeadingCommentRanges(text, node.getFullStart()));
    take(ts.getTrailingCommentRanges(text, node.getEnd()));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  take(ts.getLeadingCommentRanges(text, sf.endOfFileToken.getFullStart()));
  return [...seen].sort((a, b) => a[0] - b[0]).map(([pos, t]) => ({ pos, text: t }));
}

function cleanLines(comment: string): string[] {
  if (comment.startsWith('//')) return [comment.replace(/^\/\/+\s?/, '').trim()];
  return comment
    .replace(/^\/\*+/, '')
    .replace(/\*+\/$/, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\*?\s?/, '').trim());
}

function installedVersion(ctx: Context, pkg: string): string | undefined {
  const v = readJson<{ version?: string }>(join(ctx.root, 'node_modules', pkg, 'package.json'))?.version;
  return v ?? (ctx.deps[pkg] ? minVersion(ctx.deps[pkg]) : undefined);
}

// TODO(until 2027-03-01), TODO(when react >= 20), TODO(when #142 closed), TODO(@owner)
export function todoStatus(ctx: Context, args: string | undefined, today = new Date()): { status?: Status; why?: string } {
  if (!args) return {};
  const until = /\b(?:until|by|before)\s+(\d{4}-\d{2}-\d{2})/i.exec(args);
  if (until) {
    const due = new Date(`${until[1]}T00:00:00`);
    if (Number.isNaN(due.getTime())) return {};
    if (due <= today) return { status: 'bad', why: `expired on ${until[1]}` };
    const days = Math.ceil((due.getTime() - today.getTime()) / 86400000);
    return days <= 14 ? { status: 'warn', why: `due in ${days} d (${until[1]})` } : { why: `due ${until[1]}` };
  }
  const when = /\bwhen\s+(@?[\w./-]+(?:\/[\w.-]+)?)\s*(>=|>|=)\s*v?(\d+(?:\.\d+){0,2})/i.exec(args);
  if (when) {
    const [, pkg, op, want] = when;
    const have = installedVersion(ctx, pkg);
    if (!have) return { why: `${pkg} is not a dependency` };
    const c = compareVersions(have, want);
    const met = op === '>=' ? c >= 0 : op === '>' ? c > 0 : c === 0;
    return met
      ? { status: 'bad', why: `${pkg} is ${have} now, the condition "${pkg} ${op} ${want}" is met` }
      : { why: `waits for ${pkg} ${op} ${want} (now ${have})` };
  }
  // an issue's state needs the network; we say so instead of guessing
  if (/#\d+/.test(args)) return { why: `waits for ${args.trim()}, can't check offline` };
  return {};
}

export function scanComments(ctx: Context, only?: string[]): CommentScan {
  const out: CommentScan = { notes: [], links: [], anchors: [], flows: [] };
  for (const file of only ?? sourceFiles(ctx)) {
    if (!only && TEST_RE.test(file)) continue;
    const sf = parse(ctx, file);
    let last: { note: Note; line: number } | null = null;
    // a run of plain comment lines, kept until we know whether it explains something
    let plain: { line: number; text: string }[] = [];
    const flush = () => {
      // ── section rulers ── and ==== banners are decoration, not words
      const text = plain
        .map((p) => p.text.replace(/[─━═\-=*#~_]{3,}/g, ' ').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s{2,}/g, ' ');
      if (
        plain.length &&
        plain.length <= 8 &&
        ((text.length >= 25 && REASON.test(text) && !NOT_PROSE.test(text)) || /\[\[[^\]]+\]\]/.test(text))
      )
        out.notes.push({ marker: 'why', kind: 'note', file, line: plain[0].line, text });
      plain = [];
    };
    for (const c of commentsOf(sf)) {
      const start = lineOf(sf, c.pos);
      cleanLines(c.text).forEach((text, i) => {
        const line = start + i;
        for (const m of text.matchAll(/@decision\s+([\w.-]+)/g)) out.anchors.push({ file, line, ref: m[1] });
        const flow = /@flow\s+([\w.-]+)(.*)$/.exec(text);
        if (flow) {
          const step = /\bstep=([\w.-]+)/.exec(flow[2])?.[1] ?? 'start';
          const next = /\bnext=([\w.-]+)/.exec(flow[2])?.[1];
          out.flows.push({ file, line, flow: flow[1], step, next });
          return;
        }
        const m = MARKER.exec(text);
        // "?: text" needs the colon, a bare "?" starts plenty of ordinary sentences
        if (m && !(m[1] === '?' && !/^\?(\([^)]*\))?:/.test(text)) && m[3].length + (m[2]?.length ?? 0) > 0) {
          flush();
          const note: Note = { marker: m[1], kind: KIND[m[1]], file, line, text: m[3], args: m[2] };
          if (note.kind === 'todo') Object.assign(note, todoStatus(ctx, m[2]));
          if (m[1] === 'HACK' || m[1] === 'FIXME' || m[1] === 'XXX') note.status ??= 'warn';
          out.notes.push(note);
          last = { note, line };
        } else if (last && line === last.line + 1 && text && !text.startsWith('@')) {
          // a WHY that goes on for a few lines is one thought
          if (last.note.text.length < 600) last.note.text += ` ${text}`;
          last.line = line;
        } else {
          last = null;
          if (plain.length && line !== plain[plain.length - 1].line + 1) flush();
          if (text && !text.startsWith('@')) plain.push({ line, text });
          else flush();
        }
      });
    }
    flush();
  }
  return out;
}

export function noteId(n: Pick<Note, 'file' | 'line'>): string {
  return `note:${n.file}:${n.line}`;
}

export function addComments(g: GraphBuilder, scan: CommentScan) {
  for (const n of scan.notes) {
    const id = noteId(n);
    const label = n.marker === '?' ? `? ${n.text}` : `${n.marker}: ${n.text}`;
    g.node({
      id,
      kind: n.kind,
      layer: 'knowledge',
      label: label.length > 70 ? `${label.slice(0, 67)}…` : label,
      text: n.text,
      file: n.file,
      line: n.line,
      status: n.status,
      why: n.why,
      meta: { marker: n.marker, ...(n.args ? { args: n.args } : {}) },
    });
    fileNode(g, n.file);
    g.edge(id, `file:${n.file}`, 'about');
    for (const t of n.text.matchAll(/(?:^|\s)#([\p{L}][\p{L}\d_-]*)/gu)) {
      const tag = t[1].toLowerCase();
      g.node({ id: `tag:${tag}`, kind: 'tag', layer: 'knowledge', label: `#${tag}` });
      g.edge(id, `tag:${tag}`, 'tagged');
    }
    for (const l of n.text.matchAll(/\[\[([^\]]+)\]\]/g)) scan.links.push({ from: id, ref: l[1].trim() });
  }
  for (const f of scan.flows) {
    const id = `flow:${f.flow}:${f.step}`;
    g.node({ id, kind: 'action', layer: 'product', label: `${f.flow} › ${f.step}`, file: f.file, line: f.line, meta: { flow: f.flow } });
    fileNode(g, f.file);
    g.edge(id, `file:${f.file}`, 'about');
    if (f.next) {
      g.node({ id: `flow:${f.flow}:${f.next}`, kind: 'action', layer: 'product', label: `${f.flow} › ${f.next}`, meta: { flow: f.flow } });
      g.edge(id, `flow:${f.flow}:${f.next}`, 'transition');
    }
  }
  for (const a of scan.anchors) scan.links.push({ from: `file:${a.file}`, ref: a.ref });
}
