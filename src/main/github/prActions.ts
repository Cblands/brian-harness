import type { PrRow } from '@shared/types';
import { mergeBadge } from '@shared/mergeBadge';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import type { GhClient } from './client';
import type { ExecCtx } from '../autonomy/proposals';

/**
 * Merge and close for the user's own PRs, run by the github.merge / github.close executors
 * (autonomy and approval are decided by Proposals), audit-logged with the proposal id. Merge
 * is offered only when GitHub reports the PR mergeable, uses the repo's default merge method
 * for the user, and GitHub still enforces its rules.
 */
export class PrActions {
  constructor(
    private readonly deps: {
      repos: Repos;
      gh: Pick<GhClient, 'mergePr' | 'closePr'>;
      tracker: Pick<Tracker, 'track'>;
      /** Background re-poll after a write (not awaited: a poll can take minutes). */
      afterWrite(): Promise<void>;
      onChanged(): void;
    },
  ) {}

  private readonly inFlight = new Set<string>();

  /** Checks the PR can be merged or closed (throws a clear error). */
  ownPr(prId: string, kind: 'github.merge' | 'github.close'): PrRow {
    const { repos } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    if (!pr.isMine) throw new Error('Merge and close are for your own PRs');
    if (pr.closedAt) throw new Error('This PR is already closed');
    if (kind === 'github.merge') {
      const badge = mergeBadge(pr);
      if (!badge?.canMerge) throw new Error(`Not mergeable right now (${badge?.label ?? 'merge state unknown'}). Refresh if you just fixed it.`);
    }
    return pr;
  }

  async merge(prId: string, ctx: ExecCtx): Promise<void> {
    const pr = this.ownPr(prId, 'github.merge');
    const method = pr.mergeMethod ?? 'MERGE';
    ctx.job.log(`gh pr merge ${pr.url} (${method.toLowerCase()})`);
    await this.write(pr, 'github.merge', 'merged', { method }, ctx, () => this.deps.gh.mergePr(pr.url, method));
    this.deps.tracker.track('pr_merged_by_me', { refKind: 'pr', refId: pr.id, meta: { method } });
  }

  async close(prId: string, ctx: ExecCtx): Promise<void> {
    const pr = this.ownPr(prId, 'github.close');
    ctx.job.log(`gh pr close ${pr.url}`);
    await this.write(pr, 'github.close', 'closed', {}, ctx, () => this.deps.gh.closePr(pr.url));
    this.deps.tracker.track('pr_closed_by_me', { refKind: 'pr', refId: pr.id });
  }

  private async write(
    pr: PrRow,
    taskKind: string,
    final: 'merged' | 'closed',
    extra: Record<string, unknown>,
    ctx: ExecCtx,
    fn: () => Promise<void>,
  ): Promise<void> {
    if (this.inFlight.has(pr.id)) throw new Error(`Already ${final === 'merged' ? 'merging' : 'closing'} ${pr.repo}#${pr.number}`);
    this.inFlight.add(pr.id);
    const action = { prId: pr.id, url: pr.url, ...extra };
    const audit = { actor: ctx.actor, taskKind, integration: 'github', action, proposalId: ctx.proposalId };
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.deps.repos.audit.record({ ...audit, result: 'error', detail: msg });
      throw e;
    } finally {
      this.inFlight.delete(pr.id);
    }
    this.deps.repos.audit.record({ ...audit, result: 'ok', detail: pr.url });
    // GitHub confirmed: drop it from the open list now; the background poll only confirms.
    this.deps.repos.prs.markClosed(pr.id, final, Date.now());
    this.deps.repos.notifications.resolveBySource(pr.id, 'pr_');
    this.deps.onChanged();
    void this.deps.afterWrite().catch(() => {});
  }
}
