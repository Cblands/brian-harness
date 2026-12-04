import { ulid } from 'ulid';
import type { NavTarget } from '@shared/types';
import type { DB } from '../db';
import { num, str, type Row } from './row';

export interface NotificationRow {
  id: string;
  sourceKind: string;
  sourceId: string | null;
  dedupeKey: string | null;
  title: string;
  body: string;
  target: NavTarget | null;
  createdAt: number;
  readAt: number | null;
}

function toNotification(r: Row): NotificationRow {
  return {
    id: String(r.id),
    sourceKind: String(r.source_kind),
    sourceId: str(r.source_id),
    dedupeKey: str(r.dedupe_key),
    title: String(r.title),
    body: String(r.body),
    target: r.target_json ? (JSON.parse(String(r.target_json)) as NavTarget) : null,
    createdAt: Number(r.created_at),
    readAt: num(r.read_at),
  };
}

export function createNotificationsRepo(db: DB) {
  const notifications = {
    /** Returns null when dedupeKey already exists (already notified). */
    create(n: {
      sourceKind: string;
      sourceId?: string | null;
      dedupeKey?: string | null;
      title: string;
      body?: string;
      target?: NavTarget | null;
    }): NotificationRow | null {
      const id = ulid();
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO notifications (id, source_kind, source_id, dedupe_key, title, body, target_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, n.sourceKind, n.sourceId ?? null, n.dedupeKey ?? null, n.title, n.body ?? '', n.target ? JSON.stringify(n.target) : null, Date.now());
      return res.changes ? this.get(id) : null;
    },
    get(id: string): NotificationRow | null {
      const r = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as Row | undefined;
      return r ? toNotification(r) : null;
    },
    listOpen(): NotificationRow[] {
      return (db.prepare(`SELECT * FROM notifications WHERE read_at IS NULL ORDER BY created_at DESC LIMIT 300`).all() as Row[]).map(toNotification);
    },
    /** Open items (what the badge counts). */
    countOpen(): number {
      return (db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL`).get() as { n: number }).n;
    },
    markRead(id: string): void {
      db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(Date.now(), id);
    },
  };

  return { notifications };
}
