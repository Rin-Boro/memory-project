import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matcher, readJson, readText, type Context } from '../context.js';
import { compareVersions, minVersion } from '../semver.js';

// A decision rests on assumptions. Written in a form a machine can check, they tell when the decision
// should be looked at again:
//
//   assumes:
//     - "!redux"                      the package is not used
//     - "react >= 19"                 a dependency's version
//     - "node >= 20"                  engines.node or .nvmrc
//     - "files src/store/** < 10"     how many files match
//     - "lines src/store/** < 2000"   how many lines they have together
//     - "users < 10k"                 anything else: a person checks it
export interface Check {
  text: string;
  // null when only a person can tell
  ok: boolean | null;
  actual?: string;
}

const OPS: Record<string, (a: number, b: number) => boolean> = {
  '>=': (a, b) => a >= b,
  '>': (a, b) => a > b,
  '<=': (a, b) => a <= b,
  '<': (a, b) => a < b,
  '=': (a, b) => a === b,
  '==': (a, b) => a === b,
};

function version(ctx: Context, pkg: string): string | undefined {
  if (pkg === 'node') {
    const engines = (ctx.pkg?.engines as Record<string, string> | undefined)?.node;
    const nvmrc = existsSync(join(ctx.root, '.nvmrc')) ? readFileSync(join(ctx.root, '.nvmrc'), 'utf8').trim() : undefined;
    return (engines && minVersion(engines)) ?? (nvmrc && minVersion(nvmrc)) ?? undefined;
  }
  const installed = readJson<{ version?: string }>(join(ctx.root, 'node_modules', pkg, 'package.json'))?.version;
  return installed ?? (ctx.deps[pkg] ? minVersion(ctx.deps[pkg]) : undefined);
}

const number = (s: string) => {
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(s);
  return m ? Number(m[1]) * (m[2]?.toLowerCase() === 'k' ? 1e3 : m[2]?.toLowerCase() === 'm' ? 1e6 : 1) : NaN;
};

export function checkAssumption(ctx: Context, raw: string): Check {
  const text = raw.trim();
  const not = /^(?:!|no\s+)(@?[\w./-]+)$/i.exec(text);
  if (not) {
    const used = not[1] in ctx.deps;
    return { text, ok: !used, actual: used ? `${not[1]} ${ctx.deps[not[1]]} is a dependency` : undefined };
  }
  const count = /^(files|lines)\s+(\S+)\s*(>=|<=|==|=|>|<)\s*(\S+)$/i.exec(text);
  if (count) {
    const [, what, glob, op, want] = count;
    const files = ctx.files.filter(matcher([glob]));
    const n = what.toLowerCase() === 'files' ? files.length : files.reduce((sum, f) => sum + readText(ctx, f).split('\n').length, 0);
    const limit = number(want);
    if (Number.isNaN(limit)) return { text, ok: null };
    return { text, ok: OPS[op](n, limit), actual: `${n} ${what.toLowerCase()}` };
  }
  const dep = /^(@?[\w./-]+)\s*(>=|<=|==|=|>|<)\s*v?(\d+(?:\.\d+){0,2})$/.exec(text);
  if (dep) {
    const [, pkg, op, want] = dep;
    const have = version(ctx, pkg);
    if (!have) return { text, ok: false, actual: `${pkg} is not a dependency` };
    return { text, ok: OPS[op](compareVersions(have, want), 0), actual: `${pkg} ${have}` };
  }
  return { text, ok: null };
}
