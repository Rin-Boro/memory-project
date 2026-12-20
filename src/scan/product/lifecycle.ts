import type { GraphBuilder } from '../../model.js';
import { STATUS_COLUMN, type DbOp } from './handlers.js';
import type { Schema } from './prisma.js';

export interface StateSet {
  model: string;
  column: string;
  value: string;
  from?: string;
  by: string;
}

// a status column becomes a little state machine: values from the enum or the default,
// arrows from every place the code sets one, and a warning for values nothing ever sets
export function addLifecycle(g: GraphBuilder, schema: Schema | null, sets: StateSet[]) {
  const columns = new Map<string, { model: string; column: string; values: Set<string>; initial?: string; enumerated: boolean }>();
  const key = (m: string, c: string) => `${m}.${c}`;
  for (const m of schema?.models ?? []) {
    for (const c of m.columns) {
      const values = schema!.enums.get(c.type);
      if (!values && !STATUS_COLUMN.test(c.name)) continue;
      if (!values && c.type !== 'String') continue;
      columns.set(key(m.name, c.name), {
        model: m.name,
        column: c.name,
        values: new Set(values ?? []),
        initial: c.default,
        enumerated: Boolean(values),
      });
    }
  }
  for (const s of sets) {
    const col = columns.get(key(s.model, s.column)) ?? { model: s.model, column: s.column, values: new Set<string>(), enumerated: false };
    columns.set(key(s.model, s.column), col);
    col.values.add(s.value);
    if (s.from) col.values.add(s.from);
  }
  for (const col of columns.values()) {
    if (col.initial && !col.enumerated) col.values.add(col.initial);
    if (col.values.size < 1) continue;
    const colId = `col:${col.model}.${col.column}`;
    const setHere = sets.filter((s) => s.model === col.model && s.column === col.column);
    for (const v of col.values) {
      const id = `state:${col.model}.${col.column}:${v}`;
      const neverSet = col.enumerated && setHere.length > 0 && v !== col.initial && !setHere.some((s) => s.value === v);
      g.node({
        id,
        kind: 'state',
        layer: 'states',
        label: `${col.model}.${col.column} = ${v}`,
        status: neverSet ? 'warn' : undefined,
        why: neverSet ? 'no code we can see sets this value' : undefined,
        meta: { model: col.model, column: col.column, value: v, ...(v === col.initial ? { initial: true } : {}) },
      });
      g.edge(colId, id, 'value');
    }
    for (const s of setHere) {
      const to = `state:${col.model}.${col.column}:${s.value}`;
      g.edge(s.by, to, 'sets');
      if (s.from) g.edge(`state:${col.model}.${col.column}:${s.from}`, to, 'transition');
      else if (col.initial && col.initial !== s.value && col.enumerated)
        g.edge(`state:${col.model}.${col.column}:${col.initial}`, to, 'transition');
    }
  }
}

export function statesFrom(op: DbOp, model: string, by: string): StateSet[] {
  return op.sets.map((s) => ({ model, column: s.column, value: s.value, from: s.from, by }));
}
