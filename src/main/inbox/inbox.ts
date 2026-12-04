import type { InboxItem, NavTarget } from '@shared/types';
import type { NotificationRow, Repos } from '../db/repos/index';
import type { Proposals } from '../autonomy/proposals';
import { stageTitle } from '@shared/pipelines';
import { minLevel } from '@shared/autonomy';

/**
 * A producer of attention items: stored notifications, proposals awaiting a decision, and the
 * agent runs and pipeline runs that need the user.
 */
export interface InboxSource {
  readonly kind: string;
  list(now: number): InboxItem[];
  /** Attention items only: what the badge, tray and popover count. */
  count(now: number): number;
  resolve(localId: string): void;
  /** Earliest future time at which count() may change without a write (auto-resolve, proposal expiry). */
  nextChangeAt(now: number): number | null;
  /** The user opened the item (optional; Metrics' opened rate). */
  opened?(localId: string): void;
}

/** A stored notification that is about one PR (grouped into that PR's inbox row). */
function isPrEvent(n: NotificationRow): boolean {
  return n.sourceKind.startsWith('pr_') && n.target?.view === 'prs' && !!n.sourceId;
}

/** Row wording for event kinds, used in a PR row's summary line. */
const SHORT: Record<string, string> = {
  pr_review_requested: 'review requested from you',
  pr_review_requested_team: 'review requested from your team',
  pr_new_team_pr: 'new PR',
  pr_changes_requested: 'changes requested',
  pr_approved: 'approved',
  pr_ready_to_merge: 'ready to merge',
  pr_ci_failed: 'CI failed',
  pr_merge_conflict: 'merge conflict',
  pr_merged: 'merged',
  pr_closed: 'closed',
};

/**
 * Stored notifications as inbox rows. Events about one PR fold into one row: its title is the
 * PR, its body sums up the open events, its tier is the highest of them, and its drawer lists
 * each event. Resolving or opening the row acts on all of its events. Other notifications are
 * one row each.
 */
export class NotificationsSource implements InboxSource {
  readonly kind = 'notification';
  constructor(private readonly repos: Repos) {}

  list(now: number): InboxItem[] {
    const rows = this.repos.notifications.listOpen(now);
    const groups = new Map<string, NotificationRow[]>();
    const items: InboxItem[] = [];
    for (const n of rows) {
      if (isPrEvent(n)) groups.set(n.sourceId!, [...(groups.get(n.sourceId!) ?? []), n]);
      else items.push(this.single(n));
    }
    for (const [prId, events] of groups) items.push(this.prRow(prId, events));
    return items;
  }

  private single(n: NotificationRow): InboxItem {
    const pr = n.target?.view === 'prs' && n.target.prId ? this.repos.prs.get(n.target.prId) : null;
    return {
      id: `${this.kind}:${n.id}`,
      sourceKind: n.sourceKind,
      title: n.title,
      body: n.body,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      actions: n.target ? ['open'] : [],
      target: n.target,
      priority: n.priority,
      tier: n.tier,
      openResolves: true,
      resolveLabel: 'Ack',
      ...(pr ? { externalUrl: pr.url, prId: pr.id } : {}),
    };
  }

