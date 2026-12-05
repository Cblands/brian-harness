import { ulid } from 'ulid';
import {
  isAlertPriority,
  priorityRank,
  type Alert,
  type AlertFix,
  type FixPlan,
  type FixPr,
  type AlertLogEntry,
  type AlertNote,
  type AlertPriority,
  type AlertResponder,
  type Incident,
  type Investigation,
} from '@shared/oncall';
import type { DB } from '../db';
import { json, num, str, type Row } from './row';

/** The fields a poll writes (the rest is Brian's own state). */
export type AlertInput = Omit<Alert, 'lastSeenAt' | 'url' | 'closedAt' | 'autoAckedAt' | 'incidentId'> & { closedAt?: number | null };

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
    autoAckedAt: num(r.auto_acked_at),
    incidentId: str(r.incident_id),
  };
  a.url = url(a);
  return a;
}

function toInvestigation(r: Row): Investigation {
  return {
    id: String(r.id),
    alertId: String(r.alert_id),
    runbookId: str(r.runbook_id),
    processId: str(r.process_id),
    noteId: str(r.note_id),
    status: r.status as Investigation['status'],
    verdict: (str(r.verdict) as Investigation['verdict']) ?? null,
    confidence: (str(r.confidence) as Investigation['confidence']) ?? null,
    cause: str(r.cause),
    firstAction: str(r.first_action),
    acknowledge: r.acknowledge === null || r.acknowledge === undefined ? null : !!r.acknowledge,
    costUsd: Number(r.cost_usd ?? 0),
    toolCalls: Number(r.tool_calls ?? 0),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    trigger: String(r.trigger ?? 'manual'),
    errorText: str(r.error_text),
    needsLogin: parseLogins(r.needs_login_json),
    startedAt: Number(r.started_at),
    finishedAt: num(r.finished_at),
  };
}

function parseLogins(v: unknown): Investigation['needsLogin'] {
  try {
    const x = JSON.parse(typeof v === 'string' ? v : '[]') as unknown;
    return Array.isArray(x) ? x.filter((e): e is { label: string; profile: string } => typeof e?.label === 'string' && typeof e?.profile === 'string') : [];
  } catch {
    return [];
  }
}

