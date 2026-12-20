import { readText, type Context } from '../../context.js';

export interface Column {
  name: string;
  type: string;
  optional: boolean;
  list: boolean;
  default?: string;
  // the model this field points at, for relations
  relation?: string;
  line: number;
  // where the column was added, when that isn't the model's file (a later SQL migration)
  file?: string;
}

export interface Model {
  name: string;
  file: string;
  line: number;
  columns: Column[];
}

export interface Schema {
  models: Model[];
  enums: Map<string, string[]>;
}

export function parsePrisma(file: string, text: string, into: Schema = { models: [], enums: new Map() }): Schema {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = /^\s*(model|enum|view)\s+(\w+)\s*\{/.exec(lines[i]);
    if (!head) continue;
    const [, kind, name] = head;
    const body: { text: string; line: number }[] = [];
    for (i++; i < lines.length && !/^\s*\}/.test(lines[i]); i++) body.push({ text: lines[i].replace(/\/\/.*$/, '').trim(), line: i + 1 });
    if (kind === 'enum') {
      into.enums.set(
        name,
        body.map((b) => b.text.split(/\s+/)[0]).filter((v) => v && !v.startsWith('@')),
      );
      continue;
    }
    const model: Model = { name, file, line: body[0]?.line ? body[0].line - 1 : i, columns: [] };
    for (const b of body) {
      const m = /^(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(b.text);
      if (!m) continue;
      const [, col, type, list, optional, rest] = m;
      const def = /@default\(\s*(?:"([^"]*)"|([^()]+(?:\(\))?))\s*\)/.exec(rest);
      model.columns.push({
        name: col,
        type,
        list: Boolean(list),
        optional: Boolean(optional),
        default: def ? (def[1] ?? def[2]) : undefined,
        line: b.line,
      });
    }
    into.models.push(model);
  }
  // a field whose type is another model is a relation, not a column of data
  const names = new Set(into.models.map((m) => m.name));
  for (const m of into.models) for (const c of m.columns) if (names.has(c.type)) c.relation = c.type;
  return into;
}

export function scanPrisma(ctx: Context): Schema | null {
  const files = ctx.files.filter((f) => f.endsWith('.prisma') && !f.includes('/migrations/'));
  if (!files.length) return null;
  const schema: Schema = { models: [], enums: new Map() };
  for (const f of files) parsePrisma(f, readText(ctx, f), schema);
  return schema;
}

// `prisma.orderItem` → OrderItem
export function modelByClient(schema: Schema, accessor: string): Model | undefined {
  return schema.models.find((m) => m.name.toLowerCase() === accessor.toLowerCase());
}
