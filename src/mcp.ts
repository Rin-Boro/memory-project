import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { context } from './commands/context.js';
import { recap } from './commands/recap.js';
import { rejected } from './commands/rejected.js';
import { seen } from './commands/seen.js';
import { why } from './commands/why.js';
import { loadRules, sharedDir } from './rules/store.js';
import { scan } from './scan/index.js';

// A Model Context Protocol server over stdio: newline-delimited JSON-RPC, small enough to write by
// hand, so the package doesn't pull in an SDK for four methods.

interface Tool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: string; description: string }>; required?: string[] };
  run: (args: Record<string, string | undefined>, dir: string) => Promise<string>;
}

const json = (v: unknown) => JSON.stringify(v, null, 2);
const dirArg = { type: 'string', description: 'Project folder, if not the one the server was started in' };

const TOOLS: Tool[] = [
  {
    name: 'context',
    description:
      'Call before changing code. Returns the rules, decisions in force, notes left in the code (WHY, HACK, TODO), what the code does for the product, and what is broken, for the whole project or one file, folder or file:line.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string', description: 'A file, folder or file:line. Leave out for the whole project.' }, dir: dirArg },
    },
    run: (a, dir) => context(a.target, { dir }),
  },
  {
    name: 'why',
    description:
      'Why a line or file is the way it is: the commit that last changed it and its reasoning, notes above it, decisions about it, owners.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string', description: 'file:line or a file' }, dir: dirArg },
      required: ['target'],
    },
    run: async (a, dir) => json(await why(resolve(dir, a.target!))),
  },
  {
    name: 'search',
    description:
      'What the project already knows about a topic: decisions, rejected attempts, notes in the code and rules whose text mentions the words.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Words to look for' }, dir: dirArg },
      required: ['query'],
    },
    run: (a, dir) => search(dir, a.query!),
  },
  {
    name: 'rejected',
    description:
      'Before proposing an approach: was it tried and given up? Rejected decisions, Rejected: trailers, reverted commits, abandoned branches.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What you are about to try, e.g. "graphql" or "redux"' }, dir: dirArg },
    },
    run: async (a, dir) => json(await rejected(dir, a.query)),
  },
  {
    name: 'seen',
    description:
      'Has this error been fixed before? Pass the error message or stack trace; returns past commits and notes that match, each with why it matched.',
    inputSchema: {
      type: 'object',
      properties: { error: { type: 'string', description: 'Error text or stack trace' }, dir: dirArg },
      required: ['error'],
    },
    run: async (a, dir) => json((await seen(dir, a.error!)).hits.slice(0, 10)),
  },
  {
    name: 'check',
    description:
      'Everything broken in the project: expired TODOs, decisions whose assumptions stopped holding, links to missing decisions, callers and endpoints that disagree.',
    inputSchema: { type: 'object', properties: { dir: dirArg } },
    run: async (_a, dir) => {
      const { graph } = await scan([dir]);
      const pick = (s: string) =>
        graph.nodes
          .filter((n) => n.status === s)
          .map((n) => ({ what: n.label, where: `${n.file ?? ''}${n.line ? `:${n.line}` : ''}`, why: n.why }));
      return json({ broken: pick('bad'), worthALook: pick('warn') });
    },
  },
  {
    name: 'recap',
    description:
      'What changed in the project recently: commits, authors, dependency changes, new decisions, new TODOs, unfinished branches.',
    inputSchema: {
      type: 'object',
      properties: { since: { type: 'string', description: 'e.g. 7d, 2w, 2026-12-01. Default 14d.' }, dir: dirArg },
    },
    run: async (a, dir) => json(await recap(dir, { since: a.since ?? '14d' })),
  },
];

async function search(dir: string, query: string): Promise<string> {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  const hit = (text: string) => {
    const t = text.toLowerCase();
    return words.filter((w) => t.includes(w)).length;
  };
  const { graph } = await scan([dir]);
  const found = graph.nodes
    .filter((n) => n.layer === 'knowledge' && ['decision', 'rejected', 'note', 'todo', 'question'].includes(n.kind))
    .map((n) => ({ n, score: hit(`${n.label} ${n.text ?? ''}`) }))
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map(({ n }) => ({
      kind: n.kind,
      what: n.label,
      text: n.text,
      where: `${n.file ?? ''}${n.line && n.line > 1 ? `:${n.line}` : ''}`,
      status: n.status,
      why: n.why,
    }));
  const rules = loadRules(dir, sharedDir(dir))
    .filter((r) => hit(`${r.topic} ${r.text}`))
    .map((r) => ({ kind: 'rule', topic: r.topic, text: r.text, level: r.level }));
  return json([...rules, ...found]);
}

type Message = { jsonrpc: '2.0'; id?: number | string; method?: string; params?: Record<string, unknown> };

export function serveMcp(dir: string, version: string) {
  const root = resolve(dir);
  // stdout belongs to the protocol: anything a scanner prints goes to stderr instead
  console.log = (...a: unknown[]) => console.error(...a);
  const send = (m: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);

  const handle = async (msg: Message) => {
    const { id, method, params } = msg;
    if (id === undefined) return; // notifications: initialized, cancelled
    try {
      if (method === 'initialize')
        return send({
          id,
          result: {
            protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'memory-project', version },
            instructions:
              "This project's memory: rules, decisions, notes in the code, history. Call `context` before changing a file, `rejected` before proposing an approach, `seen` when you hit an error.",
          },
        });
      if (method === 'ping') return send({ id, result: {} });
      if (method === 'tools/list')
        return send({ id, result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
      if (method === 'tools/call') {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return send({ id, error: { code: -32602, message: `unknown tool ${String(params?.name)}` } });
        const args = (params?.arguments ?? {}) as Record<string, string | undefined>;
        try {
          const text = await tool.run(args, args.dir ? resolve(root, args.dir) : root);
          return send({ id, result: { content: [{ type: 'text', text }] } });
        } catch (err) {
          return send({ id, result: { content: [{ type: 'text', text: (err as Error).message }], isError: true } });
        }
      }
      send({ id, error: { code: -32601, message: `method not found: ${method}` } });
    } catch (err) {
      send({ id, error: { code: -32603, message: (err as Error).message } });
    }
  };

  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: Message;
    try {
      msg = JSON.parse(line) as Message;
    } catch {
      return send({ id: null, error: { code: -32700, message: 'parse error' } });
    }
    void handle(msg);
  });
}