/** On-call data: alerts, notes, logs and investigations. */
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
    /** Insert or refresh from a poll; Brian's own columns (detail time, auto-ack) are kept. */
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
    setAutoAcked(id: string, at: number): void {
      db.prepare('UPDATE alerts SET auto_acked_at = COALESCE(auto_acked_at, ?) WHERE id = ?').run(at, id);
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

  const investigations = {
    create(
      i: { alertId: string; runbookId: string | null; trigger: string; accountId?: string | null; modelId?: string | null },
      now = Date.now(),
    ): Investigation {
      const id = ulid();
      db.prepare(
        "INSERT INTO investigations (id, alert_id, runbook_id, status, trigger, account_id, model_id, started_at) VALUES (?, ?, ?, 'running', ?, ?, ?, ?)",
      ).run(id, i.alertId, i.runbookId, i.trigger, i.accountId ?? null, i.modelId ?? null, now);
      return this.get(id)!;
    },
    get(id: string): Investigation | null {
      const r = db.prepare('SELECT * FROM investigations WHERE id = ?').get(id) as Row | undefined;
      return r ? toInvestigation(r) : null;
    },
    update(id: string, p: Partial<Omit<Investigation, 'id' | 'alertId' | 'startedAt'>>): Investigation {
      const cols: Record<string, string> = {
        runbookId: 'runbook_id',
        processId: 'process_id',
        noteId: 'note_id',
        status: 'status',
        verdict: 'verdict',
        confidence: 'confidence',
        cause: 'cause',
        firstAction: 'first_action',
        acknowledge: 'acknowledge',
        costUsd: 'cost_usd',
        toolCalls: 'tool_calls',
        accountId: 'account_id',
        modelId: 'model_id',
        trigger: 'trigger',
        errorText: 'error_text',
        needsLogin: 'needs_login_json',
        finishedAt: 'finished_at',
      };
      const sets: string[] = [];
      const vals: unknown[] = [];
      for (const [k, v] of Object.entries(p)) {
        if (!cols[k] || v === undefined) continue;
        sets.push(`${cols[k]} = ?`);
        vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : Array.isArray(v) ? JSON.stringify(v) : v);
      }
      if (sets.length) db.prepare(`UPDATE investigations SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
      return this.get(id)!;
    },
    forAlert(alertId: string): Investigation[] {
      return (db.prepare('SELECT * FROM investigations WHERE alert_id = ? ORDER BY started_at DESC, id DESC').all(alertId) as Row[]).map(toInvestigation);
    },
    latest(alertId: string): Investigation | null {
      return this.forAlert(alertId)[0] ?? null;
    },
    // The lookups by a list of ids below start from the list (json_each) and say CROSS JOIN, which in
    // SQLite fixes the order of the join: left to itself the planner may read the whole table instead.
    /** The latest investigation of each of these alerts, in one query. */
    latestByAlert(alertIds: string[]): Map<string, Investigation> {
      const rows = db
        .prepare(
          `SELECT i.* FROM json_each(?) ids
           CROSS JOIN investigations i ON i.id = (SELECT x.id FROM investigations x WHERE x.alert_id = ids.value ORDER BY x.started_at DESC, x.id DESC LIMIT 1)`,
        )
        .all(JSON.stringify(alertIds)) as Row[];
      return new Map(rows.map((r) => [String(r.alert_id), toInvestigation(r)]));
    },
    /** These investigations by id, in one query. */
    getMany(ids: string[]): Map<string, Investigation> {
      const rows = db.prepare('SELECT i.* FROM json_each(?) ids CROSS JOIN investigations i ON i.id = ids.value').all(JSON.stringify(ids)) as Row[];
      return new Map(rows.map((r) => [String(r.id), toInvestigation(r)]));
    },
    running(alertId: string): Investigation | null {
      const r = db.prepare("SELECT * FROM investigations WHERE alert_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1").get(alertId) as
        Row | undefined;
      return r ? toInvestigation(r) : null;
    },
    /** Finished investigations of alerts with the same alias or message (newest first). */
    previous(a: Pick<Alert, 'id' | 'alias' | 'message'>, limit = 3): (Investigation & { alert: Alert })[] {
      return (
        db
          .prepare(
            `SELECT i.* FROM investigations i JOIN alerts a ON a.id = i.alert_id
             WHERE i.status = 'done' AND i.alert_id != ? AND ((a.alias IS NOT NULL AND a.alias = ?) OR a.message = ?)
             ORDER BY i.finished_at DESC LIMIT ?`,
          )
          .all(a.id, a.alias, a.message, limit) as Row[]
      ).map((r) => {
        const inv = toInvestigation(r);
        return { ...inv, alert: alerts.get(inv.alertId)! };
      });
    },
    /** Automatic investigations (agent or update) started since a time (the storm guard). */
    automaticSince(since: number): number {
      return (db.prepare("SELECT COUNT(*) AS n FROM investigations WHERE started_at >= ? AND trigger IN ('agent', 'update')").get(since) as { n: number }).n;
    },
    /** Investigations left running by a quit are marked failed. */
    recoverInterrupted(now = Date.now()): number {
      return db
        .prepare("UPDATE investigations SET status = 'error', error_text = 'Interrupted (Brian quit)', finished_at = ? WHERE status = 'running'")
        .run(now).changes;
    },
  };

  const toIncident = (r: Row): Incident => ({
    id: String(r.id),
    fingerprint: String(r.fingerprint),
    title: String(r.title),
    status: r.status as Incident['status'],
    mergedInto: str(r.merged_into),
    priority: isAlertPriority(r.priority) ? r.priority : 'P3',
    alertCount: Number(r.alert_count),
    firstAlertId: String(r.first_alert_id),
    investigationId: str(r.investigation_id),
    skippedReason: str(r.skipped_reason),
    firstAt: Number(r.first_at),
    lastAt: Number(r.last_at),
    resolvedAt: num(r.resolved_at),
  });

  const incidents = {
    get(id: string): Incident | null {
      const r = db.prepare('SELECT * FROM incidents WHERE id = ?').get(id) as Row | undefined;
      return r ? toIncident(r) : null;
    },
    /** Follows merges to the incident that stands. */
    resolve(id: string | null): Incident | null {
      let cur = id ? this.get(id) : null;
      for (let i = 0; cur?.status === 'merged' && cur.mergedInto && i < 10; i++) cur = this.get(cur.mergedInto);
      return cur;
    },
    /** `resolve` for many incidents: the standing incident of each id, with one query per step of a merge chain instead of one per id. */
    resolveMany(ids: string[]): Map<string, Incident> {
      const known = new Map<string, Incident>();
      let want = [...new Set(ids)];
      for (let i = 0; want.length && i <= 10; i++) {
        const rows = db.prepare('SELECT i.* FROM json_each(?) ids CROSS JOIN incidents i ON i.id = ids.value').all(JSON.stringify(want)) as Row[];
        for (const r of rows) known.set(String(r.id), toIncident(r));
        want = [...new Set(rows.map(toIncident).flatMap((x) => (x.status === 'merged' && x.mergedInto && !known.has(x.mergedInto) ? [x.mergedInto] : [])))];
      }
      const out = new Map<string, Incident>();
      for (const id of ids) {
        let cur = known.get(id);
        for (let i = 0; cur?.status === 'merged' && cur.mergedInto && i < 10; i++) cur = known.get(cur.mergedInto);
        if (cur) out.set(id, cur);
      }
      return out;
    },
    /**
     * Puts an alert in the incident with its fingerprint last seen within the window (reopening it
     * if its alerts had all closed: the same thing recurring every few hours is one incident), or a
     * new one.
     */
    assign(
      a: Pick<Alert, 'id' | 'message' | 'priority' | 'createdAt'>,
      fingerprint: string,
      windowMs: number,
      now = Date.now(),
    ): { incident: Incident; isNew: boolean } {
      const open = db
        .prepare("SELECT * FROM incidents WHERE status != 'merged' AND fingerprint = ? AND last_at >= ? ORDER BY last_at DESC LIMIT 1")
        .get(fingerprint, Math.min(a.createdAt, now) - windowMs) as Row | undefined;
      if (open) {
        const inc = toIncident(open);
        const priority: AlertPriority = priorityRank(a.priority) < priorityRank(inc.priority) ? a.priority : inc.priority;
        db.prepare(
          "UPDATE incidents SET alert_count = alert_count + 1, last_at = MAX(last_at, ?), priority = ?, status = 'open', resolved_at = NULL WHERE id = ?",
        ).run(a.createdAt, priority, inc.id);
        db.prepare('UPDATE alerts SET incident_id = ? WHERE id = ?').run(inc.id, a.id);
        return { incident: this.get(inc.id)!, isNew: false };
      }
      const id = ulid();
      db.prepare(
        "INSERT INTO incidents (id, fingerprint, title, status, priority, alert_count, first_alert_id, first_at, last_at) VALUES (?, ?, ?, 'open', ?, 1, ?, ?, ?)",
      ).run(id, fingerprint, a.message.slice(0, 300), a.priority, a.id, a.createdAt, a.createdAt);
      db.prepare('UPDATE alerts SET incident_id = ? WHERE id = ?').run(id, a.id);
      return { incident: this.get(id)!, isNew: true };
    },
    setInvestigation(id: string, investigationId: string): void {
      db.prepare('UPDATE incidents SET investigation_id = ?, skipped_reason = NULL WHERE id = ?').run(investigationId, id);
    },
    setSkipped(id: string, reason: string): void {
      db.prepare('UPDATE incidents SET skipped_reason = ? WHERE id = ?').run(reason, id);
    },
    alerts(id: string): Alert[] {
      return (db.prepare('SELECT * FROM alerts WHERE incident_id = ? ORDER BY created_at').all(id) as Row[]).map((r) => toAlert(r, urlOf));
    },
    /** Incidents active since `since` (open, or resolved after it), newest first. */
    recent(since: number, limit = 30): Incident[] {
      return (
        db
          .prepare("SELECT * FROM incidents WHERE status != 'merged' AND (last_at >= ? OR status = 'open') ORDER BY last_at DESC LIMIT ?")
          .all(since, limit) as Row[]
      ).map(toIncident);
    },
    /** Incidents started in a window (the storm guard). */
    startedSince(since: number): number {
      return (db.prepare("SELECT COUNT(*) AS n FROM incidents WHERE first_at >= ? AND status != 'merged'").get(since) as { n: number }).n;
    },
    /** Moves every alert of `from` into `into` (an investigation said they're the same incident). */
    merge(from: string, into: string): Incident | null {
      if (from === into) return this.get(into);
      db.transaction(() => {
        const moved = db.prepare('UPDATE alerts SET incident_id = ? WHERE incident_id = ?').run(into, from).changes;
        const f = this.get(from)!;
        db.prepare("UPDATE incidents SET status = 'merged', merged_into = ? WHERE id = ?").run(into, from);
        db.prepare(
          "UPDATE incidents SET alert_count = alert_count + ?, first_at = MIN(first_at, ?), last_at = MAX(last_at, ?), status = 'open', resolved_at = NULL WHERE id = ?",
        ).run(moved, f.firstAt, f.lastAt, into);
      })();
      return this.get(into);
    },
    /** Open incidents whose alerts are all closed become resolved. */
    resolveClosed(now = Date.now()): number {
      return db
        .prepare(
          "UPDATE incidents SET status = 'resolved', resolved_at = ? WHERE status = 'open' AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.incident_id = incidents.id AND a.status = 'open')",
        )
        .run(now).changes;
    },
  };

  const toFix = (r: Row): AlertFix => {
    const plan = json<FixPlan | Record<string, never>>(r.plan_json, {});
    return {
      id: String(r.id),
      incidentId: str(r.incident_id),
      alertId: String(r.alert_id),
      investigationId: str(r.investigation_id),
      status: r.status as AlertFix['status'],
      trigger: r.trigger === 'auto' ? 'auto' : 'manual',
      accountId: str(r.account_id),
      modelId: str(r.model_id),
      noteId: str(r.note_id),
      plan: 'repos' in plan ? (plan as FixPlan) : null,
      prs: json<FixPr[]>(r.prs_json, []),
      processId: str(r.process_id),
      errorText: str(r.error_text),
      costUsd: Number(r.cost_usd ?? 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  };

  const alertFixes = {
    create(
      f: {
        alertId: string;
        incidentId: string | null;
        investigationId: string | null;
        trigger: 'auto' | 'manual';
        accountId: string | null;
        modelId: string | null;
      },
      now = Date.now(),
    ): AlertFix {
      const id = ulid();
      db.prepare(
        "INSERT INTO alert_fixes (id, incident_id, alert_id, investigation_id, status, trigger, account_id, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'planning', ?, ?, ?, ?, ?)",
      ).run(id, f.incidentId, f.alertId, f.investigationId, f.trigger, f.accountId, f.modelId, now, now);
      return this.get(id)!;
    },
    get(id: string): AlertFix | null {
      const r = db.prepare('SELECT * FROM alert_fixes WHERE id = ?').get(id) as Row | undefined;
      return r ? toFix(r) : null;
    },
    update(
      id: string,
      p: Partial<Pick<AlertFix, 'status' | 'accountId' | 'modelId' | 'noteId' | 'plan' | 'prs' | 'processId' | 'errorText' | 'costUsd'>>,
      now = Date.now(),
    ): AlertFix {
      const cur = this.get(id)!;
      const n = { ...cur, ...p };
      db.prepare(
        'UPDATE alert_fixes SET status = ?, account_id = ?, model_id = ?, note_id = ?, plan_json = ?, prs_json = ?, process_id = ?, error_text = ?, cost_usd = ?, updated_at = ? WHERE id = ?',
      ).run(n.status, n.accountId, n.modelId, n.noteId, JSON.stringify(n.plan ?? {}), JSON.stringify(n.prs), n.processId, n.errorText, n.costUsd, now, id);
      return this.get(id)!;
    },
    forIncident(incidentId: string): AlertFix[] {
      return (db.prepare('SELECT * FROM alert_fixes WHERE incident_id = ? ORDER BY created_at DESC').all(incidentId) as Row[]).map(toFix);
    },
    forAlert(alertId: string): AlertFix[] {
      return (db.prepare('SELECT * FROM alert_fixes WHERE alert_id = ? ORDER BY created_at DESC').all(alertId) as Row[]).map(toFix);
    },
    /** The latest fix of each of these incidents, in one query. */
    latestByIncident(incidentIds: string[]): Map<string, AlertFix> {
      const rows = db
        .prepare(
          `SELECT f.* FROM json_each(?) ids
           CROSS JOIN alert_fixes f ON f.rowid = (SELECT x.rowid FROM alert_fixes x WHERE x.incident_id = ids.value ORDER BY x.created_at DESC LIMIT 1)`,
        )
        .all(JSON.stringify(incidentIds)) as Row[];
      return new Map(rows.map((r) => [String(r.incident_id), toFix(r)]));
    },
    /** The latest fix of each of these alerts, in one query. */
    latestByAlert(alertIds: string[]): Map<string, AlertFix> {
      const rows = db
        .prepare(
          `SELECT f.* FROM json_each(?) ids
           CROSS JOIN alert_fixes f ON f.rowid = (SELECT x.rowid FROM alert_fixes x WHERE x.alert_id = ids.value ORDER BY x.created_at DESC LIMIT 1)`,
        )
        .all(JSON.stringify(alertIds)) as Row[];
      return new Map(rows.map((r) => [String(r.alert_id), toFix(r)]));
    },
    /** Fixes left running by a quit are marked failed. */
    recoverInterrupted(now = Date.now()): number {
      return db
        .prepare(
          "UPDATE alert_fixes SET status = 'failed', error_text = 'Interrupted (Brian quit)', updated_at = ? WHERE status IN ('planning', 'implementing')",
        )
        .run(now).changes;
    },
  };

  return { alerts, alertNotes, alertLogs, investigations, incidents, alertFixes };
}
