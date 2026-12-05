import type { Account, GitHubSettings, PrRow, PrReviewInfo, ReviewCoverage, ReviewDraft } from '@shared/types';
import type { Orchestrator, Notifier } from '../chat/orchestrator';
import { messageBodyText } from '../db/repos';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import type { JobHandle, Jobs } from '../jobs/jobs';
import { checkoutPrHead, removeWorktree } from './workspace';
import { effortArg, logTurnResult, logTurnStart } from './jobLog';
import type { Exemplars } from '../brain/exemplars';
import type { GhClient, GhPrDetails, GhReviewPayload } from './client';
import { readGitHubSettings } from './monitor';
import type { ExecCtx } from '../autonomy/proposals';
import type { ReviewThreads } from './reviewThreads';
import { coverageOf, followUpPrompt, readSet } from './coverage';
import { relatedSection } from './related';
import { diffLineMap, fileTier, splitDiff, type DiffLineMap } from './diff';
import { startPrJob } from './prJob';
import { byTeam, relatedCheckouts, reviewAgentTurn, type RelatedCheckout, type ReviewAgentDeps } from './reviewAgent';
import { buildReviewPayload, postedComments, type ReviewPostSelection } from './reviewPayload';
import { agentKind } from '../code/worktreeAgent';
import { buildReviewPrompt, diffHow, parseReviewDraft } from './reviewPrompt';

// The pieces live next to this file (diff utilities, the prompt and draft parsing, the GitHub payload, the agent run); importers use this file.
export { DEFAULT_INLINE_DIFF_CHARS, diffIndex, diffLineMap, fileTier, numberDiff, numberedFileDiffs, type DiffLineMap } from './diff';
export { REVIEW_AGENT_TOOLS, REVIEW_GIT_TOOLS, type ReviewAgentDeps } from './reviewAgent';
export { buildReviewPayload, postedComments, type ReviewPostSelection } from './reviewPayload';
export { buildReviewPrompt, openThreadsSection, parseReviewDraft } from './reviewPrompt';

export const REVIEW_PERSONA_KEY = 'code-review-engineer';

export interface ReviewChoice {
  accountId: string | null;
  providerId: string | null;
  modelId: string | null;
}

/**
 * Drafts a local review of a teammate's PR, stored as a brain note with a postable draft.
 * Agent mode (default, Claude subscription accounts): Claude Code reviews in a read-only
 * checkout of the PR head, so it can confirm issues outside the diff. Otherwise one
 * orchestrated turn over the diff (same account policy as chat). Nothing is posted.
 */
export class PrReviewer {
  constructor(
    private readonly deps: {
      repos: Repos;
      gh: GhClient;
      orchestrator: Orchestrator;
      notifier: Notifier;
      tracker: Pick<Tracker, 'track'>;
      jobs: Jobs;
      onChanged(): void;
      /** Enables agent mode; without it every review is diff-only. */
      agent?: ReviewAgentDeps;
      /** Review follow-up: posted comments become tracked threads; repeats are posted as replies. */
      threads?: Pick<ReviewThreads, 'track' | 'performReplies'>;
      /** Voice exemplars: edits I made to drafts are kept, and new drafts see them. */
      exemplars?: Pick<Exemplars, 'capture' | 'forPrompt'>;
    },
  ) {}

  /** Up to three voice exemplars for this PR's draft, logged and tracked as a retrieval. */
  private async voice(pr: PrRow, review: PrReviewInfo, job: JobHandle, conversationId: string | null) {
    const v = await this.deps.exemplars?.forPrompt(pr.repo, pr.title).catch(() => null);
    if (!v) return null;
    job.log(`Voice exemplars: ${v.sources.map((x) => x.title).join('; ')}`);
    this.deps.tracker.track('brain_retrieval', {
      refKind: 'pr_review',
      refId: review.id,
      meta: {
        origin: 'pr_review',
        conversationId,
        k: v.sources.length,
        tokens: v.sources.reduce((n, x) => n + x.tokens, 0),
        sources: v.sources.map((x) => x.id),
      },
    });
    return v;
  }

