import { ulid } from 'ulid';
import type { DB } from '../db';
import { str, type Row } from './row';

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
    recent(limit = 100): {
      actor: string;
      taskKind: string;
      integration: string;
      action: unknown;
      result: string;
      detail: string | null;
      proposalId: string | null;
      at: number;
    }[] {
      return (db.prepare('SELECT * FROM audit_log ORDER BY at DESC LIMIT ?').all(limit) as Row[]).map((r) => ({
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
