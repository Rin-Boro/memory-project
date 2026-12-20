import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { parseRules, similarity } from '../src/rules/parse.js';
import { BEGIN, collectRules, loadRules, mergeRules, planImport, sync, writePlan } from '../src/rules/store.js';
import { scanBodyReads } from '../src/scan/product/reads.js';
import { scan } from '../src/scan/index.js';

const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'mp-rules-'));
  temps.push(root);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return root;
}

describe('parseRules', () => {
  it('takes list items with their topic, keeps nested items and code with the rule', () => {
    const rules = parseRules(
      '@AGENTS.md\n# Style\n- Use pnpm, not npm.\n- Tests sit next to code:\n  - `a.ts` → `a.test.ts`\n\n## Commands\n```\npnpm dev\n```\n',
      'CLAUDE.md',
    );
    expect(rules.map((r) => [r.topic, r.text])).toEqual([
      ['Style', 'Use pnpm, not npm.'],
      ['Style', 'Tests sit next to code:\n- `a.ts` → `a.test.ts`'],
    ]);
    expect(rules[0].line).toBe(3);
  });
  it('reads globs from .mdc frontmatter', () => {
    const [r] = parseRules('---\ndescription: api\nglobs: ["api/**", "lib/**"]\n---\n- Validate input with zod', '.cursor/rules/api.mdc');
    expect(r.applies).toEqual(['api/**', 'lib/**']);
    expect(r.line).toBe(5);
  });
  it('treats the same words as the same rule', () => {
    expect(similarity('Use pnpm, not npm.', 'use pnpm not npm')).toBe(1);
    expect(similarity('Use pnpm', 'Write tests first')).toBe(0);
  });
});

describe('rules import and sync', () => {
  const a = tree({
    'CLAUDE.md': '# Style\n- Use pnpm, not npm.\n- Never commit .env files.\n- Keep components small.\n',
    'api/CLAUDE.md': '- Validate every request body with zod.\n',
  });
  const b = tree({ 'AGENTS.md': '## Style\n- Use pnpm, not npm\n- Always commit .env files\n' });
  const shared = tree({});

  it('merges duplicates, lifts rules every repo has to org level, notices contradictions', async () => {
    const byRepo = new Map([
      ['a', await collectRules(a)],
      ['b', await collectRules(b)],
    ]);
    const { rules, conflicts } = mergeRules(byRepo, true);
    const pnpm = rules.find((r) => r.text.startsWith('Use pnpm'))!;
    expect(pnpm.level).toBe('org');
    expect(pnpm.sources).toEqual(['a:CLAUDE.md:2', 'b:AGENTS.md:2']);
    expect(rules.find((r) => r.text.startsWith('Validate'))).toMatchObject({ level: 'repo', applies: ['api/**'] });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].b.text).toBe('Always commit .env files');

    writePlan(
      planImport(
        rules,
        new Map([
          ['a', a],
          ['b', b],
        ]),
        shared,
      ),
    );
    expect(readFileSync(join(shared, 'docs/rules/style.md'), 'utf8')).toContain('level: org');
    expect(loadRules(a, shared).map((r) => r.text)).toEqual(
      expect.arrayContaining(['Use pnpm, not npm.', 'Keep components small.', 'Validate every request body with zod.']),
    );
  });

  it('writes a block into the instruction files, skips what is already there, and is stable', async () => {
    writeFileSync(join(a, 'docs/rules/style.md'), `${readFileSync(join(a, 'docs/rules/style.md'), 'utf8')}- Name files in kebab-case.\n`);
    const first = await sync(a, { shared });
    expect(first.map((r) => [r.file.endsWith('CLAUDE.md'), r.changed])).toEqual([[true, true]]);
    const text = readFileSync(join(a, 'CLAUDE.md'), 'utf8');
    expect(text.startsWith('# Style\n- Use pnpm')).toBe(true);
    expect(text).toContain(BEGIN);
    expect(text).toContain('- Name files in kebab-case.');
    expect(text).toContain('- In `api/**`: Validate every request body with zod.');
    // written by hand above the block already
    expect(text.split('Keep components small').length).toBe(2);
    expect((await sync(a, { shared, check: true }))[0].changed).toBe(false);
  });

  it('creates AGENTS.md when a repo has no instruction files', async () => {
    const c = tree({ 'docs/rules/general.md': '---\nlevel: repo\n---\n# General\n\n- Prefer server components.\n' });
    await sync(c);
    expect(readFileSync(join(c, 'AGENTS.md'), 'utf8')).toContain('- Prefer server components.');
  });
});

describe('body reads', () => {
  it('lists what a handler reads, and gives up when the body goes somewhere whole', async () => {
    const root = tree({
      'route.ts': `
import { z } from 'zod';
const Input = z.object({ email: z.string(), plan: z.string() });
export async function POST(req: Request) { const { name, phone } = await req.json(); }
export async function PUT(req: Request) { const body = await req.json(); if (!body) return; save(body.id, body['note']); }
export async function PATCH(request: Request) { const data = Input.parse(await request.json()); }
export async function DELETE(req: Request) { const body = await req.json(); await db.create({ data: body }); }
`,
    });
    const reads = scanBodyReads(await createContext(root), 'route.ts');
    const by = Object.fromEntries(reads.map((r) => [r.handler, r]));
    expect(by.POST).toMatchObject({ keys: ['name', 'phone'], open: false });
    expect(by.PUT).toMatchObject({ keys: ['id', 'note'], open: false });
    expect(by.PATCH).toMatchObject({ keys: ['email', 'plan'], open: false });
    expect(by.DELETE.open).toBe(true);
  });

  it('flags a frontend and an API that disagree on the body', async () => {
    const ws = join(import.meta.dirname, 'fixtures', 'workspace');
    const { graph } = await scan([join(ws, 'web'), join(ws, 'api')]);
    const signup = graph.nodes.find((n) => n.label === 'POST /api/signup')!;
    expect(signup.meta?.reads).toBe('email,plan');
    expect(signup.why).toBe("reads fields a caller doesn't send: plan (web/app/cart/page.tsx)");
    expect(graph.nodes.find((n) => n.kind === 'field' && n.label === 'tier')?.status).toBe('warn');
    expect(graph.nodes.find((n) => n.kind === 'field' && n.label === 'email' && n.why)).toBeUndefined();
  });
});
