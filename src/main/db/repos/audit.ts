import { ulid } from 'ulid';
import type { DB } from '../db';
import { str, type Row } from './row';

export interface AuditRow {
  id: string;
  actor: string;
  taskKind: string;
  integration: string;
  action: unknown;
  result: string;
  detail: string | null;
  proposalId: string | null;
  at: number;
}

/** One string per row to search in. The separator keeps a term from matching across two fields. */
const SEARCHED = `(task_kind || char(10) || integration || char(10) || action_json || char(10) || coalesce(detail, '') || char(10) ||
  CASE actor WHEN 'user' THEN 'you' ELSE 'Brian' END || char(10) || CASE result WHEN 'ok' THEN 'done' ELSE 'failed' END)`;

export function createAuditRepo(db: DB) {
  const audit = {
    record(e: {
      actor: 'user' | 'agent';
      taskKind: string;
      integration: string;
      action: unknown;
      result: 'ok' | 'error';
      detail?: string | null;
      proposalId?: string | null;
    }): void {
      db.prepare(
        `INSERT INTO audit_log (id, actor, task_kind, integration, action_json, proposal_id, result, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(ulid(), e.actor, e.taskKind, e.integration, JSON.stringify(e.action), e.proposalId ?? null, e.result, e.detail ?? null, Date.now());
    },
    recent(limit = 100): AuditRow[] {
      return audit.page({ limit });
    },
    /**
     * Rows newest first, starting after `before` when it is given. With `terms`, only the rows that
     * hold every term somewhere in what the page shows of them: the kind, the integration, the
     * stored action, the detail, who asked ("you" or "Brian") and how it ended ("done" or "failed").
     */
    page(q: { limit: number; terms?: readonly string[]; before?: { at: number; id: string } }): AuditRow[] {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (q.before) {
        where.push('(at < ? OR (at = ? AND id < ?))');
        args.push(q.before.at, q.before.at, q.before.id);
      }
      for (const term of q.terms ?? []) {
        // An action is stored as JSON, where a quote or a backslash in a value has a backslash before it.
        const forms = [...new Set([term, JSON.stringify(term).slice(1, -1)])];
        where.push(`(${forms.map(() => `${SEARCHED} LIKE ? ESCAPE '\\'`).join(' OR ')})`);
        args.push(...forms.map((f) => `%${f.replace(/[\\%_]/g, '\\$&')}%`));
      }
      const sql = `SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id DESC LIMIT ?`;
      return (db.prepare(sql).all(...args, q.limit) as Row[]).map((r) => ({
        id: String(r.id),
        actor: String(r.actor),
        taskKind: String(r.task_kind),
        integration: String(r.integration),
        action: JSON.parse(String(r.action_json)) as unknown,
        result: String(r.result),
        detail: str(r.detail),
        proposalId: str(r.proposal_id),
        at: Number(r.at),
      }));
    },
  };
  return { audit };
}
