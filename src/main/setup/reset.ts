import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';

/**
 * Full reset. Settings writes a marker into Brian's own data folder and
 * relaunches; the next start empties that folder before anything opens it. The marker names the
 * folder it was written for, and a folder is only ever emptied when it is Brian's own: the marker's
 * path equals the current data folder, and that folder is inside the OS app-data folder or is the
 * explicit BRIAN_USER_DATA override. Anything else is refused and the marker deleted.
 */
export const RESET_MARKER = '.reset-requested';

/** Chromium's process-singleton files (taken before the reset runs; they hold no data). */
const KEEP = new Set([RESET_MARKER, 'SingletonLock', 'SingletonSocket', 'SingletonCookie']);

export interface ResetMarker {
  version: 1;
  nonce: string;
  path: string;
  requestedAt: number;
}

export type ResetOutcome = { kind: 'none' } | { kind: 'reset'; removed: string[] } | { kind: 'refused'; reason: string };

export function writeResetMarker(userDataDir: string, now = Date.now()): ResetMarker {
  const marker: ResetMarker = { version: 1, nonce: randomBytes(16).toString('hex'), path: resolve(userDataDir), requestedAt: now };
  writeFileSync(join(userDataDir, RESET_MARKER), JSON.stringify(marker), { mode: 0o600 });
  return marker;
}

function readMarker(file: string): ResetMarker | null {
  try {
    const m = JSON.parse(readFileSync(file, 'utf8')) as Partial<ResetMarker>;
    if (m.version !== 1 || typeof m.path !== 'string' || !isAbsolute(m.path) || typeof m.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(m.nonce)) return null;
    return m as ResetMarker;
  } catch {
    return null;
  }
}

const inside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
};

/** Why `dir` may not be emptied, or null when it is Brian's own data folder. */
export function refusalReason(dir: string, opts: { appDataDir: string; overrideDir: string | null; home?: string }): string | null {
  const target = resolve(dir);
  const home = resolve(opts.home ?? homedir());
  if (target === parse(target).root) return 'it is a filesystem root';
  if (target === home || inside(target, home)) return 'it is your home folder or contains it';
  if (resolve(opts.appDataDir) === target) return 'it is the app-data folder itself';
  const isOverride = !!opts.overrideDir && resolve(opts.overrideDir) === target;
  if (!isOverride && !inside(resolve(opts.appDataDir), target)) return 'it is outside the app-data folder and not BRIAN_USER_DATA';
  try {
    if (lstatSync(target).isSymbolicLink()) return 'it is a symbolic link';
  } catch {
    return 'it does not exist';
  }
  return null;
}

/**
 * Runs at startup before the database opens. No marker: nothing happens. A marker for this folder:
 * every entry except the marker (and Chromium's singleton lock) is removed, then the marker.
 */
export function applyPendingReset(opts: {
  userDataDir: string;
  appDataDir: string;
  overrideDir: string | null;
  home?: string;
  log?(line: string): void;
}): ResetOutcome {
  const dir = resolve(opts.userDataDir);
  const file = join(dir, RESET_MARKER);
  if (!existsSync(file)) return { kind: 'none' };
  const log = opts.log ?? (() => {});
  const refuse = (reason: string): ResetOutcome => {
    rmSync(file, { force: true });
    log(`Brian: reset refused (${reason}); marker deleted, nothing else touched`);
    return { kind: 'refused', reason };
  };
  const marker = readMarker(file);
  if (!marker) return refuse('the marker is malformed');
  if (resolve(marker.path) !== dir) return refuse(`the marker names ${marker.path}, not ${dir}`);
  const why = refusalReason(dir, opts);
  if (why) return refuse(`${dir}: ${why}`);
  const removed: string[] = [];
  for (const name of readdirSync(dir)) {
    if (KEEP.has(name)) continue;
    // rmSync never follows symbolic links: a link inside the folder is removed, not its target.
    rmSync(join(dir, name), { recursive: true, force: true });
    removed.push(name);
  }
  rmSync(file, { force: true });
  log(`Brian: reset ${dir}: removed ${removed.length} entr${removed.length === 1 ? 'y' : 'ies'}`);
  return { kind: 'reset', removed };
}