  /** Starts a review and returns its row immediately; the result arrives via onChanged. */
  start(prId: string, choice: ReviewChoice): { review: PrReviewInfo; done: Promise<PrReviewInfo> } {
    const { repos } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    if (pr.isMine) throw new Error('Reviews are for PRs by other people');
    if (repos.prReviews.forPr(prId).some((r) => r.status === 'running')) throw new Error('A review of this PR is already running');
    const persona = repos.personas.byBuiltinKey(REVIEW_PERSONA_KEY);
    const review = repos.prReviews.create({ prId, headSha: pr.headSha, personaId: persona?.id ?? null, truncated: false });
    repos.settings.set('pr_review_account_id', choice.accountId ?? '');
    repos.settings.set('pr_review_provider_id', choice.providerId ?? '');
    repos.settings.set('pr_review_model_id', choice.modelId ?? '');
    const done = startPrJob(this.deps, pr, {
      id: review.id,
      kind: 'pr_review',
      title: 'Review',
      target: { view: 'prReview', reviewId: review.id },
      args: { prId, ...choice },
      accountId: choice.accountId,
      modelId: choice.modelId,
      run: (job) => this.run(pr, review, persona?.id ?? null, choice, job),
      failed: (e) => repos.prReviews.update(review.id, { status: 'error', errorText: e instanceof Error ? e.message : String(e) }),
    });
    return { review, done };
  }

  /**
   * Claude subscription accounts an agent review would use, in policy order, or a reason it
   * runs diff-only (setting, non-Claude choice, no usable Claude account).
   */
  private agentPlan(choice: ReviewChoice): { accounts: Account[]; skipped: { accountId: string; reason: string }[] } | { diffOnly: string } {
    const { repos, orchestrator } = this.deps;
    if (!this.deps.agent) return { diffOnly: 'agent reviews are not available here' };
    if (readGitHubSettings(repos).reviewMode !== 'agent') return { diffOnly: 'Settings › GitHub › Review mode is "Diff only"' };
    if (choice.providerId && choice.providerId !== 'anthropic') return { diffOnly: `the chosen model's provider (${choice.providerId}) can't run Claude Code` };
    const chosen = choice.accountId ? repos.accounts.get(choice.accountId) : null;
    if (chosen && !(chosen.kind === 'cli' && chosen.family === 'anthropic')) return { diffOnly: `${chosen.label} is not a Claude subscription account` };
    const { candidates, skipped } = orchestrator.rankAccounts({ providerId: 'anthropic', modelId: choice.modelId, accountId: choice.accountId });
    const accounts = candidates.filter((a) => a.kind === 'cli' && a.family === 'anthropic' && (!choice.accountId || a.id === choice.accountId));
    if (!accounts.length) {
      const why = skipped.map((s) => `${repos.accounts.get(s.accountId)?.label ?? s.accountId}: ${s.reason}`).join('; ');
      return { diffOnly: `no Claude subscription account is available${why ? ` (${why})` : ''}` };
    }
    return { accounts, skipped };
  }

  private async run(pr: PrRow, review: PrReviewInfo, personaId: string | null, choice: ReviewChoice, job: JobHandle): Promise<PrReviewInfo> {
    const { repos, gh } = this.deps;
    await job.ready;
    job.progress('Fetching the diff');
    const [details, diff] = await Promise.all([gh.prDetails(pr.url), gh.prDiff(pr.url)]);
    job.check();
    const settings = readGitHubSettings(repos);
    const lineMap = diffLineMap(diff);
    job.log(`Diff: ${diff.length.toLocaleString('en-US')} characters across ${details.files.length} files, head ${(details.headRefOid ?? '').slice(0, 7)}`);
    const plan = this.agentPlan(choice);
    if ('diffOnly' in plan) {
      job.log(`Diff-only review: ${plan.diffOnly}`, 'warn');
      return this.runDiff(pr, review, personaId, choice, job, details, diff, lineMap, settings);
    }
    return this.runAgent(pr, review, personaId, choice, job, details, diff, lineMap, settings, plan.accounts, plan.skipped);
  }

