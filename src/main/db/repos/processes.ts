import type { NavTarget, ProcessLog, ProcessRow } from '@shared/types';
import { redactSecrets } from '@shared/redact';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toProcess(r: Row): ProcessRow {
  return {
    id: String(r.id),
    kind: r.kind as ProcessRow['kind'],
    prId: str(r.pr_id),
    title: String(r.title),
    detail: str(r.detail),
    target: r.target_json ? (JSON.parse(String(r.target_json)) as NavTarget) : null,
    args: r.args_json ? (JSON.parse(String(r.args_json)) as Record<string, unknown>) : null,
    status: r.status as ProcessRow['status'],
    progress: str(r.progress),
    errorText: str(r.error_text),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    createdAt: Number(r.created_at),
    startedAt: num(r.started_at),
    finishedAt: num(r.finished_at),
  };
}

export function createProcessesRepo(db: DB) {
  const processes = {
    create(p: Omit<ProcessRow, 'status' | 'progress' | 'errorText' | 'createdAt' | 'startedAt' | 'finishedAt'>): ProcessRow {
      db.prepare(
        `INSERT INTO processes (id, kind, pr_id, title, detail, target_json, args_json, status, account_id, model_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      ).run(
        p.id,
        p.kind,
        p.prId,
        p.title,
        p.detail,
        p.target ? JSON.stringify(p.target) : null,
        p.args ? JSON.stringify(p.args) : null,
        p.accountId,
        p.modelId,
        Date.now(),
      );
      return this.get(p.id)!;
    },
    update(id: string, patch: Partial<Pick<ProcessRow, 'status' | 'progress' | 'errorText' | 'accountId' | 'modelId' | 'startedAt' | 'finishedAt'>>): void {
      const cur = this.get(id);
      if (!cur) return;
      const n = { ...cur, ...patch };
      db.prepare(
        'UPDATE processes SET status = ?, progress = ?, error_text = ?, account_id = ?, model_id = ?, started_at = ?, finished_at = ? WHERE id = ?',
      ).run(n.status, n.progress, n.errorText, n.accountId, n.modelId, n.startedAt, n.finishedAt, id);
    },
    get(id: string): ProcessRow | null {
      const r = db.prepare('SELECT * FROM processes WHERE id = ?').get(id) as Row | undefined;
      return r ? toProcess(r) : null;
    },
    /** Newest first. */
    list(limit = 200): ProcessRow[] {
      return (db.prepare('SELECT * FROM processes ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit) as Row[]).map(toProcess);
    },
    log(processId: string, level: ProcessLog['level'], text: string): void {
      // A job's log quotes what agents and commands printed, which can include a key from a config file or an error message.
      db.prepare('INSERT INTO process_logs (process_id, at, level, text) VALUES (?, ?, ?, ?)').run(processId, Date.now(), level, redactSecrets(text));
    },
    logs(processId: string, afterId = 0): ProcessLog[] {
      return (db.prepare('SELECT id, at, level, text FROM process_logs WHERE process_id = ? AND id > ? ORDER BY id').all(processId, afterId) as Row[]).map(
        (r) => ({ id: Number(r.id), at: Number(r.at), level: r.level as ProcessLog['level'], text: String(r.text) }),
      );
    },
    /** Processes left pending/running by a quit or crash. */
    recoverInterrupted(): number {
      const now = Date.now();
      const ids = (db.prepare("SELECT id FROM processes WHERE status IN ('pending', 'running')").all() as Row[]).map((r) => String(r.id));
      for (const id of ids) this.log(id, 'error', 'Interrupted: the app quit while this was running');
      return db
        .prepare(
          "UPDATE processes SET status = 'failed', error_text = 'Interrupted (app quit)', progress = NULL, finished_at = ? WHERE status IN ('pending', 'running')",
        )
        .run(now).changes;
    },
    /** Deletes finished processes beyond the newest `keep` (and their logs). */
    prune(keep = 300): number {
      return db
        .prepare(
          `DELETE FROM processes WHERE status NOT IN ('pending', 'running') AND id NOT IN
             (SELECT id FROM processes ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
        )
        .run(keep).changes;
    },
    /** Error texts of processes that failed recently (newest first). */
    recentErrors(since: number): string[] {
      return (
        db
          .prepare("SELECT error_text FROM processes WHERE status = 'failed' AND error_text IS NOT NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 200")
          .all(since) as Row[]
      ).map((r) => String(r.error_text));
    },
    clearFinished(): number {
      return db.prepare("DELETE FROM processes WHERE status NOT IN ('pending', 'running')").run().changes;
    },
  };
  return { processes };
}
