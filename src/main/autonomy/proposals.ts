import type { z } from 'zod';
import { AUTONOMY_LABELS, minLevel, type AutonomyLevel } from '@shared/autonomy';
import type { ActionProposal, JobKind, NavTarget } from '@shared/types';
import { OBSERVE_MESSAGE, type AutonomyDecision } from './autonomy';
import type { Notifier } from '../chat/orchestrator';
import type { Repos } from '../db/repos/index';
import type { JobHandle, Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import { Cancelled, clip, type Confirm } from '../platform/confirm';

/** Default lifetime of an undecided proposal. */
export const PROPOSAL_TTL_MS = 7 * 86_400_000;

/** Handed to an executor: which proposal it runs (for audit rows), who asked, and its job. */
export interface ExecCtx {
  proposalId: string;
  actor: 'user' | 'agent';
  job: JobHandle;
}

/** Runs one task kind's action. Registered once; `run` is only ever called by Proposals. */
export interface Executor<A = unknown> {
  taskKind: string;
  integration: string;
  schema: z.ZodType<A>;
  /** Processes row for the execution (default: kind 'proposal', id `proposal:<id>`). */
  jobKind?: JobKind;
  jobId?(action: A): string;
  prId?(action: A): string | null;
  target?(action: A): NavTarget | null;
  /** Whether Stop can interrupt it (multi-step writes only). */
  cancellable?: boolean;
  /** Executes; returns a small JSON-able result stored on the proposal. Throw to fail. */
  run(action: A, ctx: ExecCtx): Promise<unknown>;
  /** One line for the report item after an unattended execution. */
  describe?(action: A, result: unknown): string;
  /**
   * Replaces the Inbox report / failure items for this kind (on-call writes report in On-call,
   * not the Inbox). `error` is set for a failed execution.
   */
  report?(p: ActionProposal, outcome: { error: string | null; text: string }): void;
}

export interface ProposeInput {
  taskKind: string;
  action: unknown;
  title: string;
  preview: string;
  source: { kind: string; id: string | null };
  /** Set when an agent asks: it may never exceed the kind's level; trusted skips the approval click. */
  agent?: { id: string; trusted: boolean } | null;
  /**
   * The user asked for this very action with a button in Brian's window. At Act with approval the
   * approval is then asked for at once, in a main-process dialog, instead of waiting in the Inbox.
   */
  confirmed?: boolean;
  /** Lowers the kind's level for this proposal (never raises it). */
  cap?: AutonomyLevel | null;
  expiresInMs?: number;
}

export interface ProposeResult {
  proposal: ActionProposal;
  /** True when the action ran as part of this call. */
  executed: boolean;
  result: unknown;
  decision: AutonomyDecision;
}

export interface ProposalsDeps {
  repos: Pick<Repos, 'proposals' | 'autonomy'>;
  jobs: Pick<Jobs, 'start'>;
  tracker?: Pick<Tracker, 'track'>;
  notifier?: Notifier;
  /** Inbox recount (proposal rows appeared, changed or went away). */
  onChanged(): void;
  /** A proposal was executed, failed or rejected (pipelines resume on their pushes and merges). */
  onDecided?(p: ActionProposal): void;
  /**
   * Asks the user in a dialog the main process owns. Every approval goes through it: a window says
   * which action the user clicked, and the approval is the answer given here.
   */
  confirm: Confirm;
  now?(): number;
}

/**
 * The write queue. Every write is proposed here; the autonomy dial
 * decides whether it is refused (observe), left for approval (propose / act_with_approval
 * without the user's click), or executed now (the user's click and yes, a trusted agent, or
 * act_and_report).
 * Execution runs as a jobs.ts job outside the concurrency limit, and executors write
 * audit rows carrying the proposal id.
 */
export class Proposals {
  private readonly executors = new Map<string, Executor<never>>();
  private readonly now: () => number;

  constructor(private readonly deps: ProposalsDeps) {
    this.now = deps.now ?? Date.now;
  }

  register<A>(e: Executor<A>): void {
    this.executors.set(e.taskKind, e as unknown as Executor<never>);
  }

  /** Where a proposal's row links to (its review page, PR row, …). */
  targetOf(p: ActionProposal): NavTarget | null {
    const e = this.executors.get(p.taskKind) as Executor<unknown> | undefined;
    try {
      return e?.target?.(p.action) ?? null;
    } catch {
      return null;
    }
  }

  has(taskKind: string): boolean {
    return this.executors.has(taskKind);
  }

  private executor(kind: string): Executor<unknown> {
    const e = this.executors.get(kind);
    if (!e) throw new Error(`Brian can't perform ${kind} yet`);
    return e as unknown as Executor<unknown>;
  }

  async propose(input: ProposeInput): Promise<ProposeResult> {
    const { repos, tracker } = this.deps;
    const exec = this.executor(input.taskKind);
    const action = exec.schema.parse(input.action);
    const decide = () => repos.autonomy.decide(input.taskKind, { confirmed: input.confirmed, agent: input.agent, cap: input.cap });
    let decision = decide();
    if (decision === 'blocked') throw new Error(OBSERVE_MESSAGE(input.taskKind));
    // The button was clicked in a window; the approval is given here. At Act and report nothing is
    // asked, which is what that level means.
    const level = input.cap ? minLevel(repos.autonomy.level(input.taskKind), input.cap) : repos.autonomy.level(input.taskKind);
    if (input.confirmed && decision === 'execute' && level === 'act_with_approval') {
      if (!(await this.deps.confirm({ message: input.title, detail: clip(input.preview), action: 'Approve' }))) throw new Cancelled();
      // The level may have been changed while the dialog was open.
      decision = decide();
      if (decision === 'blocked') throw new Error(OBSERVE_MESSAGE(input.taskKind));
    }
    // A newer proposal for the same thing replaces an undecided older one.
    for (const old of repos.proposals.list({ status: 'proposed', sourceKind: input.source.kind, sourceId: input.source.id ?? undefined })) {
      if (old.taskKind === input.taskKind && input.source.id)
        repos.proposals.transition(old.id, ['proposed'], 'rejected', { errorText: 'Superseded by a newer proposal', decidedAt: this.now() });
    }
    const proposal = repos.proposals.create({
      taskKind: input.taskKind,
      integration: exec.integration,
      title: input.title,
      action,
      previewMd: input.preview,
      sourceKind: input.source.kind,
      sourceId: input.source.id,
      agentId: input.agent?.id ?? null,
      actor: input.agent ? 'agent' : 'user',
      expiresAt: this.now() + (input.expiresInMs ?? PROPOSAL_TTL_MS),
      cap: input.cap ?? null,
    });
    tracker?.track('proposal_created', {
      refKind: 'proposal',
      refId: proposal.id,
      meta: { taskKind: input.taskKind, source: input.source.kind, decision, actor: proposal.actor },
    });
    if (decision !== 'execute') {
      this.deps.onChanged();
      return { proposal, executed: false, result: null, decision };
    }
    repos.proposals.transition(proposal.id, ['proposed'], 'approved', { decidedAt: this.now() });
    tracker?.track('proposal_approved', {
      refKind: 'proposal',
      refId: proposal.id,
      meta: { taskKind: input.taskKind, by: input.confirmed ? 'user' : 'autonomy' },
    });
    // A report item follows whenever nobody clicked for this exact action.
    const report = repos.autonomy.level(input.taskKind) === 'act_and_report' || !input.confirmed;
    const result = await this.execute(repos.proposals.get(proposal.id)!, exec, report);
    return { proposal: repos.proposals.get(proposal.id)!, executed: true, result, decision };
  }

  /**
   * The user clicked Approve on a waiting proposal, and says yes to it in a main-process dialog. At
   * Propose the kind can't run; `raise` lifts it to Act with approval first, and the dialog says so.
   */
  async approve(id: string, opts: { raise?: boolean } = {}): Promise<ProposeResult> {
    const { repos, tracker } = this.deps;
    this.expire();
    const p = repos.proposals.get(id);
    if (!p) throw new Error('Unknown proposal');
    if (p.status !== 'proposed') throw new Error(`This proposal is already ${p.status}`);
    const exec = this.executor(p.taskKind);
    // A pipeline stage that capped this proposal at Propose (or Observe) keeps it from running here.
    if (p.cap === 'observe' || p.cap === 'propose') {
      throw new Error(
        `This proposal comes from a pipeline stage limited to ${AUTONOMY_LABELS[p.cap].label}, so it can't run from the app. Change the stage's autonomy in the pipeline, or do it yourself on GitHub.`,
      );
    }
    const tooLow = () => {
      const level = repos.autonomy.level(p.taskKind);
      return level === 'observe' || level === 'propose' ? level : null;
    };
    const refuse = (level: AutonomyLevel) =>
      new Error(`${p.taskKind} is set to ${AUTONOMY_LABELS[level].label}, so this proposal can't run. Raise it to Act with approval in Settings › Autonomy.`);
    const level = tooLow();
    const raise = level !== null;
    if (level && !opts.raise) throw refuse(level);
    const raising = level
      ? `${p.taskKind} is set to ${AUTONOMY_LABELS[level].label}, so this cannot run yet. Approving raises it to Act with approval; you can lower it again in Settings › Autonomy.\n\n`
      : '';
    if (!(await this.deps.confirm({ message: p.title, detail: `${raising}${clip(p.previewMd)}`, action: raise ? 'Raise and approve' : 'Approve' })))
      throw new Cancelled();
    // The level may have been lowered while the dialog was open; only a raise that was asked about is made.
    const now = tooLow();
    if (now && !raise) throw refuse(now);
    if (now) repos.autonomy.set(p.taskKind, 'act_with_approval');
    if (!repos.proposals.transition(id, ['proposed'], 'approved', { decidedAt: this.now() })) throw new Error('This proposal was decided meanwhile');
    tracker?.track('proposal_approved', { refKind: 'proposal', refId: id, meta: { taskKind: p.taskKind, by: 'user' } });
    const result = await this.execute(repos.proposals.get(id)!, exec, false);
    return { proposal: repos.proposals.get(id)!, executed: true, result, decision: 'execute' };
  }

  reject(id: string): ActionProposal {
    const { repos, tracker } = this.deps;
    const p = repos.proposals.get(id);
    if (!p) throw new Error('Unknown proposal');
    if (!repos.proposals.transition(id, ['proposed'], 'rejected', { decidedAt: this.now() })) throw new Error(`This proposal is already ${p.status}`);
    tracker?.track('proposal_rejected', { refKind: 'proposal', refId: id, meta: { taskKind: p.taskKind } });
    this.deps.onChanged();
    const rejected = repos.proposals.get(id)!;
    this.decided(rejected);
    return rejected;
  }

  /** Marks undecided proposals past their expiry as expired. */
  expire(): number {
    const now = this.now();
    const due = this.deps.repos.proposals.list({ status: 'proposed', limit: 1000 }).filter((p) => p.expiresAt !== null && p.expiresAt <= now);
    const n = this.deps.repos.proposals.expireDue(now);
    if (n) this.deps.onChanged();
    for (const p of due) {
      const after = this.deps.repos.proposals.get(p.id);
      if (after?.status === 'expired') this.decided(after);
    }
    return n;
  }

  private async execute(p: ActionProposal, exec: Executor<unknown>, report: boolean): Promise<unknown> {
    const { repos } = this.deps;
    const action = p.action;
    repos.proposals.transition(p.id, ['approved'], 'executing');
    const job = this.deps.jobs.start({
      id: exec.jobId?.(action) ?? `proposal:${p.id}`,
      kind: exec.jobKind ?? 'proposal',
      prId: exec.prId?.(action) ?? null,
      title: p.title,
      detail: p.taskKind,
      target: exec.target?.(action) ?? null,
      queued: false, // writes are quick; they never wait behind model jobs
      cancellable: exec.cancellable ?? false,
    });
    job.log(`Proposal ${p.id} (${p.taskKind}) ${p.actor === 'agent' ? 'from an agent' : 'from you'}`);
    try {
      const result = await exec.run(action, { proposalId: p.id, actor: p.actor, job });
      repos.proposals.transition(p.id, ['executing'], 'executed', { result: result ?? null, executedAt: this.now() });
      job.end();
      if (exec.report) {
        if (report) exec.report(p, { error: null, text: exec.describe?.(action, result) ?? `${p.taskKind} done` });
      } else if (report) {
        this.deps.notifier?.notify({
          sourceKind: 'proposal_report',
          sourceId: p.id,
          dedupeKey: `proposal_report:${p.id}`,
          title: `Done: ${p.title}`,
          body: exec.describe?.(action, result) ?? `${p.taskKind} ran without asking (${p.actor === 'agent' ? 'agent' : 'Act and report'})`,
          target: exec.target?.(action) ?? { view: 'processes', focusId: job.id },
          tier: p.actor === 'agent' ? 'attention' : 'activity',
        });
      }
      return result;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      repos.proposals.transition(p.id, ['executing'], 'failed', { errorText: msg, executedAt: this.now() });
      job.end({ error: msg });
      if (exec.report) exec.report(p, { error: msg, text: msg });
      else if (p.actor === 'agent') {
        this.deps.notifier?.notify({
          sourceKind: 'proposal_failed',
          sourceId: p.id,
          dedupeKey: `proposal_failed:${p.id}`,
          title: `Failed: ${p.title}`,
          body: msg.slice(0, 300),
          target: { view: 'processes', focusId: job.id },
          tier: 'attention',
        });
      }
      throw e;
    } finally {
      this.deps.onChanged();
      const after = repos.proposals.get(p.id);
      if (after) this.decided(after);
    }
  }

  private decided(p: ActionProposal): void {
    try {
      this.deps.onDecided?.(p);
    } catch {
      /* a listener's failure must not fail the write */
    }
  }
}
