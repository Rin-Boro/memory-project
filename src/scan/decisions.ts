import { checkAssumption } from './assumptions.js';
import { readText, matcher, type Context } from '../context.js';
import type { GraphBuilder, Status } from '../model.js';
import { fileNode } from './imports.js';

export interface Decision {
  slug: string;
  number?: string;
  title: string;
  status: string;
  date?: string;
  file: string;
  supersedes: string[];
  affects: string[];
  assumes: string[];
  tags: string[];
  links: string[];
  summary: string;
}

// where adr-tools, log4brains and MADR put them
const DIRS = /^(docs?\/)?(decisions|adr|adrs|architecture\/decisions|decision-records)\//i;

type Front = Record<string, string | string[]>;

// the part of YAML frontmatter people actually write: key: value, key: [a, b], and "- item" lists
export function frontmatter(text: string): { data: Front; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Front = {};
  let listKey: string | null = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(raw);
    if (item && listKey) {
      (data[listKey] as string[]).push(unquote(item[1]));
      continue;
    }
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(raw);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value === '') {
      data[key] = [];
      listKey = key;
    } else if (/^\[.*\]$/.test(value)) {
      data[key] = value
        .slice(1, -1)
        .split(',')
        .map((s) => unquote(s.trim()))
        .filter(Boolean);
      listKey = null;
    } else {
      data[key] = unquote(value.replace(/\s+#.*$/, ''));
      listKey = null;
    }
  }
  return { data, body: text.slice(m[0].length) };
}

function unquote(s: string): string {
  return s.replace(/^(['"])(.*)\1$/, '$2');
}

const list = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export function parseDecision(file: string, text: string): Decision {
  const { data, body } = frontmatter(text);
  const slug = file.split('/').pop()!.replace(/\.md$/i, '');
  const number = (typeof data.id === 'string' ? data.id : undefined) ?? /^(\d+)/.exec(slug)?.[1];
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  // "# 4. Use Zustand" from adr-tools: the number is already in the slug
  const title = (typeof data.title === 'string' ? data.title : undefined) ?? heading?.replace(/^\d+\.\s*/, '') ?? slug;
  // MADR and adr-tools keep the status in a section instead of frontmatter
  const section = /^##\s*Status\s*\r?\n+\s*([^\n]+)/im.exec(body)?.[1];
  const status = ((typeof data.status === 'string' ? data.status : undefined) ?? section ?? 'accepted').toLowerCase().split(/\s/)[0];
  const supersedesInBody = [...body.matchAll(/supersedes\s+\[?(?:ADR[- ]?)?(\d+)/gi)].map((m) => m[1]);
  const paragraphs = body
    .replace(/^#.*$/gm, '')
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^(accepted|proposed|superseded|deprecated|rejected)\b/i.test(p));
  return {
    slug,
    number,
    title,
    status,
    date: typeof data.date === 'string' ? data.date : undefined,
    file,
    supersedes: [...list(data.supersedes), ...supersedesInBody],
    affects: list(data.affects),
    assumes: list(data.assumes),
    tags: list(data.tags),
    links: [...body.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1].trim()),
    summary: (paragraphs[0] ?? '').slice(0, 400),
  };
}

export function scanDecisions(ctx: Context): Decision[] {
  return ctx.files
    .filter((f) => DIRS.test(f) && /\.md$/i.test(f) && !/(^|\/)(readme|index|template)\.md$/i.test(f))
    .map((f) => parseDecision(f, readText(ctx, f)));
}

// [[0004]], [[4]], [[0004-use-zustand]], [[use-zustand]] all point at the same decision
export function resolver(decisions: { slug: string; number?: string }[]) {
  return (ref: string): string | undefined => {
    const r = ref.toLowerCase().replace(/\.md$/, '');
    const num = /^(?:adr[- ]?)?0*(\d+)$/.exec(r)?.[1];
    const hit = decisions.find(
      (d) =>
        d.slug.toLowerCase() === r ||
        (num !== undefined && d.number !== undefined && String(Number(d.number)) === num) ||
        d.slug.toLowerCase().replace(/^\d+[-_]/, '') === r,
    );
    return hit && `decision:${hit.slug}`;
  };
}

export function addDecisions(g: GraphBuilder, ctx: Context, decisions: Decision[]) {
  const resolve = resolver(decisions);
  for (const d of decisions) {
    let status: Status | undefined = d.status === 'superseded' || d.status === 'deprecated' ? 'warn' : undefined;
    let why = status ? d.status : undefined;
    // assumptions only matter while the decision stands
    const live = !['superseded', 'deprecated', 'rejected'].includes(d.status);
    const checks = live ? d.assumes.map((a) => checkAssumption(ctx, a)) : [];
    const broken = checks.find((c) => c.ok === false);
    if (broken) {
      status = 'bad';
      why = `assumption no longer holds: ${broken.text}${broken.actual ? ` (now ${broken.actual})` : ''}`;
    }
    g.node({
      id: `decision:${d.slug}`,
      kind: d.status === 'rejected' ? 'rejected' : 'decision',
      checks: checks.length ? checks : undefined,
      layer: 'knowledge',
      label: d.number ? `${d.number} ${d.title}` : d.title,
      text: d.summary,
      file: d.file,
      line: 1,
      status,
      why,
      meta: { status: d.status, ...(d.date ? { date: d.date } : {}) },
    });
  }
  for (const d of decisions) {
    const id = `decision:${d.slug}`;
    for (const s of d.supersedes) {
      const target = resolve(s);
      if (target) g.edge(id, target, 'supersedes');
    }
    for (const l of d.links) {
      const target = resolve(l);
      if (target) g.edge(id, target, 'links');
    }
    for (const t of d.tags) {
      g.node({ id: `tag:${t.toLowerCase()}`, kind: 'tag', layer: 'knowledge', label: `#${t.toLowerCase()}` });
      g.edge(id, `tag:${t.toLowerCase()}`, 'tagged');
    }
    if (d.affects.length) {
      const m = matcher(d.affects);
      const hits = ctx.files.filter(m);
      // a decision about files that are all gone is the first sign it no longer holds
      if (!hits.length && g.get(id)?.status !== 'bad') {
        const node = g.get(id)!;
        node.status = 'bad';
        node.why = `affects ${d.affects.join(', ')}, but no file matches any more`;
      }
      for (const f of hits.slice(0, 40)) {
        fileNode(g, f);
        g.edge(id, `file:${f}`, 'affects');
      }
    }
  }
}
