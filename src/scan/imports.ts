import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { readText, sourceFiles, type Context } from '../context.js';
import type { GraphBuilder } from '../model.js';

export interface Imports {
  // file → local files it imports
  local: Map<string, string[]>;
  // file → packages it imports (only the ones package.json declares)
  packages: Map<string, string[]>;
  // a specifier written in one file → the project file it means, aliases included
  resolve: (from: string, spec: string) => string | undefined;
}

// compiler options of the nearest tsconfig.json or jsconfig.json, for aliases like @/lib
function optionsFor(root: string) {
  const byDir = new Map<string, ts.CompilerOptions>();
  const read = (file: string): ts.CompilerOptions => {
    const { config } = ts.readConfigFile(file, ts.sys.readFile);
    if (!config) return {};
    const parsed = ts.parseJsonConfigFileContent({ ...config, files: [], include: [] }, ts.sys, dirname(file), undefined, file);
    let options = parsed.options;
    // Vite's solution-style tsconfig keeps paths in the configs it references
    if (!options.paths) {
      for (const ref of parsed.projectReferences ?? []) {
        const path = existsSync(ref.path) && !ref.path.endsWith('.json') ? join(ref.path, 'tsconfig.json') : ref.path;
        const sub = existsSync(path) ? read(path) : {};
        if (sub.paths) {
          options = { ...options, paths: sub.paths, baseUrl: sub.baseUrl, pathsBasePath: sub.pathsBasePath };
          break;
        }
      }
    }
    return options;
  };
  return (file: string): ts.CompilerOptions => {
    const dir = dirname(file);
    const cached = byDir.get(dir);
    if (cached) return cached;
    let options: ts.CompilerOptions = {};
    for (let d = dir; ; d = dirname(d)) {
      const config = [join(d, 'tsconfig.json'), join(d, 'jsconfig.json')].find((f) => existsSync(f));
      if (config) {
        options = read(config);
        break;
      }
      if (d === root || dirname(d) === d) break;
    }
    const mr = options.moduleResolution;
    if (!mr || mr === ts.ModuleResolutionKind.Classic) options = { ...options, moduleResolution: ts.ModuleResolutionKind.Bundler };
    options = { ...options, allowJs: true };
    byDir.set(dir, options);
    return options;
  };
}

// '@scope/pkg/sub' → '@scope/pkg', 'pkg/sub' → 'pkg'
function packageName(spec: string): string | undefined {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return undefined;
  const parts = spec.split('/');
  return spec.startsWith('@') ? (parts.length > 1 ? `${parts[0]}/${parts[1]}` : undefined) : parts[0];
}

export function scanImports(ctx: Context): Imports {
  const files = sourceFiles(ctx);
  const known = new Set(files);
  const optionsOf = optionsFor(ctx.root);
  const cache = ts.createModuleResolutionCache(ctx.root, (s) => s.toLowerCase());
  let real = ctx.root;
  try {
    real = realpathSync.native(ctx.root);
  } catch {}
  const fromRoot = (file: string) => {
    const rel = relative(ctx.root, file);
    return (rel.startsWith('..') && real !== ctx.root ? relative(real, file) : rel).replace(/\\/g, '/');
  };
  const resolve = (from: string, spec: string): string | undefined => {
    const abs = join(ctx.root, from);
    const hit = ts.resolveModuleName(spec, abs, optionsOf(abs), ts.sys, cache).resolvedModule;
    if (!hit || hit.isExternalLibraryImport) return undefined;
    let rel = fromRoot(hit.resolvedFileName);
    if (!known.has(rel)) rel = rel.replace(/\.d\.(m|c)?ts$/, (_, k: string | undefined) => `.${k ?? ''}js`);
    return known.has(rel) ? rel : undefined;
  };
  const local = new Map<string, string[]>();
  const packages = new Map<string, string[]>();
  for (const file of files) {
    const deps = new Set<string>();
    const pkgs = new Set<string>();
    for (const ref of ts.preProcessFile(readText(ctx, file), true, true).importedFiles) {
      const pkg = packageName(ref.fileName);
      if (pkg && pkg in ctx.deps) {
        pkgs.add(pkg);
        continue;
      }
      const rel = resolve(file, ref.fileName);
      if (rel && rel !== file) deps.add(rel);
    }
    local.set(file, [...deps]);
    packages.set(file, [...pkgs]);
  }
  return { local, packages, resolve };
}

export function fileNode(g: GraphBuilder, file: string) {
  if (g.has(`file:${file}`)) return;
  g.node({ id: `file:${file}`, kind: 'file', layer: 'architecture', label: file.split('/').pop()!, file });
  // folders form the skeleton the files hang on, like a tree pulled apart by the layout
  let child = `file:${file}`;
  const parts = file.split('/');
  for (let i = parts.length - 1; i > 0; i--) {
    const dir = parts.slice(0, i).join('/');
    const id = `dir:${dir}`;
    const existed = g.has(id);
    if (!existed) g.node({ id, kind: 'folder', layer: 'architecture', label: `${parts[i - 1]}/`, file: dir });
    g.edge(id, child, 'contains');
    if (existed) return;
    child = id;
  }
  g.edge('repo', child, 'contains');
}

export function addImports(g: GraphBuilder, ctx: Context, imports: Imports, repo?: string) {
  g.node({ id: 'repo', kind: 'repo', layer: 'architecture', label: repo ?? ctx.name, file: '' });
  for (const file of sourceFiles(ctx)) fileNode(g, file);
  for (const [file, deps] of imports.local) for (const dep of deps) g.edge(`file:${file}`, `file:${dep}`, 'imports');
  for (const [file, pkgs] of imports.packages) {
    for (const pkg of pkgs) {
      g.node({ id: `pkg:${pkg}`, kind: 'package', layer: 'architecture', label: pkg, meta: { version: ctx.deps[pkg] } });
      g.edge(`file:${file}`, `pkg:${pkg}`, 'uses');
    }
  }
}

// files a page reaches through its imports, near ones first: a page's own client components,
// the helper that wraps fetch. Depth keeps a shared navbar from pulling in the whole app
export function reachable(imports: Imports, from: string, depth: number): string[] {
  const seen = new Set([from]);
  let frontier = [from];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const f of frontier)
      for (const dep of imports.local.get(f) ?? []) {
        if (seen.has(dep)) continue;
        seen.add(dep);
        next.push(dep);
      }
    frontier = next;
  }
  return [...seen];
}
