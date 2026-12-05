import { ulid } from 'ulid';
import type { ThreadState, ThreadVerdict, ThreadWatch, TrackedThread } from '@shared/reviewThreads';
import type { ReviewThreadComment } from '@shared/types';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toThread(r: Row): TrackedThread {
  let comments: ReviewThreadComment[];
  try {
    comments = JSON.parse(String(r.comments_json ?? '[]')) as ReviewThreadComment[];
  } catch {
    comments = [];
  }
  return {
    id: String(r.id),
    prId: String(r.pr_id),
    reviewId: String(r.review_id),
    draftCommentId: str(r.draft_comment_id),
    threadId: str(r.thread_id),
    path: str(r.path),
    line: num(r.line),
    body: String(r.body),
    severity: str(r.severity),
    kind: str(r.kind),
    state: String(r.state) as ThreadState,
    verdict: str(r.verdict) as ThreadVerdict | null,
    note: str(r.note),
    draft: str(r.draft),
    suggestResolve: !!r.suggest_resolve,
    resolvedBy: str(r.resolved_by) as TrackedThread['resolvedBy'],
    isResolved: !!r.is_resolved,
    comments,
    seenCount: Number(r.seen_count ?? 1),
    checkedHead: str(r.checked_head),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toWatch(r: Row): ThreadWatch {
  return {
    prId: String(r.pr_id),
    head: str(r.head),
    headChangedAt: num(r.head_changed_at),
    checkedHead: str(r.checked_head),
    checksDay: str(r.checks_day),
    checksToday: Number(r.checks_today ?? 0),
    lastPolledAt: num(r.last_polled_at),
    lastCheckedAt: num(r.last_checked_at),
    lastError: str(r.last_error),
    outsideChanges: Number(r.outside_changes ?? 0),
    closed: !!r.closed,
  };
}

const THREAD_COLS: Record<string, string> = {
  threadId: 'thread_id',
  path: 'path',
  line: 'line',
  state: 'state',
  verdict: 'verdict',
  note: 'note',
  draft: 'draft',
  suggestResolve: 'suggest_resolve',
  resolvedBy: 'resolved_by',
  isResolved: 'is_resolved',
  comments: 'comments_json',
  seenCount: 'seen_count',
  checkedHead: 'checked_head',
};

const WATCH_COLS: Record<string, string> = {
  head: 'head',
  headChangedAt: 'head_changed_at',
  checkedHead: 'checked_head',
  checksDay: 'checks_day',
  checksToday: 'checks_today',
  lastPolledAt: 'last_polled_at',
  lastCheckedAt: 'last_checked_at',
  lastError: 'last_error',
  outsideChanges: 'outside_changes',
  closed: 'closed',
};

const dbValue = (k: string, v: unknown) => (k === 'comments' ? JSON.stringify(v ?? []) : typeof v === 'boolean' ? (v ? 1 : 0) : (v ?? null));

/** Review follow-up (migration 33): posted threads and their PRs' watch state. */
export function createReviewThreadsRepo(db: DB) {
  const reviewThreads = {
    create(
      t: {
        prId: string;
        reviewId: string;
        draftCommentId: string | null;
        path: string | null;
        line: number | null;
        body: string;
        severity: string | null;
        kind: string | null;
        checkedHead: string | null;
      },
      now = Date.now(),
    ): TrackedThread {
      const id = ulid();
      db.prepare(
        `INSERT INTO review_threads (id, pr_id, review_id, draft_comment_id, path, line, body, severity, kind, checked_head, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, t.prId, t.reviewId, t.draftCommentId, t.path, t.line, t.body, t.severity, t.kind, t.checkedHead, now, now);
      return reviewThreads.get(id)!;
    },
    get(id: string): TrackedThread | null {
      const r = db.prepare('SELECT * FROM review_threads WHERE id = ?').get(id) as Row | undefined;
      return r ? toThread(r) : null;
    },
    /** For every open PR with followed threads: how many, how many need me, and whether all are settled. One query for the PRs list. */
    followUpByOpenPr(): Map<string, { needsYou: number; tracked: number; ready: boolean }> {
      const rows = db
        .prepare(
          `SELECT t.pr_id, COUNT(*) AS tracked, SUM(t.state = 'needs_you') AS needs_you, SUM(t.state NOT IN ('resolved', 'skipped')) AS unsettled
           FROM review_threads t JOIN prs p ON p.id = t.pr_id
           WHERE p.closed_at IS NULL GROUP BY t.pr_id`,
        )
        .all() as Row[];
      return new Map(rows.map((r) => [String(r.pr_id), { needsYou: Number(r.needs_you), tracked: Number(r.tracked), ready: Number(r.unsettled) === 0 }]));
    },
    forPr(prId: string): TrackedThread[] {
      return (db.prepare('SELECT * FROM review_threads WHERE pr_id = ? ORDER BY created_at, rowid').all(prId) as Row[]).map(toThread);
    },
    update(
      id: string,
      patch: Partial<
        Pick<
          TrackedThread,
          | 'threadId'
          | 'path'
          | 'line'
          | 'state'
          | 'verdict'
          | 'note'
          | 'draft'
          | 'suggestResolve'
          | 'resolvedBy'
          | 'isResolved'
          | 'comments'
          | 'seenCount'
          | 'checkedHead'
        >
      >,
      now = Date.now(),
    ): TrackedThread {
      const entries = Object.entries(patch).filter(([k, v]) => THREAD_COLS[k] && v !== undefined);
      if (entries.length) {
        db.prepare(`UPDATE review_threads SET ${entries.map(([k]) => `${THREAD_COLS[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(
          ...entries.map(([k, v]) => dbValue(k, v)),
          now,
          id,
        );
      }
      return reviewThreads.get(id)!;
    },
    /** Open threads (not resolved or skipped) of the review's PR: what a new review must not repeat. */
    open(prId: string): TrackedThread[] {
      return reviewThreads.forPr(prId).filter((t) => t.state === 'waiting' || t.state === 'needs_you');
    },
  };
  const reviewWatches = {
    get(prId: string): ThreadWatch | null {
      const r = db.prepare('SELECT * FROM review_watches WHERE pr_id = ?').get(prId) as Row | undefined;
      return r ? toWatch(r) : null;
    },
    ensure(prId: string, head: string | null, now = Date.now()): ThreadWatch {
      db.prepare('INSERT OR IGNORE INTO review_watches (pr_id, head, head_changed_at, checked_head) VALUES (?, ?, ?, ?)').run(prId, head, now, head);
      db.prepare('UPDATE review_watches SET closed = 0 WHERE pr_id = ?').run(prId);
      return reviewWatches.get(prId)!;
    },
    update(prId: string, patch: Partial<Omit<ThreadWatch, 'prId'>>): ThreadWatch {
      const entries = Object.entries(patch).filter(([k, v]) => WATCH_COLS[k] && v !== undefined);
      if (entries.length)
        db.prepare(`UPDATE review_watches SET ${entries.map(([k]) => `${WATCH_COLS[k]} = ?`).join(', ')} WHERE pr_id = ?`).run(
          ...entries.map(([k, v]) => dbValue(k, v)),
          prId,
        );
      return reviewWatches.get(prId)!;
    },
    /** PRs still followed: not closed, with at least one thread not resolved or skipped. */
    active(): ThreadWatch[] {
      return (
        db
          .prepare(
            "SELECT w.* FROM review_watches w WHERE w.closed = 0 AND EXISTS (SELECT 1 FROM review_threads t WHERE t.pr_id = w.pr_id AND t.state IN ('waiting', 'needs_you'))",
          )
          .all() as Row[]
      ).map(toWatch);
    },
  };
  return { reviewThreads, reviewWatches };
}
