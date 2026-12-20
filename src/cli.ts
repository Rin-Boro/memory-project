#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cac } from 'cac';
import pc from 'picocolors';
import { detectLang, setLang, t } from './i18n.js';
import type { GraphNode } from './model.js';
import { scan, type RepoSummary, type ScanResult } from './scan/index.js';
import { exportHtml, openBrowser, serve } from './viewer/serve.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const cli = cac('memory-project');

const list = (items: string[], max = 6) =>
  items.length > max ? `${items.slice(0, max).join(', ')}, +${items.length - max}` : items.join(', ');

function printRepo(r: RepoSummary) {
  const dim = pc.dim;
  console.log(
    `\n  ${pc.bold(r.name)}  ${dim(`${r.files} ${t('files')} · ${r.sourceFiles} ${t('source files')} · ${r.git ? `${r.commits} ${t('commits')}` : t('no git')}`)}`,
  );
  const notes = Object.entries(r.notes)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
  const todo = r.todos.total
    ? `${r.todos.total} TODO${r.todos.expired ? pc.red(` (${r.todos.expired} ${t('expired')})`) : ''}${r.todos.soon ? pc.yellow(` (${r.todos.soon} ${t('due soon')})`) : ''}`
    : '';
  const knowledge = [
    r.decisions ? `${r.decisions} ${t('decisions')}` : '',
    notes,
    todo,
    r.rejected ? `${r.rejected} ${t('rejected attempts')}` : '',
  ].filter(Boolean);
  console.log(`    ${t('Knowledge').padEnd(9)} ${knowledge.length ? knowledge.join(' · ') : dim(t('nothing found'))}`);
  const product = [r.pages ? `${r.pages} ${t('pages')}` : '', r.endpoints ? `${r.endpoints} ${t('endpoints')}` : ''].filter(Boolean);
  console.log(`    ${t('Product').padEnd(9)} ${product.length ? product.join(' · ') : dim(t('nothing found'))}`);
  const data = r.models ? `${r.models} ${t('tables')}` : '';
  console.log(`    ${t('Data').padEnd(9)} ${data || dim(t('nothing found'))}`);
  if (r.sensitive.pii.length) console.log(`    ${''.padEnd(9)} ${pc.magenta(t('personal data'))}: ${list(r.sensitive.pii)}`);
  if (r.sensitive.secret.length) console.log(`    ${''.padEnd(9)} ${pc.red(t('secrets'))}: ${list(r.sensitive.secret)}`);
}

function printSummary(res: ScanResult) {
  for (const r of res.repos) printRepo(r);
  if (res.graph.notes.length) {
    console.log(`\n  ${pc.dim(t('Not found / limits'))}`);
    for (const n of res.graph.notes) console.log(`    ${pc.dim(`· ${n}`)}`);
  }
  console.log(
    pc.dim(`\n  ${res.graph.nodes.length} nodes, ${res.graph.edges.length} edges · ${t('scanned in')} ${(res.ms / 1000).toFixed(1)} s\n`),
  );
}

const dirsOf = (dirs: string[]) => (dirs.length ? dirs : ['.']);

cli
  .command('[...dirs]', 'Scan a project (or several repos together) and print what was found')
  .alias('scan')
  .option('--json', 'Print the whole graph as JSON')
  .option('--lang <lang>', 'en or ru')
  .action(async (dirs: string[], opts: { json?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const res = await scan(dirsOf(dirs));
    if (opts.json) process.stdout.write(`${JSON.stringify(res.graph, null, 2)}\n`);
    else printSummary(res);
  });

cli
  .command('graph [...dirs]', 'Open the graph in the browser, or save it as one HTML file')
  .option('--export <file>', 'Save a self-contained HTML file instead of serving')
  .option('--port <port>', 'Port for the local page', { default: 4747 })
  .option('--no-open', "Don't open the browser")
  .option('--lang <lang>', 'en or ru')
  .action(async (dirs: string[], opts: { export?: string; port: number; open: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const res = await scan(dirsOf(dirs));
    printSummary(res);
    if (opts.export) {
      const file = resolve(opts.export);
      exportHtml(res.graph, file);
      console.log(`  ${t('Graph saved to')} ${pc.cyan(file)}\n`);
      return;
    }
    const url = await serve(res.graph, Number(opts.port));
    console.log(`  ${t('Graph is open at')} ${pc.cyan(url)}  ${pc.dim(t('Ctrl+C to stop'))}\n`);
    if (opts.open) openBrowser(url);
  });

cli
  .command('todo [...dirs]', 'TODOs with a deadline or a condition: TODO(until 2027-03-01), TODO(when react >= 20)')
  .option('--check', 'Exit with code 1 when one has expired (for CI and git hooks)')
  .option('--lang <lang>', 'en or ru')
  .action(async (dirs: string[], opts: { check?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const res = await scan(dirsOf(dirs));
    const todos = res.graph.nodes.filter((n): n is GraphNode => n.kind === 'todo' && Boolean(n.meta?.args));
    if (!todos.length) console.log(`\n  ${t('No TODOs with a deadline or a condition.')}\n`);
    else {
      console.log(`\n  ${pc.bold(t('TODOs with a deadline or a condition'))}\n`);
      const order = { bad: 0, warn: 1, ok: 2 } as const;
      for (const n of todos.sort((a, b) => order[a.status ?? 'ok'] - order[b.status ?? 'ok'])) {
        const mark = n.status === 'bad' ? pc.red('✗') : n.status === 'warn' ? pc.yellow('!') : pc.dim('·');
        console.log(
          `  ${mark} ${n.text}\n    ${pc.dim(`${n.repo ? `${n.repo}/` : ''}${n.file}:${n.line}`)}${n.why ? `  ${n.status === 'bad' ? pc.red(n.why) : pc.dim(n.why)}` : ''}`,
        );
      }
      console.log('');
    }
    if (opts.check && todos.some((n) => n.status === 'bad')) process.exitCode = 1;
  });

cli.help();
cli.version(version);
cli.parse();
