import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fences, installHook, parseRemoved, uninstallHook } from '../src/commands/fence.js';
import { rejected } from '../src/commands/rejected.js';
import { seen, signals } from '../src/commands/seen.js';
import type { Context } from '../src/context.js';
import { checkAssumption } from '../src/scan/assumptions.js';
import { scan } from '../src/scan/index.js';

const shop = join(import.meta.dirname, 'fixtures', 'shop');

describe('assumptions', () => {
  const ctx = {
    root: '/nowhere',
    deps: { react: '^18.2.0', zustand: '^5.0.0' },
    pkg: { engines: { node: '>=22' } },
    files: ['src/store/a.ts', 'src/store/b.ts', 'src/app.ts'],
    cache: new Map([
      ['text:src/store/a.ts', 'a\nb\nc'],
      ['text:src/store/b.ts', 'd'],
    ]),
  } as unknown as Context;
  it('checks packages, versions, node and file counts', () => {
    expect(checkAssumption(ctx, '!redux').ok).toBe(true);
    expect(checkAssumption(ctx, 'no zustand')).toMatchObject({ ok: false, actual: 'zustand ^5.0.0 is a dependency' });
    expect(checkAssumption(ctx, 'react >= 19')).toMatchObject({ ok: false, actual: 'react 18.2.0' });
    expect(checkAssumption(ctx, 'react < 19').ok).toBe(true);
    expect(checkAssumption(ctx, 'node >= 20').ok).toBe(true);
    expect(checkAssumption(ctx, 'files src/store/** < 10')).toMatchObject({ ok: true, actual: '2 files' });
    expect(checkAssumption(ctx, 'lines src/store/** < 3')).toMatchObject({ ok: false, actual: '4 lines' });
    expect(checkAssumption(ctx, 'vue >= 3')).toMatchObject({ ok: false, actual: 'vue is not a dependency' });
  });
  it('leaves the rest to a person', () => {
    expect(checkAssumption(ctx, 'users < 10k').ok).toBeNull();
  });
});

describe('check and rejected on the shop', () => {
  it('flags a decision whose assumption broke and lists the checks', async () => {
    const { graph } = await scan([shop]);
    const d = graph.nodes.find((n) => n.id === 'decision:0003-guest-checkout');
    expect(d?.status).toBe('bad');
    expect(d?.why).toBe('assumption no longer holds: next >= 15 (now next 14.2.0)');
    expect(d?.whyRu).toContain('допущение больше не выполняется');
    expect(d?.checks?.map((c) => c.ok)).toEqual([true, false, true, null]);
    expect(graph.nodes.find((n) => n.id === 'decision:0004-graphql')?.kind).toBe('rejected');
  }, 60_000);

  it('finds what was tried, by any spelling', async () => {
    const all = await rejected(shop);
    expect(all.map((r) => r.title)).toContain('GraphQL for the storefront API');
    expect((await rejected(shop, 'apollo cdn')).length).toBe(1);
    expect((await rejected(shop, 'vue')).length).toBe(0);
  }, 60_000);
});

describe('with a git history', () => {
  let dir: string;
  const git = (env: Record<string, string>, ...args: string[]) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...process.env, ...env } }).toString();
  const at = (d: string) => ({ GIT_AUTHOR_DATE: `${d}T10:00:00Z`, GIT_COMMITTER_DATE: `${d}T10:00:00Z` });
  const write = (f: string, text: string) => writeFileSync(join(dir, f), text);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'memory-project-s3-'));
    git({}, 'init', '-q', '-b', 'main');
    git({}, 'config', 'user.email', 'dev@example.com');
    git({}, 'config', 'user.name', 'Dev');
    write('package.json', '{"name":"app"}');
    write('list.ts', 'export function renderList(items) {\n  return items.map((i) => i.name);\n}\n');
    git(at('2026-01-05'), 'add', '.');
    git(at('2026-01-05'), 'commit', '-q', '-m', 'list');
    write(
      'list.ts',
      '// WHY: items is undefined until the first fetch resolves\nexport function renderList(items) {\n  return (items ?? []).map((i) => i.name);\n}\n',
    );
    git(at('2026-03-10'), 'add', '.');
    git(
      at('2026-03-10'),
      'commit',
      '-q',
      '-m',
      "fix crash when the list hasn't loaded: cannot read properties of undefined (reading 'map')",
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('dates every node by the line it comes from', async () => {
    const { graph } = await scan([dir], { timeline: true });
    expect(graph.nodes.find((n) => n.id === 'file:list.ts')?.born).toBe('2026-01-05');
    expect(graph.nodes.find((n) => n.kind === 'note')?.born).toBe('2026-03-10');
    expect(graph.nodes.find((n) => n.kind === 'repo')?.born).toBe('2026-01-05');
  }, 60_000);

  it('seen: finds the fix for an error it has met before', async () => {
    const error =
      "TypeError: Cannot read properties of undefined (reading 'map')\n    at renderList (/home/ci/app/list.ts:3:16)\n    at App (/home/ci/app/app.tsx:8:3)";
    expect(signals(error)).toMatchObject({ quoted: ['map'], functions: ['renderList', 'App'] });
    const { hits } = await seen(dir, error);
    expect(hits[0]).toMatchObject({ kind: 'commit', title: expect.stringContaining('fix crash') });
    expect(hits[0].because.join(' ')).toContain('the error message is in the commit');
    expect(hits.some((h) => h.kind === 'note' && h.ref === 'list.ts:1')).toBe(true);
  }, 60_000);

  it('fence: warns when a staged change deletes a WHY, not when it moves', async () => {
    write('list.ts', 'export function renderList(items) {\n  return items.map((i) => i.name);\n}\n');
    git({}, 'add', '.');
    const found = await fences(dir, { staged: true });
    expect(found).toEqual([
      {
        file: 'list.ts',
        line: 1,
        marker: 'WHY',
        text: 'items is undefined until the first fetch resolves',
        fileDeleted: false,
        author: 'Dev',
        date: '2026-03-10',
      },
    ]);
    git({}, 'reset', '-q', '--hard');
  }, 60_000);

  it('installs and removes the hook without touching what was there', async () => {
    const hook = join(dir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nnpm run lint\n');
    expect(await installHook(dir)).toBe(hook);
    await installHook(dir);
    const text = readFileSync(hook, 'utf8');
    expect(text).toContain('npm run lint');
    expect(text.match(/>>> memory-project/g)?.length).toBe(1);
    expect(await uninstallHook(dir)).toBe(hook);
    expect(readFileSync(hook, 'utf8')).not.toContain('memory-project');
    expect(readFileSync(hook, 'utf8')).toContain('npm run lint');
  });
});

describe('parseRemoved', () => {
  it('keeps old line numbers and skips moved comments', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -10,3 +10,0 @@',
      '-// HACK: Safari needs a reflow here',
      '-const x = 1;',
      '-// WHY: kept for old clients',
      '@@ -40,0 +38,1 @@',
      '+  // WHY: kept for old clients',
    ].join('\n');
    expect(parseRemoved(diff)).toEqual([
      { file: 'a.ts', line: 10, marker: 'HACK', text: 'Safari needs a reflow here', fileDeleted: false },
    ]);
  });
});
