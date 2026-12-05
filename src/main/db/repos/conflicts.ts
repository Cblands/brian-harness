import { ulid } from 'ulid';
import type { ConflictResolution } from '@shared/types';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toConflict(r: Row): ConflictResolution {
  return {
    id: String(r.id),
    prId: String(r.pr_id),
    headRef: String(r.head_ref),
    baseRef: String(r.base_ref),
    headSha: str(r.head_sha),
    repoPath: str(r.repo_path),
    worktreePath: str(r.worktree_path),
    noteId: str(r.note_id),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    status: r.status as ConflictResolution['status'],
    errorText: str(r.error_text),
    files: JSON.parse(String(r.files_json)) as string[],
    progress: str(r.progress),
    createdAt: Number(r.created_at),
    finishedAt: num(r.finished_at),
    pushedAt: num(r.pushed_at),
  };
}

export function createConflictsRepo(db: DB) {
  const conflicts = {
    create(r: {
      prId: string;
      headRef: string;
      baseRef: string;
      headSha: string | null;
      accountId: string | null;
      modelId: string | null;
    }): ConflictResolution {
      const id = ulid();
      db.prepare(
        `INSERT INTO conflict_resolutions (id, pr_id, head_ref, base_ref, head_sha, account_id, model_id, status, progress, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'running', 'Starting', ?)`,
      ).run(id, r.prId, r.headRef, r.baseRef, r.headSha, r.accountId, r.modelId, Date.now());
      return this.get(id)!;
    },
    update(
      id: string,
      patch: Partial<
        Pick<ConflictResolution, 'repoPath' | 'worktreePath' | 'noteId' | 'accountId' | 'modelId' | 'status' | 'errorText' | 'files' | 'progress' | 'pushedAt'>
      >,
    ): ConflictResolution {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown conflict resolution ${id}`);
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE conflict_resolutions SET repo_path = ?, worktree_path = ?, note_id = ?, account_id = ?, model_id = ?, status = ?, error_text = ?,
           files_json = ?, progress = ?, pushed_at = ?,
           finished_at = CASE WHEN ? != 'running' THEN COALESCE(finished_at, ?) ELSE NULL END WHERE id = ?`,
      ).run(
        n.repoPath,
        n.worktreePath,
        n.noteId,
        n.accountId,
        n.modelId,
        n.status,
        n.errorText,
        JSON.stringify(n.files),
        n.progress,
        n.pushedAt,
        n.status,
        Date.now(),
        id,
      );
      return this.get(id)!;
    },
    get(id: string): ConflictResolution | null {
      const r = db.prepare('SELECT * FROM conflict_resolutions WHERE id = ?').get(id) as Row | undefined;
      return r ? toConflict(r) : null;
    },
    latestForPr(prId: string): ConflictResolution | null {
      const r = db.prepare('SELECT * FROM conflict_resolutions WHERE pr_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(prId) as Row | undefined;
      return r ? toConflict(r) : null;
    },
    /** The latest conflict resolution of every open PR of mine, as the PRs list shows it. One query. */
    latestByOpenPr(): Map<string, Pick<ConflictResolution, 'id' | 'status' | 'createdAt' | 'errorText' | 'progress'>> {
      const rows = db
        .prepare(
          `SELECT c.pr_id, c.id, c.status, c.created_at, c.error_text, c.progress FROM prs p
           JOIN conflict_resolutions c ON c.rowid = (SELECT x.rowid FROM conflict_resolutions x WHERE x.pr_id = p.id ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)
           WHERE p.closed_at IS NULL AND p.is_mine = 1`,
        )
        .all() as Row[];
      return new Map(
        rows.map((r) => [
          String(r.pr_id),
          {
            id: String(r.id),
            status: r.status as ConflictResolution['status'],
            createdAt: Number(r.created_at),
            errorText: str(r.error_text),
            progress: str(r.progress),
          },
        ]),
      );
    },
    /** Rows left 'running' by a quit or crash (their worktrees are cleaned up by the caller). */
    interrupted(): ConflictResolution[] {
      return (db.prepare("SELECT * FROM conflict_resolutions WHERE status = 'running'").all() as Row[]).map(toConflict);
    },
  };
  return { conflicts };
}
