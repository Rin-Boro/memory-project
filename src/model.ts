// One graph for everything we find. Layers are views over it, not separate graphs:
// a form field (product) points at the column it ends up in (data), a note (knowledge) at its file (architecture).

export type Layer = 'architecture' | 'knowledge' | 'product' | 'data' | 'states';

export type NodeKind =
  | 'repo'
  | 'folder'
  | 'file'
  | 'package'
  | 'decision'
  | 'note'
  | 'todo'
  | 'question'
  | 'rejected'
  | 'tag'
  | 'page'
  | 'endpoint'
  | 'action'
  | 'field'
  | 'service'
  | 'model'
  | 'column'
  | 'state';

export type EdgeKind =
  | 'contains'
  | 'imports'
  | 'uses'
  | 'about'
  | 'tagged'
  | 'links'
  | 'supersedes'
  | 'affects'
  | 'has-field'
  | 'calls'
  | 'navigates'
  | 'sends'
  | 'reads'
  | 'writes'
  | 'stored-as'
  | 'relation'
  | 'value'
  | 'sets'
  | 'transition';

// ok: nothing to say; warn: worth a look; bad: broken (an expired TODO, a deleted file a decision points at)
export type Status = 'ok' | 'warn' | 'bad';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  layer: Layer;
  label: string;
  repo?: string;
  file?: string;
  line?: number;
  text?: string;
  status?: Status;
  // the reason behind a status, shown on the card
  why?: string;
  whyRu?: string;
  // YYYY-MM-DD the node appeared, for the timeline
  born?: string;
  // a decision's checkable assumptions and how they stand
  checks?: { text: string; ok: boolean | null; actual?: string }[];
  // personal data or a secret, for the data map
  sensitive?: 'pii' | 'secret';
  meta?: Record<string, string | number | boolean>;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string;
}

export interface MemoryGraph {
  name: string;
  roots: string[];
  generatedAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  // what we looked for and could not find, said out loud instead of guessed
  notes: string[];
  notesRu?: string[];
}

export class GraphBuilder {
  private nodes = new Map<string, GraphNode>();
  private edges = new Map<string, GraphEdge>();
  notes: string[] = [];

  constructor(private repo?: string) {}

  // ids are prefixed with the repo in a workspace, so two repos with src/index.ts stay two nodes
  id(raw: string): string {
    return this.repo ? `${this.repo}:${raw}` : raw;
  }

  node(n: Omit<GraphNode, 'id' | 'repo'> & { id: string }): GraphNode {
    const id = this.id(n.id);
    const prev = this.nodes.get(id);
    if (prev) {
      // a later scanner can add what an earlier one didn't know (status, text) but never wipes it
      for (const [k, v] of Object.entries(n)) if (v !== undefined && k !== 'id' && (prev as any)[k] === undefined) (prev as any)[k] = v;
      return prev;
    }
    const node: GraphNode = { ...n, id, ...(this.repo ? { repo: this.repo } : {}) };
    this.nodes.set(id, node);
    return node;
  }

  has(raw: string): boolean {
    return this.nodes.has(this.id(raw));
  }

  get(raw: string): GraphNode | undefined {
    return this.nodes.get(this.id(raw));
  }

  edge(source: string, target: string, kind: EdgeKind, label?: string) {
    const s = this.id(source);
    const t = this.id(target);
    if (s === t) return;
    const key = `${s}|${t}|${kind}`;
    if (!this.edges.has(key)) this.edges.set(key, { source: s, target: t, kind, ...(label ? { label } : {}) });
  }

  build(): { nodes: GraphNode[]; edges: GraphEdge[] } {
    // an edge to a node nobody created would make the viewer throw
    const edges = [...this.edges.values()].filter((e) => this.nodes.has(e.source) && this.nodes.has(e.target));
    return { nodes: [...this.nodes.values()], edges };
  }
}
