import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MemoryGraph } from '../src/model.js';
import { scan, type ScanResult } from '../src/scan/index.js';

const shop = join(import.meta.dirname, 'fixtures', 'shop');

let res: ScanResult;
let g: MemoryGraph;
const node = (id: string) => g.nodes.find((n) => n.id === id);
const edge = (source: string, target: string, kind?: string) =>
  g.edges.find((e) => e.source === source && e.target === target && (!kind || e.kind === kind));

beforeAll(async () => {
  res = await scan([shop]);
  g = res.graph;
}, 60_000);

describe('product flow', () => {
  it('finds pages and endpoints of the app router', () => {
    expect(node('page:/checkout')).toBeDefined();
    expect(node('endpoint:POST /api/orders')).toBeDefined();
    expect(node('endpoint:GET /api/orders')).toBeDefined();
    expect(node('endpoint:POST /api/orders/:id/pay')).toBeDefined();
  });

  it('follows a form field from the page to the column it ends up in', () => {
    expect(edge('page:/checkout', 'endpoint:POST /api/orders', 'calls')).toBeDefined();
    const phone = 'field:app/checkout/page.tsx:phone';
    expect(edge('page:/checkout', phone, 'has-field')).toBeDefined();
    expect(edge(phone, 'endpoint:POST /api/orders', 'sends')).toBeDefined();
    expect(edge(phone, 'col:Order.phone', 'stored-as')).toBeDefined();
    expect(edge('endpoint:POST /api/orders', 'model:Order', 'writes')).toBeDefined();
  });

  it('pins a database call to its own handler in a route file', () => {
    expect(edge('endpoint:GET /api/orders', 'model:Order', 'reads')).toBeDefined();
    expect(edge('endpoint:GET /api/orders', 'model:Order', 'writes')).toBeUndefined();
  });

  it('sees the links between pages and the services an endpoint uses', () => {
    expect(edge('page:/checkout', 'page:/orders', 'navigates')).toBeDefined();
    expect(edge('endpoint:POST /api/orders/:id/pay', 'svc:Stripe', 'uses')).toBeDefined();
    expect(edge('endpoint:POST /api/orders', 'svc:Stripe')).toBeUndefined();
  });

  it('marks personal data and leaves plain columns alone', () => {
    expect(node('col:Order.phone')?.sensitive).toBe('pii');
    expect(node('col:Order.address')?.sensitive).toBe('pii');
    expect(node('col:Order.createdAt')?.sensitive).toBeUndefined();
    expect(node('col:Item.order')).toBeUndefined();
    expect(edge('model:Item', 'model:Order', 'relation')).toBeDefined();
  });

  it('builds the status lifecycle and flags values nothing sets', () => {
    expect(edge('state:Order.status:pending', 'state:Order.status:paid', 'transition')).toBeDefined();
    expect(edge('endpoint:POST /api/orders/:id/pay', 'state:Order.status:paid', 'sets')).toBeDefined();
    expect(node('state:Order.status:shipped')?.status).toBe('warn');
    expect(node('state:Order.status:pending')?.status).toBeUndefined();
  });
});

describe('knowledge', () => {
  it('reads tagged comments, but not comment-like text inside strings', () => {
    const texts = g.nodes.filter((n) => n.layer === 'knowledge').map((n) => n.text ?? '');
    expect(texts.some((t) => t.startsWith('guests can order'))).toBe(true);
    expect(texts.some((t) => t.includes('inside a string'))).toBe(false);
    expect(edge('note:app/checkout/page.tsx:5', 'tag:checkout', 'tagged')).toBeDefined();
    expect(g.nodes.some((n) => n.kind === 'question' && n.text?.startsWith('should a failed payment'))).toBe(true);
  });

  it('expires TODOs by date and by dependency version', () => {
    const todos = g.nodes.filter((n) => n.kind === 'todo');
    expect(todos.find((t) => t.text?.startsWith('drop the old'))?.status).toBe('bad');
    const when = todos.find((t) => t.text?.startsWith('move to a server action'));
    expect(when?.status).toBe('bad');
    expect(when?.why).toContain('next');
  });

  it('links decisions, supersedes, anchors, and reports what points nowhere', () => {
    expect(node('decision:0001-use-prisma')?.status).toBe('warn');
    expect(edge('decision:0002-normalise-phones', 'decision:0001-use-prisma', 'supersedes')).toBeDefined();
    expect(edge('decision:0002-normalise-phones', 'decision:0001-use-prisma', 'links')).toBeDefined();
    expect(edge('file:lib/prisma.ts', 'decision:0001-use-prisma', 'about')).toBeDefined();
    // affects a folder that's gone
    expect(node('decision:0002-normalise-phones')?.status).toBe('bad');
    const hack = g.nodes.find((n) => n.meta?.marker === 'HACK');
    expect(edge(hack!.id, 'decision:0002-normalise-phones', 'links')).toBeDefined();
    const broken = g.nodes.find((n) => n.text?.includes('[[9999]]'));
    expect(broken?.status).toBe('bad');
  });

  it('summarises what it found', () => {
    const r = res.repos[0];
    expect(r.pages).toBe(2);
    expect(r.endpoints).toBe(3);
    expect(r.todos.expired).toBe(2);
    expect(r.sensitive.pii).toContain('Order.phone');
  });
});

describe('git', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'memory-project-'));
    git('init', '-q');
    git('config', 'user.email', 'dev@example.com');
    git('config', 'user.name', 'Dev');
    writeFileSync(join(dir, 'store.ts'), 'export const store = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'switch store to zustand\n\nDecision: zustand over redux\nWhy: the global state is small');
    writeFileSync(join(dir, 'query.ts'), 'export const q = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'add react-query');
    git('revert', '--no-edit', 'HEAD');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('turns trailers into decisions and reverts into rejected attempts', async () => {
    const { graph } = await scan([dir]);
    const decision = graph.nodes.find((n) => n.kind === 'decision' && n.label === 'zustand over redux');
    expect(decision?.text).toContain('the global state is small');
    expect(graph.edges.some((e) => e.source === decision!.id && e.target === 'file:store.ts')).toBe(true);
    const rejected = graph.nodes.find((n) => n.kind === 'rejected');
    expect(rejected?.label).toContain('add react-query');
    const store = graph.nodes.find((n) => n.id === 'file:store.ts');
    expect(store?.meta?.authors).toBe('Dev');
  }, 60_000);
});
