import { readText, type Context } from '../../context.js';
import type { Model, Schema } from './prisma.js';

// Tables, columns and enums replayed from SQL migrations in order: create, alter, rename, drop.
// Supabase keeps its schema this way (supabase/migrations/*.sql), so do plain Postgres projects.

const MIGRATION_DIR = /(?:^|\/)(?:supabase\/migrations|migrations|db\/migrations|sql\/migrations)\/[^/]+\.sql$/i;
const NAME = String.raw`(?:"?(\w+)"?\.)?"?(\w+)"?`;

// comments and function bodies out, newlines kept, so line numbers still point at the file
function strip(sql: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  return sql
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/--[^\n]*/g, blank)
    .replace(/'(?:[^']|'')*'/g, (s) => (s.includes('\n') ? blank(s) : s));
}

// split on commas that aren't inside parentheses
function topLevel(body: string): { text: string; offset: number }[] {
  const out: { text: string; offset: number }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      out.push({ text: body.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  out.push({ text: body.slice(start), offset: start });
  return out;
}

const CONSTRAINT = /^(constraint|primary\s+key|foreign\s+key|unique|check|exclude|like)\b/i;
const SKIP_SCHEMAS = new Set([
  'auth',
  'storage',
  'realtime',
  'extensions',
  'graphql',
  'graphql_public',
  'pgsodium',
  'vault',
  'supabase_functions',
  'net',
  'cron',
]);

export function parseSql(files: { file: string; text: string }[], into: Schema = { models: [], enums: new Map() }): Schema {
  const tables = new Map(into.models.map((m) => [m.name, m]));
  const lineAt = (text: string, pos: number) => text.slice(0, pos).split('\n').length;

  const columnFrom = (def: string, file: string, line: number, model: Model) => {
    const m = /^\s*"?(\w+)"?\s+([\w.]+(?:\s*\([^)]*\))?(?:\s*\[\])?(?:\s+(?:with(?:out)?\s+time\s+zone|varying|precision))?)(.*)$/is.exec(
      def,
    );
    if (!m || CONSTRAINT.test(def.trim())) return;
    const [, name, rawType, rest] = m;
    const type = rawType.replace(/^public\./, '').replace(/\s+/g, ' ');
    const def_ = /\bdefault\s+((?:'[^']*'(?:::\w+)?)|(?:[\w.]+\([^)]*\))|[\w.:-]+)/i.exec(rest)?.[1];
    const col = {
      name,
      type: type.replace(/\[\]$/, ''),
      list: /\[\]$/.test(type),
      optional: !/\bnot\s+null\b|\bprimary\s+key\b/i.test(rest),
      default: def_?.replace(/^'([^']*)'(?:::\w+)?$/, '$1'),
      line,
      file,
    };
    model.columns = model.columns.filter((c) => c.name !== name || c.relation);
    model.columns.push(col);
    const ref = /\breferences\s+(?:"?(\w+)"?\.)?"?(\w+)"?/i.exec(rest);
    if (ref && !SKIP_SCHEMAS.has(ref[1] ?? 'public')) model.columns.push({ ...col, relation: ref[2] });
  };

  for (const { file, text: raw } of files) {
    const text = strip(raw);
    for (const stmt of text.matchAll(/[^;]+/g)) {
      const s = stmt[0];
      const at = (i = 0) => lineAt(text, stmt.index + i + (s.length - s.trimStart().length));
      const body = s.trim();

      let m = new RegExp(String.raw`^create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${NAME}\s*\(([\s\S]*)\)[^)]*$`, 'i').exec(
        body,
      );
      if (m) {
        const [, schema, name, cols] = m;
        if (SKIP_SCHEMAS.has(schema ?? 'public')) continue;
        if (/\bpartition\s+of\b/i.test(body)) continue;
        const model: Model = tables.get(name) ?? { name, file, line: at(), columns: [] };
        if (!tables.has(name)) {
          tables.set(name, model);
          into.models.push(model);
        }
        const open = s.indexOf('(');
        for (const part of topLevel(cols))
          columnFrom(part.text, file, at(open + 1 + part.offset + (part.text.length - part.text.trimStart().length)), model);
        continue;
      }

      m = new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+([\s\S]*)$`, 'i').exec(body);
      if (m) {
        const [, schema, name, rest] = m;
        if (SKIP_SCHEMAS.has(schema ?? 'public')) continue;
        const model = tables.get(name);
        if (!model) continue;
        const renameTable = /^rename\s+to\s+"?(\w+)"?/i.exec(rest);
        if (renameTable) {
          tables.delete(name);
          model.name = renameTable[1];
          tables.set(model.name, model);
          continue;
        }
        const renameCol = /^rename\s+(?:column\s+)?"?(\w+)"?\s+to\s+"?(\w+)"?/i.exec(rest);
        if (renameCol) {
          for (const c of model.columns) if (c.name === renameCol[1]) c.name = renameCol[2];
          continue;
        }
        const offset = s.indexOf(rest);
        for (const part of topLevel(rest)) {
          const t = part.text.trim();
          const add = /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?([\s\S]+)$/i.exec(t);
          if (add && !CONSTRAINT.test(add[1]))
            columnFrom(add[1], file, at(offset + part.offset + (part.text.length - part.text.trimStart().length)), model);
          const drop = /^drop\s+(?:column\s+)?(?:if\s+exists\s+)?"?(\w+)"?/i.exec(t);
          if (drop && !/^drop\s+constraint/i.test(t)) model.columns = model.columns.filter((c) => c.name !== drop[1]);
          const type = /^alter\s+(?:column\s+)?"?(\w+)"?\s+(?:set\s+data\s+)?type\s+([\w.]+)/i.exec(t);
          if (type) for (const c of model.columns) if (c.name === type[1] && !c.relation) c.type = type[2].replace(/^public\./, '');
          const notNull = /^alter\s+(?:column\s+)?"?(\w+)"?\s+(set|drop)\s+not\s+null/i.exec(t);
          if (notNull) for (const c of model.columns) if (c.name === notNull[1]) c.optional = notNull[2].toLowerCase() === 'drop';
        }
        continue;
      }

      m = new RegExp(String.raw`^drop\s+table\s+(?:if\s+exists\s+)?([\s\S]+?)(?:\s+cascade|\s+restrict)?$`, 'i').exec(body);
      if (m) {
        for (const ref of m[1].split(',')) {
          const name = ref
            .trim()
            .replace(/^(?:"?\w+"?\.)/, '')
            .replace(/"/g, '');
          const model = tables.get(name);
          if (!model) continue;
          tables.delete(name);
          into.models.splice(into.models.indexOf(model), 1);
        }
        continue;
      }

      m = new RegExp(String.raw`^create\s+type\s+${NAME}\s+as\s+enum\s*\(([\s\S]*)\)$`, 'i').exec(body);
      if (m) {
        if (SKIP_SCHEMAS.has(m[1] ?? 'public')) continue;
        into.enums.set(
          m[2],
          [...m[3].matchAll(/'((?:[^']|'')*)'/g)].map((v) => v[1]),
        );
        continue;
      }
      m = new RegExp(String.raw`^alter\s+type\s+${NAME}\s+add\s+value\s+(?:if\s+not\s+exists\s+)?'([^']+)'`, 'i').exec(body);
      if (m && into.enums.has(m[2]) && !into.enums.get(m[2])!.includes(m[3])) into.enums.get(m[2])!.push(m[3]);
    }
  }
  return into;
}

export function scanSql(ctx: Context): Schema | null {
  const files = ctx.files.filter((f) => MIGRATION_DIR.test(f)).sort((a, b) => (a.split('/').pop()! < b.split('/').pop()! ? -1 : 1));
  if (!files.length) return null;
  const schema = parseSql(files.map((file) => ({ file, text: readText(ctx, file) })));
  return schema.models.length ? schema : null;
}
