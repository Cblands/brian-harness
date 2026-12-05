import { ulid } from 'ulid';
import type { CommentAction, PrCommentReview, ReviewThread } from '@shared/types';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toCommentReview(r: Row): PrCommentReview {
  return {
    id: String(r.id),
    prId: String(r.pr_id),
    headSha: str(r.head_sha),
    noteId: str(r.note_id),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    conversationId: str(r.conversation_id),
    status: r.status as PrCommentReview['status'],
    errorText: str(r.error_text),
    threads: JSON.parse(String(r.threads_json)) as ReviewThread[],
    actions: JSON.parse(String(r.actions_json)) as CommentAction[],
    createdAt: Number(r.created_at),
    finishedAt: num(r.finished_at),
  };
}

export function createCommentReviewsRepo(db: DB) {
  const commentReviews = {
    create(r: { prId: string; headSha: string | null }): PrCommentReview {
      const id = ulid();
      db.prepare(`INSERT INTO pr_comment_reviews (id, pr_id, head_sha, status, created_at) VALUES (?, ?, ?, 'running', ?)`).run(
        id,
        r.prId,
        r.headSha,
        Date.now(),
      );
      return this.get(id)!;
    },
    update(
      id: string,
      patch: Partial<Pick<PrCommentReview, 'noteId' | 'accountId' | 'modelId' | 'conversationId' | 'status' | 'errorText' | 'threads' | 'actions'>>,
    ): PrCommentReview {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown comment review ${id}`);
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE pr_comment_reviews SET note_id = ?, account_id = ?, model_id = ?, conversation_id = ?, status = ?, error_text = ?,
           threads_json = ?, actions_json = ?, finished_at = CASE WHEN ? != 'running' THEN COALESCE(finished_at, ?) ELSE NULL END
         WHERE id = ?`,
      ).run(
        n.noteId,
        n.accountId,
        n.modelId,
        n.conversationId,
        n.status,
        n.errorText,
        JSON.stringify(n.threads),
        JSON.stringify(n.actions),
        n.status,
        Date.now(),
        id,
      );
      return this.get(id)!;
    },
    get(id: string): PrCommentReview | null {
      const r = db.prepare('SELECT * FROM pr_comment_reviews WHERE id = ?').get(id) as Row | undefined;
      return r ? toCommentReview(r) : null;
    },
    latestForPr(prId: string): PrCommentReview | null {
      const r = db.prepare('SELECT * FROM pr_comment_reviews WHERE pr_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(prId) as Row | undefined;
      return r ? toCommentReview(r) : null;
    },
    /** The latest comment review of every open PR of mine, as the PRs list shows it. One query, and no thread or action JSON is read. */
    latestByOpenPr(): Map<string, Pick<PrCommentReview, 'id' | 'status' | 'createdAt' | 'errorText'>> {
      const rows = db
        .prepare(
          `SELECT c.pr_id, c.id, c.status, c.created_at, c.error_text FROM prs p
           JOIN pr_comment_reviews c ON c.rowid = (SELECT x.rowid FROM pr_comment_reviews x WHERE x.pr_id = p.id ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)
           WHERE p.closed_at IS NULL AND p.is_mine = 1`,
        )
        .all() as Row[];
      return new Map(
        rows.map((r) => [
          String(r.pr_id),
          { id: String(r.id), status: r.status as PrCommentReview['status'], createdAt: Number(r.created_at), errorText: str(r.error_text) },
        ]),
      );
    },
    recoverInterrupted(): number {
      return db
        .prepare(
          `UPDATE pr_comment_reviews SET status = 'error', error_text = COALESCE(error_text, 'Interrupted (app quit)'), finished_at = ? WHERE status = 'running'`,
        )
        .run(Date.now()).changes;
    },
  };
  return { commentReviews };
}
