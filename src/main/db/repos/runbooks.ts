import { ulid } from 'ulid';
import { DEFAULT_RUNBOOK_BODY, type Runbook, type RunbookInput, type RunbookMatch } from '@shared/runbooks';
import type { DB } from '../db';
import type { Row } from './row';

function toRunbook(r: Row): Runbook {
  let match: RunbookMatch;
  try {
    match = JSON.parse(String(r.match_json)) as RunbookMatch;
  } catch {
    match = {};
  }
  return {
    id: String(r.id),
    name: String(r.name),
    match,
    body: String(r.body_md),
    logEnv: r.log_env === null || r.log_env === undefined ? null : String(r.log_env),
    repos: (() => {
      try {
        const v = JSON.parse(String(r.repos_json ?? '[]')) as unknown;
        return Array.isArray(v) ? v.map(String) : [];
      } catch {
        return [];
      }
    })(),
    enabled: !!r.enabled,
    reinvestigateOnUpdate: !!r.reinvestigate_on_update,
    autoClose: !!r.auto_close,
    isDefault: !!r.is_default,
    position: Number(r.position),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

/** Runbooks, in match order with the Default last. */
export function createRunbooksRepo(db: DB) {
  const runbooks = {
    list(): Runbook[] {
      return (db.prepare('SELECT * FROM runbooks ORDER BY is_default, position, created_at').all() as Row[]).map(toRunbook);
    },
    get(id: string): Runbook | null {
      const r = db.prepare('SELECT * FROM runbooks WHERE id = ?').get(id) as Row | undefined;
      return r ? toRunbook(r) : null;
    },
    getDefault(): Runbook | null {
      const r = db.prepare('SELECT * FROM runbooks WHERE is_default = 1').get() as Row | undefined;
      return r ? toRunbook(r) : null;
    },
    /** New runbooks go last (just before the Default). */
    create(i: RunbookInput, now = Date.now()): Runbook {
      const id = ulid();
      const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM runbooks WHERE is_default = 0').get() as { p: number }).p;
      db.prepare(
        `INSERT INTO runbooks (id, name, match_json, body_md, log_env, enabled, reinvestigate_on_update, auto_close, is_default, position, created_at, updated_at, repos_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      ).run(
        id,
        i.name,
        JSON.stringify(i.match),
        i.body,
        i.logEnv,
        i.enabled ? 1 : 0,
        i.reinvestigateOnUpdate ? 1 : 0,
        i.autoClose ? 1 : 0,
        pos,
        now,
        now,
        JSON.stringify(i.repos ?? []),
      );
      return this.get(id)!;
    },
    update(id: string, p: Partial<RunbookInput>, now = Date.now()): Runbook {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown runbook');
      // The Default always matches everything and stays enabled.
      const n = { ...cur, ...p, ...(cur.isDefault ? { match: {}, enabled: true } : {}) };
      db.prepare(
        'UPDATE runbooks SET name = ?, match_json = ?, body_md = ?, log_env = ?, enabled = ?, reinvestigate_on_update = ?, auto_close = ?, repos_json = ?, updated_at = ? WHERE id = ?',
      ).run(
        n.name,
        JSON.stringify(n.match),
        n.body,
        n.logEnv,
        n.enabled ? 1 : 0,
        n.reinvestigateOnUpdate ? 1 : 0,
        n.autoClose ? 1 : 0,
        JSON.stringify(n.repos ?? []),
        now,
        id,
      );
      return this.get(id)!;
    },
    delete(id: string): void {
      const cur = this.get(id);
      if (cur?.isDefault) throw new Error('The Default runbook catches every alert no other runbook matches; edit it instead');
      db.prepare('DELETE FROM runbooks WHERE id = ?').run(id);
    },
    /** Moves a runbook one place up or down in match order (the Default doesn't move). */
    move(id: string, dir: -1 | 1): Runbook[] {
      const list = this.list().filter((r) => !r.isDefault);
      const i = list.findIndex((r) => r.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return this.list();
      [list[i], list[j]] = [list[j]!, list[i]!];
      const set = db.prepare('UPDATE runbooks SET position = ? WHERE id = ?');
      db.transaction(() => list.forEach((r, k) => set.run(k, r.id)))();
      return this.list();
    },
    /** The built-in Default, once. */
    seedDefault(now = Date.now()): void {
      if (this.getDefault()) return;
      db.prepare(
        `INSERT INTO runbooks (id, name, match_json, body_md, log_env, enabled, reinvestigate_on_update, auto_close, is_default, position, created_at, updated_at)
         VALUES (?, 'Default', '{}', ?, NULL, 1, 0, 0, 1, 1000000, ?, ?)`,
      ).run(ulid(), DEFAULT_RUNBOOK_BODY, now, now);
    },
  };
  return { runbooks };
}
