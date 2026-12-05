import { homedir } from 'node:os';
import { testEnv, testing } from '../platform/testMode';
import { busEventFromPr, type EventBus } from '../agents/events';
import type { Proposals } from '../autonomy/proposals';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import type { Exemplars } from '../brain/exemplars';
import type { Orchestrator } from '../chat/orchestrator';
import { RepoDiscovery } from '../code/repoDiscovery';
import { GitHubWrites, registerGitHubExecutors } from '../github/actions';
import type { GhClient } from '../github/client';
import { CommentReviewer } from '../github/commentReviews';
import { ConflictResolver } from '../github/conflicts';
import { GitHubPrMonitor, readGitHubSettings } from '../github/monitor';
import { PrActions } from '../github/prActions';
import type { AgentToolSession } from '../code/worktreeAgent';
import { PrReviewer } from '../github/reviews';
import type { ReviewThreads } from '../github/reviewThreads';
import type { NotificationCenter } from '../inbox/notifications';
import type { Jobs } from '../jobs/jobs';
import type { PipelineEngine } from '../pipeline/engine';
import type { MonitorScheduler } from '../platform/monitors';
import { resolveShellPath } from '../platform/shellEnv';
import type { Core, Ref } from './context';

/** The PR monitor behind the PRs tab, and the repo discovery its polls feed. */
function wirePrMonitor(d: { core: Core; gh: GhClient; bus: EventBus; notifier: NotificationCenter; pipelineRef: Ref<PipelineEngine> }) {
  const { repos, tracker, changed, push } = d.core;
  const { gh, bus, notifier, pipelineRef } = d;

  const repoDiscovery = new RepoDiscovery({ repos, gh, shellPath: resolveShellPath, home: homedir(), log: (l) => console.log(l) });
  // Settings › Repos fills itself: PR repos every poll, team repos daily, and one clone scan.
  const discoverRepos = async (slugs: string[]) => {
    try {
      await repoDiscovery.fromPrs(slugs);
      await repoDiscovery.fromTeams(readGitHubSettings(repos).teams);
      if (!repoDiscovery.scannedOnce()) await repoDiscovery.scanClones();
    } catch (e) {
      console.warn(`Repos: discovery failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const github = new GitHubPrMonitor({
    repos,
    gh,
    notifySetup: (detail) =>
      notifier.notify({
        sourceKind: 'github',
        dedupeKey: 'github-setup',
        title: 'Set up GitHub for the PRs tab',
        body: `${detail}. Install gh (brew install gh) and run: gh auth login`,
        target: { view: 'prs' },
      }),
    onChanged: () => {
      changed('prs');
      void pipelineRef.current?.sweepClosed();
    },
    onPolled: () => push.send('prs:polled', undefined),
    notifier,
    tracker,
    onEvent: (e) => {
      const be = busEventFromPr(e, repos);
      if (be) bus.emit(be);
    },
    // Test builds (smoke) don't add repos or scan the home folder unless asked.
    onRepos: (slugs) => {
      if (!testing() || testEnv('BRIAN_REPO_DISCOVERY') === '1') void discoverRepos(slugs);
    },
  });

  return { repoDiscovery, github };
}

/** Reviews of whole PRs and of single comments. */
function wireReviews(d: {
  core: Core;
  gh: GhClient;
  github: GitHubPrMonitor;
  exemplars: Exemplars;
  orchestrator: Orchestrator;
  notifier: NotificationCenter;
  jobs: Jobs;
  /** Review follow-up is created after the proposals it writes through; the reviewer reaches it by ref. */
  threadsRef: Ref<ReviewThreads>;
  agentTools: AgentToolSession;
}) {
  const { repos, tracker, registry, userDataDir, changed } = d.core;
  const { gh, github, exemplars, orchestrator, notifier, jobs, threadsRef, agentTools } = d;

  const reviewer = new PrReviewer({
    exemplars,
    repos,
    gh,
    orchestrator,
    notifier,
    tracker,
    jobs,
    threads: {
      track: (reviewId, comments) => threadsRef.current?.track(reviewId, comments),
      performReplies: (items, ctx) => threadsRef.current!.performReplies(items, ctx),
    },
    onChanged: () => changed('prs'),
    agent: {
      claude: registry.get('claude-cli') as ClaudeCliBackend,
      userDataDir,
      shellPath: resolveShellPath,
      recordUsage: (account, modelId, servedModel, usage) => orchestrator.recordAgentUsage(account, modelId, servedModel, usage),
      agentTools,
    },
  });
  repos.commentReviews.recoverInterrupted();
  const commentReviewer = new CommentReviewer({
    exemplars,
    repos,
    gh,
    orchestrator,
    notifier,
    tracker,
    jobs,
    onChanged: () => changed('prs'),
    refreshPr: (prId) => github.refreshCounts([prId]),
  });

  return { reviewer, commentReviewer };
}

/** Merge-conflict resolution in a worktree, with the claude CLI. */
function wireConflictResolver(d: {
  core: Core;
  gh: GhClient;
  github: GitHubPrMonitor;
  orchestrator: Orchestrator;
  notifier: NotificationCenter;
  jobs: Jobs;
  agentTools: AgentToolSession;
}): ConflictResolver {
  const { repos, registry, userDataDir, tracker, changed } = d.core;
  const { gh, github, orchestrator, notifier, jobs, agentTools } = d;

  const conflictResolver = new ConflictResolver({
    repos,
    gh,
    claude: registry.get('claude-cli') as ClaudeCliBackend,
    agentTools,
    userDataDir,
    shellPath: resolveShellPath,
    notifier,
    tracker,
    jobs,
    recordUsage: (account, modelId, servedModel, usage) => orchestrator.recordAgentUsage(account, modelId, servedModel, usage),
    onChanged: () => changed('prs'),
    afterPush: () => github.poll({ manual: true }),
  });
  void conflictResolver.recoverInterrupted();

  return conflictResolver;
}

/** The writes a user makes on a PR from the app (merge, close, …). */
function wirePrActions(d: { core: Core; gh: GhClient; github: GitHubPrMonitor; pipelineRef: Ref<PipelineEngine> }): PrActions {
  const { repos, tracker, changed } = d.core;
  const { gh, github, pipelineRef } = d;

  const prActions = new PrActions({
    repos,
    gh,
    tracker,
    afterWrite: () => github.poll({ manual: true }),
    onChanged: () => {
      changed('prs');
      void pipelineRef.current?.sweepClosed();
    },
  });

  return prActions;
}

/** GitHub: the PR monitor and repo discovery, reviews, conflict resolution and PR actions, in that order. */
export function wireGitHub(d: {
  core: Core;
  gh: GhClient;
  bus: EventBus;
  notifier: NotificationCenter;
  exemplars: Exemplars;
  orchestrator: Orchestrator;
  jobs: Jobs;
  pipelineRef: Ref<PipelineEngine>;
  threadsRef: Ref<ReviewThreads>;
  /** Brian's repository tools for Claude Code agent runs (see wireAgentTools). */
  agentTools: AgentToolSession;
}) {
  const { repoDiscovery, github } = wirePrMonitor(d);
  const { reviewer, commentReviewer } = wireReviews({ ...d, github });
  const conflictResolver = wireConflictResolver({ ...d, github });
  const prActions = wirePrActions({ ...d, github });

  return { repoDiscovery, github, reviewer, commentReviewer, conflictResolver, prActions };
}

export type GitHubWiring = ReturnType<typeof wireGitHub>;

/** The proposal executors for GitHub writes, and the writes service that goes through them. */
export function wireGitHubWrites(d: {
  core: Core;
  prs: GitHubWiring;
  proposals: Proposals;
  reviewThreads: ReviewThreads;
  pipelineRef: Ref<PipelineEngine>;
}): GitHubWrites {
  const { repos } = d.core;
  const { reviewer, commentReviewer, conflictResolver, prActions } = d.prs;
  const { proposals, reviewThreads, pipelineRef } = d;

  const githubDeps = {
    repos,
    reviewer,
    threads: reviewThreads,
    commentReviewer,
    conflictResolver,
    prActions,
    pipeline: {
      push: (id: string, sha: string, ctx: Parameters<PipelineEngine['push']>[2]) => pipelineRef.current!.push(id, sha, ctx),
      prIdOfStageRun: (id: string) => pipelineRef.current?.prIdOfStageRun(id) ?? null,
    },
  };
  registerGitHubExecutors(proposals, githubDeps);
  const githubWrites = new GitHubWrites(proposals, githubDeps);

  return githubWrites;
}

/** (Re)schedules the PR poll and, on the same interval, the review follow-up poll. */
export function wireGitHubPolling(d: { core: Core; monitors: MonitorScheduler; github: GitHubPrMonitor; reviewThreads: ReviewThreads }) {
  const { repos } = d.core;
  const { monitors, github, reviewThreads } = d;

  // Review follow-up polls its PRs on the GitHub poll's interval.
  let threadsTimer: ReturnType<typeof setInterval> | null = null;
  const rescheduleGitHub = () => {
    monitors.schedule(github, readGitHubSettings(repos).pollMinutes);
    if (threadsTimer) clearInterval(threadsTimer);
    const minutes = readGitHubSettings(repos).pollMinutes;
    threadsTimer = minutes > 0 ? setInterval(() => void reviewThreads.poll(), minutes * 60_000) : null;
  };

  return {
    rescheduleGitHub,
    /** Shutdown: stops the follow-up poll. */
    clearThreadsTimer: () => {
      if (threadsTimer) clearInterval(threadsTimer);
    },
  };
}
