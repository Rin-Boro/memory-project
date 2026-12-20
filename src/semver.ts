// just enough semver for "is react 20 yet": no prereleases, no ranges beyond their lower bound

function parts(v: string): number[] {
  return v
    .replace(/^[^\d]*/, '')
    .split(/[.-]/)
    .slice(0, 3)
    .map((p) => Number.parseInt(p, 10) || 0);
}

export function compareVersions(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

// '^18.2.0' → '18.2.0', '>=20 <22' → '20'; a git url or a tag gives nothing
export function minVersion(range: string): string | undefined {
  const m = /(\d+(?:\.\d+){0,2})/.exec(range);
  return m && !/[/:]/.test(range) ? m[1] : undefined;
}
