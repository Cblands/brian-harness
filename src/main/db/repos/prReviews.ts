import { ulid } from 'ulid';
import type { PrReviewInfo, ReviewCoverage, ReviewDraft, ReviewEvent, ReviewMode } from '@shared/types';
import type { DB } from '../db';
import { bool, num, str, type Row } from './row';

function toReview(r: Row): PrReviewInfo {
  return {
    id: String(r.id),
    prId: String(r.pr_id),
    headSha: str(r.head_sha),
    noteId: str(r.note_id),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    conversationId: str(r.conversation_id),
    status: r.status as PrReviewInfo['status'],
    errorText: str(r.error_text),
    truncated: bool(r.truncated),
    createdAt: Number(r.created_at),
    finishedAt: num(r.finished_at),
    draft: r.draft_json ? (JSON.parse(String(r.draft_json)) as ReviewDraft) : null,
    postedAt: num(r.posted_at),
    postedUrl: str(r.posted_url),
    postedEvent: (str(r.posted_event) as ReviewEvent | null) ?? null,
    mode: (str(r.mode) as ReviewMode | null) ?? null,
    coverage: r.coverage_json ? (JSON.parse(String(r.coverage_json)) as ReviewCoverage) : null,
  };
}

export function createPrReviewsRepo(db: DB) {
  const prReviews = {
    create(r: { prId: string; headSha: string | null; personaId: string | null; truncated: boolean }): PrReviewInfo {
      const id = ulid();
      db.prepare(`INSERT INTO pr_reviews (id, pr_id, head_sha, persona_id, status, truncated, created_at) VALUES (?, ?, ?, ?, 'running', ?, ?)`).run(
        id,
        r.prId,
        r.headSha,
        r.personaId,
        r.truncated ? 1 : 0,
        Date.now(),
      );
      return this.get(id)!;
    },
    update(
      id: string,
      patch: Partial<
        Pick<
          PrReviewInfo,
          | 'noteId'
          | 'accountId'
          | 'modelId'
          | 'conversationId'
          | 'status'
          | 'errorText'
          | 'truncated'
          | 'draft'
          | 'postedAt'
          | 'postedUrl'
          | 'postedEvent'
          | 'mode'
          | 'coverage'
        >
      >,
    ): PrReviewInfo {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown review ${id}`);
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE pr_reviews SET note_id = ?, account_id = ?, model_id = ?, conversation_id = ?, status = ?, error_text = ?, truncated = ?,
           draft_json = ?, posted_at = ?, posted_url = ?, posted_event = ?, mode = ?, coverage_json = ?,
           finished_at = CASE WHEN ? != 'running' THEN COALESCE(finished_at, ?) ELSE NULL END WHERE id = ?`,
      ).run(
        n.noteId,
        n.accountId,
        n.modelId,
        n.conversationId,
        n.status,
        n.errorText,
        n.truncated ? 1 : 0,
        n.draft ? JSON.stringify(n.draft) : null,
        n.postedAt,
        n.postedUrl,
        n.postedEvent,
        n.mode,
        n.coverage ? JSON.stringify(n.coverage) : null,
        n.status,
        Date.now(),
        id,
      );
      return this.get(id)!;
    },
    get(id: string): PrReviewInfo | null {
      const r = db.prepare('SELECT * FROM pr_reviews WHERE id = ?').get(id) as Row | undefined;
      return r ? toReview(r) : null;
    },
    forPr(prId: string): PrReviewInfo[] {
      return (db.prepare('SELECT * FROM pr_reviews WHERE pr_id = ? ORDER BY created_at DESC, rowid DESC').all(prId) as Row[]).map(toReview);
    },
    /**
     * For every open PR that has a review: the latest one, how many there are, and the head the
     * latest finished one looked at. One query for the PRs list, instead of every review of every PR.
     */
    summaryByOpenPr(): Map<string, { latest: PrReviewInfo; count: number; done: { headSha: string | null } | null }> {
      const rows = db
        .prepare(
          `SELECT r.*,
             (SELECT COUNT(*) FROM pr_reviews c WHERE c.pr_id = p.id) AS review_count,
             (SELECT COUNT(*) FROM pr_reviews d WHERE d.pr_id = p.id AND d.status = 'done') AS done_count,
             (SELECT d.head_sha FROM pr_reviews d WHERE d.pr_id = p.id AND d.status = 'done' ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1) AS done_head
           FROM prs p
           JOIN pr_reviews r ON r.rowid = (SELECT x.rowid FROM pr_reviews x WHERE x.pr_id = p.id ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)
           WHERE p.closed_at IS NULL`,
        )
        .all() as Row[];
      return new Map(
        rows.map((r) => [
          String(r.pr_id),
          { latest: toReview(r), count: Number(r.review_count), done: Number(r.done_count) ? { headSha: str(r.done_head) } : null },
        ]),
      );
    },
    /** Reviews left 'running' by a quit or crash. */
    recoverInterrupted(): number {
      return db
        .prepare(
          `UPDATE pr_reviews SET status = 'error', error_text = COALESCE(error_text, 'Interrupted (app quit)'), finished_at = ? WHERE status = 'running'`,
        )
        .run(Date.now()).changes;
    },
  };
  return { prReviews };
}