  private async runDiff(
    pr: PrRow,
    review: PrReviewInfo,
    personaId: string | null,
    choice: ReviewChoice,
    job: JobHandle,
    details: GhPrDetails,
    diff: string,
    lineMap: DiffLineMap,
    settings: GitHubSettings,
  ): Promise<PrReviewInfo> {
    const { repos, orchestrator } = this.deps;
    // A large diff isn't sent: the model reads each file's diff with pr_diff.
    const fetch = diff.length > settings.inlineDiffChars;
    const { prompt, truncated, notReviewed } = buildReviewPrompt(pr, details, diff, settings.maxDiffChars, {
      fetch: {
        how: `the \`pr_diff\` tool with {"id": "${pr.id}", "path": "<path>"} (a list of paths reads several at once)`,
        inlineMax: settings.inlineDiffChars,
      },
      openThreads: repos.reviewThreads.open(pr.id),
    });
    if (fetch) job.log(`Diff is ${diff.length.toLocaleString('en-US')} characters: not inlined; the model reads each file's diff with pr_diff`);
    if (truncated) job.log(`Over the ${settings.maxDiffChars.toLocaleString('en-US')}-character cap; not sent: ${notReviewed.join(', ')}`, 'warn');

    const conv = repos.conversations.create({ title: `Review: ${pr.repo}#${pr.number}`, personaId });
    repos.conversations.update(conv.id, { archived: true }); // hidden from Chat; reachable from the review
    repos.prReviews.update(review.id, { conversationId: conv.id, truncated, mode: 'diff' });

    const voice = await this.voice(pr, review, job, conv.id);
    const turn = orchestrator.send({
      conversationId: conv.id,
      text: prompt,
      accountId: choice.accountId,
      providerId: choice.providerId,
      modelId: choice.modelId,
      origin: { kind: 'pr_review', prId: pr.id, reviewId: review.id },
      ...(voice ? { extraContext: voice } : {}),
      effort: effortArg(settings.reviewEffort),
      ...(fetch ? { tools: ['pr_diff'], toolCtx: { source: 'agent' as const, trusted: false } } : {}),
    });
    job.onCancel(() => orchestrator.abort(turn.turnId));
    logTurnStart(job, repos, choice.accountId, choice.modelId, prompt.length);
    job.progress('Model reviewing the diff');
    const message = await turn.done;
    job.check();
    const text = messageBodyText(message.content).trim();
    logTurnResult(job, repos, message, text.length);
    if (message.status !== 'complete' || !text) {
      return repos.prReviews.update(review.id, {
        status: 'error',
        accountId: message.accountId,
        modelId: message.meta.servedModel ?? message.modelId,
        errorText: message.errorText ?? `Review turn ended: ${message.status}`,
      });
    }
    return this.finish(pr, review, job, text, details, lineMap, truncated, message.accountId, message.meta.servedModel ?? message.modelId);
  }

