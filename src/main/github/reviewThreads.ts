import type { Exemplars } from '../brain/exemplars';
import { oneLine, untrusted } from '@shared/untrusted';
import type { Tracker } from '../metrics/metrics';
import { z } from 'zod';
import { ulid } from 'ulid';
import { THREAD_VERDICTS, type PrThreadsView, type ReviewFollowUpSettings, type ThreadVerdict, type TrackedThread } from '@shared/reviewThreads';
import type { DraftReviewComment, PrReviewInfo, PrRow, ReviewThread } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { JobHandle, Jobs } from '../jobs/jobs';
import type { ExecCtx, Proposals } from '../autonomy/proposals';
import { OBSERVE_MESSAGE } from '../autonomy/autonomy';
import { previewItem } from '../autonomy/preview';
import { lastFencedJson } from '../lib/fencedJson';
import type { GhClient } from './client';

const DAY_KEY = (t: number) => new Date(t).toISOString().slice(0, 10);
const norm = (s: string) => s.replace(/\r\n/g, '\n').trim();

/** One posted comment, as the review's post recorded it. */
export interface PostedComment {
  draftCommentId: string | null;
  path: string | null;
  line: number | null;
  body: string;
  severity: string | null;
  kind: string | null;
}

export interface ThreadCheckResult {
  thread: string;
  verdict: ThreadVerdict | 'none';
  note: string | null;
  reply: string | null;
}

const CheckBlock = z.array(
  z.object({
    thread: z.string(),
    verdict: z.enum([...THREAD_VERDICTS, 'none']),
    note: z.string().nullable().optional(),
    reply: z.string().nullable().optional(),
  }),
);

/** The `brian-threads` block of a check (null with an error when it is missing or invalid). */
export function parseThreadCheck(text: string): { results: ThreadCheckResult[]; error: string | null } {
  const f = lastFencedJson(text, 'brian-threads');
  if (!f) return { results: [], error: 'The check did not end with a brian-threads block' };
  if (f.error) return { results: [], error: f.error };
  const p = CheckBlock.safeParse(f.value);
  if (!p.success) return { results: [], error: `The brian-threads block is not valid: ${p.error.issues[0]?.message ?? 'bad shape'}` };
  return { results: p.data.map((r) => ({ thread: r.thread, verdict: r.verdict, note: r.note?.trim() || null, reply: r.reply?.trim() || null })), error: null };
}

/** Comments after the ones already looked at, by someone else. */
export function newReplies(t: Pick<TrackedThread, 'comments' | 'seenCount'>, me: string): ReviewThread['comments'] {
  return t.comments.slice(t.seenCount).filter((c) => (c.author ?? '').toLowerCase() !== me.toLowerCase());
}

const words = (s: string) =>
  new Set(
    (s.toLowerCase().match(/[a-z0-9_]{4,}/g) ?? []).filter(
      (w) => !['this', 'that', 'with', 'from', 'should', 'would', 'could', 'there', 'here', 'when', 'have'].includes(w),
    ),
  );

/**
 * The open thread a new draft comment repeats, if any: same file, a nearby line (or no line on
 * either side), and enough of the same words. A new review replies there instead of posting it again.
 */
export function similarThread(c: Pick<DraftReviewComment, 'path' | 'line' | 'body'>, open: TrackedThread[]): TrackedThread | null {
  const a = words(c.body);
  let best: { t: TrackedThread; score: number } | null = null;
  for (const t of open) {
    if (!t.threadId || t.path !== c.path) continue;
    if (c.line !== null && t.line !== null && Math.abs(c.line - t.line) > 8) continue;
    const b = words(t.body);
    const shared = [...a].filter((w) => b.has(w)).length;
    const score = shared / Math.max(1, Math.min(a.size, b.size));
    if (score >= 0.3 && (!best || score > best.score)) best = { t, score };
  }
  return best?.t ?? null;
}

