import type { Proposals } from '../autonomy/proposals';
import type { Episodes } from '../brain/episodes';
import { episodeOfThreadCheck } from '../brain/episodeSources';
import type { Exemplars } from '../brain/exemplars';
import type { Orchestrator } from '../chat/orchestrator';
import { messageBodyText } from '../db/repos/index';
import type { GhClient } from '../github/client';
import { readGitHubSettings } from '../github/monitor';
import { REVIEW_PERSONA_KEY } from '../github/reviews';
import { ReviewThreads } from '../github/reviewThreads';
import { checkoutPrHead, removeWorktree } from '../github/workspace';
import type { Inbox } from '../inbox/inbox';
import type { Jobs } from '../jobs/jobs';
import { PIPELINE_TOOLS, type StageCheckout } from '../pipeline/tools';
import { resolveShellPath } from '../platform/shellEnv';
import type { Core, Ref } from './context';

/** Review follow-up: checks the threads of Brian's reviews against the PR's current head. */
export function wireReviewThreads(d: {
  core: Core;
  gh: GhClient;
  proposals: Proposals;
  jobs: Jobs;
  orchestrator: Orchestrator;
  exemplars: Exemplars;
  episodes: Episodes;
  inbox: Inbox;
  /** The reviewer was made first and reaches the follow-up through this. */
  threadsRef: Ref<ReviewThreads>;
}) {
  const { repos, tracker, userDataDir, changed } = d.core;
  const { gh, proposals, jobs, orchestrator, exemplars, episodes, inbox, threadsRef } = d;

  /** Checkouts of follow-up checks, for the repo tools (runId threads:<job id>). */
  const threadCheckouts = new Map<string, StageCheckout>();
  const reviewThreads = (threadsRef.current = new ReviewThreads({
    exemplars,
    tracker,
    repos,
    gh,
    proposals,
    onChecked: (pr, results) => episodes.capture(episodeOfThreadCheck(pr, results)),
    jobs,
    settings: () => readGitHubSettings(repos).followUp,
    // The check: the review's account and model with the reviewer persona, reading a checkout of
    // the current head with Brian's read-only repo tools (repo_diff compares with the last check).
    check: async ({ pr, review, prompt, base, job }) => {
      // Without a checkout the check still runs on the replies, and says it couldn't read the code.
      const c = await checkoutPrHead({ repos, gh, userDataDir, shellPath: resolveShellPath }, pr, `followup-${Date.now().toString(36)}`, (t) =>
        job.progress(t),
      ).catch((e: unknown) => {
        job.log(`No checkout (${e instanceof Error ? e.message : String(e)}): checking from the replies only`, 'warn');
        return null;
      });
      if (c) threadCheckouts.set(job.id, { cwd: c.worktree, testCommand: null, base: base ?? c.mergeBase ?? `origin/${pr.baseRef ?? 'main'}` });
      try {
        const persona = repos.personas.byBuiltinKey(REVIEW_PERSONA_KEY);
        const conv = repos.conversations.create({ title: `Follow-up: ${pr.repo}#${pr.number}`, personaId: persona?.id ?? null });
        repos.conversations.update(conv.id, { archived: true });
        const accountId = review?.accountId ?? null;
        const turn = orchestrator.send({
          conversationId: conv.id,
          text: c
            ? prompt
            : `${prompt}\n\n(The code could not be checked out this time: judge from the replies alone, never verdict "fixed" without seeing the code, and say so in each note.)`,
          accountId,
          providerId: review?.modelId && accountId ? (repos.accounts.get(accountId)?.provider ?? null) : null,
          modelId: review?.modelId ?? null,
          tools: c ? [PIPELINE_TOOLS.read, PIPELINE_TOOLS.grep, PIPELINE_TOOLS.list, PIPELINE_TOOLS.diff] : [],
          toolCtx: { source: 'agent', runId: `threads:${job.id}`, trusted: false },
        });
        job.onCancel(() => orchestrator.abort(turn.turnId));
        job.progress('Checking the threads');
        const m = await turn.done;
        if (m.status !== 'complete') throw new Error(m.errorText ?? `The check ended: ${m.status}`);
        return messageBodyText(m.content);
      } finally {
        threadCheckouts.delete(job.id);
        if (c) await removeWorktree({ shellPath: resolveShellPath }, c.repoPath, c.worktree).catch(() => {});
      }
    },
    onChanged: () => changed('prs'),
    inboxChanged: () => inbox.changed(true),
  }));

  return { reviewThreads, threadCheckouts };
}
