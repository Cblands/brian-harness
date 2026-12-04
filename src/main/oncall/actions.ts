import { z } from 'zod';
import { alertRef } from '@shared/oncall';
import type { ActionProposal } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { OnCallProvider } from './providers/types';
import type { Proposals } from '../autonomy/proposals';
import type { Tracker } from '../metrics/metrics';
import { OBSERVE_MESSAGE } from '../autonomy/autonomy';

const ack = z.object({ alertId: z.string().min(1), note: z.string().max(25_000).optional(), investigationId: z.string().nullable().optional() });
const note = z.object({ alertId: z.string().min(1), note: z.string().min(1).max(25_000), investigationId: z.string().nullable().optional() });
const close = z.object({ alertId: z.string().min(1), note: z.string().max(25_000).optional(), investigationId: z.string().nullable().optional() });

export type OnCallTaskKind = 'opsgenie.ack' | 'opsgenie.auto_ack' | 'opsgenie.note' | 'opsgenie.close';

export interface OnCallWriteDeps {
  repos: Repos;
  /** A provider on the write key (falls back to the read key when no write key is set). */
  writer(): { provider: OnCallProvider; user: string };
  /** Re-reads the alert after a write (status, notes, logs). */
  refresh(alertId: string): Promise<void>;
  tracker?: Pick<Tracker, 'track'>;
  /** Where outcomes of unattended or agent writes are reported (On-call, not the Inbox). */
  report?(p: ActionProposal, outcome: { error: string | null; text: string }): void;
}

const what: Record<OnCallTaskKind, string> = {
  'opsgenie.ack': 'Acknowledged',
  'opsgenie.auto_ack': 'Acknowledged (automatically)',
  'opsgenie.note': 'Added a note to',
  'opsgenie.close': 'Closed',
};

/** Registers the three OpsGenie write executors; each run is audited with its proposal id. */
export function registerOnCallExecutors(p: Proposals, d: OnCallWriteDeps): void {
  const run = (kind: OnCallTaskKind) => async (a: { alertId: string; note?: string }, ctx: Parameters<Parameters<Proposals['register']>[0]['run']>[1]) => {
    const alert = d.repos.alerts.get(a.alertId);
    if (!alert) throw new Error('Unknown alert');
    const { provider, user } = d.writer();
    ctx.job.log(`${kind} on ${alertRef(alert)} as ${user || 'the API key'}`);
    let result;
    try {
      result =
        kind === 'opsgenie.ack' || kind === 'opsgenie.auto_ack'
          ? await provider.ack(alert.id, { user, note: a.note }, ctx.job.signal)
          : kind === 'opsgenie.note'
            ? await provider.addNote(alert.id, { user, note: a.note! }, ctx.job.signal)
            : await provider.close(alert.id, { user, note: a.note }, ctx.job.signal);
    } catch (e) {
      d.repos.audit.record({
        actor: ctx.actor,
        taskKind: kind,
        integration: 'opsgenie',
        action: { alertId: alert.id, note: a.note ?? null },
        proposalId: ctx.proposalId,
        result: 'error',
        detail: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
    d.repos.audit.record({
      actor: ctx.actor,
      taskKind: kind,
      integration: 'opsgenie',
      action: { alertId: alert.id, note: a.note ?? null, requestId: result.requestId },
      proposalId: ctx.proposalId,
      result: 'ok',
      detail: result.detail,
    });
    if (kind === 'opsgenie.ack' || kind === 'opsgenie.auto_ack')
      d.tracker?.track('alert_acked', {
        refKind: 'alert',
        refId: alert.id,
        meta: {
          priority: alert.priority,
          proposalId: ctx.proposalId,
          actor: ctx.actor,
          auto: kind === 'opsgenie.auto_ack',
          latencyMs: Date.now() - alert.createdAt,
        },
      });
    ctx.job.log(
      result.done
        ? `OpsGenie processed it${result.detail ? `: ${result.detail}` : ''}`
        : `OpsGenie accepted it (request ${result.requestId ?? '?'}); still processing`,
    );
    await d.refresh(alert.id).catch((e: unknown) => ctx.job.log(`Refresh after the write failed: ${e instanceof Error ? e.message : String(e)}`, 'warn'));
    return { requestId: result.requestId, done: result.done };
  };
  const common = (kind: OnCallTaskKind) => ({
    taskKind: kind,
    integration: 'opsgenie',
    target: (a: { alertId: string }) => ({ view: 'oncall' as const, alertId: a.alertId }),
    report: d.report,
    describe: (a: { alertId: string }) => {
      const al = d.repos.alerts.get(a.alertId);
      return `${what[kind]} ${al ? `${alertRef(al)} ${al.message}` : a.alertId} in OpsGenie`;
    },
  });
  p.register({ ...common('opsgenie.ack'), schema: ack, run: run('opsgenie.ack') });
  p.register({ ...common('opsgenie.auto_ack'), schema: ack, run: run('opsgenie.auto_ack') });
  p.register({ ...common('opsgenie.note'), schema: note, run: run('opsgenie.note') });
  p.register({ ...common('opsgenie.close'), schema: close, run: run('opsgenie.close') });
}

/**
 * The OpsGenie write buttons (On-call view) and investigation proposals. Buttons propose with
 * `confirmed: true` (the user clicked and confirmed); investigations propose as an agent.
 */
export class OnCallWrites {
  constructor(
    private readonly proposals: Proposals,
    private readonly repos: Repos,
  ) {}

  async propose(
    kind: OnCallTaskKind,
    alertId: string,
    opts: { note?: string; confirmed?: boolean; agent?: { id: string; trusted: boolean } | null; investigationId?: string | null } = {},
  ): Promise<{ proposal: ActionProposal; executed: boolean }> {
    if (this.repos.autonomy.level(kind) === 'observe') throw new Error(OBSERVE_MESSAGE(kind));
    const a = this.repos.alerts.get(alertId);
    if (!a) throw new Error('Unknown alert');
    if (kind === 'opsgenie.note' && !opts.note?.trim()) throw new Error('The note is empty');
    const ref = `${a.priority} ${alertRef(a)}`;
    const isAck = kind === 'opsgenie.ack' || kind === 'opsgenie.auto_ack';
    const title = isAck
      ? `${kind === 'opsgenie.auto_ack' ? 'Auto-acknowledge' : 'Acknowledge'} ${ref}: ${a.message}`
      : kind === 'opsgenie.note'
        ? `Add a note to ${ref}: ${a.message}`
        : `Close ${ref}: ${a.message}`;
    const preview = [
      `**${isAck ? 'Acknowledge' : kind === 'opsgenie.note' ? 'Add a note to' : 'Close'}** OpsGenie alert ${a.url ? `[${ref}](${a.url})` : ref} — ${a.message}`,
      opts.note?.trim() ? `\n${opts.note.trim()}` : '',
    ].join('\n');
    const r = await this.proposals.propose({
      taskKind: kind,
      action: { alertId, ...(opts.note?.trim() ? { note: opts.note.trim() } : {}), investigationId: opts.investigationId ?? null },
      title: title.slice(0, 200),
      preview,
      // One undecided proposal per (alert, kind): a newer one replaces it.
      source: { kind: 'alert', id: `${alertId}:${kind}` },
      confirmed: opts.confirmed,
      agent: opts.agent ?? null,
    });
    return { proposal: r.proposal, executed: r.executed };
  }
}