  private async runAgent(
    pr: PrRow,
    review: PrReviewInfo,
    personaId: string | null,
    choice: ReviewChoice,
    job: JobHandle,
    details: GhPrDetails,
    diff: string,
    lineMap: DiffLineMap,
    settings: GitHubSettings,
    accounts: Account[],
    skipped: { accountId: string; reason: string }[],
  ): Promise<PrReviewInfo> {
    const { repos } = this.deps;
    const agent = this.deps.agent!;
    const tag = review.id.slice(-6).toLowerCase();
    const checkout = await checkoutPrHead({ ...agent, repos, gh: this.deps.gh }, pr, `review-${tag}`, (t) => job.progress(t));
    const related: RelatedCheckout[] = [];
    try {
      job.check();
      job.log(`Checkout: ${checkout.worktree} at ${checkout.head.slice(0, 12)}${checkout.mergeBase ? `, merge base ${checkout.mergeBase.slice(0, 12)}` : ''}`);
      if (details.headRefOid && details.headRefOid !== checkout.head)
        job.log(`GitHub reports head ${details.headRefOid.slice(0, 12)}; reviewing the fetched ${checkout.head.slice(0, 12)}`, 'warn');
      const from = checkout.mergeBase ?? `origin/${pr.baseRef ?? 'main'}`;
      // The prompt names the way to read a diff, and that differs by CLI: Claude Code gets Brian's
      // git tools and no shell, Codex runs git itself.
      const access = (account: Account | null) => ({
        baseRef: pr.baseRef ?? 'main',
        mergeBase: checkout.mergeBase,
        git: account && agentKind(account) === 'codex' ? ('shell' as const) : ('tools' as const),
      });
      const basePrompt = (account: Account | null) =>
        buildReviewPrompt(pr, details, diff, settings.maxDiffChars, {
          agent: access(account),
          fetch: { how: diffHow(access(account)), inlineMax: settings.inlineDiffChars },
          openThreads: repos.reviewThreads.open(pr.id),
        });
      // Which files are inlined does not depend on the CLI.
      const { truncated, notReviewed } = basePrompt(null);
      if (diff.length > settings.inlineDiffChars)
        job.log(`Diff is ${diff.length.toLocaleString('en-US')} characters: not inlined; the agent reads each file's diff from the checkout`);
      if (truncated)
        job.log(
          `Diff over the ${settings.maxDiffChars.toLocaleString('en-US')}-character cap; the agent reads these from the checkout: ${notReviewed.join(', ')}`,
        );
      repos.prReviews.update(review.id, { truncated: false, mode: 'agent' });
      const voice = await this.voice(pr, review, job, null);
      // Related repos (Settings › Repos list, then repos the PR names): read-only checkouts of their default branch.
      if (settings.reviewRelated) related.push(...(await relatedCheckouts(this.deps, pr, details, diff, tag, job, agent)));
      const relatedBlock = relatedSection(related, byTeam(repos, pr, details));
      const promptFor = (account: Account) => [basePrompt(account).prompt, relatedBlock, voice?.block].filter(Boolean).join('\n\n');
      const addDirs = related.map((c) => c.dir);
      const persona = personaId ? repos.personas.get(personaId) : null;
      for (const s of skipped) job.log(`Skipped ${repos.accounts.get(s.accountId)?.label ?? s.accountId}: ${s.reason}`, 'warn');

      let lastError = 'no account tried';
      for (const account of accounts) {
        job.check();
        const modelId = choice.modelId;
        const prompt = promptFor(account);
        job.setModel(account.id, modelId);
        job.log(
          `Agent on ${account.label} · ${modelId ?? 'default model'} · effort ${settings.reviewEffort}; ${prompt.length.toLocaleString('en-US')}-character prompt`,
        );
        job.progress('Agent reviewing (reading the code)');
        const r = await reviewAgentTurn(
          this.deps,
          account,
          modelId,
          checkout.worktree,
          prompt,
          persona?.systemPrompt ?? '',
          settings,
          job,
          agent,
          from,
          addDirs,
        );
        if (r.ok) {
          // Full coverage: every changed source and test file's diff read, or the agent goes back once for the rest.
          const inline = diff.length <= settings.inlineDiffChars;
          const sourceFiles = splitDiff(diff)
            .map((c) => c.path)
            .filter((f) => fileTier(f) < 2);
          const required = inline ? [] : sourceFiles;
          let text = r.text;
          let served = r.servedModel;
          const uses = [...r.toolUses];
          let cov = coverageOf(required, readSet(uses, checkout.worktree));
          let followUp = false;
          if (cov.unread.length) {
            job.log(
              `Coverage: read ${cov.read.length} of ${required.length} source and test files; sending the agent back for ${cov.unread.join(', ')}`,
              'warn',
            );
            job.progress('Agent reading the files it skipped');
            followUp = true;
            const again = await reviewAgentTurn(
              this.deps,
              account,
              modelId,
              checkout.worktree,
              followUpPrompt(prompt, r.text, cov.unread, diffHow(access(account))),
              persona?.systemPrompt ?? '',
              settings,
              job,
              agent,
              from,
              addDirs,
            );
            if (again.ok) {
              text = again.text;
              served = again.servedModel ?? served;
              uses.push(...again.toolUses);
              cov = coverageOf(required, readSet(uses, checkout.worktree));
            } else job.log(`The follow-up run failed (${again.error}); keeping the first review`, 'warn');
          }
          const coverage: ReviewCoverage = inline
            ? { required: sourceFiles.length, read: sourceFiles.length, unread: [], inline, followUp }
            : { required: required.length, read: cov.read.length, unread: cov.unread, inline, followUp };
          job.log(
            inline
              ? 'Coverage: the whole diff was in the prompt'
              : `Coverage: read ${cov.read.length} of ${required.length} source and test files${cov.unread.length ? `; not read: ${cov.unread.join(', ')}` : ''}`,
            cov.unread.length ? 'warn' : 'info',
          );
          repos.prReviews.update(review.id, { coverage });
          return this.finish(pr, review, job, text, details, lineMap, false, account.id, served ?? modelId);
        }
        lastError = r.error;
        if (!r.retryable) break;
        job.log(`Trying the next Claude account: ${r.error}`, 'warn');
      }
      return repos.prReviews.update(review.id, { status: 'error', errorText: lastError });
    } finally {
      await removeWorktree(agent, checkout.repoPath, checkout.worktree).catch(() => {});
      for (const c of related) await removeWorktree(agent, c.repoPath, c.dir).catch(() => {});
    }
  }

