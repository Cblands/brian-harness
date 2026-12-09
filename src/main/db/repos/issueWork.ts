import { ulid } from 'ulid';
import { ISSUE_WORK_STATUSES, type Issue, type IssuePlan, type IssueWork, type IssueWorkStatus } from '@shared/issues';
import type { DB } from '../db';
import { json, str, type Row } from './row';

/** Where a commit that waits to be pushed lives. Kept out of `IssueWork`, which the window sees. */
export interface IssueWorkPaths {
  worktree: string | null;
  repoPath: string | null;
}

type Patch = Partial<
  Pick<
    IssueWork,
    'status' | 'accountId' | 'modelId' | 'plan' | 'planNoteId' | 'reportNoteId' | 'base' | 'branch' | 'commit' | 'prUrl' | 'processId' | 'errorText' | 'costUsd'
  >
> &
  Partial<IssueWorkPaths>;

export function createIssueWorkRepo(db: DB) {
  const toWork = (r: Row): IssueWork => {
    const plan = json<IssuePlan | Record<string, never>>(r.plan_json, {});
    const status = String(r.status) as IssueWorkStatus;
    return {
      id: String(r.id),
      repo: String(r.repo),
      number: Number(r.number),
      issue: json<Issue>(r.issue_json, null as never),
      // A status this version does not know (written by a newer one) reads as ended.
      status: ISSUE_WORK_STATUSES.includes(status) ? status : 'failed',
      trigger: r.trigger === 'auto' ? 'auto' : 'manual',
      accountId: str(r.account_id),
      modelId: str(r.model_id),
      plan: 'doable' in plan ? (plan as IssuePlan) : null,
      planNoteId: str(r.plan_note_id),
      reportNoteId: str(r.report_note_id),
      base: str(r.base),
      branch: str(r.branch),
      commit: str(r.commit_sha),
      prUrl: str(r.pr_url),
      processId: str(r.process_id),
      errorText: str(r.error_text),
      costUsd: Number(r.cost_usd ?? 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  };

  const issueWork = {
    create(w: { issue: Issue; trigger: 'manual' | 'auto'; accountId: string | null; modelId: string | null }, now = Date.now()): IssueWork {
      const id = ulid();
      db.prepare(
        "INSERT INTO issue_work (id, repo, number, issue_json, status, trigger, account_id, model_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'planning', ?, ?, ?, ?, ?)",
      ).run(id, w.issue.repo, w.issue.number, JSON.stringify(w.issue), w.trigger, w.accountId, w.modelId, now, now);
      return this.get(id)!;
    },
    get(id: string): IssueWork | null {
      const r = db.prepare('SELECT * FROM issue_work WHERE id = ?').get(id) as Row | undefined;
      return r ? toWork(r) : null;
    },
    paths(id: string): IssueWorkPaths {
      const r = db.prepare('SELECT worktree, repo_path FROM issue_work WHERE id = ?').get(id) as Row | undefined;
      return { worktree: str(r?.worktree), repoPath: str(r?.repo_path) };
    },
    update(id: string, p: Patch, now = Date.now()): IssueWork {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown issue work');
      const n = { ...cur, ...this.paths(id), ...p };
      db.prepare(
        `UPDATE issue_work SET status = ?, account_id = ?, model_id = ?, plan_json = ?, plan_note_id = ?, report_note_id = ?, base = ?, branch = ?, commit_sha = ?,
           worktree = ?, repo_path = ?, pr_url = ?, process_id = ?, error_text = ?, cost_usd = ?, updated_at = ? WHERE id = ?`,
      ).run(
        n.status,
        n.accountId,
        n.modelId,
        JSON.stringify(n.plan ?? {}),
        n.planNoteId,
        n.reportNoteId,
        n.base,
        n.branch,
        n.commit,
        n.worktree,
        n.repoPath,
        n.prUrl,
        n.processId,
        n.errorText,
        n.costUsd,
        now,
        id,
      );
      return this.get(id)!;
    },
    /** Adds to what the work has cost (an agent run reports its cost when it ends). */
    addCost(id: string, usd: number): void {
      if (usd) db.prepare('UPDATE issue_work SET cost_usd = cost_usd + ? WHERE id = ?').run(usd, id);
    },
    /** Newest first. */
    list(limit = 100): IssueWork[] {
      return (db.prepare('SELECT * FROM issue_work ORDER BY created_at DESC, id DESC LIMIT ?').all(limit) as Row[]).map(toWork);
    },
    /** Every attempt at one issue, newest first. Repository names compare without case, as GitHub's do. */
    forIssue(repo: string, number: number): IssueWork[] {
      return (
        db.prepare('SELECT * FROM issue_work WHERE repo = ? COLLATE NOCASE AND number = ? ORDER BY created_at DESC, id DESC').all(repo, number) as Row[]
      ).map(toWork);
    },
    withStatus(status: IssueWorkStatus): IssueWork[] {
      return (db.prepare('SELECT * FROM issue_work WHERE status = ? ORDER BY created_at DESC').all(status) as Row[]).map(toWork);
    },
    /** Work an agent was running when Brian quit is marked failed; it can be started again. */
    recoverInterrupted(now = Date.now()): number {
      return db
        .prepare(
          "UPDATE issue_work SET status = 'failed', error_text = 'Interrupted (Brian quit)', updated_at = ? WHERE status IN ('planning', 'implementing')",
        )
        .run(now).changes;
    },
  };

  return { issueWork };
}
