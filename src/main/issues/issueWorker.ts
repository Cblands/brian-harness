import { join } from 'node:path';
import { rm, rmdir } from 'node:fs/promises';
import { z } from 'zod';
import { issueBranchName, issueRef, issueWorkRunning, type IssuePlan, type IssueStub, type IssueWork, type IssueWorkSettings } from '@shared/issues';
import type { Account, ActionProposal } from '@shared/types';
import { oneLine } from '@shared/untrusted';
import type { ExecCtx, Proposals } from '../autonomy/proposals';
import type { Notifier } from '../chat/orchestrator';
import { OPEN_PR_KIND, pullRequestFields, pushAndOpenDraftPr, registerOpenPrOrigin } from '../code/openPr';
import { prepareChange } from '../code/prepareChange';
import { agentKind, READ_TOOLS, type WorktreeAgent } from '../code/worktreeAgent';
import type { Repos } from '../db/repos/index';
import type { GhClient } from '../github/client';
import { JobCancelled, type Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import { testFilesAmong } from '../pipeline/testGate';
import { buildIssueApplyPrompt, buildIssuePlanPrompt, ISSUE_APPLY_SYSTEM, ISSUE_PLAN_SYSTEM, issuePrBody, parseIssuePlan } from './prompts';

/**
 * Everything the draft pull request for an issue is opened with. The proposal shows all of it and
 * the executor sends it as it is.
 */
const openPr = z.object({ workId: z.string().min(1), ...pullRequestFields });
type OpenPr = z.infer<typeof openPr>;

const PLAN_TIMEOUT_MS = 20 * 60_000;
const SETTING = { account: 'issue_work_account_id', model: 'issue_work_model_id', straight: 'issue_work_implement_after_plan' } as const;
/** The Inbox rows this feature raises; all of one piece of work's rows carry its id as their source. */
const ROW = { plan: 'issue_plan', ended: 'issue_work_ended' } as const;

export interface IssueWorkerDeps {
  repos: Repos;
  worktree: Pick<
    WorktreeAgent,
    'run' | 'detachedWorktree' | 'remove' | 'runCommand' | 'canRunCode' | 'showHead' | 'changedFiles' | 'commitAll' | 'pushNewBranch'
  >;
  gh: Pick<GhClient, 'issue' | 'assignedIssues' | 'createPr' | 'defaultBranch'>;
  jobs: Pick<Jobs, 'start' | 'cancel'>;
  proposals: Proposals;
  notifier: Notifier;
  userDataDir: string;
  tracker?: Pick<Tracker, 'track'>;
  onChanged(): void;
  /** A pull request was opened: GitHub is asked again so that it shows in the PRs tab without waiting for the next poll. */
  afterOpen?(): void;
}

type Running = { work: IssueWork; done: Promise<IssueWork> };

/**
 * Code work that starts from a GitHub issue. A read-only agent plans the change from the issue;
 * on the user's go a coding agent makes it in a worktree, the repository's tests run (a failing
 * test never becomes a commit), Brian commits, and a `github.open_pr` proposal offers to push the
 * branch and open a draft pull request. Nothing reaches GitHub before that proposal is approved.
 *
 * The issue is text from outside. The agents have no shell and cannot commit or push; the
 * repository's commands run in the sandbox; and what is pushed is the one commit the proposal named.
 */
export class IssueWorker {
  constructor(private readonly deps: IssueWorkerDeps) {
    registerOpenPrOrigin(deps.proposals, {
      key: 'workId',
      schema: openPr,
      target: (a) => ({ view: 'issues', workId: a.workId }),
      run: (a, ctx) => this.pushAndOpen(a, ctx),
      describe: (a, url) => `Opened ${url ?? `a draft PR in ${a.repo}`}`,
      report: (p, outcome) => this.reportOpen(p, outcome),
    });
  }

  // ------------------------------------------------------------------ settings

  settings(): IssueWorkSettings {
    const { settings } = this.deps.repos;
    return {
      accountId: settings.get(SETTING.account) || null,
      modelId: settings.get(SETTING.model) || null,
      implementAfterPlan: settings.get(SETTING.straight) === '1',
    };
  }

  setSettings(patch: Partial<IssueWorkSettings>): IssueWorkSettings {
    const { settings } = this.deps.repos;
    if (patch.accountId !== undefined) settings.set(SETTING.account, patch.accountId ?? '');
    if (patch.modelId !== undefined) settings.set(SETTING.model, patch.modelId?.trim() ?? '');
    if (patch.implementAfterPlan !== undefined) settings.set(SETTING.straight, patch.implementAfterPlan ? '1' : '0');
    this.deps.onChanged();
    return this.settings();
  }

  /** The account and model issue work runs on (a Claude Code or Codex subscription). */
  private choice(): { account: Account; modelId: string | null } {
    const s = this.settings();
    const all = this.deps.repos.accounts.list().filter((a) => a.enabled && agentKind(a));
    const account = (s.accountId ? all.find((a) => a.id === s.accountId) : null) ?? all.find((a) => agentKind(a) === 'claude') ?? all[0];
    if (!account) throw new Error('Issue work needs a Claude Code or Codex subscription account (Settings › Accounts)');
    // A model named for one tool is not passed to the other.
    const modelId = s.modelId && agentKind(account) === 'codex' && s.modelId.startsWith('claude') ? null : s.modelId;
    return { account, modelId };
  }

  // ------------------------------------------------------------------ reading

  /** The open issues assigned to me in the repositories of Settings › Repos. */
  assigned(): Promise<IssueStub[]> {
    return this.deps.gh.assignedIssues(this.deps.repos.codeRepos.list().map((r) => r.slug));
  }

  list(): IssueWork[] {
    return this.deps.repos.issueWork.list();
  }

  get(id: string): IssueWork | null {
    return this.deps.repos.issueWork.get(id);
  }

  /** The proposal to open this work's pull request, while it waits for a decision. */
  proposalFor(workId: string): ActionProposal | null {
    return this.deps.repos.proposals.list({ status: 'proposed', sourceKind: 'issue', sourceId: workId }).find((p) => p.taskKind === OPEN_PR_KIND) ?? null;
  }

  // ------------------------------------------------------------------ plan

  /**
   * Reads the issue and starts planning (read-only). An issue has one piece of work under way at a
   * time: while an agent runs on it, that work is returned. Earlier work that got as far as a commit
   * is discarded, since the new attempt replaces it.
   */
  async start(ref: { repo: string; number: number }, trigger: 'manual' | 'auto'): Promise<Running> {
    const { repos } = this.deps;
    const active = repos.issueWork.forIssue(ref.repo, ref.number).find(issueWorkRunning);
    if (active) return { work: active, done: Promise.resolve(active) };
    const { account, modelId } = this.choice();
    const issue = await this.deps.gh.issue(ref.repo, ref.number);
    if (issue.state !== 'open') throw new Error(`${issueRef(issue)} is closed`);
    for (const old of repos.issueWork.forIssue(issue.repo, issue.number).filter((w) => w.status === 'committed'))
      await this.discard(old, 'Replaced by a newer attempt');
    const work = repos.issueWork.create({ issue, trigger, accountId: account.id, modelId });
    this.deps.tracker?.track('ticket_picked_up', {
      refKind: 'issue',
      refId: issueRef(issue),
      accountId: account.id,
      modelId,
      meta: { workId: work.id, trigger },
    });
    this.deps.onChanged();
    return { work, done: this.runPlan(work, account, modelId) };
  }

  private async runPlan(work: IssueWork, account: Account, modelId: string | null): Promise<IssueWork> {
    const { repos, worktree } = this.deps;
    const { issue } = work;
    const job = this.deps.jobs.start({
      id: `issue-plan:${work.id}`,
      kind: 'issue_work',
      prId: null,
      title: `Plan: ${issueRef(issue)} ${oneLine(issue.title)}`.slice(0, 200),
      detail: issue.repo,
      target: { view: 'issues', workId: work.id },
      accountId: account.id,
      modelId,
      queued: true,
    });
    repos.issueWork.update(work.id, { processId: job.id });
    const dest = join(this.folder(work.id), 'plan');
    let made: { repoPath: string; worktree: string } | null = null;
    const end = (patch: Parameters<Repos['issueWork']['update']>[1], error: string | null = null) => {
      const out = repos.issueWork.update(work.id, patch);
      job.end({ error });
      this.deps.onChanged();
      return out;
    };
    let planned: IssueWork;
    try {
      await job.ready;
      const code = repos.codeRepos.bySlug(issue.repo);
      const branch = code?.defaultBranch ?? (await this.deps.gh.defaultBranch(issue.repo).catch(() => null)) ?? 'main';
      const wt = (made = await worktree.detachedWorktree(issue.repo, branch, dest, (t) => job.progress(t)));
      job.log(`${issue.repo}: ${branch} at ${wt.head.slice(0, 12)}`);
      job.progress(`Planning with ${modelId ?? account.label}`);
      const r = await worktree.run(
        account,
        {
          cwd: wt.worktree,
          prompt: buildIssuePlanPrompt({ issue, branch, testCommand: code?.testCommand ?? null }),
          model: modelId,
          system: ISSUE_PLAN_SYSTEM,
          tools: READ_TOOLS,
          effort: 'high',
          writable: false,
          timeoutMs: PLAN_TIMEOUT_MS,
          label: 'issue planner',
          progress: 'Planning the change',
        },
        job,
      );
      repos.issueWork.addCost(work.id, r.costUsd);
      if (!r.ok) {
        this.ended(work, `Planning failed: ${issueRef(issue)}`, r.error);
        return end({ status: 'failed', errorText: r.error }, r.error);
      }
      const parsed = parseIssuePlan(r.text);
      if (parsed.error) job.log(parsed.error, 'warn');
      const note = repos.brainNotes.create({
        kind: 'issue_plan',
        title: `Plan: ${issueRef(issue)} ${oneLine(issue.title)}`.slice(0, 200),
        body: `${parsed.doc}\n\n---\nPlanned by ${r.servedModel ?? modelId ?? account.label} from [${issueRef(issue)}](${issue.url})${parsed.error ? ` · ${parsed.error}` : ''}`,
        sourceRef: issue.url,
      });
      const plan: IssuePlan = parsed.plan ?? {
        doable: false,
        summary: parsed.error ?? 'No plan',
        title: '',
        description: '',
        files: [],
        tests: '',
        question: null,
      };
      planned = end({
        status: plan.doable ? 'planned' : 'no_plan',
        plan,
        planNoteId: note.id,
        modelId: r.servedModel ?? modelId,
        errorText: plan.doable ? null : plan.summary || 'The planner found nothing it could do',
      });
    } catch (e) {
      if (e instanceof JobCancelled || job.signal.aborted) return end({ status: 'stopped', errorText: 'Stopped by you' });
      const msg = e instanceof Error ? e.message : String(e);
      this.ended(work, `Planning failed: ${issueRef(issue)}`, msg);
      return end({ status: 'failed', errorText: msg }, msg);
    } finally {
      if (made) await worktree.remove(made.repoPath, made.worktree).catch(() => {});
      await rm(dest, { recursive: true, force: true }).catch(() => {});
      await this.tidy(work.id);
    }
    const plan = planned.plan!;
    if (plan.doable && this.settings().implementAfterPlan && this.canOpen()) {
      try {
        return await this.implement(work.id).done;
      } catch (e) {
        // It could not start (no account any more, say): the plan waits for a click like any other.
        console.error('issue work: could not go on to implement', e);
      }
    }
    this.deps.notifier.notify({
      sourceKind: ROW.plan,
      sourceId: work.id,
      dedupeKey: `${ROW.plan}:${work.id}`,
      title: `${plan.doable ? 'Plan ready' : 'No plan'}: ${issueRef(issue)} ${oneLine(issue.title, 120)}`,
      body: oneLine(plan.doable ? plan.summary : (plan.question ?? plan.summary), 300),
      target: { view: 'issues', workId: work.id },
      tier: 'attention',
    });
    return planned;
  }

  // ------------------------------------------------------------------ implement

  private canOpen(): boolean {
    return this.deps.repos.autonomy.level(OPEN_PR_KIND) !== 'observe';
  }

  /**
   * The user's go: make the planned change, test it, commit it, and propose the pull request. Also
   * the way to try again after a failure, with the same plan.
   */
  implement(workId: string): Running {
    const { repos } = this.deps;
    // Checked before half an hour of agent time is spent on a commit that could not be proposed.
    if (!this.canOpen()) throw new Error(`${OPEN_PR_KIND} is set to Observe: raise it in Settings › Autonomy so the pull request can be proposed`);
    const work = repos.issueWork.get(workId);
    if (!work) throw new Error('Unknown issue work');
    if (issueWorkRunning(work)) throw new Error('This work is already running');
    if (work.status === 'committed' || work.status === 'opened') throw new Error('This work already has its commit');
    if (!work.plan?.doable) throw new Error('This work has no plan to implement');
    const { account, modelId } = this.choice();
    const running = repos.issueWork.update(work.id, { status: 'implementing', errorText: null, accountId: account.id });
    repos.notifications.resolveBySource(work.id, 'issue_');
    this.deps.notifier.changed?.();
    this.deps.onChanged();
    return { work: running, done: this.runApply(running, work.plan, account, modelId) };
  }

  private async runApply(work: IssueWork, plan: IssuePlan, account: Account, modelId: string | null): Promise<IssueWork> {
    const { repos, worktree } = this.deps;
    const { issue } = work;
    const job = this.deps.jobs.start({
      id: `issue-apply:${work.id}:${Date.now().toString(36)}`,
      kind: 'issue_work',
      prId: null,
      title: `Implement: ${issueRef(issue)} ${oneLine(issue.title)}`.slice(0, 200),
      detail: issue.repo,
      target: { view: 'issues', workId: work.id },
      accountId: account.id,
      modelId,
      queued: true,
    });
    repos.issueWork.update(work.id, { processId: job.id });
    const report = (title: string, extra: string) =>
      repos.brainNotes.create({
        kind: 'issue_report',
        title: `${title}: ${issueRef(issue)} ${oneLine(issue.title)}`.slice(0, 200),
        body: `## ${plan.title}\n\n${plan.description}${extra}`,
        sourceRef: issue.url,
      });
    const end = (patch: Parameters<Repos['issueWork']['update']>[1], error: string | null = null) => {
      const out = repos.issueWork.update(work.id, patch);
      job.end({ error });
      if (error) this.ended(work, `Issue work failed: ${issueRef(issue)}`, error);
      this.deps.onChanged();
      return out;
    };
    // The worktree of a commit that was made is kept for the push; it is removed here only if recording the commit failed.
    let made: { repoPath: string; worktree: string } | null = null;
    let kept = false;
    try {
      await job.ready;
      const r = await prepareChange(
        this.deps,
        {
          repo: issue.repo,
          dest: join(this.folder(work.id), `change-${Date.now().toString(36)}`),
          account,
          modelId,
          system: ISSUE_APPLY_SYSTEM,
          prompt: (commands) => buildIssueApplyPrompt({ issue, plan, ...commands }),
          commit: [plan.title, `${plan.description.slice(0, 2000)}\n\nCloses #${issue.number}.`],
          label: 'issue agent',
          progress: `Implementing in ${issue.repo}`,
          onCost: (usd) => repos.issueWork.addCost(work.id, usd),
        },
        job,
      );
      if (r.status === 'refused') return end({ status: 'failed', errorText: r.error }, r.error);
      if (r.status === 'no_change') {
        const note = report('No change', `\n\n## The agent\n${r.final}`);
        return end({ status: 'no_change', errorText: 'The agent changed nothing', reportNoteId: note.id });
      }
      if (r.status === 'tests_failed') {
        const note = report('Tests fail', `${r.checks}\n\nNot committed: the tests fail with the change.`);
        const error = `Tests fail with the change (exit ${r.exit})`;
        return end({ status: 'failed', errorText: error, reportNoteId: note.id }, error);
      }
      made = r;
      const { sha, base, checks } = r;
      const tested = !!repos.codeRepos.bySlug(issue.repo)?.testCommand;
      const flagged = testFilesAmong(r.changed);
      // The tests passing is why this commit is trusted, so a change to the tests or to what they run is said first.
      const flags = [
        tested ? '' : '**Not tested:** no test command is configured for this repository (Settings › Repos).',
        flagged.tests.length ? `**Test files changed:** ${flagged.tests.map((f) => `\`${f}\``).join(', ')}` : '',
        flagged.settings.length ? `**Files that decide what the tests run changed:** ${flagged.settings.map((f) => `\`${f}\``).join(', ')}` : '',
      ].filter(Boolean);
      const patch = await worktree.showHead(r.worktree, 'patch', 60_000);
      const note = report(
        'Change',
        `\n\n## What the agent did\n${r.final}${checks}${flags.length ? `\n\n## Look at these first\n${flags.join('\n\n')}` : ''}\n\n## Commit ${sha.slice(0, 12)} (not pushed)\n\`\`\`\n${r.stat}\n\`\`\`\n\n\`\`\`diff\n${patch}\n\`\`\``,
      );
      const branch = issueBranchName(issue.number, plan.title, work.id);
      repos.issueWork.update(work.id, { status: 'committed', commit: sha, base, branch, reportNoteId: note.id, worktree: r.worktree, repoPath: r.repoPath });
      kept = true;
      const body = issuePrBody({ issue, plan, checks });
      const res = await this.deps.proposals.propose({
        taskKind: OPEN_PR_KIND,
        action: { workId: work.id, repo: issue.repo, sha, branch, base, title: plan.title, body } satisfies OpenPr,
        title: `Open a draft PR in ${issue.repo} for #${issue.number}${tested ? '' : ' (untested)'}: ${plan.title}`.slice(0, 200),
        preview: [
          `Push \`${branch}\` (commit \`${sha.slice(0, 12)}\`) to ${issue.repo} and open a **draft** PR into \`${base}\` for [${issueRef(issue)}](${issue.url}).`,
          ...flags,
          `\`\`\`\n${r.stat.slice(0, 3000)}\n\`\`\``,
          `With this title and description:\n\n**${plan.title}**\n\n${body}`,
        ].join('\n\n'),
        source: { kind: 'issue', id: work.id },
      });
      if (!res.executed) job.log(`${OPEN_PR_KIND} is at ${repos.autonomy.level(OPEN_PR_KIND)}: the pull request waits for your approval in the Inbox`);
      return end({});
    } catch (e) {
      if (e instanceof JobCancelled || job.signal.aborted) return end({ status: kept ? 'committed' : 'stopped', errorText: 'Stopped by you' });
      const msg = e instanceof Error ? e.message : String(e);
      // A commit that exists but could not be proposed stays, with what went wrong; "Propose again" offers it once more.
      return end(kept ? { errorText: msg } : { status: 'failed', errorText: msg }, msg);
    } finally {
      if (made && !kept) await worktree.remove(made.repoPath, made.worktree).catch(() => {});
      if (!kept) await this.tidy(work.id);
    }
  }

  /** Offers the pull request of a waiting commit again, as it was first proposed (after a push or a pull request that failed). */
  async proposeAgain(workId: string): Promise<IssueWork> {
    const { repos } = this.deps;
    const work = repos.issueWork.get(workId);
    if (!work || work.status !== 'committed') throw new Error('This work has no commit waiting for a pull request');
    const last = repos.proposals.list({ sourceKind: 'issue', sourceId: workId }).find((p) => p.taskKind === OPEN_PR_KIND);
    if (!last) throw new Error('The pull request for this commit was never proposed; implement the plan again');
    if (last.status === 'proposed') return work;
    await this.deps.proposals.propose({
      taskKind: OPEN_PR_KIND,
      action: last.action,
      title: last.title,
      preview: last.previewMd,
      source: { kind: 'issue', id: workId },
    });
    const out = repos.issueWork.update(workId, { errorText: null });
    this.deps.onChanged();
    return out;
  }

  // ------------------------------------------------------------------ the write

  /**
   * github.open_pr for issue work: push the committed branch and open a draft pull request, then
   * drop the worktree. The commit, branches, title and description are the proposal's own.
   */
  private async pushAndOpen(a: OpenPr, ctx: ExecCtx): Promise<{ url: string }> {
    const { repos } = this.deps;
    const work = repos.issueWork.get(a.workId);
    const paths = repos.issueWork.paths(a.workId);
    if (!work || work.status !== 'committed' || !paths.worktree) throw new Error('Nothing committed to open a pull request from; implement the plan again');
    if (work.commit !== a.sha || work.branch !== a.branch || work.repo.toLowerCase() !== a.repo.toLowerCase())
      throw new Error('The change was prepared again since this pull request was proposed; approve the newer proposal');
    const url = await pushAndOpenDraftPr(
      this.deps,
      {
        worktree: paths.worktree,
        repo: work.repo,
        branch: a.branch,
        sha: a.sha,
        base: a.base,
        title: a.title,
        body: a.body,
        origin: { workId: a.workId, issue: issueRef(work) },
      },
      ctx,
    );
    repos.issueWork.update(a.workId, { status: 'opened', prUrl: url, errorText: null, worktree: null, repoPath: null });
    this.deps.tracker?.track('pr_opened', { refKind: 'issue', refId: issueRef(work), meta: { workId: a.workId, repo: work.repo, url } });
    await this.deps.worktree.remove(paths.repoPath, paths.worktree).catch(() => {});
    await rm(this.folder(a.workId), { recursive: true, force: true }).catch(() => {});
    this.deps.onChanged();
    this.deps.afterOpen?.();
    return { url };
  }

  /** How the write ended, for the Inbox: a row when it ran without a click, or when it failed. */
  private reportOpen(p: ActionProposal, outcome: { error: string | null; text: string }): void {
    const workId = (p.action as { workId?: string } | null)?.workId;
    const work = workId ? this.deps.repos.issueWork.get(workId) : null;
    if (!work) return;
    if (outcome.error) {
      this.deps.repos.issueWork.update(work.id, { errorText: outcome.error });
      this.ended(work, `The pull request could not be opened: ${issueRef(work)}`, outcome.error);
    } else {
      this.deps.notifier.notify({
        sourceKind: 'proposal_report',
        sourceId: p.id,
        dedupeKey: `proposal_report:${p.id}`,
        title: `Done: ${p.title}`,
        body: outcome.text,
        target: { view: 'issues', workId: work.id },
        tier: 'activity',
      });
    }
    this.deps.onChanged();
  }

  /** The proposals queue decided something: a pull request that was turned down, or lapsed, leaves no commit waiting. */
  async onProposalDecided(p: ActionProposal): Promise<void> {
    if (p.taskKind !== OPEN_PR_KIND || p.sourceKind !== 'issue' || (p.status !== 'rejected' && p.status !== 'expired')) return;
    const work = p.sourceId ? this.deps.repos.issueWork.get(p.sourceId) : null;
    // A newer proposal for the same commit (Propose again) keeps the commit.
    if (!work || work.status !== 'committed' || this.proposalFor(work.id)) return;
    await this.discard(work, p.status === 'expired' ? 'The proposal to open the pull request expired' : 'You turned the pull request down');
    this.deps.onChanged();
  }

  // ------------------------------------------------------------------ stop, clean-up

  /** Stop: ends the running agent, or gives up a commit that waits for its pull request. */
  async stop(workId: string): Promise<IssueWork> {
    const { repos } = this.deps;
    const work = repos.issueWork.get(workId);
    if (!work) throw new Error('Unknown issue work');
    if (issueWorkRunning(work)) {
      if (work.processId) this.deps.jobs.cancel(work.processId);
    } else if (work.status === 'committed') {
      await this.discard(work, 'Discarded by you');
    }
    repos.notifications.resolveBySource(work.id, 'issue_');
    this.deps.notifier.changed?.();
    this.deps.onChanged();
    return repos.issueWork.get(workId)!;
  }

  /** Gives up a commit that was never pushed: its proposal, its worktree and its folder go. */
  private async discard(work: IssueWork, why: string): Promise<void> {
    const { repos } = this.deps;
    const paths = repos.issueWork.paths(work.id);
    repos.issueWork.update(work.id, { status: 'stopped', errorText: why, worktree: null, repoPath: null });
    const waiting = this.proposalFor(work.id);
    if (waiting) {
      try {
        this.deps.proposals.reject(waiting.id);
      } catch {
        /* decided meanwhile */
      }
    }
    await this.deps.worktree.remove(paths.repoPath, paths.worktree).catch(() => {});
    await rm(this.folder(work.id), { recursive: true, force: true }).catch(() => {});
  }

  /**
   * On startup: work an agent was running when Brian quit is marked failed, and a commit whose
   * proposal is no longer waiting (it expired, or was decided while Brian was closing) is given up.
   */
  async recover(): Promise<void> {
    const { repos } = this.deps;
    const interrupted = repos.issueWork.recoverInterrupted();
    for (const work of repos.issueWork.withStatus('committed')) {
      const last = repos.proposals.list({ sourceKind: 'issue', sourceId: work.id }).find((p) => p.taskKind === OPEN_PR_KIND);
      if (last && (last.status === 'rejected' || last.status === 'expired')) await this.discard(work, 'The proposal to open the pull request was not approved');
    }
    if (interrupted) this.deps.onChanged();
  }

  private folder(workId: string): string {
    return join(this.deps.userDataDir, 'worktrees', `issue-${workId.slice(-8).toLowerCase()}`);
  }

  /** Removes the work's folder once nothing is in it (rmdir refuses a folder that still holds a worktree). */
  private async tidy(workId: string): Promise<void> {
    await rmdir(this.folder(workId)).catch(() => {});
  }

  /** An Inbox row for work that ended without the user watching. */
  private ended(work: IssueWork, title: string, detail: string): void {
    this.deps.notifier.notify({
      sourceKind: ROW.ended,
      sourceId: work.id,
      dedupeKey: `${ROW.ended}:${work.id}:${Date.now().toString(36)}`,
      title: `${title} ${oneLine(work.issue.title, 100)}`,
      body: oneLine(detail, 300),
      target: { view: 'issues', workId: work.id },
      tier: 'attention',
    });
  }
}
