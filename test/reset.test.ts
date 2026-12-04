import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RESET_MARKER, applyPendingReset, refusalReason, writeResetMarker } from '../src/main/setup/reset';

const roots: string[] = [];
function world() {
  const root = mkdtempSync(join(tmpdir(), 'brian-reset-'));
  roots.push(root);
  const home = join(root, 'home');
  const appData = join(home, 'Library', 'Application Support');
  const userData = join(appData, 'Brian');
  mkdirSync(join(userData, 'claude-accounts', 'acct1'), { recursive: true });
  mkdirSync(join(userData, 'worktrees', 'w1'), { recursive: true });
  writeFileSync(join(userData, 'harness.db'), 'db');
  writeFileSync(join(userData, 'harness.db-wal'), 'wal');
  writeFileSync(join(userData, 'claude-accounts', 'acct1', '.credentials.json'), '{}');
  writeFileSync(join(userData, 'SingletonLock'), 'lock');
  // The user's own CLI login, outside the data folder, and a link to it from inside.
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', 'settings.json'), '{}');
  symlinkSync(join(home, '.claude'), join(userData, 'link-to-claude'));
  return { root, home, appData, userData };
}
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('full reset', () => {
  it('does nothing without a marker', () => {
    const w = world();
    expect(applyPendingReset({ userDataDir: w.userData, appDataDir: w.appData, overrideDir: null, home: w.home })).toEqual({ kind: 'none' });
    expect(existsSync(join(w.userData, 'harness.db'))).toBe(true);
  });

  it("empties Brian's own data folder (inside app data), keeps the singleton lock, and never follows links out", () => {
    const w = world();
    writeResetMarker(w.userData);
    const lines: string[] = [];
    const out = applyPendingReset({ userDataDir: w.userData, appDataDir: w.appData, overrideDir: null, home: w.home, log: (l) => lines.push(l) });
    expect(out.kind).toBe('reset');
    expect(readdirSync(w.userData)).toEqual(['SingletonLock']);
    // ~/.claude (the link's target) is untouched.
    expect(existsSync(join(w.home, '.claude', 'settings.json'))).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Brian: reset .* removed 5 entries$/);
  });

  it('refuses a marker that names another folder, deletes it, and touches nothing', () => {
    const w = world();
    const other = join(w.appData, 'something-else');
    mkdirSync(other);
    writeFileSync(join(other, 'precious.txt'), 'keep me');
    // A marker in Brian's folder that names a foreign path…
    writeResetMarker(other);
    rmSync(join(other, RESET_MARKER));
    writeFileSync(join(w.userData, RESET_MARKER), JSON.stringify({ version: 1, nonce: 'a'.repeat(32), path: other, requestedAt: 1 }));
    const out = applyPendingReset({ userDataDir: w.userData, appDataDir: w.appData, overrideDir: null, home: w.home });
    expect(out).toMatchObject({ kind: 'refused' });
    expect(existsSync(join(w.userData, RESET_MARKER))).toBe(false);
    expect(existsSync(join(w.userData, 'harness.db'))).toBe(true);
    expect(existsSync(join(w.userData, 'claude-accounts', 'acct1', '.credentials.json'))).toBe(true);
    expect(existsSync(join(other, 'precious.txt'))).toBe(true);
  });

  it('refuses a data folder outside app data unless it is the BRIAN_USER_DATA override', () => {
    const w = world();
    const elsewhere = join(w.root, 'projects', 'mine');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, 'work.txt'), 'x');
    writeResetMarker(elsewhere);
    expect(applyPendingReset({ userDataDir: elsewhere, appDataDir: w.appData, overrideDir: null, home: w.home })).toMatchObject({ kind: 'refused' });
    expect(readdirSync(elsewhere)).toEqual(['work.txt']);
    writeResetMarker(elsewhere);
    expect(applyPendingReset({ userDataDir: elsewhere, appDataDir: w.appData, overrideDir: elsewhere, home: w.home }).kind).toBe('reset');
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('refuses a malformed marker', () => {
    const w = world();
    writeFileSync(join(w.userData, RESET_MARKER), '{"path": "/"}');
    expect(applyPendingReset({ userDataDir: w.userData, appDataDir: w.appData, overrideDir: null, home: w.home })).toMatchObject({
      kind: 'refused',
      reason: 'the marker is malformed',
    });
    expect(existsSync(join(w.userData, 'harness.db'))).toBe(true);
  });

  it('never empties the home folder, a root, the app-data folder itself, or a symbolic link, even as the override', () => {
    const w = world();
    const opts = (overrideDir: string | null) => ({ appDataDir: w.appData, overrideDir, home: w.home });
    expect(refusalReason(w.home, opts(w.home))).toMatch(/home folder/);
    expect(refusalReason(w.root, opts(w.root))).toMatch(/home folder/);
    expect(refusalReason('/', opts('/'))).toMatch(/root/);
    expect(refusalReason(w.appData, opts(null))).toMatch(/app-data folder itself/);
    const link = join(w.appData, 'linked');
    symlinkSync(join(w.root, 'home', '.claude'), link);
    expect(refusalReason(link, opts(null))).toMatch(/symbolic link/);
    expect(refusalReason(w.userData, opts(null))).toBeNull();
    // A home-folder marker is refused and nothing in it is touched.
    writeResetMarker(w.home);
    expect(applyPendingReset({ userDataDir: w.home, ...opts(w.home) }).kind).toBe('refused');
    expect(existsSync(join(w.home, '.claude', 'settings.json'))).toBe(true);
  });
});
