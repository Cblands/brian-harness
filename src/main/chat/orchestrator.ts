import type { InboxTier } from '@shared/inboxTiers';
import { ulid } from 'ulid';
import type {
  Account,
  ContentBlock,
  ContextSource,
  Message,
  MessageMeta,
  NavTarget,
  Provider,
  StreamEvent,
  TurnAttempt,
  TurnEvent,
  TurnOrigin,
  UsageReport,
} from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { BackendRegistry } from '../backends/registry';
import { MAX_TOOL_CALLS, type ChatBackend, type ToolSpec, type TranscriptTurn, type TurnRequest } from '../backends/types';
import { budgetLevel, computeCost, formatUsd, periodStart, resolveModel } from '../usage/usage';
import type { Tracker } from '../metrics/metrics';
import { orderCandidates } from './accountPolicy';
import { buildSystemPrompt } from './systemPrompt';
import { profileForPrompt } from '@shared/profile';
import { buildHistory, resumableSession } from './transcript';
import type { ToolCtx, ToolRegistry } from '../tools/registry';
import type { McpBridge } from '../mcp/bridge';
import type { SkillPlan, SkillsService } from '../skills/service';
import { skillsDirOf } from '../skills/service';
import { filesSince } from '../backends/files';
import { estimateTokens, outputReserve, trimHistory } from './contextTrim';
import { maxTokensFor } from '../backends/anthropic-api';

/** Cooldown when a limit signal carries no reset time. */
export const DEFAULT_COOLDOWN_MS = 15 * 60_000;

export interface SecretStore {
  get(accountId: string): string | null;
  has(accountId: string): boolean;
}

export interface Notifier {
  /** Returns true when a new item was created (false = deduped). */
  notify(n: {
    sourceKind: string;
    sourceId?: string | null;
    dedupeKey?: string | null;
    title: string;
    body?: string;
    target?: NavTarget | null;
    priority?: 'low' | 'normal';
    autoResolveAt?: number | null;
    /** Omitted = from Settings › GitHub for inbox kinds, else attention. */
    tier?: InboxTier;
    meta?: Record<string, unknown> | null;
  }): boolean | void;
  /** Recount after rows were updated in place (no new item, no banner). */
  changed?(): void;
}

export interface OrchestratorDeps {
  repos: Repos;
  registry: BackendRegistry;
  secrets: SecretStore;
  notifier: Notifier;
  /** Streams turn events to the UI (batched by the caller). */
  emit(turnId: string, conversationId: string, messageId: string, event: TurnEvent): void;
  /** Brian's data folder (Claude Code skills folders resolve from account config dirs). */
  userDataDir?: string;
  /** Called after every finished turn (usage, accounts, conversations may have changed). */
  onTurnFinished?(message: Message): void;
  /** App activity log (Metrics). Optional so tests can omit it. */
  tracker?: Pick<Tracker, 'track' | 'last'>;
  /** Tool registry and the MCP bridge CLI accounts reach it through. */
  tools?: { registry: Pick<ToolRegistry, 'specs' | 'call'>; bridge: Pick<McpBridge, 'session'> | null };
  /** Resolves selected skills per serving account. */
  skills?: Pick<SkillsService, 'plan' | 'trackUsed'>;
  /** Auto-context: relevant brain notes for a prompt, or null. Never throws. */
  retrieve?(query: string, signal: AbortSignal): Promise<{ block: string; sources: ContextSource[]; tokens: number } | null>;
  now?(): number;
}

