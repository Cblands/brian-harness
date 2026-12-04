import type { InboxTier } from '@shared/inboxTiers';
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
  priority: 'low' | 'normal';
  autoResolveAt: number | null;
  tier: InboxTier;
  updatedAt: number | null;
  meta: Record<string, unknown> | null;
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
    priority: (str(r.priority) as 'low' | 'normal' | null) ?? 'normal',
    autoResolveAt: num(r.auto_resolve_at),
    tier: (str(r.tier) as InboxTier | null) ?? 'attention',
    updatedAt: num(r.updated_at),
    meta: r.meta_json ? (JSON.parse(String(r.meta_json)) as Record<string, unknown>) : null,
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
      priority?: 'low' | 'normal';
      autoResolveAt?: number | null;
      tier?: InboxTier;
      meta?: Record<string, unknown> | null;
    }): NotificationRow | null {
      const id = ulid();
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO notifications (id, source_kind, source_id, dedupe_key, title, body, target_json, priority, auto_resolve_at, tier, meta_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          n.sourceKind,
          n.sourceId ?? null,
          n.dedupeKey ?? null,
          n.title,
          n.body ?? '',
          n.target ? JSON.stringify(n.target) : null,
          n.priority ?? 'normal',
          n.autoResolveAt ?? null,
          n.tier ?? 'attention',
          n.meta ? JSON.stringify(n.meta) : null,
          Date.now(),
        );
      return res.changes ? this.get(id) : null;
    },
    /** The open (unread) item of this kind for a source, if any: rows updated in place. */
    findOpen(sourceKind: string, sourceId: string): NotificationRow | null {
      const r = db
        .prepare('SELECT * FROM notifications WHERE source_kind = ? AND source_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 1')
        .get(sourceKind, sourceId) as Row | undefined;
      return r ? toNotification(r) : null;
    },
    byDedupeKey(key: string): NotificationRow | null {
      const r = db.prepare('SELECT * FROM notifications WHERE dedupe_key = ?').get(key) as Row | undefined;
      return r ? toNotification(r) : null;
    },
    /** Updates an item in place without re-raising it (read state is kept). */
    updateInPlace(id: string, patch: { title?: string; body?: string; meta?: Record<string, unknown> | null }): void {
      const cur = this.get(id);
      if (!cur) return;
      db.prepare('UPDATE notifications SET title = ?, body = ?, meta_json = ?, updated_at = ? WHERE id = ?').run(
        patch.title ?? cur.title,
        patch.body ?? cur.body,
        patch.meta !== undefined ? (patch.meta ? JSON.stringify(patch.meta) : null) : cur.meta ? JSON.stringify(cur.meta) : null,
        Date.now(),
        id,
      );
    },
    /** Resolves open items of these kinds for a source (e.g. approvals once "ready to merge" is raised). */
    resolveKinds(sourceId: string, kinds: string[]): number {
      if (!kinds.length) return 0;
      return db
        .prepare(`UPDATE notifications SET read_at = ? WHERE source_id = ? AND read_at IS NULL AND source_kind IN (${kinds.map(() => '?').join(',')})`)
        .run(Date.now(), sourceId, ...kinds).changes;
    },
    get(id: string): NotificationRow | null {
      const r = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as Row | undefined;
      return r ? toNotification(r) : null;
    },
    listOpen(now: number): NotificationRow[] {
      return (
        db
          .prepare(
            `SELECT * FROM notifications WHERE read_at IS NULL AND (auto_resolve_at IS NULL OR auto_resolve_at > ?)
             ORDER BY tier = 'activity', priority = 'low', COALESCE(updated_at, created_at) DESC LIMIT 300`,
          )
          .all(now) as Row[]
      ).map(toNotification);
    },
    /** Open items; `tier` narrows to one tier (the badge counts attention only). */
    countOpen(now: number, tier?: InboxTier): number {
      return (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM notifications
             WHERE read_at IS NULL AND (auto_resolve_at IS NULL OR auto_resolve_at > ?) AND (? IS NULL OR tier = ?)`,
          )
          .get(now, tier ?? null, tier ?? null) as { n: number }
      ).n;
    },
    /** Earliest future auto-resolve time, so the inbox can schedule a recount. */
    nextAutoResolveAt(now: number): number | null {
      const r = db.prepare('SELECT MIN(auto_resolve_at) AS t FROM notifications WHERE read_at IS NULL AND auto_resolve_at > ?').get(now) as {
        t: number | null;
      };
      return r.t;
    },
    /** Open item counts per source id for kinds with this prefix (e.g. unseen PR activity). */
    openCountsBySource(kindPrefix: string, now: number): Map<string, number> {
      const rows = db
        .prepare(
          `SELECT source_id, COUNT(*) AS n FROM notifications WHERE read_at IS NULL AND source_kind LIKE ? || '%'
             AND (auto_resolve_at IS NULL OR auto_resolve_at > ?) GROUP BY source_id`,
        )
        .all(kindPrefix, now) as { source_id: string; n: number }[];
      return new Map(rows.map((r) => [r.source_id, r.n]));
    },
    /** Resolves every open item for a source (e.g. all notifications about one PR). */
    resolveBySource(sourceId: string, kindPrefix: string): number {
      return db
        .prepare(`UPDATE notifications SET read_at = ? WHERE source_id = ? AND read_at IS NULL AND source_kind LIKE ? || '%'`)
        .run(Date.now(), sourceId, kindPrefix).changes;
    },
    markRead(id: string): void {
      db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(Date.now(), id);
    },
  };

  return { notifications };
}