  private prRow(prId: string, events: NotificationRow[]): InboxItem {
    const pr = this.repos.prs.get(prId);
    const newest = events.reduce((a, b) => ((b.updatedAt ?? b.createdAt) > (a.updatedAt ?? a.createdAt) ? b : a));
    const attention = events.some((e) => e.tier === 'attention');
    // The most important event names the row: newest attention event, else newest.
    const lead = [...events].sort(
      (a, b) => Number(b.tier === 'attention') - Number(a.tier === 'attention') || (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt),
    )[0]!;
    const parts = events.map((e) => {
      if (e.sourceKind === 'pr_new_comment' || e.sourceKind === 'pr_bot_comments' || e.sourceKind === 'pr_bot_review')
        return e.title.replace(/:\s*\S+#\d+\s*$/, '');
      if (e.sourceKind === 'pr_approved' || e.sourceKind === 'pr_changes_requested')
        return e.title.replace(/:\s*\S+#\d+\s*$/, '').replace(/^\w/, (c) => c.toLowerCase());
      return SHORT[e.sourceKind] ?? e.title;
    });
    const actions: InboxItem['actions'] = ['open'];
    if (pr && events.some((e) => e.sourceKind === 'pr_bot_comments')) actions.unshift('review_comments');
    return {
      id: `${this.kind}:pr:${prId}`,
      sourceKind: lead.sourceKind,
      title: pr ? `${pr.repo}#${pr.number}: ${pr.title}` : prId,
      body: [...new Set(parts)].join(' · '),
      createdAt: Math.min(...events.map((e) => e.createdAt)),
      updatedAt: events.length > 1 || newest.updatedAt ? (newest.updatedAt ?? newest.createdAt) : null,
      actions,
      target: { view: 'prs', prId },
      priority: events.every((e) => e.priority === 'low') ? 'low' : 'normal',
      tier: attention ? 'attention' : 'activity',
      openResolves: false,
      resolveLabel: 'Ack',
      ...(pr ? { externalUrl: pr.url, prId: pr.id } : { prId }),
      events: events
        .map((e) => ({ id: e.id, kind: e.sourceKind, title: e.title, body: e.body, tier: e.tier, at: e.updatedAt ?? e.createdAt }))
        .sort((a, b) => b.at - a.at),
      mute: { prId, repo: pr?.repo ?? prId.split('#')[0]!, author: pr?.authorLogin ?? null },
    };
  }

  count(now: number) {
    return this.repos.notifications.countOpen(now, 'attention');
  }
  resolve(localId: string) {
    if (localId.startsWith('pr:')) this.repos.notifications.resolveBySource(localId.slice(3), 'pr_');
    else this.repos.notifications.markRead(localId);
  }
  /** The user opened the row (for Metrics' opened rate). */
  opened(localId: string) {
    if (localId.startsWith('pr:')) this.repos.notifications.markOpenedBySource(localId.slice(3), 'pr_');
    else this.repos.notifications.markOpened([localId]);
  }
  nextChangeAt(now: number) {
    return this.repos.notifications.nextAutoResolveAt(now);
  }
}

/**
 * Proposals awaiting a decision: attention rows with Approve / Reject /
 * Open. Executed, rejected and expired proposals leave the inbox by themselves.
 */
export class ProposalsSource implements InboxSource {
  readonly kind = 'proposal';
  constructor(
    private readonly repos: Repos,
    private readonly proposals: Pick<Proposals, 'targetOf' | 'reject'>,
  ) {}

  /** Alert proposals (opsgenie.*) live in On-call, not here. */
  private open(now: number) {
    return this.repos.proposals.listOpen(now).filter((p) => p.sourceKind !== 'alert');
  }

  list(now: number): InboxItem[] {
    return this.open(now).map((p) => {
      const target = this.proposals.targetOf(p);
      return {
        id: `${this.kind}:${p.id}`,
        sourceKind: 'proposal',
        title: p.title,
        body: `${p.agentId?.startsWith('pipeline:') ? 'Proposed by a pipeline' : p.actor === 'agent' ? 'Proposed by an agent' : 'Proposed by you'} · ${p.taskKind}`,
        createdAt: p.createdAt,
        updatedAt: null,
        actions: target ? ['approve', 'open'] : ['approve'],
        target,
        priority: 'normal',
        tier: 'attention',
        openResolves: false,
        resolveLabel: 'Reject',
        proposal: {
          id: p.id,
          taskKind: p.taskKind,
          level: p.cap ? minLevel(this.repos.autonomy.level(p.taskKind), p.cap) : this.repos.autonomy.level(p.taskKind),
          preview: p.previewMd,
          expiresAt: p.expiresAt,
        },
      };
    });
  }
  count(now: number) {
    return this.open(now).length;
  }
  resolve(localId: string) {
    this.proposals.reject(localId);
  }
  nextChangeAt(now: number) {
    return this.repos.proposals.nextChangeAt(now);
  }
}

/**
 * Agent runs that need the user: the model flagged needs_attention,
 * or the run failed. Open goes to the run's message in the agent's conversation.
 */
export class AgentRunsSource implements InboxSource {
  readonly kind = 'agent_run';
  constructor(private readonly repos: Repos) {}

  list(): InboxItem[] {
    return this.repos.agentRuns.listAttention().map((r) => {
      const agent = this.repos.agents.get(r.agentId);
      const name = agent?.name ?? 'Deleted agent';
      const failed = r.status === 'error';
      // The nightly consolidation's flagged runs are about profile suggestions waiting in the Brain view.
      const brainTarget: NavTarget | null = agent?.action === 'consolidate' && !failed ? { view: 'brain', tab: 'suggestions' } : null;
      const target: NavTarget | null =
        brainTarget ?? (r.conversationId ? { view: 'chat', conversationId: r.conversationId, ...(r.messageId ? { messageId: r.messageId } : {}) } : null);
      return {
        id: `${this.kind}:${r.id}`,
        sourceKind: failed ? 'agent_run_failed' : 'agent_run',
        title: failed ? `${name} failed` : `${name}: ${r.summary ?? 'needs you'}`,
        body: failed ? (r.errorText ?? '') : r.trigger.kind === 'event' ? r.trigger.event.title : r.trigger.kind === 'cron' ? 'Scheduled run' : 'Run by hand',
        createdAt: r.finishedAt ?? r.startedAt,
        updatedAt: null,
        actions: target ? ['open'] : [],
        target,
        priority: 'normal',
        tier: 'attention',
        openResolves: true,
        resolveLabel: 'Ack',
      };
    });
  }
  count() {
    return this.repos.agentRuns.listAttention().length;
  }
  resolve(localId: string) {
    this.repos.agentRuns.update(localId, { seenAt: Date.now() });
  }
  nextChangeAt() {
    return null;
  }
}

/**
 * Pipeline runs that need the user: a stage waiting to be approved, a gate
 * ("Ready to merge?"), or a paused run (gave up, budget, failure). Runs waiting on a proposal
 * are not listed: the proposal's own row is the action.
 */
export class PipelineRunsSource implements InboxSource {
  readonly kind = 'pipeline';
  constructor(
    private readonly repos: Repos,
    private readonly engine: { markSeen(runId: string): void },
  ) {}

  list(): InboxItem[] {
    return this.repos.pipelineRuns
      .listNeedsUser()
      .filter((r) => r.state.waitingOn !== 'proposal' || r.status === 'paused')
      .map((r): InboxItem => {
        const pr = this.repos.prs.get(r.prId);
        const ref = pr ? `${pr.repo}#${pr.number}` : r.prId;
        const stage = r.pipeline.stages[r.currentStage];
        const lastGate = r.state.waitingOn === 'gate' && r.currentStage === r.pipeline.stages.length - 1;
        const paused = r.status === 'paused';
        return {
          id: `${this.kind}:${r.id}`,
          sourceKind: paused ? 'pipeline_paused' : lastGate ? 'pipeline_ready_to_merge' : 'pipeline_waiting',
          title: lastGate ? `Ready to merge: ${ref}` : paused ? `Pipeline paused: ${ref}` : `Pipeline waiting: ${ref}`,
          body: [r.waitReason, stage ? `${r.pipeline.name} · ${stageTitle(stage)}${r.cycle ? ` · fix cycle ${r.cycle + 1}` : ''}` : r.pipeline.name]
            .filter(Boolean)
            .join(' · '),
          createdAt: r.startedAt,
          updatedAt: null,
          actions: ['open'],
          target: { view: 'prs', prId: r.prId },
          priority: 'normal',
          tier: 'attention',
          openResolves: false,
          resolveLabel: 'Ack',
          prId: r.prId,
          ...(pr ? { externalUrl: pr.url } : {}),
          pipeline: { runId: r.id, status: r.status, waitingOn: r.state.waitingOn, lastGate },
        };
      });
  }
  count(): number {
    return this.list().length;
  }
  resolve(localId: string) {
    this.engine.markSeen(localId);
  }
  nextChangeAt() {
    return null;
  }
}

/** Aggregates sources, owns the attention count, and reports changes (tray, dock, UI). */
export class Inbox {
  private timer: NodeJS.Timeout | null = null;
  private lastCount = -1;

  constructor(
    private readonly sources: InboxSource[],
    private readonly onChange: (count: number) => void,
  ) {}

  list(): InboxItem[] {
    const now = Date.now();
    return this.sources.flatMap((s) => s.list(now)).sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  }

  count(): number {
    const now = Date.now();
    return this.sources.reduce((n, s) => n + s.count(now), 0);
  }

  resolve(id: string): void {
    const { source, localId } = this.route(id);
    source.resolve(localId);
    this.changed();
  }

  /**
   * Mark all as read: acknowledges every given row except proposals (resolving a proposal would
   * reject it; those need a decision). Rows that went away meanwhile are skipped. Returns how many.
   */
  resolveMany(ids: string[]): number {
    let n = 0;
    const present = new Set(this.list().map((i) => i.id));
    for (const id of ids) {
      if (id.startsWith('proposal:') || !present.has(id)) continue;
      try {
        const { source, localId } = this.route(id);
        source.resolve(localId);
        n++;
      } catch {
        /* gone already */
      }
    }
    if (n) this.changed(true);
    return n;
  }

  opened(id: string): void {
    const { source, localId } = this.route(id);
    source.opened?.(localId);
  }

  /** Recounts, notifies listeners when the count moved, and re-arms the next-change timer. */
  changed(force = false): void {
    const count = this.count();
    if (force || count !== this.lastCount) {
      this.lastCount = count;
      this.onChange(count);
    }
    if (this.timer) clearTimeout(this.timer);
    const now = Date.now();
    const next = this.sources.map((s) => s.nextChangeAt(now)).filter((t): t is number => t !== null);
    if (next.length) {
      const delay = Math.max(1000, Math.min(...next) - now + 50);
      this.timer = setTimeout(() => this.changed(), Math.min(delay, 2_147_000_000));
    }
  }

  private route(id: string): { source: InboxSource; localId: string } {
    const idx = id.indexOf(':');
    const kind = id.slice(0, idx);
    const source = this.sources.find((s) => s.kind === kind);
    if (idx < 0 || !source) throw new Error(`Unknown inbox item ${id}`);
    return { source, localId: id.slice(idx + 1) };
  }
}