export interface SendInput {
  conversationId: string;
  text: string;
  /** null = policy (Auto). */
  accountId: string | null;
  /** Provider of `modelId` (model ids aren't unique across providers). null = infer. */
  providerId?: string | null;
  /** null = backend default (builtin providers) or the provider's first enabled model. */
  modelId: string | null;
  origin?: TurnOrigin;
  /** Claude Code --effort for this turn (CLI backends that support it; others ignore). */
  effort?: string | null;
  /** Registry tools the model may call this turn (names; unknown ones are dropped). */
  tools?: string[];
  /** Who is calling tools (agents pass their id and trust flag). Defaults to chat. */
  toolCtx?: Pick<ToolCtx, 'source' | 'agentId' | 'runId' | 'trusted' | 'budget' | 'cap'>;
  /** Skills and provider tools picked for this turn (SkillOption ids). */
  skills?: string[];
  /** What this conversation is about, added to the system prompt every turn (e.g. a discussion's opening). */
  context?: string;
  /**
   * Add relevant brain notes to this turn's prompt. They go after the user's text in
   * the request only (after every cache breakpoint); the stored message is the user's text.
   */
  autoContext?: boolean;
  /** What to retrieve for, when not the whole text (agents: their prompt and trigger title). */
  contextQuery?: string;
  /**
   * Notes the caller already picked (voice exemplars for a review draft): appended like
   * auto-context and listed under "Context used"; the caller tracks the retrieval.
   */
  extraContext?: { block: string; sources: ContextSource[] };
}

interface ActiveTurn {
  controller: AbortController;
  conversationId: string;
  messageId: string;
}

export class Orchestrator {
  private readonly active = new Map<string, ActiveTurn>();
  private readonly now: () => number;

