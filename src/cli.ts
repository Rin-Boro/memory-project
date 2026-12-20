#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { cac } from 'cac';
import pc from 'picocolors';
import { count, detectLang, setLang, t, tw } from './i18n.js';
import type { GraphNode } from './model.js';
import { context } from './commands/context.js';
import { diffMarkdown, graphDiff, isEmpty } from './commands/diff.js';
import { serveMcp } from './mcp.js';
import { fences, installHook, uninstallHook } from './commands/fence.js';
import { recap, saveVisit, type RecapResult } from './commands/recap.js';
import { rejected } from './commands/rejected.js';
import { seen } from './commands/seen.js';
import { why, type WhyResult } from './commands/why.js';
import {
  ALL,
  collectRules,
  loadRules,
  memoryRules,
  mergeRules,
  planImport,
  sharedDir,
  sync,
  TARGETS,
  writePlan,
  type Target,
} from './rules/store.js';
import type { Rule } from './rules/parse.js';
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
    for (const n of res.graph.notes) console.log(`    ${pc.dim(`· ${tw(n)}`)}`);
  }
  console.log(
    pc.dim(`\n  ${res.graph.nodes.length} nodes, ${res.graph.edges.length} edges · ${t('scanned in')} ${(res.ms / 1000).toFixed(1)} s\n`),
  );
}

const dirsOf = (dirs: string[]) => (dirs.length ? dirs : ['.']);
const shown = (file: string) => {
  const rel = relative(process.cwd(), file);
  return rel && !rel.startsWith('..') ? rel : file;
};

cli
  .command('[...dirs]', 'Scan a project (or several repos together) and print what was found')
  .alias('scan')
  .option('--json', 'Print the whole graph as JSON')
  .option('--lang <lang>', 'en or ru')
  .action(async (dirs: string[], opts: { json?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const res = await scan(dirsOf(dirs), { timeline: opts.json });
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
    const res = await scan(dirsOf(dirs), { timeline: true });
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
          `  ${mark} ${n.text}\n    ${pc.dim(`${n.repo ? `${n.repo}/` : ''}${n.file}:${n.line}`)}${n.why ? `  ${n.status === 'bad' ? pc.red(tw(n.why)) : pc.dim(tw(n.why))}` : ''}`,
        );
      }
      console.log('');
    }
    if (opts.check && todos.some((n) => n.status === 'bad')) process.exitCode = 1;
  });

function printWhy(w: WhyResult) {
  const dim = pc.dim;
  const label = (s: string) => `  ${pc.bold(t(s).padEnd(14))}`;
  const pad = ' '.repeat(16);
  const day = (iso: string) => iso.slice(0, 10);
  console.log(`\n  ${pc.cyan(`${w.file}${w.line ? `:${w.line}` : ''}`)}`);
  if (w.code !== undefined) console.log(`    ${dim(w.code.trim() || '(empty line)')}`);
  console.log('');
  let told = false;
  if (w.last) {
    if (w.last.uncommitted) console.log(`${label('Last change')}${pc.yellow(t('not committed yet'))}`);
    else {
      console.log(`${label('Last change')}${w.last.hash.slice(0, 7)} · ${w.last.author} · ${day(w.last.date)} · ${w.last.subject}`);
      for (const y of w.last.why) {
        console.log(`${pad}${pc.green('Why:')} ${y}`);
        told = true;
      }
      if (w.last.body) {
        for (const l of w.last.body.split(/\r?\n/).filter(Boolean).slice(0, 4)) console.log(`${pad}${l}`);
        told = true;
      }
    }
  }
  if (w.history.length > (w.last ? 1 : 0)) {
    console.log(`${label(w.line ? 'Line history' : 'File history')}${dim(`${count(w.history.length, 'commit')}, ${t('newest first')}`)}`);
    for (const h of w.history) console.log(`${pad}${dim(day(h.date))}  ${h.hash.slice(0, 7)}  ${h.subject}  ${dim(h.author)}`);
  }
  if (w.notes.length) {
    told = true;
    w.notes.forEach((n, i) => {
      const color = n.status === 'bad' ? pc.red : n.status === 'warn' ? pc.yellow : (x: string) => x;
      console.log(
        `${i ? pad : label('Written here')}${color(`${n.marker === 'why' ? 'WHY' : n.marker} ${dim(`(${n.line})`)} ${n.text}`)}${n.why ? dim(`  ${tw(n.why)}`) : ''}`,
      );
    });
  }
  if (w.decisions.length) {
    told = true;
    w.decisions.forEach((d, i) => {
      const status = d.status === 'accepted' ? '' : pc.yellow(` [${tw(d.status)}]`);
      console.log(`${i ? pad : label('Decisions')}${d.title}${status}  ${dim(`${t(`via ${d.via}`)}${d.file ? ` · ${d.file}` : ''}`)}`);
      if (d.supersededBy) console.log(`${pad}  ${pc.yellow(`${t('replaced by')}: ${d.supersededBy}`)}`);
      if (d.text) console.log(`${pad}  ${dim(d.text.slice(0, 200))}`);
    });
  }
  if (w.routes.length) console.log(`${label('Part of')}${w.routes.join(', ')}`);
  if (w.owners.length)
    console.log(
      `${label('Knows it best')}${w.owners
        .slice(0, 3)
        .map((o) => `${o.author} ${dim(`(${o.commits})`)}`)
        .join(', ')}`,
    );
  if (!told)
    console.log(
      `\n  ${pc.yellow(t('Nothing explains this yet.'))} ${dim(t('Add a WHY: comment above it, or a "Why:" line to the commit message.'))}`,
    );
  console.log('');
}

