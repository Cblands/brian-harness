import type { CiState, PrRow, ReviewDecision } from '@shared/types';
import type { DB } from '../db';
import { bool, num, str, type Row } from './row';

export interface PrActivity {
  commentCount: number | null;
  reviewCommentCount: number | null;
  lastCommentId: string | null;
  lastCommentAt: number | null;
  lastReviewId: string | null;
  lastReviewAt: number | null;
  activityAt: number | null;
}

function toPr(r: Row): PrRow {
  return {
    id: String(r.id),
    repo: String(r.repo),
    number: Number(r.number),
    title: String(r.title),
    url: String(r.url),
    authorLogin: str(r.author_login),
    authorIsBot: bool(r.author_is_bot),
    isMine: bool(r.is_mine),
    inTeam: bool(r.in_team),
    isDraft: bool(r.is_draft),
    reviewDecision: str(r.review_decision) as ReviewDecision,
    myReviewRequested: bool(r.my_review_requested),
    ciState: str(r.ci_state) as CiState,
    additions: num(r.additions),
    deletions: num(r.deletions),
    changedFiles: num(r.changed_files),
    headRef: str(r.head_ref),
    baseRef: str(r.base_ref),
    headSha: str(r.head_sha),
    mergeable: str(r.mergeable),
    mergeState: str(r.merge_state),
    mergeMethod: str(r.merge_method),
    nodeId: str(r.node_id),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    closedAt: num(r.closed_at),
  };
}

