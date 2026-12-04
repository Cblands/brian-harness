import { isAlertPriority, type Alert, type AlertLogEntry, type AlertNote, type AlertResponder } from '@shared/oncall';
import type { DB } from '../db';
import { json, num, str, type Row } from './row';

/** The fields a poll writes (the rest is Brian's own state). */
export type AlertInput = Omit<Alert, 'lastSeenAt' | 'url' | 'closedAt'> & { closedAt?: number | null };

function toAlert(r: Row, url: (a: Pick<Alert, 'id'>) => string | null): Alert {
  const a: Alert = {
    id: String(r.id),
    tinyId: str(r.tiny_id),
    alias: str(r.alias),
    message: String(r.message),
    description: str(r.description),
    priority: isAlertPriority(r.priority) ? r.priority : 'P3',
    status: r.status === 'closed' ? 'closed' : 'open',
    acknowledged: !!r.acknowledged,
    acknowledgedBy: str(r.acknowledged_by),
    owner: str(r.owner),
    responders: json<AlertResponder[]>(r.responders_json, []),
    tags: json<string[]>(r.tags_json, []),
    source: str(r.source),
    details: json<Record<string, string>>(r.details_json, {}),
    entity: str(r.entity),
    count: num(r.count),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastSeenAt: Number(r.last_seen_at),
    closedAt: num(r.closed_at),
    scope: r.scope === 'mine' || r.scope === 'team' ? r.scope : null,
    url: null,
  };
  a.url = url(a);
  return a;
}

