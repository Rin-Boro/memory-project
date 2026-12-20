import { describe, expect, it } from 'vitest';
import type { Context } from '../src/context.js';
import { todoStatus } from '../src/scan/comments.js';
import { frontmatter, parseDecision, resolver } from '../src/scan/decisions.js';
import { parseLog } from '../src/scan/git.js';
import { sensitivity } from '../src/scan/product/pii.js';
import { parsePrisma } from '../src/scan/product/prisma.js';
import { matchRoute, type Route } from '../src/scan/product/routes.js';
import { compareVersions, minVersion } from '../src/semver.js';

const ctx = (deps: Record<string, string> = {}) => ({ root: '/nowhere', deps }) as unknown as Context;
const today = new Date('2026-06-01T12:00:00');

describe('todoStatus', () => {
  it('reads dates', () => {
    expect(todoStatus(ctx(), 'until 2026-05-01', today).status).toBe('bad');
    expect(todoStatus(ctx(), 'until 2026-06-10', today).status).toBe('warn');
    expect(todoStatus(ctx(), 'by 2027-01-01', today).status).toBeUndefined();
  });
  it('reads dependency conditions', () => {
    expect(todoStatus(ctx({ react: '^19.1.0' }), 'when react >= 19', today).status).toBe('bad');
    expect(todoStatus(ctx({ react: '^18.2.0' }), 'when react >= 19', today).why).toContain('now 18.2.0');
    expect(todoStatus(ctx(), 'when react >= 19', today).why).toContain('not a dependency');
  });
  it("doesn't pretend to know an issue's state", () => {
    expect(todoStatus(ctx(), 'when #142 closed', today)).toEqual({ why: expect.stringContaining('offline') });
    expect(todoStatus(ctx(), '@anna', today)).toEqual({});
  });
});

describe('decisions', () => {
  it('parses frontmatter lists in both styles', () => {
    const { data } = frontmatter('---\ntags: [a, "b"]\naffects:\n  - src/**\n  - lib/x.ts\nstatus: accepted # yes\n---\nbody');
    expect(data).toEqual({ tags: ['a', 'b'], affects: ['src/**', 'lib/x.ts'], status: 'accepted' });
  });
  it('reads adr-tools files without frontmatter', () => {
    const d = parseDecision(
      'doc/adr/0004-use-zustand.md',
      '# 4. Use Zustand\n\nDate: 2024-01-01\n\n## Status\n\nSuperseded by [5]\n\n## Context\n\nSmall state.\n',
    );
    expect(d).toMatchObject({ number: '0004', title: 'Use Zustand', status: 'superseded' });
  });
  it('resolves links by number, slug and title part', () => {
    const r = resolver([{ slug: '0004-use-zustand', number: '0004' }]);
    expect(r('4')).toBe('decision:0004-use-zustand');
    expect(r('ADR-0004')).toBe('decision:0004-use-zustand');
    expect(r('use-zustand')).toBe('decision:0004-use-zustand');
    expect(r('5')).toBeUndefined();
  });
});

describe('prisma', () => {
  it('reads models, enums, defaults and relations', () => {
    const s = parsePrisma(
      'schema.prisma',
      'enum Role {\n  USER\n  ADMIN // the boss\n}\nmodel User {\n  id String @id\n  role Role @default(USER)\n  status String @default("active")\n  posts Post[]\n}\nmodel Post {\n  id Int @id\n  author User? @relation(fields: [authorId], references: [id])\n}\n',
    );
    expect(s.enums.get('Role')).toEqual(['USER', 'ADMIN']);
    const user = s.models.find((m) => m.name === 'User')!;
    expect(user.columns.find((c) => c.name === 'role')).toMatchObject({ type: 'Role', default: 'USER' });
    expect(user.columns.find((c) => c.name === 'status')?.default).toBe('active');
    expect(user.columns.find((c) => c.name === 'posts')).toMatchObject({ list: true, relation: 'Post' });
  });
});

describe('sensitivity', () => {
  it('tells personal data from secrets from plain columns', () => {
    expect(sensitivity('email')).toBe('pii');
    expect(sensitivity('emailVerified')).toBeUndefined();
    expect(sensitivity('phone_number')).toBe('pii');
    expect(sensitivity('passwordHash')).toBe('secret');
    expect(sensitivity('refresh_token')).toBe('secret');
    expect(sensitivity('name', 'User')).toBe('pii');
    expect(sensitivity('name', 'Product')).toBeUndefined();
    expect(sensitivity('total')).toBeUndefined();
  });
});

describe('matchRoute', () => {
  const routes: Route[] = [
    { kind: 'endpoint', method: 'GET', path: '/api/orders/:id', file: 'a', framework: 'next' },
    { kind: 'endpoint', method: 'ANY', path: '/api/legacy', file: 'b', framework: 'next' },
    { kind: 'endpoint', method: 'GET', path: '/api/auth/:all*', file: 'c', framework: 'next' },
    { kind: 'page', path: '/orders/:id', file: 'd', framework: 'next' },
    { kind: 'page', path: '/orders/new', file: 'e', framework: 'next' },
  ];
  it('matches params, catch-alls and method fallbacks', () => {
    expect(matchRoute(routes, '/api/orders/:param', 'GET')?.file).toBe('a');
    expect(matchRoute(routes, '/api/orders/42?full=1', 'GET')?.file).toBe('a');
    expect(matchRoute(routes, '/api/orders/42', 'DELETE')).toBeUndefined();
    expect(matchRoute(routes, '/api/legacy', 'POST')?.file).toBe('b');
    expect(matchRoute(routes, '/api/auth/session/x', 'GET')?.file).toBe('c');
    expect(matchRoute(routes, 'https://shop.example/api/orders/1', 'GET')?.file).toBe('a');
  });
  it('prefers a fixed page over a dynamic one', () => {
    expect(matchRoute(routes, '/orders/new', 'GET', 'page')?.file).toBe('e');
    expect(matchRoute(routes, '/orders/7', 'GET', 'page')?.file).toBe('d');
  });
});

describe('git log', () => {
  it('splits commits, files and trailers', () => {
    const out =
      '\x1eabc\x1fAnn\x1f2026-01-02T00:00:00Z\x1fswitch store\x1fbody\n\nDecision: zustand\nWhy: small\nSigned-off-by: x\x1f\nsrc/a.ts\nsrc/b.ts\n';
    const [c] = parseLog(out);
    expect(c.files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(c.trailers).toEqual({ decision: ['zustand'], why: ['small'] });
  });
});

describe('semver', () => {
  it('compares and finds lower bounds', () => {
    expect(compareVersions('18.2.0', '19')).toBeLessThan(0);
    expect(compareVersions('v20.1.0', '20.1')).toBe(0);
    expect(minVersion('^18.2.0')).toBe('18.2.0');
    expect(minVersion('github:user/repo')).toBeUndefined();
  });
});
