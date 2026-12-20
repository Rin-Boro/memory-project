import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diffDeps, parseSince, recap } from '../src/commands/recap.js';
import { parseTarget, why } from '../src/commands/why.js';
import { count, setLang, toRu } from '../src/i18n.js';
import { scan } from '../src/scan/index.js';

const fixtures = join(import.meta.dirname, 'fixtures');

describe('workspace', () => {
  it('links a frontend call to the endpoint another repo serves', async () => {
    const { graph } = await scan([join(fixtures, 'workspace', 'web'), join(fixtures, 'workspace', 'api')]);
    const has = (s: string, t: string, kind: string) => graph.edges.some((e) => e.source === s && e.target === t && e.kind === kind);
    expect(has('web:page:/cart', 'api:endpoint:POST /api/orders', 'calls')).toBe(true);
    expect(has('web:field:app/cart/page.tsx:email', 'api:endpoint:POST /api/orders', 'sends')).toBe(true);
    // the placeholder for the call is gone once it found its endpoint
    expect(graph.nodes.some((n) => n.id === 'web:endpoint:POST /api/orders')).toBe(false);
    // nobody serves /api/track: it stays a warning
    expect(graph.nodes.find((n) => n.id === 'web:endpoint:POST /api/track')?.status).toBe('warn');
    expect(graph.nodes.find((n) => n.id === 'web:endpoint:POST /api/track')?.whyRu).toContain('нет маршрута');
  }, 60_000);
});

describe('why and recap', () => {
  let dir: string;
  const git = (env: Record<string, string>, ...args: string[]) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...process.env, ...env } }).toString();
  const old = { GIT_AUTHOR_DATE: '2026-01-01T10:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T10:00:00Z' };
  const recent = { GIT_AUTHOR_DATE: '2026-06-10T10:00:00Z', GIT_COMMITTER_DATE: '2026-06-10T10:00:00Z' };
  const write = (f: string, text: string) => writeFileSync(join(dir, f), text);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'memory-project-cmd-'));
    git({}, 'init', '-q', '-b', 'main');
    git({}, 'config', 'user.email', 'dev@example.com');
    git({}, 'config', 'user.name', 'Dev');
    write('package.json', JSON.stringify({ name: 'app', dependencies: { redux: '^4.2.0', react: '^18.2.0' } }));
    write('store.ts', 'export const store = 1;\n');
    git(old, 'add', '.');
    git(old, 'commit', '-q', '-m', 'start');
    write('package.json', JSON.stringify({ name: 'app', dependencies: { zustand: '^5.0.0', react: '^19.0.0' } }));
    write('store.ts', '// HACK: keeps the old shape until the API moves\nexport const store = 2;\n');
    git(recent, 'add', '.');
    git(
      recent,
      'commit',
      '-q',
      '-m',
      'switch to zustand\n\nThe global state is small, redux was mostly boilerplate.\n\nDecision: zustand over redux\nWhy: small global state',
    );
    write('query.ts', 'export const q = 1;\n');
    git(recent, 'add', '.');
    git(recent, 'commit', '-q', '-m', 'add react-query');
    git(recent, 'revert', '--no-edit', 'HEAD');
    git(recent, 'checkout', '-q', '-b', 'feat/cart');
    write('cart.ts', 'export const cart = [];\n');
    git(recent, 'add', '.');
    git(recent, 'commit', '-q', '-m', 'cart draft');
    git({}, 'checkout', '-q', 'main');
    write('notes.txt', 'wip\n');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('why: explains a line from its commit, its comment and its history', async () => {
    const w = await why(join(dir, 'store.ts:2'));
    expect(w.file).toBe('store.ts');
    expect(w.code).toBe('export const store = 2;');
    expect(w.last?.why).toEqual(['small global state']);
    expect(w.last?.body).toContain('redux was mostly boilerplate');
    expect(w.last?.body).not.toContain('Decision:');
    expect(w.notes[0]).toMatchObject({ marker: 'HACK', line: 1 });
    expect(w.decisions.some((d) => d.via === 'commit' && d.title === 'zustand over redux')).toBe(true);
    expect(w.history.length).toBe(2);
    expect(w.owners).toEqual([{ author: 'Dev', commits: 2 }]);
  }, 60_000);

  it('recap: dependencies, decisions, reverts, notes and unfinished work since a date', async () => {
    const r = await recap(dir, { since: '2026-03-01', now: new Date('2026-06-11T00:00:00Z') });
    expect(r.commits).toBe(3);
    expect(r.deps.added.map((d) => d.name)).toEqual(['zustand']);
    expect(r.deps.removed.map((d) => d.name)).toEqual(['redux']);
    expect(r.deps.changed).toEqual([{ name: 'react', from: '^18.2.0', to: '^19.0.0', major: true }]);
    expect(r.decisions).toEqual([{ title: 'zustand over redux', commit: expect.any(String), why: 'small global state' }]);
    expect(r.rejected[0].title).toBe('add react-query');
    expect(r.newNotes).toEqual([{ marker: 'HACK', file: 'store.ts', text: 'keeps the old shape until the API moves' }]);
    expect(r.branches.map((b) => b.name)).toEqual(['feat/cart']);
    expect(r.uncommitted).toBe(1);
  }, 60_000);
});

describe('helpers', () => {
  it('parses targets with Windows paths', () => {
    expect(parseTarget('C:\\repo\\src\\a.ts:12')).toEqual({ path: 'C:\\repo\\src\\a.ts', line: 12 });
    expect(parseTarget('src/a.ts')).toEqual({ path: 'src/a.ts' });
  });
  it('reads --since', () => {
    const now = new Date('2026-06-15T00:00:00Z');
    expect(parseSince('14d', now)?.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(parseSince('2w', now)?.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(parseSince('2026-05-01', now)?.getUTCMonth()).toBe(4);
    expect(parseSince('soon', now)).toBeNull();
  });
  it('diffs dependencies and spots major jumps', () => {
    const d = diffDeps(
      { dependencies: { a: '^1.0.0', b: '^2.1.0' } },
      { dependencies: { a: '^1.2.0', c: '1.0.0' }, devDependencies: { b: '^3.0.0' } },
    );
    expect(d.added).toEqual([{ name: 'c', to: '1.0.0' }]);
    expect(d.changed).toEqual([
      { name: 'a', from: '^1.0.0', to: '^1.2.0', major: false },
      { name: 'b', from: '^2.1.0', to: '^3.0.0', major: true },
    ]);
  });
  it('speaks Russian', () => {
    setLang('ru');
    expect(count(1, 'commit')).toBe('1 коммит');
    expect(count(3, 'commit')).toBe('3 коммита');
    expect(count(11, 'commit')).toBe('11 коммитов');
    expect(count(22, 'day')).toBe('22 дня');
    setLang('en');
    expect(count(1, 'commit')).toBe('1 commit');
    expect(toRu('expired on 2026-01-01')).toBe('срок истёк 2026-01-01');
    expect(toRu('api: git: only the last 3000 commits were read')).toBe('api: git: прочитаны только последние 3000 коммитов');
    expect(toRu('something new')).toBe('something new');
  });
});