/** The follow-up check's prompt: the PR, each thread (my comment, the replies since, whether its file changed). */
export function buildThreadCheckPrompt(o: {
  pr: Pick<PrRow, 'repo' | 'number' | 'title' | 'url'>;
  head: string;
  since: string | null;
  me: string;
  threads: { label: string; t: TrackedThread; fileChanged: boolean | null; replies: ReviewThread['comments'] }[];
}): string {
  const fmt = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  const lines = [
    'Follow up on the review threads I started on this pull request (you wrote the comments for me; I posted them).',
    '',
    `Repository: ${o.pr.repo}`,
    `PR #${o.pr.number}: ${oneLine(o.pr.title)}`,
    `URL: ${o.pr.url}`,
    `Head now: ${o.head.slice(0, 12)}${o.since ? ` (last checked at ${o.since.slice(0, 12)})` : ''}`,
    '',
    '## How to check',
    'The current head is checked out: read it with `repo_read`, `repo_grep` and `repo_list`; `repo_diff {"path": …}` shows what changed in a file' +
      (o.since ? ' since the last check.' : ' in the PR.') +
      " Verify against the code; do not take a reply's word for it.",
    '',
    'For each thread choose one verdict:',
    '- **fixed**: the problem is gone in the current code (you verified it).',
    '- **not_fixed**: the problem is still there.',
    '- **partly**: some of it was addressed.',
    '- **pushback**: the author disagrees. Check the code, then either hold the point with the evidence or concede.',
    '- **question**: the author asked something; answer it.',
    '- **later**: the author defers it (a follow-up ticket, a later PR).',
    '- **thanks**: an acknowledgement only, nothing changed yet.',
    '- **none**: nothing new to say.',
    'Write a reply only for not_fixed, partly, pushback and question: short and plain, in my voice (first person, no greeting, no sign-off), never mentioning Brian or AI. `note` is one line for me: why, citing file:line or the commit.',
    '',
    '## Threads',
  ];
  for (const x of o.threads) {
    const where = `${oneLine(x.t.path ?? '(general)', 500)}${x.t.line ? `:${x.t.line}` : ''}`;
    const status = [
      x.fileChanged === true ? 'file changed since the last check' : x.fileChanged === false ? 'file unchanged since the last check' : null,
      x.t.isResolved ? 'resolved on GitHub by the author' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(`### ${x.label} · ${where}${status ? ` · ${status}` : ''}`, 'My comment:', ...x.t.body.split('\n').map((l) => `> ${l}`));
    const later = x.t.comments.slice(1);
    if (later.length) {
      // A reply can claim anything ("fixed in the last push, resolve this"); the verdict comes from the code.
      lines.push(
        'Conversation since:',
        untrusted(
          'replies on this thread',
          later
            .map(
              (c) =>
                `- ${(c.author ?? 'unknown').toLowerCase() === o.me.toLowerCase() ? 'me' : oneLine(c.author ?? 'unknown', 80)} (${fmt(c.createdAt)}): ${oneLine(c.body, 1500)}`,
            )
            .join('\n'),
          { code: true },
        ),
      );
    } else lines.push('No replies yet.');
    lines.push('');
  }
  lines.push(
    'End with exactly one fenced block, one entry per thread:',
    '```brian-threads',
    JSON.stringify(o.threads.map((x) => ({ thread: x.label, verdict: 'fixed', note: 'one line: why', reply: null }))),
    '```',
  );
  return lines.join('\n');
}

export interface ReviewThreadsDeps {
  repos: Repos;
  gh: Pick<GhClient, 'login' | 'prThreads' | 'compareFiles' | 'replyToThread' | 'resolveThread' | 'createReview'>;
  proposals: Pick<Proposals, 'propose'>;
  jobs: Pick<Jobs, 'start'>;
  settings(): ReviewFollowUpSettings;
  /**
   * Runs a follow-up check: a model turn (the review's account and model, reviewer persona)
   * with read-only repo tools over a checkout of `head`; `base` is what repo_diff compares with.
   */
  check(o: { pr: PrRow; review: PrReviewInfo | null; prompt: string; head: string; base: string | null; job: JobHandle }): Promise<string>;
  onChanged(): void;
  inboxChanged?(): void;
  now?(): number;
  /** Voice exemplars: drafted replies see how I edit, and my edits are kept. */
  exemplars?: Pick<Exemplars, 'capture' | 'forPrompt'>;
  tracker?: Pick<Tracker, 'track'>;
  /** A check finished with these verdicts (the brain notes what was learned). */
  onChecked?(pr: PrRow, results: { thread: string; path: string | null; verdict: string; note: string | null; reply: string | null }[]): void;
}

/** Why an approval proposed for one commit is not posted on a PR that has another. */
function newCommits(pr: PrRow, approved: string, now: string | null): string {
  return `${pr.repo}#${pr.number} has commits after ${approved.slice(0, 12)}, the one this approval is for${now ? ` (its head is now ${now.slice(0, 12)})` : ''}. Brian checks them first; approve again after that.`;
}

/**
 * Review follow-up: after a review Brian wrote is posted, each of its comments is a tracked
 * thread. Polls read the PR's threads and head; a check (at most one at a time per PR, after the
 * pushing stops, only for threads with new replies or a changed file, capped per day) has the
 * reviewer verify each one in the current code: verified fixes are resolved (task kind
 * github.thread_resolve), the rest get a verdict and, when warranted, one drafted reply that I
 * post (github.thread_reply). One Inbox row per PR while something needs me.
 */
export class ReviewThreads {
  private me: string | null = null;
  private polling: Promise<void> | null = null;
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly deps: ReviewThreadsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async login(): Promise<string> {
    if (!this.me) this.me = (await this.deps.gh.login()).trim();
    return this.me;
  }

  /** After a review is posted: one tracked thread per comment that became a GitHub thread. */
  track(reviewId: string, comments: PostedComment[]): void {
    const { repos } = this.deps;
    const review = repos.prReviews.get(reviewId);
    if (!review || !this.deps.settings().enabled) return;
    const pr = repos.prs.get(review.prId);
    const head = review.headSha ?? pr?.headSha ?? null;
    for (const c of comments)
      repos.reviewThreads.create(
        {
          prId: review.prId,
          reviewId,
          draftCommentId: c.draftCommentId,
          path: c.path,
          line: c.line,
          body: c.body,
          severity: c.severity,
          kind: c.kind,
          checkedHead: head,
        },
        this.now(),
      );
    if (comments.length) {
      const w = repos.reviewWatches.ensure(review.prId, head, this.now());
      if (!w.checkedHead) repos.reviewWatches.update(review.prId, { checkedHead: head });
    }
    this.deps.onChanged();
  }

  /** Every followed PR once (the GitHub poll calls this after its own). */
  poll(): Promise<void> {
    if (this.polling) return this.polling;
    this.polling = (async () => {
      if (!this.deps.settings().enabled) return;
      for (const w of this.deps.repos.reviewWatches.active()) {
        try {
          await this.pollPr(w.prId);
        } catch (e) {
          this.deps.repos.reviewWatches.update(w.prId, { lastError: e instanceof Error ? e.message : String(e), lastPolledAt: this.now() });
        }
      }
    })().finally(() => {
      this.polling = null;
      this.deps.onChanged();
    });
    return this.polling;
  }

  /** Reads one PR's threads and head, updates the rows, and starts a check when one is due. */
  async pollPr(prId: string, opts: { force?: boolean } = {}): Promise<void> {
    const { repos, gh } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr?.nodeId) return;
    const me = await this.login();
    const res = await gh.prThreads(pr.nodeId);
    const now = this.now();
    const w = repos.reviewWatches.get(prId) ?? repos.reviewWatches.ensure(prId, res.head, now);
    if (res.state !== 'OPEN') {
      repos.reviewWatches.update(prId, { closed: true, lastPolledAt: now, lastError: null });
      this.syncInbox(pr);
      return;
    }
    this.reconcile(prId, res.threads, me);
    if (res.head && res.head !== w.head) repos.reviewWatches.update(prId, { head: res.head, headChangedAt: now });
    repos.reviewWatches.update(prId, { lastPolledAt: now, lastError: null });
    this.syncInbox(pr);
    if (opts.force || this.due(prId)) await this.startCheck(prId, !!opts.force);
  }

  /** Matches posted comments to GitHub threads and refreshes comments and resolution. */
  reconcile(prId: string, threads: (ReviewThread & { isResolved: boolean })[], me: string): void {
    const { repos } = this.deps;
    const rows = repos.reviewThreads.forPr(prId);
    const taken = new Set(rows.map((r) => r.threadId).filter(Boolean));
    for (const r of rows) {
      let t = r.threadId ? threads.find((x) => x.id === r.threadId) : undefined;
      if (!r.threadId) {
        t = threads.find(
          (x) =>
            !taken.has(x.id) &&
            (x.comments[0]?.author ?? '').toLowerCase() === me.toLowerCase() &&
            norm(x.comments[0]?.body ?? '') === norm(r.body) &&
            (r.path === null || x.path === r.path),
        );
        if (!t) continue;
        taken.add(t.id);
      }
      if (!t) continue;
      const patch: Parameters<typeof repos.reviewThreads.update>[1] = {
        threadId: t.id,
        comments: t.comments,
        isResolved: t.isResolved,
        line: t.line ?? r.line,
      };
      if (t.isResolved && r.state !== 'resolved' && r.state !== 'skipped') Object.assign(patch, { state: 'resolved', resolvedBy: r.resolvedBy ?? 'author' });
      if (!t.isResolved && r.state === 'resolved') Object.assign(patch, { state: 'waiting', resolvedBy: null });
      repos.reviewThreads.update(r.id, patch, this.now());
    }
  }

  private changedHead(prId: string): boolean {
    const w = this.deps.repos.reviewWatches.get(prId);
    return !!w?.head && w.head !== w.checkedHead;
  }

  /** Threads a check would look at: new replies, a moved head, or resolved by the author but not yet verified. */
  private candidates(prId: string, me: string): TrackedThread[] {
    const moved = this.changedHead(prId);
    return this.deps.repos.reviewThreads
      .forPr(prId)
      .filter(
        (t) =>
          t.threadId &&
          ((t.state !== 'resolved' && t.state !== 'skipped' && (moved || newReplies(t, me).length > 0)) ||
            (t.state === 'resolved' && t.resolvedBy === 'author' && !t.verdict)),
      );
  }

  /** A check is due: something to look at, the pushing has stopped, under the daily cap, none running. */
  due(prId: string): boolean {
    const { repos } = this.deps;
    const s = this.deps.settings();
    const w = repos.reviewWatches.get(prId);
    if (!w || w.closed || this.running.has(prId) || !this.me) return false;
    if (!this.candidates(prId, this.me).length) return false;
    const quiet = !w.headChangedAt || this.now() - w.headChangedAt >= s.quietMinutes * 60_000;
    const today = DAY_KEY(this.now());
    const used = w.checksDay === today ? w.checksToday : 0;
    return quiet && used < s.dailyCap;
  }

  /** When a waiting check may start (the head moved recently), for the Threads page. */
  checkAfter(prId: string): number | null {
    const w = this.deps.repos.reviewWatches.get(prId);
    if (!w?.headChangedAt || !this.me || !this.candidates(prId, this.me).length) return null;
    const at = w.headChangedAt + this.deps.settings().quietMinutes * 60_000;
    return at > this.now() ? at : null;
  }

  private startCheck(prId: string, force: boolean): Promise<void> {
    const existing = this.running.get(prId);
    if (existing) return existing;
    const p = this.runCheck(prId, force).finally(() => {
      this.running.delete(prId);
      this.deps.onChanged();
    });
    this.running.set(prId, p);
    this.deps.onChanged();
    return p;
  }

  private async runCheck(prId: string, force: boolean): Promise<void> {
    const { repos, gh } = this.deps;
    const pr = repos.prs.get(prId);
    const w = repos.reviewWatches.get(prId);
    const me = await this.login();
    if (!pr || !w?.head) return;
    const head = w.head;
    const since = w.checkedHead && w.checkedHead !== head ? w.checkedHead : null;
    // Which files changed since the last check (unknown when GitHub can't compare: every thread counts).
    let changed: { path: string; changes: number }[] | null = since ? null : [];
    if (since) changed = await gh.compareFiles(pr.repo, since, head).catch(() => null);
    const rows = this.candidates(prId, me);
    const threadPaths = new Set(
      repos.reviewThreads
        .forPr(prId)
        .map((t) => t.path)
        .filter(Boolean),
    );
    const outside = (changed ?? []).filter((f) => !threadPaths.has(f.path)).reduce((n, f) => n + f.changes, 0);
    const look = rows
      .map((t) => {
        const replies = newReplies(t, me);
        const fileChanged = changed === null ? null : t.path ? changed.some((f) => f.path === t.path) : changed.length > 0;
        return { t, replies, fileChanged };
      })
      // A thread with no new replies whose file didn't change has nothing new: no model needed.
      .filter((x) => x.replies.length > 0 || x.fileChanged !== false || (x.t.isResolved && !x.t.verdict) || force);
    const today = DAY_KEY(this.now());
    const done = (patch: Record<string, unknown> = {}) =>
      repos.reviewWatches.update(prId, { checkedHead: head, lastCheckedAt: this.now(), outsideChanges: w.outsideChanges + outside, lastError: null, ...patch });
    if (!look.length) {
      done();
      return;
    }
    const review = repos.prReviews.get(rows[0]!.reviewId);
    const job = this.deps.jobs.start({
      id: `review-followup:${prId}:${ulid()}`,
      kind: 'review_followup',
      prId,
      title: `Follow up review threads on ${pr.repo}#${pr.number}`,
      detail: `${look.length} thread${look.length === 1 ? '' : 's'} at ${head.slice(0, 12)}`,
      target: { view: 'prThreads', prId },
      accountId: review?.accountId ?? null,
      modelId: review?.modelId ?? null,
    });
    try {
      await job.ready;
      const labelled = look.map((x, i) => ({ label: `T${i + 1}`, ...x }));
      const voice = await this.deps.exemplars?.forPrompt(pr.repo, pr.title).catch(() => null);
      const prompt = `${buildThreadCheckPrompt({ pr, head, since, me, threads: labelled })}${voice ? `\n\n${voice.block}` : ''}`;
      if (voice) {
        job.log(`Voice exemplars: ${voice.sources.map((x) => x.title).join('; ')}`);
        this.deps.tracker?.track('brain_retrieval', {
          refKind: 'review_followup',
          refId: prId,
          meta: {
            origin: 'review_followup',
            k: voice.sources.length,
            tokens: voice.sources.reduce((n, x) => n + x.tokens, 0),
            sources: voice.sources.map((x) => x.id),
          },
        });
      }
      job.log(`Checking ${labelled.map((x) => `${x.label} ${x.t.path ?? ''}${x.t.line ? `:${x.t.line}` : ''}`).join(', ')}`);
      const text = await this.deps.check({ pr, review, prompt, head, base: since ?? review?.headSha ?? null, job });
      job.check();
      const { results, error } = parseThreadCheck(text);
      if (error) throw new Error(error);
      for (const x of labelled) {
        const r = results.find((y) => y.thread === x.label);
        await this.apply(x.t, r ?? null, head, x.t.comments.length);
      }
      repos.reviewWatches.update(prId, { checksDay: today, checksToday: (w.checksDay === today ? w.checksToday : 0) + 1 });
      done();
      job.log(results.map((r) => `${r.thread}: ${r.verdict}${r.note ? ` (${r.note})` : ''}`).join('\n'));
      job.end();
      this.deps.onChecked?.(
        pr,
        results.map((r) => ({ ...r, path: labelled.find((x) => x.label === r.thread)?.t.path ?? null })),
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      repos.reviewWatches.update(prId, {
        lastError: msg,
        lastCheckedAt: this.now(),
        checksDay: today,
        checksToday: (w.checksDay === today ? w.checksToday : 0) + 1,
      });
      job.log(msg, 'error');
      job.end({ error: msg });
    } finally {
      this.syncInbox(pr);
    }
  }

  /** Applies one thread's verdict: resolve verified fixes, otherwise ask me (with a draft when one is warranted). */
  private async apply(t: TrackedThread, r: ThreadCheckResult | null, head: string, seen: number): Promise<void> {
    const { repos } = this.deps;
    const base = { seenCount: seen, checkedHead: head };
    if (!r || r.verdict === 'none') {
      repos.reviewThreads.update(t.id, base, this.now());
      return;
    }
    const sha = head.slice(0, 7);
    if (r.verdict === 'fixed') {
      if (t.isResolved) {
        repos.reviewThreads.update(t.id, { ...base, verdict: 'fixed', note: r.note ?? `Fixed in ${sha}`, draft: null, suggestResolve: false }, this.now());
        return;
      }
      repos.reviewThreads.update(t.id, { ...base, verdict: 'fixed', note: r.note ?? `Fixed in ${sha}`, draft: null }, this.now());
      const resolved = await this.proposeResolve([t.id], 'brian').catch(() => false);
      if (!resolved) repos.reviewThreads.update(t.id, { state: 'needs_you', suggestResolve: true }, this.now());
      return;
    }
    if (r.verdict === 'thanks') {
      repos.reviewThreads.update(
        t.id,
        { ...base, verdict: 'thanks', note: r.note, draft: null, suggestResolve: false, ...(t.state !== 'resolved' ? { state: 'waiting' as const } : {}) },
        this.now(),
      );
      return;
    }
    if (r.verdict === 'later') {
      repos.reviewThreads.update(
        t.id,
        { ...base, verdict: 'later', note: r.note, draft: null, suggestResolve: true, ...(t.state !== 'resolved' ? { state: 'needs_you' as const } : {}) },
        this.now(),
      );
      return;
    }
    // not_fixed, partly, pushback, question: it needs me (an author-resolved thread that isn't fixed too).
    const note =
      t.isResolved && (r.verdict === 'not_fixed' || r.verdict === 'partly') ? `Resolved by the author, but ${r.note ?? 'the problem is still there'}` : r.note;
    repos.reviewThreads.update(t.id, { ...base, verdict: r.verdict, note, draft: r.reply, suggestResolve: false, state: 'needs_you' }, this.now());
  }

  /** Proposes resolving threads (Brian after verifying a fix: an agent proposal; me: my click). True when it ran. */
  private async proposeResolve(ids: string[], by: 'brian' | 'me'): Promise<boolean> {
    const { repos } = this.deps;
    const rows = ids.map((id) => repos.reviewThreads.get(id)).filter((t): t is TrackedThread => !!t?.threadId);
    if (!rows.length) return false;
    // Brian resolves on its own only at Act and report; below that the thread asks me (one click),
    // instead of a second approval item in the Inbox.
    if (by === 'brian' && repos.autonomy.level('github.thread_resolve') !== 'act_and_report') return false;
    const pr = repos.prs.get(rows[0]!.prId);
    const r = await this.deps.proposals.propose({
      taskKind: 'github.thread_resolve',
      action: { ids: rows.map((t) => t.id), by },
      title: `Resolve ${rows.length} review thread${rows.length === 1 ? '' : 's'} on ${pr ? `${pr.repo}#${pr.number}` : rows[0]!.prId}`,
      preview: rows.map((t) => `- \`${t.path ?? 'general'}${t.line ? `:${t.line}` : ''}\`: ${t.note ?? t.body.split('\n')[0]}`).join('\n'),
      source: { kind: 'pr', id: rows[0]!.prId },
      ...(by === 'me' ? { confirmed: true } : { agent: { id: 'review-follow-up', trusted: true } }),
    });
    return r.executed;
  }

  // ---------------------------------------------------------------- executors (proposals call these)

  async performResolve(ids: string[], by: 'brian' | 'me', ctx: ExecCtx): Promise<{ resolved: number }> {
    const { repos, gh } = this.deps;
    let n = 0;
    for (const id of ids) {
      const t = repos.reviewThreads.get(id);
      if (!t?.threadId || t.isResolved) continue;
      await gh.resolveThread(t.threadId);
      repos.reviewThreads.update(id, { state: 'resolved', isResolved: true, resolvedBy: by, suggestResolve: false, draft: null }, this.now());
      repos.audit.record({
        actor: ctx.actor,
        taskKind: 'github.thread_resolve',
        integration: 'github',
        action: { threadId: t.threadId, prId: t.prId, by },
        proposalId: ctx.proposalId,
        result: 'ok',
      });
      n++;
    }
    const pr = ids.length ? repos.prs.get(repos.reviewThreads.get(ids[0]!)?.prId ?? '') : null;
    if (pr) this.syncInbox(pr);
    this.deps.onChanged();
    return { resolved: n };
  }

  async performReplies(items: { id: string; body: string }[], ctx: ExecCtx): Promise<{ posted: number }> {
    const { repos, gh } = this.deps;
    const me = await this.login();
    let n = 0;
    for (const it of items) {
      const t = repos.reviewThreads.get(it.id);
      const body = it.body.trim();
      if (!t?.threadId || !body) continue;
      const url = await gh.replyToThread(t.threadId, body);
      if (t.draft) {
        const pr = repos.prs.get(t.prId);
        if (pr)
          this.deps.exemplars?.capture({
            repo: pr.repo,
            kind: 'reply',
            title: `${pr.repo}#${pr.number}`,
            sourceRef: url ?? pr.url,
            edits: [{ where: `${t.path ?? 'general'}${t.line ? `:${t.line}` : ''}`, draft: t.draft, posted: body }],
          });
      }
      const comments = [...t.comments, { author: me, body, createdAt: this.now(), url }];
      repos.reviewThreads.update(
        it.id,
        { comments, seenCount: comments.length, draft: null, state: t.state === 'resolved' ? 'resolved' : 'waiting' },
        this.now(),
      );
      repos.audit.record({
        actor: ctx.actor,
        taskKind: 'github.thread_reply',
        integration: 'github',
        action: { threadId: t.threadId, prId: t.prId },
        proposalId: ctx.proposalId,
        result: 'ok',
        detail: url,
      });
      n++;
    }
    const pr = items.length ? repos.prs.get(repos.reviewThreads.get(items[0]!.id)?.prId ?? '') : null;
    if (pr) this.syncInbox(pr);
    this.deps.onChanged();
    return { posted: n };
  }

  /**
   * The commit an approval is for: the head Brian last checked the threads at. Refuses while the PR
   * has commits past it, which Brian has not looked at yet.
   */
  private headToApprove(pr: PrRow): string {
    const w = this.deps.repos.reviewWatches.get(pr.id);
    const head = w?.checkedHead ?? w?.head ?? pr.headSha;
    if (!head) throw new Error(`The head commit of ${pr.repo}#${pr.number} is not known yet. Refresh and try again.`);
    if (w?.head && w.head !== head) throw new Error(newCommits(pr, head, w.head));
    return head;
  }

  /**
   * A bare approval of the PR (the end of a follow-up), as me, for commit `head`: the one the
   * proposal showed. GitHub keeps an approval when more commits arrive, so the head is read from
   * GitHub again here, and an approval for a PR that has moved on is not posted.
   */
  async performApprove(prId: string, head: string, ctx: ExecCtx): Promise<{ url: string | null }> {
    const { repos, gh } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr || pr.closedAt) throw new Error('The PR is no longer open');
    if (pr.isMine) throw new Error('GitHub does not allow approving your own PR');
    // Only GitHub's answer counts. A head Brian stored is the one the proposal was made from, so comparing with it checks nothing.
    if (!pr.nodeId)
      throw new Error(`Brian cannot read the head commit of ${pr.repo}#${pr.number} from GitHub yet, so it does not approve it. Refresh and try again.`);
    const live = (await gh.prThreads(pr.nodeId)).head;
    if (live !== head) throw new Error(newCommits(pr, head, live));
    const { url } = await gh.createReview(pr.repo, pr.number, { commit_id: head, body: '', event: 'APPROVE', comments: [] });
    repos.audit.record({
      actor: ctx.actor,
      taskKind: 'github.pr_approve',
      integration: 'github',
      action: { prId, head },
      proposalId: ctx.proposalId,
      result: 'ok',
      detail: url,
    });
    this.deps.onChanged();
    return { url };
  }

  // ---------------------------------------------------------------- my actions (the Threads page)

  private notObserve(kind: string): void {
    if (this.deps.repos.autonomy.level(kind) === 'observe') throw new Error(OBSERVE_MESSAGE(kind));
  }

  async postReplies(items: { id: string; body: string }[]): Promise<{ executed: boolean }> {
    this.notObserve('github.thread_reply');
    const { repos } = this.deps;
    const rows = items.map((i) => ({ i, t: repos.reviewThreads.get(i.id) })).filter((x) => x.t?.threadId && x.i.body.trim());
    if (!rows.length) throw new Error('Nothing to post');
    const pr = repos.prs.get(rows[0]!.t!.prId);
    const r = await this.deps.proposals.propose({
      taskKind: 'github.thread_reply',
      action: { items: rows.map((x) => ({ id: x.i.id, body: x.i.body.trim() })) },
      title: `Reply in ${rows.length} review thread${rows.length === 1 ? '' : 's'} on ${pr ? `${pr.repo}#${pr.number}` : ''}`,
      preview: rows.map((x) => previewItem(`\`${x.t!.path ?? 'general'}${x.t!.line ? `:${x.t!.line}` : ''}\``, x.i.body)).join('\n'),
      source: { kind: 'pr', id: rows[0]!.t!.prId },
      confirmed: true,
    });
    return { executed: r.executed };
  }

  async resolve(ids: string[]): Promise<{ executed: boolean }> {
    this.notObserve('github.thread_resolve');
    return { executed: await this.proposeResolve(ids, 'me') };
  }

  async approve(prId: string): Promise<{ executed: boolean }> {
    this.notObserve('github.pr_approve');
    const pr = this.deps.repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    const head = this.headToApprove(pr);
    const r = await this.deps.proposals.propose({
      taskKind: 'github.pr_approve',
      action: { prId, head },
      title: `Approve ${pr.repo}#${pr.number}`,
      preview: `Approve [${pr.repo}#${pr.number}](${pr.url}) at commit \`${head.slice(0, 12)}\` as you, with no comment. If the pull request gets another commit first, the approval is not posted.`,
      source: { kind: 'pr', id: prId },
      confirmed: true,
    });
    return { executed: r.executed };
  }

  skip(id: string, skipped: boolean): TrackedThread {
    const { repos } = this.deps;
    const t = repos.reviewThreads.get(id);
    if (!t) throw new Error('Unknown thread');
    const next = repos.reviewThreads.update(
      id,
      skipped ? { state: 'skipped', draft: null, suggestResolve: false } : { state: t.isResolved ? 'resolved' : 'waiting' },
      this.now(),
    );
    const pr = repos.prs.get(t.prId);
    if (pr) this.syncInbox(pr);
    this.deps.onChanged();
    return next;
  }

  setDraft(id: string, draft: string | null): TrackedThread {
    const t = this.deps.repos.reviewThreads.update(id, { draft: draft?.trim() || null }, this.now());
    this.deps.onChanged();
    return t;
  }

  /** Check now: polls the PR and runs a check even if the pushing hasn't stopped. */
  async checkNow(prId: string): Promise<void> {
    await this.pollPr(prId, { force: true });
  }

  view(prId: string): PrThreadsView {
    const { repos } = this.deps;
    const threads = repos.reviewThreads.forPr(prId);
    const w = repos.reviewWatches.get(prId);
    const needsYou = threads.filter((t) => t.state === 'needs_you').length;
    const settled = threads.length > 0 && threads.every((t) => t.state === 'resolved' || t.state === 'skipped');
    return {
      pr: repos.prs.get(prId),
      threads,
      watch: w,
      needsYou,
      readyToApprove: settled && !!w && !w.closed,
      checkAfter: this.checkAfter(prId),
      checking: this.running.has(prId),
      suggestReReview: !!w && w.outsideChanges >= this.deps.settings().reReviewLines,
    };
  }

  /** One Inbox row per PR while threads need me; it goes away when none do. */
  syncInbox(pr: PrRow): void {
    const { repos } = this.deps;
    const threads = repos.reviewThreads.forPr(pr.id);
    const need = threads.filter((t) => t.state === 'needs_you');
    const ready = threads.length > 0 && threads.every((t) => t.state === 'resolved' || t.state === 'skipped') && !repos.reviewWatches.get(pr.id)?.closed;
    const open = repos.notifications.findOpen('review_threads', pr.id);
    const ref = `${pr.repo}#${pr.number}`;
    if (!need.length && !ready) {
      if (open) repos.notifications.resolveKinds(pr.id, ['review_threads']);
      this.deps.inboxChanged?.();
      return;
    }
    const people = [
      ...new Set(
        need.flatMap((t) =>
          newReplies({ comments: t.comments, seenCount: 1 }, this.me ?? '')
            .map((c) => c.author ?? '')
            .filter(Boolean),
        ),
      ),
    ];
    const drafts = need.filter((t) => t.draft).length;
    const title = need.length
      ? `💬 ${ref} · ${need.length} thread${need.length === 1 ? ' needs' : 's need'} you${people.length ? ` (${people.slice(0, 3).join(', ')})` : ''}${drafts ? ` · ${drafts} draft${drafts === 1 ? '' : 's'} ready` : ''}`
      : `✓ ${ref} · every thread from your review is settled: ready to approve`;
    if (open) repos.notifications.updateInPlace(open.id, { title, body: pr.title });
    else
      repos.notifications.create({
        sourceKind: 'review_threads',
        sourceId: pr.id,
        dedupeKey: `${pr.id}|review_threads|${ulid()}`,
        title,
        body: pr.title,
        target: { view: 'prThreads', prId: pr.id },
        priority: 'normal',
        tier: 'attention',
      });
    this.deps.inboxChanged?.();
  }
}