export function createPrsRepo(db: DB) {
  const prs = {
    upsert(p: Omit<PrRow, 'closedAt'>, now: number): void {
      db.prepare(
        `INSERT INTO prs (id, repo, number, title, url, author_login, author_is_bot, merge_state, merge_method, is_mine, in_team, is_draft, review_decision, my_review_requested,
           ci_state, additions, deletions, changed_files, head_ref, base_ref, head_sha, created_at, updated_at, last_seen_at, closed_at)
         VALUES (@id, @repo, @number, @title, @url, @authorLogin, @authorIsBot, @mergeState, @mergeMethod, @isMine, @inTeam, @isDraft, @reviewDecision, @myReviewRequested,
           @ciState, @additions, @deletions, @changedFiles, @headRef, @baseRef, @headSha, @createdAt, @updatedAt, @now, NULL)
         ON CONFLICT (id) DO UPDATE SET title = excluded.title, url = excluded.url, author_login = excluded.author_login,
           author_is_bot = excluded.author_is_bot, merge_state = excluded.merge_state, merge_method = excluded.merge_method,
           is_mine = excluded.is_mine, in_team = excluded.in_team, is_draft = excluded.is_draft, review_decision = excluded.review_decision,
           my_review_requested = excluded.my_review_requested, ci_state = excluded.ci_state, additions = excluded.additions,
           deletions = excluded.deletions, changed_files = excluded.changed_files, head_ref = excluded.head_ref, base_ref = excluded.base_ref,
           head_sha = excluded.head_sha, updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at, closed_at = NULL`,
      ).run({
        ...p,
        authorIsBot: p.authorIsBot ? 1 : 0,
        isMine: p.isMine ? 1 : 0,
        inTeam: p.inTeam ? 1 : 0,
        isDraft: p.isDraft ? 1 : 0,
        myReviewRequested: p.myReviewRequested ? 1 : 0,
        now,
      });
    },
    /** PRs not returned by the latest successful poll are closed, merged, or out of scope. Returns them. */
    closeUnseen(seenAt: number): PrRow[] {
      const gone = (db.prepare('SELECT * FROM prs WHERE closed_at IS NULL AND last_seen_at < ?').all(seenAt) as Row[]).map(toPr);
      db.prepare('UPDATE prs SET closed_at = ? WHERE closed_at IS NULL AND last_seen_at < ?').run(seenAt, seenAt);
      return gone;
    },
    setLabels(id: string, labels: string[]): void {
      db.prepare('UPDATE prs SET labels_json = ? WHERE id = ?').run(JSON.stringify(labels), id);
    },
    labels(id: string): string[] {
      const r = db.prepare('SELECT labels_json FROM prs WHERE id = ?').get(id) as { labels_json: string | null } | undefined;
      try {
        return r?.labels_json ? (JSON.parse(r.labels_json) as string[]) : [];
      } catch {
        return [];
      }
    },
    setNodeAndMergeable(id: string, nodeId: string | null, mergeable: string | null): void {
      db.prepare('UPDATE prs SET node_id = COALESCE(?, node_id), mergeable = ? WHERE id = ?').run(nodeId, mergeable, id);
    },
    activity(id: string): PrActivity | null {
      const r = db
        .prepare(
          `SELECT comment_count, review_comment_count, last_comment_id, last_comment_at, last_review_id, last_review_at, activity_at
           FROM prs WHERE id = ?`,
        )
        .get(id) as Row | undefined;
      return r
        ? {
            commentCount: num(r.comment_count),
            reviewCommentCount: num(r.review_comment_count),
            lastCommentId: str(r.last_comment_id),
            lastCommentAt: num(r.last_comment_at),
            lastReviewId: str(r.last_review_id),
            lastReviewAt: num(r.last_review_at),
            activityAt: num(r.activity_at),
          }
        : null;
    },
    setActivity(id: string, a: Omit<PrActivity, 'activityAt'>, at: number): void {
      db.prepare(
        `UPDATE prs SET comment_count = ?, review_comment_count = ?, last_comment_id = ?, last_comment_at = ?, last_review_id = ?,
           last_review_at = ?, activity_at = ? WHERE id = ?`,
      ).run(a.commentCount, a.reviewCommentCount, a.lastCommentId, a.lastCommentAt, a.lastReviewId, a.lastReviewAt, at, id);
    },
    setUnresolved(id: string, count: number, at: number): void {
      db.prepare('UPDATE prs SET unresolved_threads = ?, threads_checked_at = ? WHERE id = ?').run(count, at, id);
    },
    /** Unresolved thread counts and when they were last checked, for open PRs. */
    threadCounts(): Map<string, { unresolved: number | null; checkedAt: number | null }> {
      const rows = db.prepare('SELECT id, unresolved_threads, threads_checked_at FROM prs WHERE closed_at IS NULL').all() as Row[];
      return new Map(rows.map((r) => [String(r.id), { unresolved: num(r.unresolved_threads), checkedAt: num(r.threads_checked_at) }]));
    },
    /** Brian merged or closed it: out of the open list now, not at the next poll. */
    markClosed(id: string, state: 'merged' | 'closed', at: number): void {
      db.prepare('UPDATE prs SET closed_at = ?, final_state = ?, local_change_at = ? WHERE id = ?').run(at, state, at, id);
    },
    /** Brian changed what GitHub will report (e.g. pushed a conflict resolution); GitHub recomputes. */
    setLocalMergeState(id: string, mergeState: string, mergeable: string, at: number): void {
      db.prepare('UPDATE prs SET merge_state = ?, mergeable = ?, local_change_at = ? WHERE id = ?').run(mergeState, mergeable, at, id);
    },
    localChangeAt(id: string): number | null {
      const r = db.prepare('SELECT local_change_at FROM prs WHERE id = ?').get(id) as Row | undefined;
      return r ? num(r.local_change_at) : null;
    },
    /** Still returned by the search (so not closed by closeUnseen) without taking its data. */
    touchSeen(id: string, at: number): void {
      db.prepare('UPDATE prs SET last_seen_at = ? WHERE id = ?').run(at, id);
    },
    setFinalState(id: string, state: 'merged' | 'closed'): void {
      db.prepare('UPDATE prs SET final_state = ? WHERE id = ?').run(state, id);
    },
    finalState(id: string): 'merged' | 'closed' | null {
      const r = db.prepare('SELECT final_state FROM prs WHERE id = ?').get(id) as Row | undefined;
      return r?.final_state === 'merged' || r?.final_state === 'closed' ? r.final_state : null;
    },
    listOpen(): PrRow[] {
      return (db.prepare('SELECT * FROM prs WHERE closed_at IS NULL ORDER BY updated_at DESC').all() as Row[]).map(toPr);
    },
    get(id: string): PrRow | null {
      const r = db.prepare('SELECT * FROM prs WHERE id = ?').get(id) as Row | undefined;
      return r ? toPr(r) : null;
    },
  };
  return { prs };
}