cli
  .command('why <target>', 'Why is this line (or file) the way it is: src/cart.ts:42')
  .option('--json', 'Print the answer as JSON')
  .option('--lang <lang>', 'en or ru')
  .action(async (target: string, opts: { json?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    try {
      const w = await why(target);
      if (opts.json) process.stdout.write(`${JSON.stringify(w, null, 2)}\n`);
      else printWhy(w);
    } catch (err) {
      console.error(pc.red(`\n  ${(err as Error).message}\n`));
      process.exitCode = 1;
    }
  });

function printRecap(r: RecapResult) {
  const dim = pc.dim;
  const day = (iso: string) => iso.slice(0, 10);
  const days = Math.max(0, Math.round((Date.now() - new Date(r.since).getTime()) / 86400000));
  const from =
    r.sinceFrom === 'last visit'
      ? `${t('since your last recap')} ${dim(`(${day(r.since)})`)}`
      : r.sinceFrom === 'default'
        ? t('in the last two weeks')
        : `${t('since')} ${day(r.since)} ${dim(`(${count(days, 'day')})`)}`;
  console.log(`\n  ${pc.bold(t('What changed'))} ${from}  ${dim(`· ${r.branch}`)}\n`);
  const section = (title: string) => console.log(`  ${pc.bold(t(title))}`);
  const item = (text: string) => console.log(`    ${text}`);
  if (!r.commits) item(dim(t('No commits.')));
  else item(`${count(r.commits, 'commit')} · ${r.authors.map((a) => `${a.author} ${dim(`(${a.commits})`)}`).join(', ')}`);

  const { added, removed, changed } = r.deps;
  if (added.length || removed.length || changed.length) {
    section('Dependencies');
    for (const d of added) item(`${pc.green('+')} ${d.name} ${dim(d.to ?? '')}`);
    for (const d of removed) item(`${pc.red('−')} ${d.name} ${dim(d.from ?? '')}`);
    for (const d of changed)
      item(`${d.major ? pc.yellow('↑') : dim('↑')} ${d.name} ${dim(`${d.from} → ${d.to}`)}${d.major ? pc.yellow(` ${t('major')}`) : ''}`);
  }
  if (r.decisions.length) {
    section('Decisions');
    for (const d of r.decisions) item(`${d.title} ${dim(d.commit)}${d.why ? dim(` — ${d.why}`) : ''}`);
  }
  if (r.rejected.length) {
    section('Tried and taken back');
    for (const d of r.rejected) item(`${pc.yellow(d.title)} ${dim(d.commit)}${d.why ? dim(` — ${d.why.split(/\r?\n/)[0]}`) : ''}`);
  }
  if (r.newNotes.length) {
    section('New notes in the code');
    for (const n of r.newNotes.slice(0, 12))
      item(`${n.marker === 'HACK' || n.marker === 'FIXME' ? pc.yellow(n.marker) : n.marker} ${n.text}  ${dim(n.file)}`);
    if (r.newNotes.length > 12) item(dim(`+${r.newNotes.length - 12}`));
  }
  if (r.todos.expired.length || r.todos.soon.length) {
    section('TODOs that are due');
    for (const n of r.todos.expired) item(`${pc.red('✗')} ${n.text}  ${dim(`${n.file}:${n.line}`)}  ${pc.red(tw(n.why))}`);
    for (const n of r.todos.soon) item(`${pc.yellow('!')} ${n.text}  ${dim(`${n.file}:${n.line}`)}  ${dim(tw(n.why))}`);
  }
  if (r.hot.length) {
    section('Changed most');
    for (const h of r.hot) item(`${h.file} ${dim(`(${h.commits})`)}`);
  }
  if (r.branches.length || r.uncommitted || r.stashes) {
    section('Left unfinished');
    for (const b of r.branches) item(`${t('branch')} ${pc.cyan(b.name)} ${dim(`${day(b.date)} · ${b.subject}`)}`);
    if (r.uncommitted) item(`${count(r.uncommitted, 'file')} ${t('not committed')}`);
    if (r.stashes) item(`${r.stashes} stash`);
  }
  console.log('');
}

cli
  .command('recap [dir]', 'What changed since you were last here: commits, dependencies, decisions, due TODOs, unfinished work')
  .option('--since <when>', 'From when: 14d, 2w, 3m or a date (default: your last recap here, or two weeks)')
  .option('--json', 'Print the answer as JSON')
  .option('--lang <lang>', 'en or ru')
  .action(async (dir: string | undefined, opts: { since?: string; json?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    try {
      const r = await recap(dir ?? '.', { since: opts.since });
      if (opts.json) process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      else printRecap(r);
      // the next recap starts here, unless this one looked at a chosen window
      if (!opts.since) saveVisit(r.root);
    } catch (err) {
      console.error(pc.red(`\n  ${(err as Error).message}\n`));
      process.exitCode = 1;
    }
  });

cli
  .command(
    'check [...dirs]',
    'Everything broken at once, for CI: expired TODOs, decisions whose assumptions no longer hold, links to nowhere',
  )
  .option('--all', 'Also list what is only worth a look')
  .option('--lang <lang>', 'en or ru')
  .action(async (dirs: string[], opts: { all?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const res = await scan(dirsOf(dirs));
    const where = (n: GraphNode) => pc.dim(`${n.repo ? `${n.repo}/` : ''}${n.file ?? ''}${n.line ? `:${n.line}` : ''}`);
    const bad = res.graph.nodes.filter((n) => n.status === 'bad');
    const warn = res.graph.nodes.filter((n) => n.status === 'warn');
    if (!bad.length)
      console.log(`\n  ${pc.green('✓')} ${t('Nothing is broken.')}${warn.length ? pc.dim(` ${t('Worth a look')}: ${warn.length}`) : ''}\n`);
    else {
      console.log(`\n  ${pc.bold(t('Broken'))} ${pc.dim(`(${bad.length})`)}\n`);
      for (const n of bad) console.log(`  ${pc.red('✗')} ${n.label}\n    ${where(n)}  ${pc.red(tw(n.why))}`);
      console.log('');
    }
    if (opts.all && warn.length) {
      console.log(`  ${pc.bold(t('Worth a look'))} ${pc.dim(`(${warn.length})`)}\n`);
      for (const n of warn) console.log(`  ${pc.yellow('!')} ${n.label}\n    ${where(n)}  ${pc.dim(tw(n.why))}`);
      console.log('');
    }
    if (bad.length) process.exitCode = 1;
  });

cli
  .command('rejected [query]', 'What was tried and given up: rejected decisions, Rejected: trailers, reverted commits, abandoned branches')
  .option('--dir <dir>', 'Project folder', { default: '.' })
  .option('--json', 'Print the answer as JSON')
  .option('--lang <lang>', 'en or ru')
  .action(async (query: string | undefined, opts: { dir: string; json?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const items = await rejected(opts.dir, query);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
      return;
    }
    if (!items.length) {
      console.log(`\n  ${query ? t('Nothing like that was tried before.') : t('Nothing rejected or abandoned found.')}\n`);
      return;
    }
    console.log(`\n  ${pc.bold(t('Tried before'))}${query ? pc.dim(` · ${query}`) : ''}\n`);
    for (const r of items) {
      console.log(`  ${pc.yellow('↺')} ${r.title}  ${pc.dim([r.date, t(r.source), r.ref].filter(Boolean).join(' · '))}`);
      if (r.why) console.log(`    ${pc.dim(r.why.split(/\r?\n/).filter(Boolean).slice(0, 3).join(' '))}`);
    }
    console.log('');
  });

async function stdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

cli
  .command('seen [error]', 'Has this bug been fixed before? Pass the error, or pipe it: npm test 2>&1 | memory-project seen')
  .option('--dir <dir>', 'Project folder', { default: '.' })
  .option('--json', 'Print the answer as JSON')
  .option('--lang <lang>', 'en or ru')
  .action(async (error: string | undefined, opts: { dir: string; json?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    const text = error ?? (await stdin());
    if (!text.trim()) {
      console.error(pc.red(`\n  ${t('Give the error text, or pipe it in.')}\n`));
      process.exitCode = 1;
      return;
    }
    const { signals, hits } = await seen(opts.dir, text);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ signals, hits }, null, 2)}\n`);
      return;
    }
    console.log(`\n  ${pc.dim(signals.message)}`);
    if (!hits.length) {
      console.log(`\n  ${t('Nothing like it in the history.')}\n`);
      return;
    }
    console.log(`\n  ${pc.bold(t('Seen before'))}\n`);
    for (const h of hits) {
      const head =
        h.kind === 'commit' ? `${pc.cyan(h.ref)} ${h.title}  ${pc.dim(`${h.date} · ${h.author}`)}` : `${h.title}  ${pc.dim(h.ref)}`;
      console.log(`  ${head}`);
      console.log(`    ${pc.dim(h.because.map(tw).join(' · '))}`);
    }
    console.log(pc.dim(`\n  ${t('A guess from matching words and files: open the commit before you trust it.')}\n`));
  });

cli
  .command('fence [dir]', "Chesterton's fence: warn about WHY, HACK and @decision comments your changes delete")
  .option('--staged', 'Look at what is staged (for the pre-commit hook) instead of all changes')
  .option('--strict', 'Exit with code 1 when a fence comes down')
  .option('--lang <lang>', 'en or ru')
  .action(async (dir: string | undefined, opts: { staged?: boolean; strict?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    try {
      const found = await fences(dir ?? '.', { staged: opts.staged });
      if (!found.length) return;
      console.log(`\n  ${pc.yellow(t('These changes remove reasons someone wrote down:'))}\n`);
      for (const f of found) {
        const who = [f.author, f.date].filter(Boolean).join(', ');
        console.log(`  ${pc.yellow(f.marker)} ${f.text}`);
        console.log(
          `    ${pc.dim(`${f.file}:${f.line}${who ? ` · ${who}` : ''}${f.fileDeleted ? ` · ${t('the file is deleted')}` : ''}`)}`,
        );
      }
      console.log(pc.dim(`\n  ${t('Fine if the reason is gone. If not, keep the comment, or say why in the commit message.')}\n`));
      if (opts.strict) process.exitCode = 1;
    } catch (err) {
      console.error(pc.red(`\n  ${(err as Error).message}\n`));
      process.exitCode = 1;
    }
  });

cli
  .command('hook <action> [dir]', 'install or uninstall the pre-commit hook that runs fence')
  .option('--strict', 'Block the commit instead of only warning')
  .option('--lang <lang>', 'en or ru')
  .action(async (action: string, dir: string | undefined, opts: { strict?: boolean; lang?: string }) => {
    setLang(detectLang(opts.lang));
    try {
      if (action === 'install')
        console.log(`\n  ${pc.green('✓')} ${t('Hook written to')} ${pc.cyan(await installHook(dir ?? '.', opts))}\n`);
      else if (action === 'uninstall') {
        const file = await uninstallHook(dir ?? '.');
        console.log(`\n  ${file ? `${pc.green('✓')} ${t('Hook removed from')} ${pc.cyan(file)}` : t('No memory-project hook found.')}\n`);
      } else throw new Error(`${action}? use install or uninstall`);
    } catch (err) {
      console.error(pc.red(`\n  ${(err as Error).message}\n`));
      process.exitCode = 1;
    }
  });

cli
  .command(
    'diff [dir]',
    'What this branch changes in the project memory, for a pull request: decisions, broken things, product surface, personal data',
  )
  .option('--base <ref>', 'Branch to compare with (default: origin/main, origin/master, main or master)')
  .option('--markdown', 'Print a pull request comment')
  .option('--json', 'Print the answer as JSON')
  .option('--fail-on-broken', 'Exit 1 when the branch breaks something')
  .option('--lang <lang>', 'en or ru')
  .action(
    async (dir: string | undefined, opts: { base?: string; markdown?: boolean; json?: boolean; failOnBroken?: boolean; lang?: string }) => {
      setLang(detectLang(opts.lang));
      try {
        const d = await graphDiff(dir ?? '.', opts);
        if (opts.json) console.log(JSON.stringify(d, null, 2));
        else if (opts.markdown) console.log(diffMarkdown(d));
        else
          console.log(
            isEmpty(d) ? `\n  ${t('Nothing changed in the project memory.')}\n` : `\n${diffMarkdown(d).split('\n').slice(2).join('\n')}`,
          );
        if (opts.failOnBroken && (d.broken.length || d.contracts.length)) process.exitCode = 1;
      } catch (err) {
        console.error(pc.red(`\n  ${(err as Error).message}\n`));
        process.exitCode = 1;
      }
    },
  );

cli
  .command('mcp [dir]', 'MCP server over stdio for AI agents: claude mcp add memory-project -- npx -y memory-project mcp')
  .action((dir: string | undefined) => serveMcp(dir ?? '.', version));

cli
  .command('context [target]', 'What to know before touching the project, a folder or a file, as Markdown for an AI agent or a new person')
  .option('--dir <dir>', 'Project folder', { default: '.' })
  .option('--shared <dir>', 'Repo that keeps rules shared by all projects')
  .option('--lang <lang>', 'en or ru')
  .action(async (target: string | undefined, opts: { dir: string; shared?: string }) => {
    try {
      console.log(await context(target, opts));
    } catch (err) {
      console.error(pc.red(`\n  ${(err as Error).message}\n`));
      process.exitCode = 1;
    }
  });

cli
  .command(
    'rules [action] [...dirs]',
    'Project rules for people and AI tools: list, import (from CLAUDE.md, AGENTS.md, .cursor/rules…), sync (write them back)',
  )
  .option('--shared <dir>', 'Repo that keeps rules shared by all projects')
  .option('--claude-memory', "import: also read Claude Code's memory for this folder (~/.claude/projects/…/memory)")
  .option('--dry', 'import: only show what would be written')
  .option('--target <list>', `sync: where to write, comma separated: ${Object.keys(TARGETS).join(', ')}`)
  .option('--check', 'sync: write nothing, exit 1 if the files are out of date (for CI)')
  .option('--lang <lang>', 'en or ru')
  .action(
    async (
      action: string | undefined,
      dirs: string[],
      opts: { shared?: string; claudeMemory?: boolean; dry?: boolean; target?: string; check?: boolean; lang?: string },
    ) => {
      setLang(detectLang(opts.lang));
      try {
        // `rules ../api` means list the rules there
        if (action && !['list', 'import', 'sync'].includes(action)) {
          dirs = [action, ...dirs];
          action = 'list';
        }
        const roots = dirsOf(dirs).map((d) => resolve(d));
        if (!action || action === 'list') {
          const root = roots[0];
          const rules = loadRules(root, sharedDir(root, opts.shared));
          if (!rules.length) {
            console.log(`\n  ${t('No rules in docs/rules yet. Start with: memory-project rules import')}\n`);
            return;
          }
          let topic = '';
          console.log('');
          for (const r of rules) {
            const head = `${r.topic}${r.level === 'org' ? ` ${pc.dim(`(${t('all projects')})`)}` : ''}`;
            if (head !== topic) console.log(`  ${pc.bold(head)}`);
            topic = head;
            console.log(`    · ${r.applies ? pc.cyan(`${r.applies.join(', ')}: `) : ''}${r.text.split('\n')[0]}`);
          }
          console.log(pc.dim(`\n  ${rules.length} ${t('rules')}\n`));
        } else if (action === 'import') {
          const byRepo = new Map<string, Rule[]>();
          const names = new Map<string, string>();
          for (const root of roots) {
            const name = basename(root);
            names.set(name, root);
            byRepo.set(name, await collectRules(root, { claudeMemory: opts.claudeMemory }));
          }
          // repos side by side in one folder: Claude's memory for that folder is about all of them
          const parent = dirname(roots[0]);
          const shared = opts.claudeMemory && roots.length > 1 && roots.every((r) => dirname(r) === parent) ? memoryRules(parent) : [];
          if (shared.length) byRepo.set(ALL, shared);
          const { rules, conflicts } = mergeRules(byRepo, roots.length > 1);
          for (const r of rules) if (r.repos.includes(ALL)) r.level = 'org';
          const found = [...byRepo.values()].reduce((n, r) => n + r.length, 0);
          if (!found) {
            console.log(`\n  ${t('No rules found: no CLAUDE.md, AGENTS.md, .cursor/rules or copilot instructions.')}\n`);
            return;
          }
          const plan = planImport(rules, names, opts.shared && resolve(opts.shared));
          console.log(
            `\n  ${t('rules found')}: ${found}, ${t('after merging duplicates')}: ${rules.length}${rules.some((r) => r.level === 'org') ? `, ${t('shared by all repos')}: ${rules.filter((r) => r.level === 'org').length}` : ''}`,
          );
          for (const p of plan)
            console.log(`    ${opts.dry ? '·' : pc.green('✓')} ${shown(p.file)}  ${pc.dim(`${p.content.split('\n- ').length - 1}`)}`);
          if (rules.some((r) => r.level === 'org') && !opts.shared)
            console.log(pc.dim(`\n  ${t('Rules every repo has were copied to each. Keep them in one place with --shared <dir>.')}`));
          if (conflicts.length) {
            console.log(`\n  ${pc.yellow(t('These rules contradict each other:'))}`);
            for (const c of conflicts)
              console.log(`    · ${c.a.text.split('\n')[0]} ${pc.dim(c.a.source)}\n      ${c.b.text.split('\n')[0]} ${pc.dim(c.b.source)}`);
          }
          if (!opts.dry) {
            writePlan(plan);
            console.log(pc.dim(`\n  ${t('Edit them in docs/rules, then: memory-project rules sync')}`));
          }
          console.log('');
        } else if (action === 'sync') {
          const targets = opts.target?.split(',').map((x) => x.trim()) as Target[] | undefined;
          const bad = targets?.find((x) => !(x in TARGETS));
          if (bad) throw new Error(`${bad}? use ${Object.keys(TARGETS).join(', ')}`);
          let stale = false;
          console.log('');
          for (const root of roots) {
            for (const r of await sync(root, { shared: opts.shared, targets, check: opts.check })) {
              const file = shown(r.file);
              if (r.changed) stale = true;
              console.log(
                `  ${r.changed ? (opts.check ? pc.red('✗') : pc.green('✓')) : pc.dim('=')} ${file}${r.changed ? (opts.check ? ` ${pc.red(t('out of date'))}` : '') : pc.dim(` ${t('up to date')}`)}`,
              );
            }
          }
          console.log('');
          if (opts.check && stale) process.exitCode = 1;
        } else throw new Error(`${action}? use list, import or sync`);
      } catch (err) {
        console.error(pc.red(`\n  ${(err as Error).message}\n`));
        process.exitCode = 1;
      }
    },
  );

cli.help();
cli.version(version);
cli.parse();
