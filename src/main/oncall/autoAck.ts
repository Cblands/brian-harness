import { alertRef, type Alert } from '@shared/oncall';
import type { NavTarget } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { OnCallWrites } from './actions';

export const AUTO_ACK_KIND = 'opsgenie.auto_ack';
/** OpsGenie escalates an unacknowledged alert after 5 minutes; warn well before that. */
export const AUTO_ACK_WARN_MS = 3 * 60_000;

export interface AutoAckDeps {
  repos: Pick<Repos, 'alerts' | 'autonomy' | 'proposals'>;
  writes: Pick<OnCallWrites, 'propose'>;
  onCall(): boolean;
  banner(n: { title: string; body: string; target: NavTarget; bypassQuiet: boolean }): void;
  onChanged(): void;
  now?(): number;
}

/**
 * Acknowledges my alerts as soon as a poll sees them, while I'm on call (the user's standing
 * instruction: an unacknowledged alert escalates after 5 minutes). Runs after every poll, apart
 * from investigations, one write per alert at a time; a failed ack is retried on the next poll,
 * and if an alert is still unacknowledged 3 minutes after it fired, a banner says so (even in
 * quiet hours). Gated by the opsgenie.auto_ack task kind (Act and report = automatic).
 */
export class AutoAcker {
  private readonly inFlight = new Set<string>();
  private readonly warned = new Set<string>();
  private readonly lastError = new Map<string, string>();

  constructor(private readonly deps: AutoAckDeps) {}

  enabled(): boolean {
    return this.deps.repos.autonomy.level(AUTO_ACK_KIND) !== 'observe';
  }

  /** My open, unacknowledged alerts (what auto-ack would act on). */
  private pending(): Alert[] {
    return this.deps.repos.alerts.listOpen().filter((a) => a.scope === 'mine' && !a.acknowledged);
  }

  /** Called after each poll; returns the alerts it started acknowledging. */
  run(): string[] {
    if (!this.enabled() || !this.deps.onCall()) return [];
    const now = this.deps.now?.() ?? Date.now();
    const waiting = new Set(this.deps.repos.proposals.list({ status: 'proposed', sourceKind: 'alert', limit: 500 }).map((p) => p.sourceId));
    const started: string[] = [];
    for (const a of this.pending()) {
      if (now - a.createdAt > AUTO_ACK_WARN_MS && !this.warned.has(a.id)) {
        this.warned.add(a.id);
        const why = this.lastError.get(a.id);
        this.deps.banner({
          title: `Acknowledge ${a.priority} ${alertRef(a)} now`,
          body: `${a.message} — not acknowledged ${Math.round((now - a.createdAt) / 60_000)} min after it fired${why ? ` (auto-ack failed: ${why.slice(0, 120)})` : ''}; OpsGenie escalates at 5 min.`,
          target: { view: 'oncall', alertId: a.id },
          bypassQuiet: true,
        });
      }
      if (this.inFlight.has(a.id) || waiting.has(`${a.id}:${AUTO_ACK_KIND}`)) continue;
      this.inFlight.add(a.id);
      started.push(a.id);
      void this.deps.writes
        // A plain ack as the user: no note, nothing in OpsGenie says it was automatic.
        .propose(AUTO_ACK_KIND, a.id, { agent: { id: 'auto-ack', trusted: false } })
        .then((r) => {
          if (r.executed && r.proposal.status === 'executed') {
            this.deps.repos.alerts.setAutoAcked(a.id, this.deps.now?.() ?? Date.now());
            this.lastError.delete(a.id);
          } else if (r.proposal.status === 'failed') this.lastError.set(a.id, r.proposal.errorText ?? 'failed');
        })
        .catch((e: unknown) => this.lastError.set(a.id, e instanceof Error ? e.message : String(e)))
        .finally(() => {
          this.inFlight.delete(a.id);
          this.deps.onChanged();
        });
    }
    return started;
  }

  /** Waits for acks in flight (tests). */
  async idle(): Promise<void> {
    while (this.inFlight.size) await new Promise((r) => setTimeout(r, 20));
  }
}