/** On-call data: alerts, notes and logs. */
export function createOnCallRepo(db: DB) {
  let urlOf: (a: Pick<Alert, 'id'>) => string | null = () => null;

  const alerts = {
    /** How alert web links are built (depends on Settings › On-call). */
    setUrlBuilder(fn: (a: Pick<Alert, 'id'>) => string | null): void {
      urlOf = fn;
    },
    get(id: string): Alert | null {
      const r = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as Row | undefined;
      return r ? toAlert(r, urlOf) : null;
    },
    /** Insert or refresh from a poll; Brian's own columns (detail time) are kept. */
    upsert(a: AlertInput, now = Date.now()): void {
      db.prepare(
        `INSERT INTO alerts (id, tiny_id, alias, message, description, priority, status, acknowledged, acknowledged_by, owner, responders_json, tags_json,
           source, details_json, entity, count, scope, created_at, updated_at, last_seen_at, closed_at)
         VALUES (@id, @tinyId, @alias, @message, @description, @priority, @status, @acknowledged, @acknowledgedBy, @owner, @responders, @tags,
           @source, @details, @entity, @count, @scope, @createdAt, @updatedAt, @now, @closedAt)
         ON CONFLICT (id) DO UPDATE SET tiny_id = excluded.tiny_id, alias = excluded.alias, message = excluded.message,
           description = COALESCE(excluded.description, alerts.description), priority = excluded.priority, status = excluded.status,
           acknowledged = excluded.acknowledged, acknowledged_by = COALESCE(excluded.acknowledged_by, alerts.acknowledged_by), owner = excluded.owner,
           responders_json = excluded.responders_json, tags_json = excluded.tags_json, source = excluded.source,
           details_json = CASE WHEN excluded.details_json = '{}' THEN alerts.details_json ELSE excluded.details_json END,
           entity = COALESCE(excluded.entity, alerts.entity), count = excluded.count, scope = excluded.scope,
           created_at = excluded.created_at, updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at,
           closed_at = COALESCE(excluded.closed_at, alerts.closed_at)`,
      ).run({
        id: a.id,
        tinyId: a.tinyId,
        alias: a.alias,
        message: a.message,
        description: a.description,
        priority: a.priority,
        status: a.status,
        acknowledged: a.acknowledged ? 1 : 0,
        acknowledgedBy: a.acknowledgedBy,
        owner: a.owner,
        responders: JSON.stringify(a.responders),
        tags: JSON.stringify(a.tags),
        source: a.source,
        details: JSON.stringify(a.details),
        entity: a.entity,
        count: a.count,
        scope: a.scope,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        now,
        closedAt: a.closedAt ?? null,
      });
    },
    /** Detail (description, details) fetched for this version of the alert. */
    setDetail(
      id: string,
      d: { description: string | null; details: Record<string, string>; entity: string | null; acknowledgedBy?: string | null },
      at = Date.now(),
    ): void {
      db.prepare(
        'UPDATE alerts SET description = ?, details_json = ?, entity = ?, acknowledged_by = COALESCE(?, acknowledged_by), detail_at = ? WHERE id = ?',
      ).run(d.description, JSON.stringify(d.details), d.entity, d.acknowledgedBy ?? null, at, id);
    },
    detailAt(id: string): number | null {
      return num((db.prepare('SELECT detail_at FROM alerts WHERE id = ?').get(id) as Row | undefined)?.detail_at);
    },
    /** Open alerts that matched a query on the last poll (scope set). */
    listOpen(): Alert[] {
      return (db.prepare("SELECT * FROM alerts WHERE status = 'open' AND scope IS NOT NULL ORDER BY priority, created_at DESC").all() as Row[]).map((r) =>
        toAlert(r, urlOf),
      );
    },
    /** For the On-call view: open alerts in scope, plus alerts closed in the last day. */
    listRecent(now = Date.now()): Alert[] {
      return (
        db
          .prepare(
            "SELECT * FROM alerts WHERE (status = 'open' AND scope IS NOT NULL) OR closed_at > ? ORDER BY status DESC, priority, created_at DESC LIMIT 500",
          )
          .all(now - 86_400_000) as Row[]
      ).map((r) => toAlert(r, urlOf));
    },
    /** Newest alerts of any status (runbook tests). */
    recentAll(limit = 50): Alert[] {
      return (db.prepare('SELECT * FROM alerts ORDER BY created_at DESC LIMIT ?').all(limit) as Row[]).map((r) => toAlert(r, urlOf));
    },
    /** Open alerts in a scope that the latest poll didn't return. */
    missing(scope: 'mine' | 'team', seenIds: Set<string>): Alert[] {
      return (db.prepare("SELECT * FROM alerts WHERE status = 'open' AND scope = ?").all(scope) as Row[])
        .map((r) => toAlert(r, urlOf))
        .filter((a) => !seenIds.has(a.id));
    },
    markClosed(id: string, at: number): void {
      db.prepare("UPDATE alerts SET status = 'closed', closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(at, id);
    },
  };

  const alertNotes = {
    replace(alertId: string, notes: Omit<AlertNote, 'alertId'>[]): void {
      db.transaction(() => {
        db.prepare('DELETE FROM alert_notes WHERE alert_id = ?').run(alertId);
        const ins = db.prepare('INSERT OR IGNORE INTO alert_notes (alert_id, ord, owner, note, created_at) VALUES (?, ?, ?, ?, ?)');
        for (const n of notes) ins.run(alertId, n.offset, n.owner, n.note, n.createdAt);
      })();
    },
    list(alertId: string): AlertNote[] {
      return (db.prepare('SELECT * FROM alert_notes WHERE alert_id = ? ORDER BY created_at, ord').all(alertId) as Row[]).map((r) => ({
        alertId,
        offset: String(r.ord),
        owner: str(r.owner),
        note: String(r.note),
        createdAt: Number(r.created_at),
      }));
    },
  };

  const alertLogs = {
    replace(alertId: string, logs: Omit<AlertLogEntry, 'alertId'>[]): void {
      db.transaction(() => {
        db.prepare('DELETE FROM alert_logs WHERE alert_id = ?').run(alertId);
        const ins = db.prepare('INSERT OR IGNORE INTO alert_logs (alert_id, ord, owner, log, type, created_at) VALUES (?, ?, ?, ?, ?, ?)');
        for (const l of logs) ins.run(alertId, l.offset, l.owner, l.log, l.type, l.createdAt);
      })();
    },
    list(alertId: string): AlertLogEntry[] {
      return (db.prepare('SELECT * FROM alert_logs WHERE alert_id = ? ORDER BY created_at, ord').all(alertId) as Row[]).map((r) => ({
        alertId,
        offset: String(r.ord),
        owner: str(r.owner),
        log: String(r.log),
        type: str(r.type),
        createdAt: Number(r.created_at),
      }));
    },
  };

  return { alerts, alertNotes, alertLogs };
}
