import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/main/db/db';

const MAIN = join(__dirname, '..', 'src', 'main');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.ts$/.test(name) ? [path] : [];
  });
}

describe('prepared statements', () => {
  it('compiles a statement text once and hands back the same statement after that', () => {
    const db = openDatabase(':memory:');
    const first = db.prepare('SELECT value FROM settings WHERE key = ?');
    expect(db.prepare('SELECT value FROM settings WHERE key = ?')).toBe(first);
    expect(db.prepare('SELECT key FROM settings WHERE key = ?')).not.toBe(first);
  });

  it('gives each call its own rows from a shared statement', () => {
    const db = openDatabase(':memory:');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    const add = () => db.prepare('INSERT INTO t (name) VALUES (?)');
    add().run('a');
    add().run('b');
    const byName = (name: string) => db.prepare('SELECT id FROM t WHERE name = ?').get(name) as { id: number } | undefined;
    expect([byName('a')?.id, byName('b')?.id, byName('c')]).toEqual([1, 2, undefined]);
    expect(db.prepare('SELECT name FROM t ORDER BY id').all()).toEqual([{ name: 'a' }, { name: 'b' }]);
  });

  it('keeps working when the schema changes under a kept statement', () => {
    const db = openDatabase(':memory:');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    const all = () => db.prepare('SELECT * FROM t').all();
    db.prepare('INSERT INTO t (name) VALUES (?)').run('a');
    expect(all()).toEqual([{ id: 1, name: 'a' }]);
    db.exec('ALTER TABLE t ADD COLUMN size INTEGER');
    expect(all()).toEqual([{ id: 1, name: 'a', size: null }]);
  });

  it('does not keep statements without limit', () => {
    const db = openDatabase(':memory:');
    const first = db.prepare('SELECT 0 AS n');
    for (let n = 1; n <= 1000; n++) expect(db.prepare(`SELECT ${n} AS n`).get()).toEqual({ n });
    // The store was emptied on the way, so this text is compiled again.
    expect(db.prepare('SELECT 0 AS n')).not.toBe(first);
    expect(db.prepare('SELECT 0 AS n').get()).toEqual({ n: 0 });
  });

  it('is safe to share: no code changes how a statement returns its rows or leaves one open', () => {
    // `pluck`, `raw`, `expand` and `safeIntegers` change a statement for good, and an `iterate` that
    // is not run to its end leaves it busy. Either would reach the next caller of the same text.
    const uses = sources(MAIN).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, n) => (/\.(pluck|raw|expand|safeIntegers|iterate)\(/.test(line) ? [`${relative(MAIN, path)}:${n + 1}`] : [])),
    );
    expect(uses).toEqual([]);
  });
});
