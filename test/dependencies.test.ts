import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** The keys of npm `overrides`, a nested one written `parent > package` (its `.` key is the parent itself). */
function overrideKeys(overrides: Record<string, unknown>, parent?: string): string[] {
  return Object.entries(overrides).flatMap(([key, value]) => {
    const name = key === '.' && parent ? parent : parent ? `${parent} > ${key}` : key;
    return typeof value === 'object' && value !== null ? overrideKeys(value as Record<string, unknown>, name) : [name];
  });
}

/** The first cell of each row of the table under `## Overrides` in docs/dependencies.md. */
function documentedOverrides(md: string): string[] {
  const section = md.split(/^## /m).find((s) => s.startsWith('Overrides\n')) ?? '';
  return section
    .split('\n')
    .map((line) => /^\| `([^`]+)` \|/.exec(line)?.[1])
    .filter((key): key is string => key !== undefined);
}

describe('dependency overrides', () => {
  it('are each listed in docs/dependencies.md with the reason and when to remove them, and nothing else is', () => {
    const manifest = JSON.parse(read('package.json')) as { overrides?: Record<string, unknown> };
    const keys = overrideKeys(manifest.overrides ?? {}).sort();
    expect(documentedOverrides(read('docs/dependencies.md')).sort()).toEqual(keys);
  });

  it('reads nested overrides as parent > package', () => {
    expect(overrideKeys({ tar: '^8', '@electron/rebuild': { 'node-gyp': '^13', '.': '^4' } })).toEqual([
      'tar',
      '@electron/rebuild > node-gyp',
      '@electron/rebuild',
    ]);
  });
});
