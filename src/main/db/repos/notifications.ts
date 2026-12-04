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
  openedAt: number | null;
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
    openedAt: num(r.opened_at),
  };
}

/** A notification that is about one PR (grouped into that PR's inbox row). */
export const PR_ROW_SQL = `(source_kind LIKE 'pr\\_%' ESCAPE '\\' AND json_extract(target_json, '$.view') = 'prs' AND source_id IS NOT NULL)`;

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
    /**
     * Open inbox rows; `tier` narrows to one tier (the badge counts attention only). Events
     * about one PR are one row (grouped as the inbox shows them).
     */
    countOpen(now: number, tier?: InboxTier): number {
      return (
        db
          .prepare(
            `SELECT COUNT(DISTINCT CASE WHEN ${PR_ROW_SQL} THEN 'pr:' || source_id ELSE id END) AS n FROM notifications
             WHERE read_at IS NULL AND (auto_resolve_at IS NULL OR auto_resolve_at > ?) AND (? IS NULL OR tier = ?)`,
          )
          .get(now, tier ?? null, tier ?? null) as { n: number }
      ).n;
    },
    /** The user opened the item (or its PR on GitHub): Metrics' "opened" rate. */
    markOpened(ids: string[]): void {
      const stmt = db.prepare('UPDATE notifications SET opened_at = COALESCE(opened_at, ?) WHERE id = ?');
      const now = Date.now();
      db.transaction(() => ids.forEach((id) => stmt.run(now, id)))();
    },
    markOpenedBySource(sourceId: string, kindPrefix: string): void {
      db.prepare(`UPDATE notifications SET opened_at = COALESCE(opened_at, ?) WHERE source_id = ? AND read_at IS NULL AND source_kind LIKE ? || '%'`).run(
        Date.now(),
        sourceId,
        kindPrefix,
      );
    },
    /** Per kind since `since`: raised, opened, and resolved without being opened. */
    learn(since: number): { kind: string; raised: number; opened: number; resolvedUnopened: number }[] {
      return (
        db
          .prepare(
            `SELECT source_kind AS kind, COUNT(*) AS raised, SUM(opened_at IS NOT NULL) AS opened,
                    SUM(read_at IS NOT NULL AND opened_at IS NULL) AS unopened
             FROM notifications WHERE created_at >= ? GROUP BY source_kind ORDER BY raised DESC`,
          )
          .all(since) as { kind: string; raised: number; opened: number; unopened: number }[]
      ).map((r) => ({ kind: r.kind, raised: r.raised, opened: r.opened, resolvedUnopened: r.unopened }));
    },
    /** Moves open attention rows about these PRs to activity (after a mute). */
    demotePrs(prIds: string[]): number {
      if (!prIds.length) return 0;
      return db
        .prepare(
          `UPDATE notifications SET tier = 'activity' WHERE read_at IS NULL AND tier = 'attention' AND ${PR_ROW_SQL} AND source_id IN (${prIds.map(() => '?').join(',')})`,
        )
        .run(...prIds).changes;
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

  const mutes = {
    list(now = Date.now()): { id: string; kind: 'pr' | 'repo' | 'author'; value: string; until: number | null }[] {
      return (db.prepare('SELECT * FROM mutes WHERE until IS NULL OR until > ? ORDER BY created_at DESC').all(now) as Row[]).map((r) => ({
        id: String(r.id),
        kind: r.kind as 'pr' | 'repo' | 'author',
        value: String(r.value),
        until: num(r.until),
      }));
    },
    add(kind: 'pr' | 'repo' | 'author', value: string, until: number | null): void {
      db.prepare(
        'INSERT INTO mutes (id, kind, value, until, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (kind, value) DO UPDATE SET until = excluded.until',
      ).run(ulid(), kind, value, until, Date.now());
    },
    remove(id: string): void {
      db.prepare('DELETE FROM mutes WHERE id = ?').run(id);
    },
    /** Whether a PR is muted (itself, its repo, or its author). */
    matches(p: { prId: string; repo: string; author: string | null }, now = Date.now()): boolean {
      return !!db
        .prepare(
          `SELECT 1 FROM mutes WHERE (until IS NULL OR until > ?) AND ((kind = 'pr' AND value = ?) OR (kind = 'repo' AND value = ? COLLATE NOCASE) OR (kind = 'author' AND value = ? COLLATE NOCASE)) LIMIT 1`,
        )
        .get(now, p.prId, p.repo, p.author ?? '');
    },
  };
  return { notifications, mutes };
}