  /** Common tail: parse the draft, store the note, notify and track. */
  private finish(
    pr: PrRow,
    review: PrReviewInfo,
    job: Pick<JobHandle, 'log'>,
    text: string,
    details: GhPrDetails,
    lineMap: DiffLineMap,
    truncated: boolean,
    accountId: string | null,
    modelId: string | null,
  ): PrReviewInfo {
    const { repos } = this.deps;
    const { doc, draft } = parseReviewDraft(
      text,
      lineMap,
      details.files.map((f) => f.path),
    );
    const count = (pred: (c: ReviewDraft['comments'][number]) => boolean) => draft.comments.filter(pred).length;
    job.log(
      draft.parseError
        ? `No postable draft: ${draft.parseError}`
        : `Draft review: ${draft.event.toLowerCase().replace('_', ' ')}, ${count((c) => c.kind !== 'question')} finding(s) and ${count((c) => c.kind === 'question')} question(s) as comments (${count((c) => c.anchor === 'line')} inline, ${count((c) => c.anchor === 'file')} file-level, ${count((c) => c.anchor === 'body')} in the overall comment)`,
      draft.parseError ? 'warn' : 'info',
    );
    const note = repos.brainNotes.create({ kind: 'review', title: `${pr.repo}#${pr.number}: ${pr.title}`, body: doc, sourceRef: pr.url });
    const done = repos.prReviews.update(review.id, { status: 'done', noteId: note.id, accountId, modelId, draft, truncated });
    this.deps.notifier.notify({
      sourceKind: 'pr_review_ready',
      sourceId: review.id,
      dedupeKey: `pr_review_ready:${review.id}`,
      title: `Review ready: ${pr.repo}#${pr.number}`,
      body: pr.title,
      target: { view: 'prReview', reviewId: review.id },
    });
    this.deps.tracker.track('pr_review_drafted', {
      refKind: 'pr',
      refId: pr.id,
      accountId,
      modelId,
      meta: { reviewId: review.id, truncated, mode: done.mode },
    });
    return done;
  }

  /**
   * A new review from a discussion's Update Findings (the reviewer's rewritten output): parsed
   * against the PR's current diff into a fresh local review; the original stays as it was.
   */
  async createFromDiscussion(baseId: string, text: string, by: { accountId: string | null; modelId: string | null }): Promise<PrReviewInfo> {
    const { repos, gh } = this.deps;
    const base = repos.prReviews.get(baseId);
    if (!base) throw new Error('Unknown review');
    const pr = repos.prs.get(base.prId);
    if (!pr) throw new Error('The PR is no longer tracked');
    const [details, diff] = await Promise.all([gh.prDetails(pr.url), gh.prDiff(pr.url)]);
    const review = repos.prReviews.create({
      prId: pr.id,
      headSha: details.headRefOid ?? pr.headSha,
      personaId: repos.personas.byBuiltinKey(REVIEW_PERSONA_KEY)?.id ?? null,
      truncated: false,
    });
    repos.prReviews.update(review.id, { mode: base.mode ?? 'diff' });
    const logged: string[] = [];
    const done = this.finish(
      pr,
      review,
      { log: (t: string) => void logged.push(t) },
      text,
      details,
      diffLineMap(diff),
      false,
      by.accountId ?? base.accountId,
      by.modelId ?? base.modelId,
    );
    this.deps.onChanged();
    return done;
  }

  private readonly posting = new Set<string>();

