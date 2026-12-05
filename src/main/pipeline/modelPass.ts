import type { PipelineRun, StageRun } from '@shared/pipelines';
import type { Account } from '@shared/types';
import { messageBodyText } from '../db/repos';
import type { JobHandle } from '../jobs/jobs';
import { agentKind, agentVia, READ_TOOLS, type AgentVia } from '../code/worktreeAgent';
import { effortArg } from '../github/jobLog';
import { readGitHubSettings } from '../github/monitor';
import type { PrCheckout } from '../github/workspace';
import { chooseModel, type ModelChoice } from './choose';
import { AGENT_TIMEOUT_MS } from './helpers';
import { addCost } from './stageRuns';
import { AGENT_GIT_TOOLS, PIPELINE_TOOLS } from './tools';
import type { PipelineEngineDeps, StageCtx } from './types';

const READONLY_SYSTEM = [
  'You are working in a checkout of a pull request head as part of an automated review pipeline. Investigate with your tools, then answer exactly in the format the user message asks for, ending with its fenced JSON block.',
  'Never modify files. Do not run installs, builds or network commands; run the repository’s tests only the way the message allows.',
].join('\n');

/** How a model pass runs: a CLI agent in the checkout (accounts tried in order), or an orchestrated turn with Brian's repo tools. */
export type PassMode = { mode: 'agent'; accounts: Account[] } | { mode: 'turn'; accountId: string | null; providerId: string | null };

/** Usable accounts in failover order (enabled, provider enabled, not cooling down or over budget). */
function usableAccounts(deps: PipelineEngineDeps): Account[] {
  const { repos, orchestrator } = deps;
  const providers = [
    ...new Set(
      repos.accounts
        .list()
        .filter((a) => a.enabled && a.providerEnabled)
        .map((a) => a.provider),
    ),
  ];
  return providers.flatMap((p) => orchestrator.rankAccounts({ providerId: p, modelId: null, accountId: null }).candidates);
}

/** The previous stage run's provider/model (for diversity). */
function previousChoice(deps: PipelineEngineDeps, run: PipelineRun): { providerId: string | null; modelId: string | null } | null {
  const prev = deps.repos.stageRuns
    .forRun(run.id)
    .filter((s) => s.providerId)
    .at(-1);
  return prev ? { providerId: prev.providerId, modelId: prev.modelId } : null;
}

/** The model for a stage: the stage's own choice, else by the pipeline's diversity rule over the usable accounts. */
export function chooseFor(
  deps: PipelineEngineDeps,
  run: PipelineRun,
  explicit: { providerId: string | null; accountId: string | null; modelId: string | null },
  needsCli: boolean,
): ModelChoice | null {
  return chooseModel({
    explicit,
    previous: previousChoice(deps, run),
    diversity: run.pipeline.diversity,
    needsCli,
    accounts: usableAccounts(deps),
    models: (p) => deps.repos.models.list(p),
  });
}

/** CLI accounts run as agents in the checkout; API accounts as orchestrated turns with Brian's repo tools. */
export function passMode(deps: PipelineEngineDeps, choice: ModelChoice): PassMode {
  const { repos, orchestrator } = deps;
  if (choice.accountId) {
    const a = repos.accounts.get(choice.accountId);
    if (!a) throw new Error('The chosen account was deleted');
    return agentKind(a) ? { mode: 'agent', accounts: [a] } : { mode: 'turn', accountId: a.id, providerId: a.provider };
  }
  const ranked = orchestrator.rankAccounts({ providerId: choice.providerId ?? 'anthropic', modelId: choice.modelId, accountId: null }).candidates;
  if (ranked[0] && agentKind(ranked[0])) return { mode: 'agent', accounts: ranked.filter((a) => agentKind(a)) };
  return { mode: 'turn', accountId: null, providerId: choice.providerId };
}

export function personaText(deps: PipelineEngineDeps, personaId: string | null, builtinKey: string | null): { id: string | null; text: string } {
  const { repos } = deps;
  const p = personaId ? repos.personas.get(personaId) : builtinKey ? repos.personas.byBuiltinKey(builtinKey) : null;
  return { id: p?.id ?? null, text: p?.systemPrompt ?? '' };
}

