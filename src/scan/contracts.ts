import type { GraphEdge, GraphNode } from '../model.js';

// A caller and an endpoint agree on the body when one sends what the other reads. Most useful
// across repos, where nothing else notices that the API renamed a field.
export function contractDrift(nodes: GraphNode[], edges: GraphEdge[]): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // endpoint → caller file → keys it sends
  const sent = new Map<string, Map<string, GraphNode[]>>();
  for (const e of edges) {
    if (e.kind !== 'sends') continue;
    const field = byId.get(e.source);
    const ep = byId.get(e.target);
    if (!field?.file || typeof ep?.meta?.reads !== 'string') continue;
    const caller = `${field.repo ? `${field.repo}/` : ''}${field.file}`;
    if (!sent.has(ep.id)) sent.set(ep.id, new Map());
    const m = sent.get(ep.id)!;
    if (!m.has(caller)) m.set(caller, []);
    m.get(caller)!.push(field);
  }
  const notes: string[] = [];
  for (const [id, callers] of sent) {
    const ep = byId.get(id)!;
    const reads = new Set(String(ep.meta!.reads).split(',').filter(Boolean));
    const missing = new Set<string>();
    for (const [caller, fields] of callers) {
      const names = new Set(fields.map((f) => f.label));
      for (const f of fields) {
        if (reads.has(f.label) || f.status === 'bad') continue;
        f.status = 'warn';
        f.why = `${ep.label} doesn't read it`;
      }
      // a field the endpoint reads and this caller leaves out is usually optional; next to a field
      // nobody reads it's the trace of a rename (tier on one side, plan on the other)
      if (fields.some((f) => !reads.has(f.label))) for (const k of reads) if (!names.has(k)) missing.add(`${k} (${caller})`);
    }
    if (missing.size && ep.status !== 'bad') {
      ep.status = 'warn';
      ep.why = `reads fields a caller doesn't send: ${[...missing].join(', ')}`;
    }
    const extra = [...callers.values()].flat().filter((f) => f.why === `${ep.label} doesn't read it`).length;
    if (missing.size || extra) notes.push(`contract: ${ep.label}${ep.repo ? ` (${ep.repo})` : ''} and its callers disagree on the body`);
  }
  return notes;
}
