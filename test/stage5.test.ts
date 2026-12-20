import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { context } from '../src/commands/context.js';
import { diffMarkdown, graphDiff } from '../src/commands/diff.js';

const shop = join(import.meta.dirname, 'fixtures', 'shop');
const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
function write(root: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
}

describe('context', () => {
  it('gives the whole project: decisions in force, rejected, broken', async () => {
    const md = await context(undefined, { dir: shop });
    expect(md).toContain('# Context: shop');
    expect(md).toContain('**0003 Guest checkout**');
    expect(md).not.toContain('0001'); // superseded
    expect(md).toContain('## Tried and rejected');
    expect(md).toContain('expired on 2020-01-01');
  });
  it('narrows to one file: its notes, what it does, the decisions about it', async () => {
    const md = await context('app/api/orders/route.ts', { dir: shop });
    expect(md).toContain('0002 Normalise phone numbers');
    expect(md).toContain('POST /api/orders (body: name, phone, address): writes Order (name, phone, address, status)');
    expect(md).toContain('Order.phone (pii)');
    expect(md).not.toContain('Guest checkout');
  });
});

describe('diff', () => {
  it('reports what a branch changes against its merge base', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mp-diff-'));
    temps.push(root);
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 'a@b.c');
    git(root, 'config', 'user.name', 'Ann');
    write(root, {
      'package.json': '{"name":"d","dependencies":{"next":"15.0.0"}}',
      'app/api/users/route.ts':
        '// WHY: the id comes from the session, never from the body\nexport async function GET() { return Response.json([]); }\n',
      'docs/decisions/0001-sessions.md': '---\nstatus: accepted\n---\n# Sessions in cookies\n\nCookies, not tokens.\n',
    });
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'checkout', '-q', '-b', 'feature');
    write(root, {
      'app/api/users/route.ts':
        "export async function GET() { return Response.json([]); }\n// TODO(until 2020-01-01): paginate\nexport async function POST(req: Request) { const { email } = await req.json(); return Response.json(await prisma.user.create({ data: { email, phone: '' } })); }\n",
      'prisma/schema.prisma': 'model User {\n  id Int @id\n  email String\n  phone String\n}\n',
      'docs/decisions/0002-phones.md': '---\nstatus: accepted\n---\n# Keep phones\n\nWe call people back.\n',
      'AGENTS.md': '- Never log emails\n',
    });
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'feature');

    const d = await graphDiff(root, { base: 'main' });
    expect(d.decisions.added.map((n) => n.label)).toEqual(['0002 Keep phones']);
    expect(d.endpoints.added.map((n) => n.label)).toEqual(['POST /api/users']);
    expect(d.personal.map((n) => n.label).sort()).toEqual(['User.email', 'User.phone']);
    expect(d.todos).toHaveLength(1);
    expect(d.broken.map((n) => n.why)).toEqual(['expired on 2020-01-01']);
    expect(d.fences).toMatchObject([{ file: 'app/api/users/route.ts', line: 1, marker: 'WHY', author: 'Ann' }]);
    expect(d.rules).toEqual(['AGENTS.md']);
    const md = diffMarkdown(d);
    expect(md.startsWith('<!-- memory-project:diff -->')).toBe(true);
    expect(md).toContain('**Removes the reasoning behind code**');
    expect(git(root, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  });
});

describe('mcp', () => {
  it('answers initialize, lists tools and runs one', async () => {
    const cli = join(import.meta.dirname, '..', 'dist', 'cli.js');
    const child = spawn(process.execPath, [cli, 'mcp', shop], { stdio: ['pipe', 'pipe', 'inherit'] });
    const replies: { id: number; result?: { tools?: { name: string }[]; content?: { text: string }[] } }[] = [];
    let buf = '';
    const done = new Promise<void>((ok) =>
      child.stdout.on('data', (c: Buffer) => {
        buf += c.toString();
        const lines = buf.split('\n');
        buf = lines.pop()!;
        for (const l of lines) if (l.trim()) replies.push(JSON.parse(l));
        if (replies.length === 3) ok();
      }),
    );
    const send = (m: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    send({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    send({ id: 3, method: 'tools/call', params: { name: 'rejected', arguments: { query: 'graphql' } } });
    await done;
    child.kill();
    const byId = new Map(replies.map((r) => [r.id, r]));
    expect(byId.get(2)!.result!.tools!.map((t) => t.name)).toContain('context');
    expect(byId.get(3)!.result!.content![0].text).toContain('GraphQL');
  }, 30_000);
});
