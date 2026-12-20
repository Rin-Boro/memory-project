import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import picomatch from 'picomatch';
import ts from 'typescript';
import { run } from './exec.js';

export interface PackageJson {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [key: string]: unknown;
}

export interface Context {
  root: string;
  name: string;
  pkg: PackageJson | null;
  deps: Record<string, string>;
  git: boolean;
  // project files, relative with forward slashes; gitignore respected in a git repo
  files: string[];
  cache: Map<string, unknown>;
}

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.git',
  '.turbo',
  '.vercel',
  'venv',
  '.venv',
  '__pycache__',
]);
// code nobody reads by hand: lockfiles, bundles, generated clients
const GENERATED = /(^|\/)(__generated__|generated)\/|\.generated\.|\.min\.(js|css)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
export const SOURCE_RE = /\.(m|c)?(j|t)sx?$/;
export const TEST_RE = /(\.|\/|_)(test|spec)\.(m|c)?(j|t)sx?$|(^|\/)(__tests__|test|tests|e2e)\//;

export function readJson<T = unknown>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, join(dir, e.name), out);
    } else if (e.isFile()) out.push(relative(root, join(dir, e.name)).split(sep).join('/'));
  }
  return out;
}

export async function createContext(root: string): Promise<Context> {
  const pkg = readJson<PackageJson>(join(root, 'package.json'));
  const deps = { ...pkg?.peerDependencies, ...pkg?.devDependencies, ...pkg?.dependencies };
  const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd: root });
  const git = top.code === 0;
  let files: string[];
  if (git) {
    const r = await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root });
    files = [...new Set(r.stdout.split('\0').filter(Boolean))].filter((f) => existsSync(join(root, f)));
  } else files = walk(root);
  files = files.filter((f) => !GENERATED.test(f) && !f.split('/').some((p) => SKIP_DIRS.has(p)));
  // a name left over from a starter template says less than the folder it lives in
  const starter = !pkg?.name || /^(vite[-_].*|my-app|app|react-app|next-app|nextjs|vite-project|project|template)$/i.test(pkg.name);
  return { root, name: starter ? basename(root) : pkg!.name!, pkg, deps, git, files, cache: new Map() };
}

const MAX_READ = 1024 * 1024;

export function readText(ctx: Context, file: string): string {
  const key = `text:${file}`;
  let text = ctx.cache.get(key) as string | undefined;
  if (text === undefined) {
    try {
      const buf = readFileSync(join(ctx.root, file));
      text = buf.length > MAX_READ || buf.includes(0) ? '' : buf.toString('utf8');
    } catch {
      text = '';
    }
    ctx.cache.set(key, text);
  }
  return text;
}

export function sourceFiles(ctx: Context): string[] {
  return ctx.files.filter((f) => SOURCE_RE.test(f) && !f.endsWith('.d.ts'));
}

// one parse per file, shared by every scanner that walks the AST
export function parse(ctx: Context, file: string): ts.SourceFile {
  const key = `ast:${file}`;
  let sf = ctx.cache.get(key) as ts.SourceFile | undefined;
  if (!sf) {
    const kind = /x$/.test(file) ? ts.ScriptKind.TSX : /\.(m|c)?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    sf = ts.createSourceFile(file, readText(ctx, file), ts.ScriptTarget.Latest, true, kind);
    ctx.cache.set(key, sf);
  }
  return sf;
}

export function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

export function matcher(globs: string[]): (file: string) => boolean {
  if (!globs.length) return () => false;
  const m = picomatch(
    globs.flatMap((g) => [g, `${g.replace(/\/+$/, '')}/**`]),
    { dot: true },
  );
  return (file) => m(file);
}

// the string a node stands for when it's a literal: 'x', "x" or `x` without substitutions
export function literal(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

// `/api/users/${id}` → /api/users/:id, so a call can still be matched to its route
export function urlOf(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  const lit = literal(node);
  if (lit !== undefined) return lit;
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) out += `:param${span.literal.text}`;
    return out;
  }
  return undefined;
}
