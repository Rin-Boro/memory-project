import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GraphNode } from '../src/model.js';
import { expandRoots, scan } from '../src/scan/index.js';
import { parseSql } from '../src/scan/product/sql.js';

const saas = join(import.meta.dirname, 'fixtures', 'saas');

describe('sql migrations', () => {
  it('replays create, alter, rename and drop in order, and skips function bodies', () => {
    const s = parseSql([
      { file: 'a.sql', text: "create table public.t (id int primary key, a text not null, b text);\ncreate type s as enum ('x');" },
      {
        file: 'b.sql',
        text: "alter table t add column c int, drop column b;\nalter table t rename to u;\nalter type s add value 'y';\ncreate function f() returns void as $$ begin create table z (id int); end $$ language plpgsql;",
      },
    ]);
    expect(s.models.map((m) => m.name)).toEqual(['u']);
    expect(s.models[0].columns.map((c) => `${c.name}:${c.type}${c.optional ? '?' : ''}@${c.file}:${c.line}`)).toEqual([
      'id:int@a.sql:1',
      'a:text@a.sql:1',
      'c:int?@b.sql:1',
    ]);
    expect(s.enums.get('s')).toEqual(['x', 'y']);
  });
});

describe('a Supabase SaaS in two repos', async () => {
  const { graph, repos } = await scan([saas]);
  const node = (pred: (n: GraphNode) => boolean) => graph.nodes.filter(pred);
  const edge = (kind: string, from: string, to: string) => graph.edges.some((e) => e.kind === kind && e.source === from && e.target === to);

  it('finds the repos in a folder that holds them', () => {
    expect(expandRoots([saas]).map((r) => r.split(/[\\/]/).pop())).toEqual(['app', 'files']);
    expect(repos.map((r) => r.name)).toEqual(['app', 'files']);
  });

  it('reads React Router pages, lazy and aliased imports, nested paths, no redirects or layouts', () => {
    expect(node((n) => n.kind === 'page').map((n) => `${n.label} ${n.file}`)).toEqual([
      '/app/invoices src/pages/Invoices.tsx',
      '/app/settings src/pages/Settings.tsx',
    ]);
  });

  it('treats edge functions as endpoints and functions.invoke as calls to them', () => {
    expect(edge('calls', 'app:page:/app/invoices', 'app:endpoint:ANY /functions/v1/send-invoice')).toBe(true);
    const fn = node((n) => n.id === 'app:endpoint:ANY /functions/v1/send-invoice')[0];
    expect(fn.meta?.reads).toBe('invoiceId,to');
    expect(edge('writes', fn.id, 'app:col:invoices.sent_to')).toBe(true);
  });

  it('takes tables, columns and enums from migrations', () => {
    expect(node((n) => n.kind === 'model').map((n) => n.label)).toEqual(['clients', 'invoices']);
    expect(node((n) => n.kind === 'column' && n.repo === 'app').map((n) => n.label)).toContain('clients.mobile');
    expect(node((n) => n.label === 'clients.email')[0].sensitive).toBe('pii');
    expect(node((n) => n.kind === 'state').map((n) => n.label)).toEqual([
      'invoices.status = draft',
      'invoices.status = sent',
      'invoices.status = paid',
    ]);
  });

  it('links a call by name to the repo that serves it, and checks the body across repos', () => {
    expect(edge('calls', 'app:endpoint:ANY /functions/v1/send-invoice', 'files:endpoint:ANY /functions/v1/files-analyse')).toBe(true);
    expect(node((n) => n.kind === 'field' && n.label === 'language')[0].why).toBe("ANY /functions/v1/files-analyse doesn't read it");
    expect(node((n) => n.label === 'ANY /functions/v1/files-analyse')[0].why).toBe(
      "reads fields a caller doesn't send: lang (app/supabase/functions/_shared/files.ts)",
    );
    // an extra field alone is flagged, an optional one left out is not
    expect(node((n) => n.label === 'copy')[0].status).toBe('warn');
    expect(node((n) => n.label === 'ANY /functions/v1/send-invoice')[0].status).toBeUndefined();
  });
});
