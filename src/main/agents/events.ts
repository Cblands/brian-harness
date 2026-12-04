import type { AgentEventName, BrianEvent } from '@shared/agents';
import type { Repos } from '../db/repos/index';
import type { PrEvent, PrEventKind } from '../github/monitor';

type Listener = (e: BrianEvent) => void;

/**
 * In-process event bus. Monitors emit; the agent scheduler listens.
 * Listeners run synchronously and must not throw (errors are swallowed per listener).
 */
export class EventBus {
  private readonly listeners = new Set<Listener>();

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(e: BrianEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {
        /* one bad listener must not stop the others */
      }
    }
  }
}

const PR_EVENT_NAMES: Partial<Record<PrEventKind, AgentEventName>> = {
  pr_review_requested: 'pr.review_requested',
  pr_review_requested_team: 'pr.review_requested',
  pr_new_team_pr: 'pr.new_team_pr',
  pr_approved: 'pr.approved',
  pr_changes_requested: 'pr.changes_requested',
  pr_new_comment: 'pr.new_comment',
  pr_ci_failed: 'pr.ci_failed',
  pr_merge_conflict: 'pr.merge_conflict',
  pr_merged: 'pr.merged',
  pr_closed: 'pr.closed',
  pr_opened_by_me: 'pr.opened_by_me',
  pr_ready_for_review: 'pr.ready_for_review',
};

/** A GitHub monitor event as a bus event (null for kinds agents can't subscribe to). */
export function busEventFromPr(e: PrEvent, repos: Pick<Repos, 'prs'>, at = Date.now()): BrianEvent | null {
  const name = PR_EVENT_NAMES[e.kind];
  if (!name) return null;
  const pr = repos.prs.get(e.pr.id);
  return {
    name,
    at,
    key: `${e.pr.id}|${e.kind}|${e.marker}`,
    title: e.title,
    payload: {
      prId: e.pr.id,
      repo: e.pr.repo,
      number: e.pr.number,
      prTitle: e.pr.title,
      url: pr?.url,
      author: pr?.authorLogin ?? null,
      labels: repos.prs.labels(e.pr.id),
      isMine: pr?.isMine ?? false,
      bot: !!e.bot,
      actors: e.actors,
      ...(e.kind === 'pr_review_requested' || e.kind === 'pr_review_requested_team' ? { direct: e.kind === 'pr_review_requested' } : {}),
      detail: e.body,
    },
  };
}
