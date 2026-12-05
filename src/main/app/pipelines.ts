import type { EventBus } from '../agents/events';
import { testEnv } from '../platform/testMode';
import type { Proposals } from '../autonomy/proposals';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import type { CodexCliBackend } from '../backends/codex-cli';
import type { Episodes } from '../brain/episodes';
import { episodeOfPipelineRun } from '../brain/episodeSources';
import type { Orchestrator } from '../chat/orchestrator';
import { WorktreeAgent, type AgentToolSession } from '../code/worktreeAgent';
import type { Discussions } from '../discussions/discussions';
import type { GhClient } from '../github/client';
import type { CommentReviewer } from '../github/commentReviews';
import type { GitHubPrMonitor } from '../github/monitor';
import type { PrActions } from '../github/prActions';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import type { Jobs } from '../jobs/jobs';
import { PipelineEngine } from '../pipeline/engine';
import { registerPipelineTools, type StageCheckout } from '../pipeline/tools';
import { resolveShellPath } from '../platform/shellEnv';
import type { ToolRegistry } from '../tools/registry';
import type { Core, Ref } from './context';

/** The coding agent that works in git worktrees (pipeline stages, alert fixes, discussions). */
export function wireWorktreeAgent(d: { core: Core; gh: GhClient; orchestrator: Orchestrator; agentTools: AgentToolSession }): WorktreeAgent {
  const { repos, userDataDir, registry } = d.core;
  const { gh, orchestrator } = d;

  const worktreeAgent = new WorktreeAgent({
    repos,
    gh,
    userDataDir,
    shellPath: resolveShellPath,
    claude: registry.get('claude-cli') as ClaudeCliBackend,
    agentTools: d.agentTools,
    codex: registry.get('codex-cli') as CodexCliBackend,
    recordUsage: (account, modelId, servedModel, usage) => orchestrator.recordAgentUsage(account, modelId, servedModel, usage),
    recordWindow: (account, w) =>
      repos.rateLimits.upsertFromStream({
        accountId: account.id,
        kind: w.kind,
        label: w.label ?? null,
        resetsAt: w.resetsAt,
        remaining: w.remaining ?? null,
        status: w.status,
      }),
  });

  return worktreeAgent;
}

/** The repo tools (read, grep, list, diff, run) that work on whichever checkout a run id points at. */
export function wirePipelineTools(d: {
  tools: ToolRegistry;
  worktreeAgent: WorktreeAgent;
  /** Checkouts of review follow-up checks (see wireReviewThreads). */
  threadCheckouts: Map<string, StageCheckout>;
  /** Checkouts of Claude Code agent runs, which use the repo tools in place of a shell (see wireAgentTools). */
  agentCheckouts: Map<string, StageCheckout>;
  discussionsRef: Ref<Discussions>;
  pipelineRef: Ref<PipelineEngine>;
}): void {
  const { tools, worktreeAgent, threadCheckouts, agentCheckouts, discussionsRef, pipelineRef } = d;

  registerPipelineTools(tools, {
    // A discussion's turns run with runId discussion:<id>; pipeline stages with their stage run id.
    checkout: (id) =>
      id.startsWith('discussion:')
        ? (discussionsRef.current?.checkoutFor(id.slice('discussion:'.length)) ?? null)
        : id.startsWith('threads:')
          ? (threadCheckouts.get(id.slice('threads:'.length)) ?? null)
          : id.startsWith('agent:')
            ? (agentCheckouts.get(id.slice('agent:'.length)) ?? null)
            : (pipelineRef.current?.checkoutFor(id) ?? null),
    shellPath: resolveShellPath,
    runCommand: (cwd, command, opts) => worktreeAgent.runCommand(cwd, command, opts),
  });
}

/** The pipeline engine; started here (interrupted runs resume). */
export function wirePipelines(d: {
  core: Core;
  gh: GhClient;
  bus: EventBus;
  orchestrator: Orchestrator;
  worktreeAgent: WorktreeAgent;
  commentReviewer: CommentReviewer;
  prActions: PrActions;
  github: GitHubPrMonitor;
  proposals: Proposals;
  jobs: Jobs;
  notifier: NotificationCenter;
  inbox: Inbox;
  episodes: Episodes;
  /** Filled here: the inbox, proposals, the PR monitor and the repo tools were made first. */
  pipelineRef: Ref<PipelineEngine>;
}): PipelineEngine {
  const { repos, tracker, userDataDir, push, changed } = d.core;
  const { gh, bus, orchestrator, worktreeAgent, commentReviewer, prActions, github, proposals, jobs, notifier, inbox, episodes, pipelineRef } = d;

  const pipeline = (pipelineRef.current = new PipelineEngine({
    repos,
    onFinished: (run) => {
      const ep = episodeOfPipelineRun(repos, run);
      if (ep) episodes.capture(ep);
    },
    gh,
    orchestrator,
    worktree: worktreeAgent,
    commentReviewer,
    prActions,
    proposals,
    jobs,
    notifier,
    tracker,
    bus,
    userDataDir,
    shellPath: resolveShellPath,
    onChanged: () => {
      push.send('pipelines:changed', undefined);
      changed('prs');
      // Rows change in place (wait reasons, stages), not only the count.
      inbox.changed(true);
    },
    afterPush: () => github.poll({ manual: true }),
    // Smoke tests shorten the CI watch's polling.
    ciPollMs: testEnv('BRIAN_CI_POLL_MS') ? Number(testEnv('BRIAN_CI_POLL_MS')) : undefined,
  }));
  void pipeline.start();

  return pipeline;
}
