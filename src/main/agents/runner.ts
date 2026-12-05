import type { Agent, AgentRun, AgentRunTrigger, BrianEvent } from '@shared/agents';
import { oneLine, untrusted } from '@shared/untrusted';
import type { PrReviewInfo } from '@shared/types';
import type { Investigation } from '@shared/oncall';
import type { Orchestrator } from '../chat/orchestrator';
import type { Repos } from '../db/repos/index';
import { JobCancelled, type Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import { logTurnResult, logTurnStart } from '../github/jobLog';
import { splitFencedJson } from '../lib/fencedJson';
import type { Briefs } from '../brain/briefs';

export interface AgentRunnerDeps {
  repos: Repos;
  orchestrator: Pick<Orchestrator, 'send' | 'abort'>;
  jobs: Pick<Jobs, 'start'>;
  tracker?: Pick<Tracker, 'track'>;
  /** The existing PR review job (agents with action 'pr_review'). */
  startPrReview?(
    prId: string,
    choice: { accountId: string | null; providerId: string | null; modelId: string | null },
  ): { review: PrReviewInfo; done: Promise<PrReviewInfo> };
  /** The investigation job (agents with action 'investigate'). */
  startInvestigation?(
    alertId: string,
    choice: { accountId: string | null; providerId: string | null; modelId: string | null; agent: { id: string; trusted: boolean } },
  ): { done: Promise<Investigation | null>; skipped?: string };
  /** The nightly consolidation (agent action 'consolidate'). */
  consolidate?(o: { runId: string; signal: AbortSignal; log(text: string): void }): Promise<{ summary: string; needsAttention: boolean }>;
  /** Brief agents (actions 'brief' and 'eod'): the prompt with today's data, and delivery. */
  briefs?: Pick<Briefs, 'prompt' | 'deliver' | 'title'>;
  /** Text for an "About the user" section of the agent prompt. The app leaves it unset: the core profile travels in the system prompt. */
  brainProfile?(): string | null;
  /** Agents, runs or the inbox changed. */
  onChanged(): void;
  /** A run ended (the brain notes what was learned). */
  onFinished?(run: AgentRun, agent: Agent, reply: string | null): void;
}

export interface AgentTail {
  needsAttention: boolean;
  summary: string;
  /** The reply without the fenced block. */
  body: string;
  parseError: string | null;
}

const TAIL_INSTRUCTIONS = [
  '## When you finish',
  'End your reply with one fenced block tagged `brian-agent` containing only JSON:',
  '```brian-agent',
  '{"needs_attention": false, "summary": "<one line: what you found or did>"}',
  '```',
  'Set needs_attention to true only when the user needs to act on or read this result.',
].join('\n');

/** Reads the fenced `brian-agent` tail: the last such block, and the reply without it. */
export function parseAgentTail(text: string): AgentTail {
  const { doc: body, block } = splitFencedJson(text, 'brian-agent');
  const firstLine = (s: string) =>
    s
      .trim()
      .split('\n')
      .find((l) => l.trim())
      ?.replace(/^#+\s*/, '')
      .slice(0, 200) ?? '';
  if (!block) return { needsAttention: false, summary: firstLine(text), body, parseError: 'The reply did not include a brian-agent block' };
  try {
    if (block.error !== null) throw new Error(block.error);
    const v = block.value as { needs_attention?: unknown; summary?: unknown };
    return {
      needsAttention: v.needs_attention === true,
      summary: typeof v.summary === 'string' && v.summary.trim() ? v.summary.trim().slice(0, 300) : firstLine(body),
      body,
      parseError: null,
    };
  } catch (e) {
    return {
      needsAttention: false,
      summary: firstLine(body),
      body,
      parseError: `Could not read the brian-agent block: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** The event as Markdown for the prompt. */
export function renderEvent(e: BrianEvent): string {
  const p = e.payload;
  // An event's fields come from GitHub and the on-call provider: each stays on its own line, and free text is wrapped.
  const list = (items: string[]) => items.map((x) => oneLine(x, 80)).join(', ');
  const lines = [`### Event: \`${e.name}\``, `- ${oneLine(e.title)}`];
  if (p.prId) lines.push(`- PR: ${p.url ? `[${p.prId}](${p.url})` : p.prId}${p.prTitle ? ` — ${oneLine(p.prTitle)}` : ''}`);
  if (p.author) lines.push(`- Author: ${oneLine(p.author, 80)}${p.isMine ? ' (me)' : ''}`);
  if (p.labels?.length) lines.push(`- Labels: ${list(p.labels)}`);
  if (p.actors?.length) lines.push(`- By: ${list(p.actors)}${p.bot ? ' (bot)' : ''}`);
  if (p.direct !== undefined) lines.push(`- Requested: ${p.direct ? 'from me directly' : 'from one of my teams'}`);
  if (p.alertId) {
    lines.push(
      `- Alert: ${p.tinyId ? `#${p.tinyId} ` : ''}${p.alertId}${p.priority ? ` (${p.priority}${p.previousPriority ? `, was ${p.previousPriority}` : ''})` : ''}`,
    );
    if (p.alias) lines.push(`- Alias: ${oneLine(p.alias)}`);
    if (p.source) lines.push(`- Source: ${oneLine(p.source)}`);
    if (p.tags?.length) lines.push(`- Tags: ${list(p.tags)}`);
    if (p.acknowledgedBy) lines.push(`- Acknowledged by: ${oneLine(p.acknowledgedBy, 80)}`);
  }
  lines.push(`- At: ${new Date(e.at).toISOString()}`);
  if (p.detail && p.detail !== p.prTitle) lines.push('- Detail:', untrusted('event detail', p.detail));
  return lines.join('\n');
}

/** Persona goes to the system prompt (the agent's conversation persona); this is the user turn. */
export function buildAgentPrompt(agent: Pick<Agent, 'name' | 'prompt'>, trigger: AgentRunTrigger, profile: string | null, now = Date.now()): string {
  const parts = [agent.prompt.trim() || `You are the agent "${agent.name}".`];
  if (profile) parts.push(`## About the user\n${profile}`);
  if (trigger.kind === 'event') parts.push(`## What triggered this run\n${renderEvent(trigger.event)}`);
  else if (trigger.kind === 'cron') parts.push(`## What triggered this run\nScheduled run at ${new Date(trigger.at || now).toString()}.`);
  else parts.push(`## What triggered this run\nStarted by hand at ${new Date(now).toString()}.`);
  parts.push(TAIL_INSTRUCTIONS);
  return parts.join('\n\n');
}

/**
 * Runs agents: each run is a jobs.ts job (`agent_run`) doing one
 * orchestrator turn in the agent's own conversation (budget, cooldown and failover exactly
 * as chat), or starting the PR review job for the event's PR. Runs of one agent never
 * overlap: cron runs are skipped while one is active, event runs queue behind it.
 */
/** The most runs one agent may have started or waiting. Events past it are not queued. */
export const MAX_QUEUED_RUNS = 20;

export class AgentRunner {
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Runs started or waiting, per agent. */
  private readonly waiting = new Map<string, number>();

  constructor(private readonly deps: AgentRunnerDeps) {}

  busy(agentId: string): boolean {
    return this.chains.has(agentId);
  }

  /** Starts (or queues) a run. Returns null when skipped (busy cron run, or an event already handled). */
  run(agentId: string, trigger: AgentRunTrigger, opts: { skipIfBusy?: boolean } = {}): { run: AgentRun; done: Promise<AgentRun> } | null {
    const { repos } = this.deps;
    const agent = repos.agents.get(agentId);
    if (!agent) throw new Error('Unknown agent');
    if (opts.skipIfBusy && this.busy(agentId)) return null;
    if (trigger.kind === 'event' && repos.agentRuns.hasEventRun(agentId, trigger.event.key)) return null;
    // A source that emits events faster than the agent works (a noisy repository, a flapping alert) would
    // otherwise queue a model run for each one. Past the limit the event is not queued; it is not recorded
    // as handled either, so it can run when it is seen again.
    const waiting = this.waiting.get(agentId) ?? 0;
    if (waiting >= MAX_QUEUED_RUNS) return null;
    this.waiting.set(agentId, waiting + 1);
    const run = repos.agentRuns.create({ agentId, trigger, conversationId: agent.conversationId });
    this.deps.onChanged();
    const prev = this.chains.get(agentId) ?? Promise.resolve();
    const done: Promise<AgentRun> = prev
      .catch(() => {})
      .then(() => this.execute(run.id))
      .finally(() => {
        const left = (this.waiting.get(agentId) ?? 1) - 1;
        if (left > 0) this.waiting.set(agentId, left);
        else this.waiting.delete(agentId);
        if (this.chains.get(agentId) === done) this.chains.delete(agentId);
      });
    this.chains.set(agentId, done);
    return { run, done };
  }

  private ensureConversation(agent: Agent): string {
    const { repos } = this.deps;
    const existing = agent.conversationId ? repos.conversations.get(agent.conversationId) : null;
    if (existing) {
      // Keep the conversation's persona in step with the agent's (it drives the system prompt).
      if (existing.personaId !== agent.personaId) repos.conversations.update(existing.id, { personaId: agent.personaId });
      return existing.id;
    }
    const c = repos.conversations.create({
      title: `Agent: ${agent.name}`,
      personaId: agent.personaId,
      accountId: agent.accountId,
      providerId: agent.providerId,
      modelId: agent.modelId,
    });
    repos.agents.setConversation(agent.id, c.id);
    return c.id;
  }

  private async execute(runId: string): Promise<AgentRun> {
    const { repos } = this.deps;
    let run = repos.agentRuns.get(runId)!;
    const agent = repos.agents.get(run.agentId);
    if (!agent) return repos.agentRuns.update(runId, { status: 'error', errorText: 'The agent was deleted', finishedAt: Date.now() });
    const conversationId = this.ensureConversation(agent);
    const trigger = run.trigger;
    const prId = trigger.kind === 'event' ? (trigger.event.payload.prId ?? null) : null;
    const alertId = trigger.kind === 'event' ? (trigger.event.payload.alertId ?? null) : null;
    const job = this.deps.jobs.start({
      id: runId,
      kind: 'agent_run',
      prId,
      title: `Agent: ${agent.name}`,
      detail: trigger.kind === 'event' ? trigger.event.title : trigger.kind === 'cron' ? 'Scheduled run' : 'Run now',
      target: { view: 'chat', conversationId },
      args: { agentId: agent.id },
      accountId: agent.accountId,
      modelId: agent.modelId,
      // A pr_review or investigate agent only dispatches its own job; holding a slot while that
      // job waits for one could deadlock the queue.
      queued: agent.action !== 'pr_review' && agent.action !== 'investigate',
    });
    let reply: string | null = null;
    const finish = (patch: Partial<AgentRun>, accountId: string | null, modelId: string | null, providerId: string | null) => {
      run = repos.agentRuns.update(runId, { ...patch, finishedAt: Date.now() });
      job.end({ error: run.status === 'error' ? run.errorText : null });
      this.deps.tracker?.track('agent_run', {
        refKind: 'agent',
        refId: agent.id,
        accountId,
        modelId,
        meta: { runId, providerId, trigger: trigger.kind, status: run.status, needsAttention: run.needsAttention, action: agent.action },
      });
      this.deps.onChanged();
      if (run.status === 'done' || run.status === 'error') this.deps.onFinished?.(run, agent, reply);
      return run;
    };
    try {
      await job.ready;
    } catch {
      return finish({ status: 'stopped', errorText: 'Stopped by you' }, agent.accountId, agent.modelId, agent.providerId);
    }
    run = repos.agentRuns.update(runId, { status: 'running', conversationId });
    repos.agents.setTimes(agent.id, { lastRunAt: Date.now() });
    this.deps.onChanged();

    try {
      if (agent.action === 'pr_review') {
        if (!prId) throw new Error('This agent reviews PRs; its trigger has no PR (use a pr.* event trigger)');
        if (!this.deps.startPrReview) throw new Error('PR reviews are not available');
        job.progress(`Starting a review of ${prId}`);
        const r = this.deps.startPrReview(prId, { accountId: agent.accountId, providerId: agent.providerId, modelId: agent.modelId });
        job.log(`Review ${r.review.id} started (see its own process)`);
        const review = await r.done;
        job.check();
        if (review.status !== 'done') throw new Error(`The review failed: ${review.errorText ?? 'unknown error'}`);
        return finish(
          { status: 'done', summary: `Reviewed ${prId}; the review is in the Inbox`, needsAttention: false },
          review.accountId,
          review.modelId,
          agent.providerId,
        );
      }

      if (agent.action === 'investigate') {
        if (!alertId) throw new Error('This agent investigates alerts; its trigger has no alert (use an alert.* event trigger)');
        if (!this.deps.startInvestigation) throw new Error('Investigations are not available');
        job.progress(`Investigating alert ${trigger.kind === 'event' ? trigger.event.title : alertId}`);
        const r = this.deps.startInvestigation(alertId, {
          accountId: agent.accountId,
          providerId: agent.providerId,
          modelId: agent.modelId,
          agent: { id: agent.id, trusted: agent.trusted },
        });
        const inv = await r.done;
        job.check();
        // Not investigated again: the incident already has one, or an alert storm paused new ones.
        if (r.skipped)
          return finish({ status: 'done', summary: r.skipped, needsAttention: false }, inv?.accountId ?? null, inv?.modelId ?? null, agent.providerId);
        if (!inv) throw new Error('The investigation did not start');
        if (inv.status !== 'done')
          throw new Error(`The investigation ${inv.status === 'stopped' ? 'was stopped' : `failed: ${inv.errorText ?? 'unknown error'}`}`);
        return finish(
          { status: 'done', summary: `Investigated: ${inv.verdict ?? 'unknown'}${inv.cause ? ` — ${inv.cause}` : ''}`, needsAttention: false },
          inv.accountId,
          inv.modelId,
          agent.providerId,
        );
      }

      if (agent.action === 'consolidate') {
        if (!this.deps.consolidate) throw new Error('Consolidation is not available');
        job.progress('Consolidating episodic notes');
        const r = await this.deps.consolidate({ runId, signal: job.signal, log: (t) => job.log(t) });
        job.check();
        return finish({ status: 'done', summary: r.summary, needsAttention: r.needsAttention }, null, null, agent.providerId);
      }

      if (agent.action === 'brief' || agent.action === 'eod') {
        const briefs = this.deps.briefs;
        if (!briefs) throw new Error('Briefs are not available');
        // Each brief is its own (archived) conversation: yesterday's isn't replayed into today's.
        const conv = repos.conversations.create({
          title: briefs.title(agent.action),
          personaId: agent.personaId,
          accountId: agent.accountId,
          providerId: agent.providerId,
          modelId: agent.modelId,
        });
        repos.conversations.update(conv.id, { archived: true, autoContext: false });
        repos.agentRuns.update(runId, { conversationId: conv.id });
        const text = briefs.prompt(agent.action, agent);
        logTurnStart(job, repos, agent.accountId, agent.modelId, text.length);
        job.progress(agent.action === 'brief' ? 'Writing the morning brief' : 'Writing the end-of-day report');
        const turn = this.deps.orchestrator.send({
          conversationId: conv.id,
          text,
          accountId: agent.accountId,
          providerId: agent.providerId,
          modelId: agent.modelId,
          origin: { kind: 'agent', agentId: agent.id, runId },
          tools: agent.tools,
          toolCtx: { source: 'agent', agentId: agent.id, runId, trusted: agent.trusted },
        });
        job.onCancel(() => this.deps.orchestrator.abort(turn.turnId));
        repos.agentRuns.update(runId, { messageId: turn.assistantMessage.id });
        const message = await turn.done;
        reply = message.content.blocks
          .filter((b) => b.type === 'text')
          .map((b) => (b as { text: string }).text)
          .join('');
        logTurnResult(job, repos, message, reply.length);
        const providerId = message.meta.providerId ?? agent.providerId;
        if (message.status === 'aborted' || job.signal.aborted)
          return finish({ status: 'stopped', errorText: 'Stopped by you', messageId: message.id }, message.accountId, message.modelId, providerId);
        if (message.status !== 'complete' || !reply.trim())
          return finish(
            { status: 'error', errorText: message.errorText ?? 'The turn failed', messageId: message.id },
            message.accountId,
            message.modelId,
            providerId,
          );
        const noteId = briefs.deliver(agent.action, agent.id, reply);
        job.log(`Note ${noteId} written; one Inbox item raised`);
        return finish(
          { status: 'done', messageId: message.id, needsAttention: false, summary: `${briefs.title(agent.action)} written` },
          message.accountId,
          message.modelId,
          providerId,
        );
      }

      const text = buildAgentPrompt(agent, trigger, this.deps.brainProfile?.() ?? null);
      logTurnStart(job, repos, agent.accountId, agent.modelId, text.length);
      job.progress('Running the agent turn');
      const turn = this.deps.orchestrator.send({
        conversationId,
        text,
        accountId: agent.accountId,
        providerId: agent.providerId,
        modelId: agent.modelId,
        origin: { kind: 'agent', agentId: agent.id, runId },
        tools: agent.tools,
        skills: agent.skills,
        toolCtx: { source: 'agent', agentId: agent.id, runId, trusted: agent.trusted },
        // Retrieval looks for the agent's task and what triggered it (not the event payload).
        autoContext: agent.context === 'auto',
        contextQuery: [agent.prompt, trigger.kind === 'event' ? trigger.event.title : ''].filter(Boolean).join('\n'),
      });
      job.onCancel(() => this.deps.orchestrator.abort(turn.turnId));
      repos.agentRuns.update(runId, { messageId: turn.assistantMessage.id });
      const message = await turn.done;
      reply = message.content.blocks
        .filter((b) => b.type === 'text')
        .map((b) => (b as { text: string }).text)
        .join('');
      logTurnResult(job, repos, message, reply.length);
      const providerId = message.meta.providerId ?? agent.providerId;
      if (message.status === 'aborted' || job.signal.aborted)
        return finish({ status: 'stopped', errorText: 'Stopped by you', messageId: message.id }, message.accountId, message.modelId, providerId);
      if (message.status !== 'complete')
        return finish(
          { status: 'error', errorText: message.errorText ?? 'The turn failed', messageId: message.id },
          message.accountId,
          message.modelId,
          providerId,
        );
      const tail = parseAgentTail(reply);
      if (tail.parseError) job.log(tail.parseError, 'warn');
      job.log(`needs_attention: ${tail.needsAttention} · ${tail.summary}`);
      return finish(
        { status: 'done', messageId: message.id, needsAttention: tail.needsAttention, summary: tail.summary },
        message.accountId,
        message.modelId,
        providerId,
      );
    } catch (e) {
      if (e instanceof JobCancelled || job.signal.aborted)
        return finish({ status: 'stopped', errorText: 'Stopped by you' }, agent.accountId, agent.modelId, agent.providerId);
      return finish({ status: 'error', errorText: e instanceof Error ? e.message : String(e) }, agent.accountId, agent.modelId, agent.providerId);
    }
  }
}