  constructor(private readonly deps: OrchestratorDeps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * Persists the user message and an assistant placeholder, then runs the turn in the
   * background. `done` resolves with the final assistant message (agents await it).
   */
  send(input: SendInput): { turnId: string; userMessage: Message; assistantMessage: Message; done: Promise<Message> } {
    const { repos } = this.deps;
    const conv = repos.conversations.get(input.conversationId);
    if (!conv) throw new Error('Conversation not found');
    for (const t of this.active.values()) {
      if (t.conversationId === conv.id) throw new Error('A turn is already running in this conversation');
    }
    const prior = repos.messages.list(conv.id);
    const userMessage = repos.messages.append({
      conversationId: conv.id,
      role: 'user',
      content: { blocks: [{ type: 'text', text: input.text }] },
      status: 'complete',
      meta: { origin: input.origin ?? { kind: 'user' } },
    });
    // Review prompts carry whole diffs; the review itself is indexed as a brain note instead.
    const searchable = input.origin?.kind !== 'pr_review' && input.origin?.kind !== 'pipeline';
    if (searchable) repos.messages.index(userMessage);
    const assistantMessage = repos.messages.append({
      conversationId: conv.id,
      role: 'assistant',
      content: { blocks: [] },
      status: 'streaming',
      accountId: input.accountId,
      modelId: input.modelId,
      meta: { origin: input.origin ?? { kind: 'user' } },
    });
    if (conv.title === 'New chat') {
      repos.conversations.update(conv.id, { title: titleFrom(input.text) });
    } else {
      repos.conversations.touch(conv.id);
    }
    const turnId = ulid();
    const controller = new AbortController();
    this.active.set(turnId, { controller, conversationId: conv.id, messageId: assistantMessage.id });
    const done = this.run(turnId, input, prior, assistantMessage, controller.signal)
      .catch((err: unknown) =>
        this.finish(turnId, assistantMessage.id, {
          status: 'error',
          errorText: err instanceof Error ? err.message : String(err),
        }),
      )
      .then((message) => {
        this.trackTurn(input, message);
        return message;
      })
      .finally(() => this.active.delete(turnId));
    return { turnId, userMessage, assistantMessage, done };
  }

  abort(turnId: string): void {
    this.active.get(turnId)?.controller.abort();
  }

  abortAll(): void {
    for (const t of this.active.values()) t.controller.abort();
  }

  activeTurns() {
    return [...this.active.entries()].map(([turnId, t]) => ({ turnId, conversationId: t.conversationId, messageId: t.messageId }));
  }

  /**
   * The accounts a turn on `providerId`/`modelId` would try, in order, and the ones skipped
   * (limits, budgets, cooldowns): the same policy as chat, for callers that run their own
   * backend call (the review agent).
   */
  rankAccounts(input: { providerId: string; modelId: string | null; accountId: string | null }): {
    candidates: Account[];
    skipped: { accountId: string; reason: string }[];
  } {
    const { repos, secrets } = this.deps;
    const allAccounts = repos.accounts.list();
    return orderCandidates({
      accounts: allAccounts,
      provider: input.providerId as Provider,
      preferredAccountId: input.accountId,
      now: this.now(),
      spend: (id) => this.periodSpend(allAccounts.find((a) => a.id === id)!),
      hasSecret: (id) => secrets.has(id),
      windows: (id) => repos.rateLimits.forAccount(id),
      modelId: input.modelId,
      limitThreshold: Number(repos.settings.get('limit_skip_threshold') ?? '0.95') || 0.95,
    });
  }

  private async run(turnId: string, input: SendInput, prior: Message[], placeholder: Message, signal: AbortSignal): Promise<Message> {
    const { repos, registry, secrets } = this.deps;
    const conv = repos.conversations.get(input.conversationId)!;
    const persona = conv.personaId ? repos.personas.get(conv.personaId) : null;
    const base = buildSystemPrompt({ persona, profile: profileForPrompt(repos.brainProfile.markdown()) });
    const system = input.context?.trim() ? `${base}\n\n## This conversation\n${input.context.trim()}` : base;
    const history = buildHistory(prior);
    const emit = (e: TurnEvent) => this.deps.emit(turnId, conv.id, placeholder.id, e);

    const provider = this.resolveProvider(input);
    const modelId = this.resolveModelId(provider, input.modelId);
    const allAccounts = repos.accounts.list();
    const { candidates, skipped } = orderCandidates({
      accounts: allAccounts,
      provider,
      preferredAccountId: input.accountId,
      now: this.now(),
      spend: (id) => this.periodSpend(allAccounts.find((a) => a.id === id)!),
      hasSecret: (id) => secrets.has(id),
      windows: (id) => repos.rateLimits.forAccount(id),
      modelId,
      limitThreshold: Number(repos.settings.get('limit_skip_threshold') ?? '0.95') || 0.95,
    });
    const meta: MessageMeta = { ...placeholder.meta, providerId: provider, attempts: [], skipped };
    const attempts = meta.attempts!;
    const toolHost = this.deps.tools;
    const specs = toolHost && input.tools?.length ? toolHost.registry.specs(input.tools) : [];
    if (input.tools?.length) {
      meta.tools = specs.map((t) => t.name);
      const missing = input.tools.filter((n) => !specs.some((t) => t.name === n));
      if (missing.length) meta.notices = [...(meta.notices ?? []), `Unavailable tools skipped: ${missing.join(', ')}`];
    }
    const toolCtx: ToolCtx = { source: 'chat', ...input.toolCtx, conversationId: conv.id, signal };
    // Notes for this turn only (voice exemplars, auto-context) travel next to the prompt, never in
    // it, so the stored message and the cached prefix stay what was typed.
    const contextParts: string[] = [];
    if (input.extraContext) {
      contextParts.push(input.extraContext.block);
      meta.contextUsed = [...input.extraContext.sources];
      repos.messages.update(placeholder.id, { meta });
    }
    if (input.autoContext && this.deps.retrieve) {
      const found = await this.deps.retrieve(input.contextQuery ?? input.text, signal).catch(() => null);
      if (found) {
        contextParts.push(found.block);
        meta.contextUsed = [...(meta.contextUsed ?? []), ...found.sources];
        repos.messages.update(placeholder.id, { meta });
        this.deps.tracker?.track('brain_retrieval', {
          refKind: 'message',
          refId: placeholder.id,
          meta: {
            conversationId: conv.id,
            origin: input.origin?.kind ?? 'user',
            k: found.sources.length,
            tokens: found.tokens,
            sources: found.sources.map((x) => x.id),
          },
        });
      }
    }
    const prompt = input.text;
    const turnContext = contextParts.length ? contextParts.join('\n\n') : null;

    if (candidates.length === 0) {
      const why = skipped.length ? skipped.map((s) => `${labelOf(allAccounts, s.accountId)}: ${s.reason}`).join('; ') : `no ${provider} accounts configured`;
      this.deps.notifier.notify({
        sourceKind: 'chat',
        sourceId: conv.id,
        title: 'No account available for chat turn',
        body: why,
        target: { view: 'chat', conversationId: conv.id, messageId: placeholder.id },
      });
      return this.finish(turnId, placeholder.id, { status: 'error', errorText: `No eligible account: ${why}`, meta });
    }

    for (let i = 0; i < candidates.length; i++) {
      const account = candidates[i]!;
      const backend = registry.forAccount(account);
      const secret = account.kind === 'api' ? secrets.get(account.id) : null;
      const resumeSessionId = account.kind === 'cli' ? resumableSession(prior, account.id) : null;
      emit({ type: 'attempt', accountId: account.id, modelId: modelId });
      repos.messages.update(placeholder.id, { accountId: account.id, modelId: modelId, meta });

      // API accounts run tools in-process; CLI accounts reach the same registry through
      // Brian's MCP server (a bridge session bound to this turn, with the same call limit). An account kind that
      // can't run them this time drops them, and the turn says so.
      if (specs.length && account.kind === 'cli' && !toolHost?.bridge) {
        meta.notices = [...(meta.notices ?? []), `${account.label} ran without tools (Brian's MCP server is unavailable)`];
      }
      const session =
        specs.length && account.kind === 'cli' && toolHost?.bridge
          ? await toolHost.bridge.session(
              toolCtx,
              specs.map((t) => t.name),
              MAX_TOOL_CALLS,
            )
          : null;
      // Skills this account can run; the rest are dropped with a note on the turn.
      const skillPlan: SkillPlan | null = input.skills?.length && this.deps.skills ? this.deps.skills.plan(account, input.skills, conv.id) : null;
      if (skillPlan) {
        meta.skills = skillPlan.used;
        for (const d of skillPlan.dropped) {
          const note = `Skill ${d.label} skipped on ${account.label}: ${d.reason}`;
          if (!meta.notices?.includes(note)) meta.notices = [...(meta.notices ?? []), note];
        }
      }
      const skillReq = skillPlan?.used.length
        ? {
            skills: {
              anthropic: skillPlan.anthropic,
              openaiTools: skillPlan.openaiTools,
              claude: skillPlan.claudeSkills ? { skillsDir: skillsDirOf(account, { userDataDir: this.deps.userDataDir ?? '' }) } : null,
              attachDir: skillPlan.attachDir,
            },
          }
        : {};
      const attemptStart = this.now();
      // A resumed CLI session holds its own context; everything else replays the transcript,
      // which may not fit a smaller model (oldest middle turns go first).
      const fitted = resumeSessionId ? null : await this.fitHistory(backend, account, modelId, { system, history, prompt, context: turnContext, specs });
      if (fitted?.omitted) {
        meta.contextOmitted = { messages: fitted.omitted, tokens: fitted.omittedTokens };
        const note = `Earlier turns omitted to fit ${modelId ?? 'the model'}'s context window: ${fitted.omitted} messages (about ${fitted.omittedTokens.toLocaleString('en-US')} tokens)`;
        if (!meta.notices?.includes(note)) meta.notices = [...(meta.notices ?? []), note];
      }
      const turnHistory = fitted?.history ?? history;
      const toolReq =
        specs.length && account.kind === 'api' && toolHost
          ? { tools: specs, runTool: (c: { name: string; input: unknown }) => toolHost.registry.call(c.name, c.input, toolCtx) }
          : { mcp: session?.launch ?? null };
      // A run with a cost limit: its spend so far is what earlier attempts cost plus this one's running total.
      const budget = toolCtx.budget;
      const spentBefore = budget?.costUsd ?? 0;
      const spend = budget?.maxCostUsd
        ? (u: UsageReport) => {
            const model = resolveModel(modelId, (id) => repos.models.get(account.provider, id));
            budget.costUsd = spentBefore + computeCost(u, model, account).costUsd;
          }
        : undefined;
      let result = await this.attempt(
        backend,
        {
          account,
          secret,
          model: modelId,
          system,
          history: turnHistory,
          prompt,
          context: turnContext,
          resumeSessionId,
          effort: input.effort ?? null,
          ...toolReq,
          ...skillReq,
        },
        signal,
        emit,
        spend,
      ).finally(() => session?.close());

      // A stale CLI session (deleted or expired) shouldn't fail the turn: replay instead.
      if (resumeSessionId && result.terminal.type === 'error' && result.terminal.kind === 'other' && !result.text) {
        attempts.push(attemptOf(account, modelId, 'error', `resume failed, replaying: ${result.terminal.message}`, this.now()));
        emit({ type: 'failover', fromAccountId: account.id, reason: 'session resume failed; replaying history' });
        const again =
          specs.length && account.kind === 'cli' && toolHost?.bridge
            ? await toolHost.bridge.session(
                toolCtx,
                specs.map((t) => t.name),
                MAX_TOOL_CALLS,
              )
            : null;
        result = await this.attempt(
          backend,
          {
            account,
            secret,
            model: modelId,
            system,
            history: (await this.fitHistory(backend, account, modelId, { system, history, prompt, context: turnContext, specs }))?.history ?? history,
            prompt,
            context: turnContext,
            resumeSessionId: null,
            effort: input.effort ?? null,
            ...(again ? { mcp: again.launch } : toolReq),
            ...skillReq,
          },
          signal,
          emit,
          spend,
        ).finally(() => again?.close());
      }

      const { terminal, text, thinking, usage, sessionId, blocks: stepBlocks } = result;
      // Claude Code skills write straight into the attachments folder; pick those files up.
      if (skillPlan?.claudeSkills && terminal.type === 'done') {
        for (const f of await filesSince(skillPlan.attachDir, attemptStart)) {
          stepBlocks.push(f);
          emit(f);
        }
      }
      if (skillPlan?.used.length && terminal.type === 'done')
        this.deps.skills!.trackUsed(skillPlan, { conversationId: conv.id, accountId: account.id, modelId });
      if (usage) this.recordUsage(placeholder.id, account, modelId, terminal, usage);

      if (terminal.type === 'done') {
        attempts.push(attemptOf(account, modelId, 'ok', undefined, this.now()));
        meta.servedModel = terminal.servedModel;
        meta.stopReason = terminal.stopReason;
        const blocks: ContentBlock[] = [];
        if (thinking) blocks.push({ type: 'thinking', text: thinking });
        if (stepBlocks.some((b) => b.type !== 'text')) blocks.push(...stepBlocks);
        else blocks.push({ type: 'text', text: text || (terminal.stopReason === 'refusal' ? '[The model declined to answer]' : '') });
        return this.finish(turnId, placeholder.id, {
          status: 'complete',
          content: { blocks, raw: terminal.raw },
          accountId: account.id,
          backendSessionId: sessionId,
          meta,
        });
      }

      if (terminal.type === 'rate_limited') {
        const until = terminal.resetsAt && terminal.resetsAt > this.now() ? terminal.resetsAt : this.now() + DEFAULT_COOLDOWN_MS;
        repos.accounts.setCooldown(account.id, until, truncate(terminal.message, 200));
        attempts.push(attemptOf(account, modelId, 'rate_limited', terminal.message, this.now()));
        if (i < candidates.length - 1) emit({ type: 'failover', fromAccountId: account.id, reason: `rate limited: ${terminal.message}` });
        continue;
      }

      // terminal.type === 'error'
      if (terminal.kind === 'aborted') {
        attempts.push(attemptOf(account, modelId, 'aborted', undefined, this.now()));
        const blocks: ContentBlock[] = [];
        if (thinking) blocks.push({ type: 'thinking', text: thinking });
        if (stepBlocks.some((b) => b.type !== 'text')) blocks.push(...stepBlocks);
        else blocks.push({ type: 'text', text });
        return this.finish(turnId, placeholder.id, {
          status: 'aborted',
          content: { blocks },
          accountId: account.id,
          backendSessionId: null,
          meta,
        });
      }
      if (terminal.kind === 'auth' || terminal.kind === 'unavailable') {
        attempts.push(attemptOf(account, modelId, terminal.kind, terminal.message, this.now()));
        this.deps.notifier.notify({
          sourceKind: 'account',
          sourceId: account.id,
          dedupeKey: `account-${terminal.kind}:${account.id}:${periodStart('day', this.now())}`,
          title: `${account.label}: ${terminal.kind === 'auth' ? 'needs login or a valid key' : 'unavailable'}`,
          body: truncate(terminal.message, 300),
          target: { view: 'settings', tab: 'accounts', accountId: account.id },
        });
        if (i < candidates.length - 1) emit({ type: 'failover', fromAccountId: account.id, reason: `${terminal.kind}: ${terminal.message}` });
        continue;
      }
      attempts.push(attemptOf(account, modelId, 'error', terminal.message, this.now()));
      return this.finish(turnId, placeholder.id, {
        status: 'error',
        errorText: terminal.message,
        content: { blocks: text ? [{ type: 'text', text }] : [] },
        accountId: account.id,
        meta,
      });
    }

    const summary = attempts.map((a) => `${labelOf(allAccounts, a.accountId)}: ${a.outcome}`).join('; ');
    this.deps.notifier.notify({
      sourceKind: 'chat',
      sourceId: conv.id,
      title: 'All accounts failed for a chat turn',
      body: summary,
      target: { view: 'chat', conversationId: conv.id, messageId: placeholder.id },
    });
    return this.finish(turnId, placeholder.id, { status: 'error', errorText: `All accounts failed: ${summary}`, meta });
  }

  /**
   * Trims the replayed history to the model's context window. The estimate is a
   * character heuristic, corrected by the provider's exact count when the request is big enough
   * to matter. Null when the model's window is unknown.
   */
  private async fitHistory(
    backend: ChatBackend,
    account: Account,
    modelId: string | null,
    req: { system: string; history: TranscriptTurn[]; prompt: string; context: string | null; specs: ToolSpec[] },
  ) {
    if (!modelId || !req.history.length) return null;
    const window = this.deps.repos.models.get(account.provider, modelId)?.contextWindow;
    if (!window) return null;
    const budget = window - outputReserve(window, account.family === 'anthropic' ? maxTokensFor(modelId) : null);
    const fixedTokens = estimateTokens(req.system) + estimateTokens(req.prompt) + estimateTokens(req.context ?? '') + estimateTokens(JSON.stringify(req.specs));
    const estimated = fixedTokens + req.history.reduce((n, t) => n + estimateTokens(t.text), 0);
    let scale = 1;
    if (estimated > budget / 2 && backend.countTokens && account.kind === 'api') {
      const exact = await backend.countTokens({
        account,
        secret: this.deps.secrets.get(account.id),
        model: modelId,
        system: req.system,
        history: req.history,
        prompt: req.prompt,
        context: req.context,
        resumeSessionId: null,
        tools: req.specs,
      });
      if (exact) scale = exact / estimated;
    }
    return trimHistory(req.history, { budget, fixedTokens: fixedTokens * scale, scale });
  }

  /** Streams one backend attempt, forwarding UI events and collecting the result. */
  private async attempt(backend: ChatBackend, req: TurnRequest, signal: AbortSignal, emit: (e: TurnEvent) => void, onUsage?: (u: UsageReport) => void) {
    let text = '';
    let thinking = '';
    let usage: UsageReport | null = null;
    let sessionId: string | null = null;
    let terminal: Extract<StreamEvent, { type: 'done' | 'error' | 'rate_limited' }> | null = null;
    // Text, tool calls and results in the order they happened (tool turns store all of them).
    const blocks: ContentBlock[] = [];
    for await (const ev of backend.stream(req, signal)) {
      switch (ev.type) {
        case 'text_delta': {
          text += ev.text;
          const last = blocks[blocks.length - 1];
          if (last?.type === 'text') last.text += ev.text;
          else blocks.push({ type: 'text', text: ev.text });
          emit(ev);
          break;
        }
        case 'tool_use':
          blocks.push({ type: 'tool_use', id: ev.id, name: ev.name, input: ev.input });
          emit(ev);
          break;
        case 'tool_result':
          blocks.push({ type: 'tool_result', toolUseId: ev.toolUseId, output: ev.output, isError: ev.isError });
          emit(ev);
          break;
        case 'file':
          blocks.push({ type: 'file', name: ev.name, path: ev.path, mimeType: ev.mimeType, size: ev.size });
          emit(ev);
          break;
        case 'thinking_delta':
          thinking += ev.text;
          emit(ev);
          break;
        case 'usage':
          // Running totals: an API backend reports after every step, and the last report is the turn's.
          usage = ev.usage;
          onUsage?.(ev.usage);
          break;
        case 'session':
          sessionId = ev.sessionId;
          break;
        case 'rate_limit_window':
          this.deps.repos.rateLimits.upsertFromStream({
            accountId: req.account.id,
            kind: ev.kind,
            resetsAt: ev.resetsAt,
            remaining: ev.remaining ?? null,
            status: ev.status,
            label: ev.label ?? null,
          });
          break;
        case 'done':
        case 'error':
        case 'rate_limited':
          terminal = ev;
          break;
        default:
          emit(ev);
      }
      if (terminal) break;
    }
    terminal ??= signal.aborted
      ? { type: 'error', kind: 'aborted', message: 'Aborted' }
      : { type: 'error', kind: 'other', message: 'Backend ended without a result' };
    return { terminal, text, thinking, usage, sessionId, blocks };
  }

  private recordUsage(messageId: string | null, account: Account, requestedModel: string | null, terminal: StreamEvent, usage: UsageReport): number {
    const { repos } = this.deps;
    const servedModel = terminal.type === 'done' ? terminal.servedModel : undefined;
    const model = resolveModel(servedModel ?? requestedModel, (id) => repos.models.get(account.provider, id));
    const { costUsd, costSource } = computeCost(usage, model, account);
    repos.usage.insert({
      messageId,
      accountId: account.id,
      modelId: model?.id ?? servedModel ?? requestedModel,
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      costUsd,
      costSource,
    });
    this.checkBudget(account);
    return costUsd;
  }

  /**
   * Metrics for a finished turn: chat_turn always; model_switch when provider/model differ
   * from this conversation's previous turn; account_failover once when the turn wasn't served
   * by the account the user picked, or any account failed before one succeeded.
   */
  private trackTurn(input: SendInput, message: Message): void {
    const tracker = this.deps.tracker;
    if (!tracker) return;
    const providerId = message.meta.providerId ?? null;
    const prev = tracker.last('chat_turn', 'conversation', message.conversationId);
    tracker.track('chat_turn', {
      refKind: 'conversation',
      refId: message.conversationId,
      accountId: message.accountId,
      modelId: message.modelId,
      meta: { providerId, status: message.status, origin: message.meta.origin?.kind ?? 'user' },
    });
    if (prev && providerId && (prev.meta.providerId !== providerId || prev.modelId !== message.modelId)) {
      tracker.track('model_switch', {
        refKind: 'conversation',
        refId: message.conversationId,
        accountId: message.accountId,
        modelId: message.modelId,
        meta: { from: { providerId: prev.meta.providerId, modelId: prev.modelId }, to: { providerId, modelId: message.modelId } },
      });
    }
    if (message.meta.contextOmitted) {
      tracker.track('context_trimmed', {
        refKind: 'message',
        refId: message.id,
        accountId: message.accountId,
        modelId: message.modelId,
        meta: { messages: message.meta.contextOmitted.messages, tokens: message.meta.contextOmitted.tokens },
      });
    }
    const failed = (message.meta.attempts ?? []).filter((a) => a.outcome !== 'ok' && a.outcome !== 'aborted');
    const pickedSkipped = !!input.accountId && message.status === 'complete' && message.accountId !== input.accountId;
    if (failed.length || pickedSkipped) {
      tracker.track('account_failover', {
        refKind: 'message',
        refId: message.id,
        accountId: message.accountId,
        modelId: message.modelId,
        meta: {
          providerId,
          from: input.accountId ?? failed[0]?.accountId ?? null,
          reasons: [...(message.meta.skipped ?? []).filter((s) => s.accountId === input.accountId).map((s) => s.reason), ...failed.map((a) => a.outcome)],
          served: message.status === 'complete',
        },
      });
    }
  }

  /**
   * Usage from work that doesn't go through a chat turn (e.g. a coding agent run), recorded
   * on the account like a turn so usage, budgets and alerts stay complete.
   */
  /** Records an agent run's usage (no message); returns its cost in USD. */
  recordAgentUsage(account: Account, modelId: string | null, servedModel: string | undefined, usage: UsageReport): number {
    return this.recordUsage(null, account, modelId, { type: 'done', servedModel }, usage);
  }

  /** Raises the 80% (configurable) and 100% budget notifications once per account per period. */
  checkBudget(account: Account): void {
    if (account.budgetUsd === null) return;
    const threshold = Number(this.deps.repos.settings.get('budget_notify_threshold') ?? '0.8') || 0.8;
    const start = periodStart(account.budgetPeriod, this.now());
    const spend = this.deps.repos.usage.spendSince(account.id, start);
    const level = budgetLevel(spend, account.budgetUsd, threshold);
    if (level === 'ok') return;
    const pct = Math.round((spend / account.budgetUsd) * 100);
    this.deps.notifier.notify({
      sourceKind: 'budget',
      sourceId: account.id,
      dedupeKey: `budget-${level}:${account.id}:${start}`,
      title:
        level === 'exceeded'
          ? `${account.label} is over its ${account.budgetPeriod}ly budget`
          : `${account.label} at ${pct}% of its ${account.budgetPeriod}ly budget`,
      body: `${formatUsd(spend)} of ${formatUsd(account.budgetUsd)}${level === 'exceeded' ? ' — skipped by failover until the period resets' : ''}`,
      target: { view: 'usage', accountId: account.id },
    });
  }

  private periodSpend(account: Account): number {
    return this.deps.repos.usage.spendSince(account.id, periodStart(account.budgetPeriod, this.now()));
  }

  private resolveProvider(input: SendInput): Provider {
    const { repos } = this.deps;
    const acct = input.accountId ? repos.accounts.get(input.accountId) : null;
    if (acct && input.providerId && input.providerId !== acct.provider) {
      throw new Error(`${input.modelId ?? 'That model'} is from ${input.providerId}, but ${acct.label} is a ${acct.provider} account`);
    }
    if (acct && input.modelId && !input.providerId) {
      const own = repos.models.get(acct.provider, input.modelId);
      const elsewhere = repos.models.list().find((m) => m.id === input.modelId && m.provider !== acct.provider);
      if (!own && elsewhere) throw new Error(`${elsewhere.displayName} is not served by ${acct.label} (${acct.provider})`);
    }
    if (acct) return acct.provider;
    if (input.providerId) return input.providerId;
    if (input.modelId) {
      const owners = repos.models.list().filter((m) => m.id === input.modelId);
      if (owners.length === 1) return owners[0]!.provider;
      return input.modelId.startsWith('claude') ? 'anthropic' : 'openai';
    }
    return 'anthropic';
  }

  /** Builtin backends have their own default model; user-added providers need a concrete one. */
  private resolveModelId(provider: Provider, modelId: string | null): string | null {
    if (modelId) return modelId;
    const info = this.deps.repos.providers.get(provider);
    if (!info || info.builtin) return null;
    const first = this.deps.repos.models.list(provider).find((m) => m.enabled);
    if (!first) throw new Error(`${info.label} has no models yet; add one in Settings › Models`);
    return first.id;
  }

  private finish(
    turnId: string,
    messageId: string,
    patch: Partial<Pick<Message, 'content' | 'accountId' | 'backendSessionId' | 'status' | 'errorText' | 'meta'>>,
  ): Message {
    const { repos } = this.deps;
    const message = repos.messages.update(messageId, patch);
    if (message.meta.origin?.kind !== 'pr_review' && message.meta.origin?.kind !== 'pipeline') repos.messages.index(message);
    repos.conversations.touch(message.conversationId);
    this.deps.emit(turnId, message.conversationId, message.id, { type: 'final', message });
    this.deps.onTurnFinished?.(message);
    return message;
  }
}

function attemptOf(account: Account, modelId: string | null, outcome: TurnAttempt['outcome'], detail: string | undefined, at: number): TurnAttempt {
  return { accountId: account.id, modelId, outcome, detail: detail ? truncate(detail, 300) : undefined, at };
}

function labelOf(accounts: Account[], id: string): string {
  return accounts.find((a) => a.id === id)?.label ?? id;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function titleFrom(text: string): string {
  const line = text.trim().split('\n')[0]!.trim();
  return truncate(line || 'New chat', 60);
}