/** One read-only model pass (reviewer or validator). Returns the model's final answer. */
export async function modelPass(
  deps: PipelineEngineDeps,
  c: StageCtx,
  sr: StageRun,
  job: JobHandle,
  o: {
    mode: PassMode;
    choice: ModelChoice;
    /** The prompt for an agent that reaches git and the tests through Brian's tools (Claude Code) or its own shell (Codex). */
    prompt(via: AgentVia): string;
    persona: { id: string | null; text: string };
    checkout: PrCheckout;
    testCommand: string | null;
    label: string;
  },
): Promise<{ text: string; accountId: string | null; providerId: string | null; modelId: string | null }> {
  const { repos, orchestrator, worktree } = deps;
  const effort = effortArg(readGitHubSettings(repos).reviewEffort);
  if (o.mode.mode === 'agent') {
    const base = o.checkout.mergeBase ?? `origin/${c.pr.baseRef ?? 'main'}`;
    let last = 'no account tried';
    for (const account of o.mode.accounts) {
      job.check();
      job.setModel(account.id, o.choice.modelId);
      repos.stageRuns.update(sr.id, { accountId: account.id, providerId: account.provider });
      job.log(`${o.label} on ${account.label} (${agentKind(account) === 'claude' ? 'Claude Code' : 'Codex'}) in ${o.checkout.worktree}`);
      job.progress(`${o.label} (reading the code)`);
      const r = await worktree.run(
        account,
        {
          cwd: o.checkout.worktree,
          prompt: o.prompt(agentVia(account)),
          model: o.choice.modelId,
          system: `${o.persona.text}\n\n${READONLY_SYSTEM}`.trim(),
          // Claude Code: file tools, Brian's git tools and, when there are tests, `run_tests` in the sandbox. No shell.
          tools: READ_TOOLS,
          repoTools: { names: [...AGENT_GIT_TOOLS, ...(o.testCommand ? [PIPELINE_TOOLS.tests] : [])], base, testCommand: o.testCommand },
          effort,
          // Codex has no per-command rules: a writable sandbox of its own lets it run the tests in this throwaway checkout.
          writable: !!o.testCommand,
          timeoutMs: AGENT_TIMEOUT_MS,
          label: o.label.toLowerCase(),
          progress: o.label,
        },
        job,
      );
      addCost(deps, sr, r.costUsd);
      if (r.ok) {
        if (!r.final) throw new Error(`The ${o.label.toLowerCase()} finished without an answer`);
        return { text: r.final, accountId: account.id, providerId: account.provider, modelId: r.servedModel ?? o.choice.modelId };
      }
      last = r.error;
      if (!r.retryable) break;
      job.log(`Trying the next account: ${r.error}`, 'warn');
    }
    throw new Error(last);
  }
  const conv = repos.conversations.create({ title: `Pipeline ${c.pr.repo}#${c.pr.number}: ${o.label}`, personaId: o.persona.id });
  repos.conversations.update(conv.id, { archived: true });
  const tools = [
    PIPELINE_TOOLS.read,
    PIPELINE_TOOLS.grep,
    PIPELINE_TOOLS.list,
    PIPELINE_TOOLS.diff,
    ...(o.testCommand ? [PIPELINE_TOOLS.tests] : []),
    ...c.stage.tools,
  ];
  const turn = orchestrator.send({
    conversationId: conv.id,
    text: o.prompt('tools'),
    accountId: o.mode.accountId,
    providerId: o.mode.providerId,
    modelId: o.choice.modelId,
    origin: { kind: 'pipeline', prId: c.pr.id, runId: c.run.id, stageRunId: sr.id },
    effort,
    tools,
    skills: c.stage.skills,
    // A write tool the stage was given is held to the stage's autonomy limit, like the stage's own writes.
    toolCtx: { source: 'agent', runId: sr.id, trusted: false, cap: c.stage.autonomyOverride ?? null },
  });
  job.onCancel(() => orchestrator.abort(turn.turnId));
  job.log(`${o.label} as a model turn with repository tools (${tools.join(', ')})`);
  job.progress(`${o.label} (model turn)`);
  const message = await turn.done;
  addCost(deps, sr, repos.usage.costForMessage(message.id));
  job.check();
  const text = messageBodyText(message.content).trim();
  for (const a of message.meta.attempts ?? [])
    job.log(
      `Attempt on ${repos.accounts.get(a.accountId ?? '')?.label ?? 'an account'}: ${a.outcome}${a.detail ? ` (${a.detail})` : ''}`,
      a.outcome === 'ok' ? 'info' : 'warn',
    );
  if (message.status !== 'complete' || !text) throw new Error(message.errorText ?? `The ${o.label.toLowerCase()} turn ended: ${message.status}`);
  return { text, accountId: message.accountId, providerId: message.meta.providerId ?? o.mode.providerId, modelId: message.meta.servedModel ?? message.modelId };
}