  /** Checks a post request (throws a clear error) and builds the GitHub payload. */
  validatePost(reviewId: string, sel: ReviewPostSelection): { review: PrReviewInfo; pr: PrRow; payload: GhReviewPayload } {
    const { repos } = this.deps;
    const review = repos.prReviews.get(reviewId);
    if (!review || review.status !== 'done' || !review.draft) throw new Error('This review has no draft to post');
    if (review.postedAt) throw new Error('This review was already posted to GitHub');
    const pr = repos.prs.get(review.prId);
    if (!pr || pr.closedAt) throw new Error('The PR is no longer open');
    if (pr.isMine) throw new Error('GitHub does not allow reviewing your own PR');
    const payload = buildReviewPayload(review.draft, sel, review.headSha);
    // An approval may be bare (GitHub allows it); anything else needs something to say.
    const replies = sel.comments.filter((c) => c.replyTo && c.body.trim());
    if (!payload.body && !payload.comments.length && !replies.length && sel.event !== 'APPROVE')
      throw new Error('Nothing to post: add an overall comment or keep at least one comment');
    if (sel.event === 'REQUEST_CHANGES' && !payload.body) throw new Error('Requesting changes needs an overall comment');
    return { review, pr, payload };
  }

  /**
   * Posts the (edited) draft as one GitHub review from the user's gh login. Only the
   * github.pr_review_post executor calls this (autonomy and approval are decided there);
   * audit-logged with the proposal id; never repeated.
   */
  async post(reviewId: string, sel: ReviewPostSelection, ctx: ExecCtx): Promise<{ url: string | null }> {
    const { repos, gh } = this.deps;
    const { pr, payload } = this.validatePost(reviewId, sel);
    if (this.posting.has(reviewId)) throw new Error('Already posting this review');
    this.posting.add(reviewId);
    const action = { prId: pr.id, reviewId, event: sel.event, comments: payload.comments.length, commitId: payload.commit_id ?? null };
    const audit = { actor: ctx.actor, taskKind: 'github.pr_review_post', integration: 'github', action, proposalId: ctx.proposalId };
    try {
      ctx.job.log(`Posting a ${sel.event.toLowerCase()} review with ${payload.comments.length} comment(s) on ${pr.repo}#${pr.number}`);
      const { url } = await gh.createReview(pr.repo, pr.number, payload);
      repos.audit.record({ ...audit, result: 'ok', detail: url });
      repos.prReviews.update(reviewId, { postedAt: Date.now(), postedUrl: url ?? pr.url, postedEvent: sel.event });
      const drafted = repos.prReviews.get(reviewId)?.draft;
      if (drafted && this.deps.exemplars) {
        this.deps.exemplars.capture({
          repo: pr.repo,
          kind: 'review',
          title: `${pr.repo}#${pr.number}`,
          sourceRef: url ?? pr.url,
          edits: [
            { where: 'overall comment', draft: drafted.body, posted: sel.body },
            ...sel.comments.flatMap((c) => {
              const d = drafted.comments.find((x) => x.id === c.id);
              return d && !c.replyTo ? [{ where: `${d.path}${d.line ? `:${d.line}` : ''}`, draft: d.body, posted: c.body }] : [];
            }),
          ],
        });
      }
      // Follow-up: the new comments become tracked threads; repeats of open threads are replies there.
      const review = repos.prReviews.get(reviewId)!;
      if (this.deps.threads && review.draft) {
        this.deps.threads.track(reviewId, postedComments(review.draft, sel));
        const replies = sel.comments.filter((c) => c.replyTo && c.body.trim()).map((c) => ({ id: c.replyTo!, body: c.body }));
        if (replies.length)
          await this.deps.threads
            .performReplies(replies, ctx)
            .catch((e: unknown) => ctx.job.log(`Replies in open threads failed: ${e instanceof Error ? e.message : String(e)}`, 'warn'));
      }
      this.deps.tracker.track('pr_review_posted', {
        refKind: 'pr',
        refId: pr.id,
        meta: { reviewId, event: sel.event, comments: payload.comments.length, proposalId: ctx.proposalId },
      });
      this.deps.onChanged();
      return { url: url ?? null };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      repos.audit.record({ ...audit, result: 'error', detail: msg });
      throw new Error(`GitHub rejected the review: ${msg}`, { cause: e });
    } finally {
      this.posting.delete(reviewId);
    }
  }
}
