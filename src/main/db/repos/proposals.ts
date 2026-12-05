import { ulid } from 'ulid';
import { isAutonomyLevel } from '@shared/autonomy';
import type { ActionProposal, ProposalStatus } from '@shared/types';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toProposal(r: Row): ActionProposal {
  return {
    id: String(r.id),
    taskKind: String(r.task_kind),
    integration: String(r.integration),
    title: String(r.title),
    action: JSON.parse(String(r.action_json)) as unknown,
    previewMd: String(r.preview_md),
    sourceKind: String(r.source_kind),
    sourceId: str(r.source_id),
    agentId: str(r.agent_id),
    actor: r.actor === 'agent' ? 'agent' : 'user',
    status: r.status as ProposalStatus,
    result: r.result_json ? (JSON.parse(String(r.result_json)) as unknown) : null,
    errorText: str(r.error_text),
    createdAt: Number(r.created_at),
    decidedAt: num(r.decided_at),
    executedAt: num(r.executed_at),
    expiresAt: num(r.expires_at),
    cap: isAutonomyLevel(r.cap) ? r.cap : null,
  };
}

export function createProposalsRepo(db: DB) {
  return {
    create(
      p: Pick<ActionProposal, 'taskKind' | 'integration' | 'title' | 'action' | 'previewMd' | 'sourceKind' | 'sourceId' | 'agentId' | 'actor' | 'expiresAt'> & {
        cap?: ActionProposal['cap'];
      },
    ): ActionProposal {
      const id = ulid();
      db.prepare(
        `INSERT INTO action_proposals (id, task_kind, integration, title, action_json, preview_md, source_kind, source_id, agent_id, actor, status, created_at, expires_at, cap)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`,
      ).run(
        id,
        p.taskKind,
        p.integration,
        p.title,
        JSON.stringify(p.action),
        p.previewMd,
        p.sourceKind,
        p.sourceId,
        p.agentId,
        p.actor,
        Date.now(),
        p.expiresAt,
        p.cap ?? null,
      );
      return this.get(id)!;
    },
    get(id: string): ActionProposal | null {
      const r = db.prepare('SELECT * FROM action_proposals WHERE id = ?').get(id) as Row | undefined;
      return r ? toProposal(r) : null;
    },
    /** Moves a proposal from one of `from` to `to`; false when it was no longer in `from` (lost a race). */
    transition(
      id: string,
      from: ProposalStatus[],
      to: ProposalStatus,
      patch: { result?: unknown; errorText?: string | null; decidedAt?: number; executedAt?: number } = {},
    ): boolean {
      const cur = this.get(id);
      if (!cur || !from.includes(cur.status)) return false;
      const res = db
        .prepare(
          `UPDATE action_proposals SET status = ?, result_json = ?, error_text = ?, decided_at = ?, executed_at = ?
           WHERE id = ? AND status = ?`,
        )
        .run(
          to,
          patch.result !== undefined ? JSON.stringify(patch.result ?? null) : cur.result === null ? null : JSON.stringify(cur.result),
          patch.errorText !== undefined ? patch.errorText : cur.errorText,
          patch.decidedAt ?? cur.decidedAt,
          patch.executedAt ?? cur.executedAt,
          id,
          cur.status,
        );
      return res.changes > 0;
    },
    /** Open proposals (awaiting a decision), newest first. */
    listOpen(now: number): ActionProposal[] {
      return (
        db
          .prepare(
            `SELECT * FROM action_proposals WHERE status = 'proposed'
               AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 300`,
          )
          .all(now) as Row[]
      ).map(toProposal);
    },
    list(opts: { status?: ProposalStatus; sourceKind?: string; sourceId?: string; limit?: number } = {}): ActionProposal[] {
      // Only the filters that were given are in the statement. Written as "(? IS NULL OR status = ?)"
      // they hid the columns from the planner, and every call read the whole table.
      const where: string[] = [];
      const args: unknown[] = [];
      for (const [column, value] of [
        ['status', opts.status],
        ['source_kind', opts.sourceKind],
        ['source_id', opts.sourceId],
      ] as const) {
        if (value === undefined) continue;
        where.push(`${column} = ?`);
        args.push(value);
      }
      const sql = `SELECT * FROM action_proposals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
      return (db.prepare(sql).all(...args, opts.limit ?? 200) as Row[]).map(toProposal);
    },
    /** Proposals whose expiry passed become 'expired'. Returns how many. */
    expireDue(now: number): number {
      return db
        .prepare("UPDATE action_proposals SET status = 'expired', decided_at = ? WHERE status = 'proposed' AND expires_at IS NOT NULL AND expires_at <= ?")
        .run(now, now).changes;
    },
    /** Earliest future expiry of an open proposal. */
    nextChangeAt(now: number): number | null {
      const r = db.prepare("SELECT MIN(expires_at) AS t FROM action_proposals WHERE status = 'proposed' AND expires_at > ?").get(now) as { t: number | null };
      return r.t;
    },
    /** Executions left running by a quit: they may or may not have reached GitHub. */
    recoverInterrupted(): number {
      return db
        .prepare(
          "UPDATE action_proposals SET status = 'failed', error_text = 'Interrupted (app quit); check the target before retrying' WHERE status IN ('approved', 'executing')",
        )
        .run().changes;
    },
  };
}
