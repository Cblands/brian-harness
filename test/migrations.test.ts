import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../src/main/db/db';

/**
 * Migrations are append-only: a database that has already applied a migration never runs it again,
 * so editing a shipped file would leave existing installs with a different schema from new ones.
 * Each shipped file is pinned by its SHA-256 in test/fixtures/migrations.sha256 (the format
 * `shasum -a 256` writes). A new migration adds a line there; an existing line never changes.
 */
const DIR = join(__dirname, '..', 'src', 'main', 'db', 'migrations');
const pinned = new Map(
  readFileSync(join(__dirname, 'fixtures', 'migrations.sha256'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line): [string, string] => {
      const [hash, name] = line.split(/\s+/);
      return [name!, hash!];
    }),
);
const onDisk = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();

describe('migrations', () => {
  it('are numbered without gaps and all registered, in order', () => {
    expect(onDisk.map((f) => Number(f.slice(0, 3)))).toEqual(onDisk.map((_, i) => i + 1));
    expect(MIGRATIONS).toHaveLength(onDisk.length);
    expect(MIGRATIONS).toEqual(onDisk.map((f) => readFileSync(join(DIR, f), 'utf8')));
  });

  it('match their pinned hashes: a shipped migration is never edited', () => {
    const changed = onDisk.filter(
      (f) =>
        pinned.has(f) &&
        createHash('sha256')
          .update(readFileSync(join(DIR, f)))
          .digest('hex') !== pinned.get(f),
    );
    expect(changed).toEqual([]);
  });

  it('are all pinned', () => {
    expect(onDisk.filter((f) => !pinned.has(f))).toEqual([]);
  });
});
