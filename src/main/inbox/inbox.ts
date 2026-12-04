import type { InboxItem } from '@shared/types';
import type { NotificationRow, Repos } from '../db/repos/index';
import type { Proposals } from '../autonomy/proposals';

/**
 * A producer of attention items: stored notifications and proposals awaiting a decision.
 */
export interface InboxSource {
  readonly kind: string;
  list(now: number): InboxItem[];
  /** Attention items only: what the badge, tray and popover count. */
  count(now: number): number;
  resolve(localId: string): void;
  /** Earliest future time at which count() may change without a write (auto-resolve, proposal expiry). */
  nextChangeAt(now: number): number | null;
}

export class NotificationsSource implements InboxSource {
  readonly kind = 'notification';
  constructor(private readonly repos: Repos) {}

  list(now: number): InboxItem[] {
    return this.repos.notifications.listOpen(now).map((n) => this.single(n));
  }

  private single(n: NotificationRow): InboxItem {
    // PR activity items deep-link to the PR row; they resolve on Ack or when the PR is opened
    // on GitHub, not merely by jumping to the row.
    const prItem = n.target?.view === 'prs' && !!n.target.prId;
    const pr = n.target?.view === 'prs' && n.target.prId ? this.repos.prs.get(n.target.prId) : null;
    const actions: InboxItem['actions'] = n.target ? ['open'] : [];
    if (n.sourceKind === 'pr_bot_comments' && pr) actions.unshift('review_comments');
    return {
      id: `${this.kind}:${n.id}`,
      sourceKind: n.sourceKind,
      title: n.title,
      body: n.body,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      actions,
      target: n.target,
      priority: n.priority,
      tier: n.tier,
      openResolves: !prItem,
      resolveLabel: 'Ack',
      ...(pr ? { externalUrl: pr.url, prId: pr.id } : {}),
    };
  }

  count(now: number) {
    return this.repos.notifications.countOpen(now, 'attention');
  }
  resolve(localId: string) {
    this.repos.notifications.markRead(localId);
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

  list(now: number): InboxItem[] {
    return this.repos.proposals.listOpen(now).map((p) => {
      const target = this.proposals.targetOf(p);
      return {
        id: `${this.kind}:${p.id}`,
        sourceKind: 'proposal',
        title: p.title,
        body: `${p.actor === 'agent' ? 'Proposed by an agent' : 'Proposed by you'} · ${p.taskKind}`,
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
          level: this.repos.autonomy.level(p.taskKind),
          preview: p.previewMd,
          expiresAt: p.expiresAt,
        },
      };
    });
  }
  count(now: number) {
    return this.repos.proposals.listOpen(now).length;
  }
  resolve(localId: string) {
    this.proposals.reject(localId);
  }
  nextChangeAt(now: number) {
    return this.repos.proposals.nextChangeAt(now);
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
