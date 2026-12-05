import { INBOX_KINDS, defaultTiers, tierFor, type InboxTiers } from '@shared/inboxTiers';
import { REVIEW_EFFORTS, type GitHubSettings, type GitHubStatus, type PrRow, type ReviewEffort, type TeamMembers } from '@shared/types';
import type { Notifier } from '../chat/orchestrator';
import type { PrActivity, Repos } from '../db/repos/index';
import { readJsonSetting } from '../lib/jsonSetting';
import type { Tracker } from '../metrics/metrics';
import type { Monitor } from '../platform/monitors';
import { GhError, mapLimit, type GhClient, type GhPrActivity, type GhPrStub, type GhSearchPr, type ReviewRequestInfo } from './client';
import { mergeBadge } from '@shared/mergeBadge';

export function readGitHubSettings(repos: Repos): GitHubSettings {
  const list = (k: string) => {
    try {
      const v = JSON.parse(repos.settings.get(k) ?? '[]') as unknown;
      return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
    } catch {
      return [];
    }
  };
  return {
    teammates: list('github_teammates'),
    teams: list('github_teams'),
    owners: list('github_owners'),
    pollMinutes: Number(repos.settings.get('github_poll_minutes') ?? 3) || 0,
    maxDiffChars: Number(repos.settings.get('github_max_diff_chars') ?? 200000) || 200000,
    inlineDiffChars: Number(repos.settings.get('github_inline_diff_chars') ?? 20000) || 20000,
    followUp: {
      enabled: repos.settings.get('github_followup_enabled') !== '0',
      quietMinutes: Number(repos.settings.get('github_followup_quiet_minutes') ?? 10),
      dailyCap: Number(repos.settings.get('github_followup_daily_cap') ?? 8) || 8,
      reReviewLines: Number(repos.settings.get('github_followup_rereview_lines') ?? 300) || 300,
    },
    reviewMode: repos.settings.get('github_review_mode') === 'diff' ? 'diff' : 'agent',
    reviewRelated: repos.settings.get('github_review_related') !== '0',
    reviewEffort: ((REVIEW_EFFORTS as readonly string[]).includes(repos.settings.get('github_review_effort') ?? '')
      ? repos.settings.get('github_review_effort')
      : 'high') as ReviewEffort,
    includeBots: repos.settings.get('github_include_bots') === '1',
    // Settings › Repos is the home of local checkouts.
    localRepos: repos.codeRepos.localPaths(),
    autoTeammates: repos.settings.get('github_auto_teammates') !== '0',
    starred: list('github_starred'),
    inboxTiers: readInboxTiers(repos),
    starredAttention: repos.settings.get('github_starred_attention') !== '0',
  };
}

/** Per-kind tiers from settings. */
function readInboxTiers(repos: Repos): InboxTiers {
  const tiers = defaultTiers();
  const saved = readJsonSetting<Record<string, unknown> | null>(repos.settings, 'github_inbox_tiers', null);
  if (!saved) return tiers;
  for (const k of INBOX_KINDS) {
    const v = saved[k.kind];
    if (v === 'attention' || v === 'activity' || v === 'off') tiers[k.kind] = v;
  }
  return tiers;
}

/** GitHub search rejects queries over 256 characters. */
export const MAX_QUERY_CHARS = 256;

/**
 * Search queries for one poll; `@me` is resolved to the login so nothing is hardcoded.
 * Teammate authors are OR-combined (`author:a author:b …`) into as few queries as fit.
 */
export function buildQueries(
  login: string,
  s: Pick<GitHubSettings, 'teams' | 'owners'>,
  authors: string[],
): { key: 'mine' | 'requested' | 'teammate' | 'team'; q: string }[] {
  const scope = s.owners.map((o) => `user:${o}`).join(' ');
  const q = (x: string) => `is:pr is:open archived:false ${x}${scope ? ` ${scope}` : ''}`;
  const me = login.toLowerCase();
  const uniq = [...new Map(authors.filter((a) => a.toLowerCase() !== me).map((a) => [a.toLowerCase(), a])).values()].sort((x, y) =>
    x.toLowerCase().localeCompare(y.toLowerCase()),
  );
  const authorQueries: string[] = [];
  let chunk: string[] = [];
  for (const a of uniq) {
    const next = [...chunk, `author:${a}`];
    if (chunk.length && q(next.join(' ')).length > MAX_QUERY_CHARS) {
      authorQueries.push(q(chunk.join(' ')));
      chunk = [`author:${a}`];
    } else chunk = next;
  }
  if (chunk.length) authorQueries.push(q(chunk.join(' ')));
  return [
    { key: 'mine', q: q(`author:${login}`) },
    { key: 'requested', q: q(`review-requested:${login}`) },
    ...authorQueries.map((x) => ({ key: 'teammate' as const, q: x })),
    ...s.teams.map((t) => ({ key: 'team' as const, q: q(`team-review-requested:${t}`) })),
  ];
}

/** Others' PRs that didn't change still get fresh CI and mergeability this often. */
export const DETAILS_TTL_MS = 30 * 60_000;
/** A Refresh click re-fetches PRs active within this window (the PRs list's default filter). */
const MANUAL_ACTIVE_MS = 7 * 86_400_000;
/** At most this many PRs are refreshed per poll only because they went stale. */
export const STALE_PER_POLL = 60;

/** A search hit rebuilt from its stored row (nothing changed on GitHub but what the stub carries). */
export function fromStored(prev: PrRow, stub: GhPrStub, labels: string[]): GhSearchPr {
  return {
    nodeId: stub.nodeId,
    isBot: stub.isBot,
    mergeable: prev.mergeable,
    mergeState: prev.mergeState,
    mergeMethod: prev.mergeMethod,
    repo: stub.repo,
    number: stub.number,
    title: prev.title,
    url: prev.url,
    authorLogin: stub.authorLogin,
    isDraft: stub.isDraft,
    createdAt: prev.createdAt,
    updatedAt: stub.updatedAt,
    reviewDecision: prev.reviewDecision,
    ciState: prev.ciState,
    additions: prev.additions ?? 0,
    deletions: prev.deletions ?? 0,
    changedFiles: prev.changedFiles ?? 0,
    headRef: prev.headRef ?? '',
    baseRef: prev.baseRef ?? '',
    headSha: stub.headSha,
    labels,
  };
}

const MEMBERS_TTL_MS = 12 * 3_600_000;

/**
 * Members of the selected teams, cached in settings for 12 h (and re-fetched when the team
 * selection changes). A failed refresh keeps serving the last good list.
 */
export async function resolveTeamMembers(repos: Repos, gh: GhClient, teams: string[], force = false): Promise<TeamMembers> {
  // A corrupt cache counts as none.
  const stored = readJsonSetting<object>(repos.settings, 'github_team_members', {});
  const cached: TeamMembers & { key?: string } = { members: {}, fetchedAt: null, error: null, ...stored };
  const key = [...teams].sort().join(',');
  const fresh = cached.key === key && cached.fetchedAt !== null && Date.now() - cached.fetchedAt < MEMBERS_TTL_MS;
  if (fresh && !force) return { members: cached.members, fetchedAt: cached.fetchedAt, error: cached.error };
  const members: Record<string, string[]> = {};
  try {
    for (const t of teams) members[t] = (await gh.teamMembers(t)).filter((l) => !/\[bot\]$/.test(l));
    const next = { key, members, fetchedAt: Date.now(), error: null };
    repos.settings.set('github_team_members', JSON.stringify(next));
    return { members, fetchedAt: next.fetchedAt, error: null };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    // Keep only the still-selected teams from the stale cache.
    const stale = Object.fromEntries(Object.entries(cached.members).filter(([t]) => teams.includes(t)));
    return { members: stale, fetchedAt: cached.fetchedAt, error };
  }
}

/** Everyone whose PRs are subscribed: manual teammates, starred, and (optionally) team members. */
export function subscribedAuthors(s: Pick<GitHubSettings, 'teammates' | 'starred' | 'autoTeammates'>, members: TeamMembers): string[] {
  return [...s.teammates, ...s.starred, ...(s.autoTeammates ? Object.values(members.members).flat() : [])];
}

export type PrEventKind =
  | 'pr_approved'
  | 'pr_changes_requested'
  | 'pr_new_comment'
  | 'pr_ci_failed'
  | 'pr_merge_conflict'
  | 'pr_merged'
  | 'pr_closed'
  | 'pr_review_requested'
  | 'pr_review_requested_team'
  | 'pr_new_team_pr'
  | 'pr_ready_to_merge'
  /** My PR seen for the first time (opened since the last poll), not a draft: pipelines' auto-start. Never an Inbox item. */
  | 'pr_opened_by_me'
  /** My draft PR was marked ready for review: pipelines' auto-start. Never an Inbox item. */
  | 'pr_ready_for_review';

/** Events only for subscribers (agents, pipelines); they never become Inbox items. */
const BUS_ONLY: ReadonlySet<PrEventKind> = new Set(['pr_opened_by_me', 'pr_ready_for_review']);

/**
 * One change on a PR. Every event goes to `onEvent` (agents subscribe there); the
 * inbox row it becomes depends on its tier, and bot events are routed to coalesced rows.
 */
export interface PrEvent {
  kind: PrEventKind;
  pr: Pick<PrRow, 'id' | 'repo' | 'number' | 'title'>;
  /** Dedupe marker: the same (pr, kind, marker) never notifies twice. */
  marker: string;
  title: string;
  body: string;
  priority: 'low' | 'normal';
  /** The actor is a bot account: never attention. */
  bot?: boolean;
  /** The PR's author is starred. */
  starred?: boolean;
  /** Bot events: who, and how many comments. */
  actors?: string[];
  count?: number;
}

const DAY = 86_400_000;
const THREADS_TTL_MS = 3_600_000;

type Classified = GhSearchPr & { isMine: boolean; inTeam: boolean; myReviewRequested: boolean };

/**
 * Pure diff of one PR between polls → inbox events. `prev` is the stored row (undefined =
 * first time seen); `activity`/`prevActivity` are reviews+comments (my PRs only).
 */
export function diffPr(args: {
  login: string;
  cur: Classified;
  prev: PrRow | undefined;
  activity: GhPrActivity | undefined;
  prevActivity: PrActivity | null;
  lastPollAt: number | null;
  /** The PR's author is starred (their PRs' approvals and comments are watched too). */
  starred?: boolean;
  /** For a newly requested review: direct vs team, and whether a bot asked. */
  requestInfo?: ReviewRequestInfo;
}): PrEvent[] {
  const { login, cur, prev, activity, prevActivity, lastPollAt, starred = false, requestInfo } = args;
  const ref = `${cur.repo}#${cur.number}`;
  const pr = { id: ref, repo: cur.repo, number: cur.number, title: cur.title };
  const ev = (kind: PrEventKind, marker: string, title: string, body = cur.title, extra: Partial<PrEvent> = {}): PrEvent => ({
    kind,
    pr,
    marker,
    title,
    body,
    priority: 'normal',
    ...(starred ? { starred } : {}),
    ...extra,
  });
  const out: PrEvent[] = [];
  const me = login.toLowerCase();
  const fromOthers = <T extends { author: string | null }>(xs: T[]) => xs.filter((x) => (x.author ?? '').toLowerCase() !== me);

  if (!cur.isMine) {
    // A PR seen for the first time only notifies if it had activity since the last look, so
    // widening what's shown (bots, owners) can't flood the inbox with old requests.
    const freshEnough = !!prev || (lastPollAt !== null && cur.updatedAt >= lastPollAt - 60_000);
    if (cur.myReviewRequested && !prev?.myReviewRequested && freshEnough) {
      // Unknown (lookup failed) counts as direct, so a real request is never hidden.
      const team = !!requestInfo && !requestInfo.direct;
      out.push(
        ev(
          team ? 'pr_review_requested_team' : 'pr_review_requested',
          `requested@${cur.updatedAt}`,
          team ? `Review requested from ${requestInfo!.team ?? 'a team'}: ${ref}` : `Review requested: ${ref}`,
          `${cur.authorLogin ?? 'someone'} · ${cur.title}`,
          requestInfo?.actorIsBot ? { bot: true, actors: [requestInfo.actor ?? 'a bot'] } : {},
        ),
      );
    }
    // Only PRs opened since the last look, so widening team settings doesn't flood the inbox.
    // Drafts are skipped; they announce themselves once marked ready for review.
    const teamCandidate = cur.inTeam && !cur.myReviewRequested && !cur.isDraft;
    if (teamCandidate && !prev && lastPollAt !== null && cur.createdAt >= lastPollAt - 60_000) {
      out.push(ev('pr_new_team_pr', 'opened', `New team PR: ${ref}`, `${cur.authorLogin ?? 'someone'} · ${cur.title}`));
    }
    if (teamCandidate && prev?.isDraft) {
      out.push(ev('pr_new_team_pr', 'ready', `Ready for review: ${ref}`, `${cur.authorLogin ?? 'someone'} · ${cur.title}`));
    }
    // Starred teammates: their PRs' approvals and comments too (people only; bots stay quiet).
    if (starred && prev && activity && prevActivity?.activityAt) {
      const sinceReview = prevActivity.lastReviewAt ?? 0;
      for (const r of fromOthers(activity.reviews)) {
        if (r.submittedAt <= sinceReview || r.isBot) continue;
        if (r.state === 'APPROVED')
          out.push(ev('pr_approved', r.id, `Approved by ${r.author ?? 'someone'}: ${ref}`, `${cur.authorLogin ?? 'someone'} · ${cur.title}`));
      }
      const fresh = fromOthers(activity.comments).filter((c) => c.createdAt > (prevActivity.lastCommentAt ?? 0) && !c.isBot);
      if (fresh.length) {
        const who = [...new Set(fresh.map((c) => c.author ?? 'someone'))];
        out.push(
          ev(
            'pr_new_comment',
            fresh[fresh.length - 1]!.id,
            `${fresh.length} new comment${fresh.length === 1 ? '' : 's'} from ${who.join(', ')}: ${ref}`,
            `${cur.authorLogin ?? 'someone'} · ${cur.title}`,
          ),
        );
      }
    }
    return out;
  }

  // My PR. On first sight only "opened" (for pipelines' auto-start), and only when it was
  // opened since the last poll; that poll records the baseline.
  if (!prev) {
    if (!cur.isDraft && lastPollAt !== null && cur.createdAt >= lastPollAt - 60_000) out.push(ev('pr_opened_by_me', 'opened', `Opened: ${ref}`));
    return out;
  }
  if (prev.isDraft && !cur.isDraft) out.push(ev('pr_ready_for_review', `ready@${cur.updatedAt}`, `Ready for review: ${ref}`));
  if (cur.ciState === 'fail' && prev.ciState !== 'fail') out.push(ev('pr_ci_failed', cur.headSha, `CI failed: ${ref}`));
  if (cur.mergeable === 'CONFLICTING' && prev.mergeable !== 'CONFLICTING') out.push(ev('pr_merge_conflict', cur.headSha, `Merge conflict: ${ref}`));

  // Reviews/comments need a baseline from an earlier activity fetch.
  if (activity && prevActivity?.activityAt) {
    const sinceReview = prevActivity.lastReviewAt ?? 0;
    for (const r of fromOthers(activity.reviews)) {
      if (r.submittedAt <= sinceReview) continue;
      const who = r.author ?? 'someone';
      const bot = r.isBot ? { bot: true, actors: [who] } : {};
      if (r.state === 'APPROVED') out.push(ev('pr_approved', r.id, `Approved by ${who}: ${ref}`, cur.title, bot));
      if (r.state === 'CHANGES_REQUESTED') out.push(ev('pr_changes_requested', r.id, `Changes requested by ${who}: ${ref}`, cur.title, bot));
    }
    const fresh = fromOthers(activity.comments).filter((c) => c.createdAt > (prevActivity.lastCommentAt ?? 0));
    const people = fresh.filter((c) => !c.isBot);
    const bots = fresh.filter((c) => c.isBot);
    if (people.length) {
      const who = [...new Set(people.map((c) => c.author ?? 'someone'))];
      out.push(
        ev('pr_new_comment', people[people.length - 1]!.id, `${people.length} new comment${people.length === 1 ? '' : 's'} from ${who.join(', ')}: ${ref}`),
      );
    }
    if (bots.length) {
      const who = [...new Set(bots.map((c) => c.author ?? 'a bot'))];
      out.push(
        ev('pr_new_comment', bots[bots.length - 1]!.id, `${bots.length} bot comment${bots.length === 1 ? '' : 's'}: ${ref}`, cur.title, {
          bot: true,
          actors: who,
          count: bots.length,
        }),
      );
    }
  }

  // Approved and mergeable (the PR list's merge badge decides): one "ready to merge" item.
  const ready = (p: { reviewDecision: string | null; mergeState: string | null; mergeable: string | null; isDraft: boolean }) =>
    p.reviewDecision === 'APPROVED' && !!mergeBadge({ ...p, closedAt: null })?.canMerge;
  if (ready(cur) && !ready(prev)) out.push(ev('pr_ready_to_merge', `ready@${cur.headSha}`, `Ready to merge: ${ref}`));
  return out;
}

/** Baseline markers from an activity fetch (newest review/comment by anyone). */
export function activityBaseline(a: GhPrActivity): Omit<PrActivity, 'activityAt'> {
  const lastReview = a.reviews.reduce<GhPrActivity['reviews'][number] | null>((m, r) => (!m || r.submittedAt > m.submittedAt ? r : m), null);
  const lastComment = a.comments[a.comments.length - 1] ?? null;
  return {
    commentCount: a.issueCommentCount,
    reviewCommentCount: a.reviewCommentCount,
    lastCommentId: lastComment?.id ?? null,
    lastCommentAt: lastComment?.createdAt ?? null,
    lastReviewId: lastReview?.id ?? null,
    lastReviewAt: lastReview?.submittedAt ?? null,
  };
}

/**
 * Polls GitHub via `gh` for my PRs, PRs requesting my review, and my team's PRs, keeps the
 * prs table current (dedupe by repo#number; unseen rows are closed), and turns changes into
 * inbox items. The very first successful poll only records baselines.
 */
export class GitHubPrMonitor implements Monitor {
  readonly id = 'github-prs';
  private state: GitHubStatus = { ghAvailable: false, loggedIn: false, login: null, detail: null, lastPollAt: null, lastPollError: null, polling: false };
  private current: Promise<void> | null = null;
  private again = false;
  /** Poll stamps strictly increase so "not seen this poll" works even within one millisecond. */
  private lastStamp = 0;

  constructor(
    private readonly deps: {
      repos: Repos;
      gh: GhClient;
      notifySetup(detail: string): void;
      /** What the windows list changed: pull requests, their comment counts, their unread events. */
      onChanged(): void;
      /** A poll started, moved on or ended, and nothing the windows list changed: only `status()` is new. */
      onPolled?(): void;
      notifier?: Notifier;
      tracker?: Pick<Tracker, 'track'>;
      /** Every PR event, before tiering (bot comments included): what agent triggers listen to. */
      onEvent?(e: PrEvent): void;
      /** The repos of every PR this poll found (Settings › Repos fills itself from them). */
      onRepos?(slugs: string[]): void;
    },
  ) {}

  status(): GitHubStatus {
    return { ...this.state };
  }

  /** When each PR's full details were last fetched (in memory: a restart fetches everything once). */
  private readonly detailsAt = new Map<string, number>();

  /**
   * Whether a PR's full details must be fetched this poll. A PR's updatedAt doesn't move when its
   * checks finish or its mergeability changes (the base moved), so beyond new and changed PRs: my
   * PRs every poll, PRs with checks still pending or mergeability unknown, and the rest at least
   * every DETAILS_TTL_MS.
   */
  private needsDetails(stub: GhPrStub, prev: PrRow | null | undefined, login: string, now: number): 'changed' | 'stale' | null {
    if (!prev?.nodeId || prev.updatedAt !== stub.updatedAt || prev.headSha !== stub.headSha || prev.isDraft !== stub.isDraft) return 'changed';
    if ((stub.authorLogin ?? '').toLowerCase() === login.toLowerCase()) return 'changed';
    if (prev.ciState === 'pending' || prev.mergeable === 'UNKNOWN' || !prev.mergeable) return 'changed';
    return now - (this.detailsAt.get(stub.nodeId) ?? 0) > DETAILS_TTL_MS ? 'stale' : null;
  }

  /**
   * Callers during a running poll (manual Refresh, settings change, the timer) share it and
   * trigger one follow-up poll, so the promise resolves on data that reflects their request.
   */
  /**
   * `manual` (the Refresh button, and writes that just changed GitHub): also re-fetch details of every
   * PR active in the last 7 days (what the list shows by default), so badges are current at once.
   */
  poll(opts: { manual?: boolean } = {}): Promise<void> {
    if (opts.manual) this.manualPending = true;
    if (this.current) {
      this.again = true;
      return this.current;
    }
    this.state.polling = true;
    this.announce();
    this.current = (async () => {
      do {
        this.again = false;
        const manual = this.manualPending;
        this.manualPending = false;
        await this.pollOnce(manual);
      } while (this.again);
    })().finally(() => {
      this.current = null;
      this.state.polling = false;
      this.announce();
    });
    return this.current;
  }

  private lastShown: string | null = null;

  /**
   * Tells the windows where a poll is. A poll reports several times (when it starts, when the list
   * is in, after each batch of comment counts, when it ends), and most polls find nothing new. The
   * windows reload the whole list on `onChanged`, so that is sent only when what they list differs
   * from what was last announced; otherwise `onPolled` says that only the status moved.
   */
  private announce(): void {
    const { repos } = this.deps;
    const shown = JSON.stringify([
      repos.prs.listOpen(),
      [...repos.prs.threadCounts()].map(([id, c]) => [id, c.unresolved]),
      [...repos.notifications.openCountsBySource('pr_', Date.now())],
    ]);
    if (shown === this.lastShown) {
      this.deps.onPolled?.();
      return;
    }
    this.lastShown = shown;
    this.deps.onChanged();
  }

  private manualPending = false;

  private async pollOnce(manual = false): Promise<void> {
    const { repos, gh } = this.deps;
    // Anything Brian changed locally after this moment (merge, close, push) is newer than
    // what this poll's searches return.
    const pollStartedAt = Date.now();
    let login: string;
    try {
      login = await gh.login();
      this.state = { ...this.state, ghAvailable: true, loggedIn: true, login, detail: null };
    } catch (e) {
      const ge = e instanceof GhError ? e : new GhError('other', String(e));
      this.state = {
        ...this.state,
        ghAvailable: ge.kind !== 'missing',
        loggedIn: false,
        login: null,
        detail: ge.message,
        lastPollAt: Date.now(),
        lastPollError: ge.kind === 'other' ? ge.message : null,
      };
      if (ge.kind !== 'other') this.deps.notifySetup(ge.message);
      return;
    }

    const settings = readGitHubSettings(repos);
    const members =
      settings.autoTeammates && settings.teams.length ? await resolveTeamMembers(repos, gh, settings.teams) : { members: {}, fetchedAt: null, error: null };
    const seen = new Map<string, { pr: GhSearchPr; keys: Set<string> }>();
    try {
      // Light searches (ids, update time, head; 100 a page, three at a time), then full details only
      // for PRs that need them (needsDetails); the rest reuse their stored row.
      const stubs = new Map<string, { stub: GhPrStub; keys: Set<string> }>();
      const queries = buildQueries(login, settings, subscribedAuthors(settings, members));
      const results = await mapLimit(queries, 3, async ({ key, q }) => ({ key, list: await gh.searchPrStubs(q) }));
      for (const { key, list } of results) {
        for (const stub of list) {
          // Bot PRs (Dependabot, Renovate, …) are dropped unless opted in: not stored, no
          // notifications, no API spent on their details or comment counts.
          if (stub.isBot && !settings.includeBots) continue;
          const id = `${stub.repo}#${stub.number}`;
          const entry = stubs.get(id) ?? { stub, keys: new Set<string>() };
          entry.keys.add(key);
          stubs.set(id, entry);
        }
      }
      const fetchedAt = Date.now();
      const reasons = [...stubs].map(([id, { stub }]) => {
        const why = this.needsDetails(stub, repos.prs.get(id), login, fetchedAt);
        // A Refresh click: everything the list shows by default is fetched fresh.
        return { nodeId: stub.nodeId, why: manual && why !== 'changed' && fetchedAt - stub.updatedAt < MANUAL_ACTIVE_MS ? ('changed' as const) : why };
      });
      // Stale-only refreshes are spread over polls (oldest first), so they don't all land on one poll.
      const stale = reasons
        .filter((r) => r.why === 'stale')
        .sort((a, b) => (this.detailsAt.get(a.nodeId) ?? 0) - (this.detailsAt.get(b.nodeId) ?? 0))
        .slice(0, STALE_PER_POLL);
      const need = [...reasons.filter((r) => r.why === 'changed').map((r) => r.nodeId), ...stale.map((r) => r.nodeId)];
      const details = need.length ? await gh.prSnapshots(need) : new Map<string, GhSearchPr>();
      for (const nodeId of details.keys()) this.detailsAt.set(nodeId, fetchedAt);
      for (const [id, { stub, keys }] of stubs) {
        const prev = repos.prs.get(id);
        const pr = details.get(stub.nodeId) ?? (prev ? fromStored(prev, stub, repos.prs.labels(id)) : null);
        if (pr) seen.set(id, { pr, keys });
      }
    } catch (e) {
      // Keep the last good snapshot; don't close rows or raise events on a failed poll.
      this.state = { ...this.state, lastPollAt: Date.now(), lastPollError: e instanceof Error ? e.message : String(e) };
      return;
    }

    this.deps.onRepos?.([...new Set([...seen.values()].map((e) => e.pr.repo))]);
    const baselineAt = Number(repos.settings.get('github_baseline_at') || 0) || null;
    const lastPollAt = Number(repos.settings.get('github_last_poll_at') || 0) || null;
    const now = (this.lastStamp = Math.max(Date.now(), this.lastStamp + 1));
    let pollError: string | null = null;

    // Classify and snapshot the previous state before writing.
    const rows = [...seen].map(([id, { pr, keys }]) => {
      const isMine = (pr.authorLogin ?? '').toLowerCase() === login.toLowerCase();
      const cur: Classified = { ...pr, isMine, inTeam: !isMine && (keys.has('teammate') || keys.has('team')), myReviewRequested: keys.has('requested') };
      return { id, cur, prev: repos.prs.get(id) ?? undefined, prevActivity: repos.prs.activity(id) };
    });

    // Reviews/comments only for my PRs whose updatedAt advanced (or never fetched).
    // Reviews/comments for my PRs and starred teammates' PRs whose updatedAt advanced (or never fetched).
    const starredSet = new Set(settings.starred.map((x) => x.toLowerCase()));
    const isStarred = (c: Classified) => !c.isMine && starredSet.has((c.authorLogin ?? '').toLowerCase());
    const needActivity = rows.filter(
      (r) => (r.cur.isMine || isStarred(r.cur)) && (!r.prev || !r.prevActivity?.activityAt || r.cur.updatedAt > r.prev.updatedAt),
    );
    let activity = new Map<string, GhPrActivity>();
    if (needActivity.length) {
      try {
        activity = await gh.prActivity(needActivity.map((r) => r.cur.nodeId));
      } catch (e) {
        pollError = `Activity lookup failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    // Newly requested reviews: direct or via a team, and did a bot ask? (Rare; one batched call.)
    let requests = new Map<string, ReviewRequestInfo>();
    const newlyRequested = rows.filter((r) => !r.cur.isMine && r.cur.myReviewRequested && !r.prev?.myReviewRequested);
    if (baselineAt && newlyRequested.length) {
      try {
        requests = await gh.reviewRequestInfo(
          newlyRequested.map((r) => r.cur.nodeId),
          login,
        );
      } catch (e) {
        pollError ??= `Review-request lookup failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    const events: PrEvent[] = [];
    let resolved = 0;
    // One transaction for the whole list: a poll writes four statements per pull request, and
    // committing each on its own costs more than the writes do.
    repos.transaction(() => {
      for (const r of rows) {
        // No awaits in this loop, so this check can't race a merge/close/push handler.
        const local = repos.prs.localChangeAt(r.id);
        if (local !== null && local >= pollStartedAt) {
          repos.prs.touchSeen(r.id, now);
          continue;
        }
        const act = activity.get(r.cur.nodeId);
        if (baselineAt) {
          events.push(
            ...diffPr({
              login,
              cur: r.cur,
              prev: r.prev,
              activity: act,
              prevActivity: r.prevActivity,
              lastPollAt,
              starred: isStarred(r.cur),
              requestInfo: requests.get(r.cur.nodeId),
            }),
          );
        }
        // Auto-resolve on state change: a new head clears CI and
        // conflict rows; a review request that went away (submitted or withdrawn) clears its row.
        if (r.prev && baselineAt) {
          let n = 0;
          if (r.prev.headSha && r.cur.headSha !== r.prev.headSha) n += repos.notifications.resolveKinds(r.id, ['pr_ci_failed', 'pr_merge_conflict']);
          if (r.prev.myReviewRequested && !r.cur.myReviewRequested)
            n += repos.notifications.resolveKinds(r.id, ['pr_review_requested', 'pr_review_requested_team']);
          if (n) resolved += n;
        }
        const pr = r.cur;
        repos.prs.upsert(
          {
            id: r.id,
            repo: pr.repo,
            number: pr.number,
            title: pr.title,
            url: pr.url,
            authorLogin: pr.authorLogin,
            authorIsBot: pr.isBot,
            isMine: pr.isMine,
            inTeam: pr.inTeam,
            isDraft: pr.isDraft,
            reviewDecision: pr.reviewDecision,
            myReviewRequested: pr.myReviewRequested,
            ciState: pr.ciState,
            additions: pr.additions,
            deletions: pr.deletions,
            changedFiles: pr.changedFiles,
            headRef: pr.headRef,
            baseRef: pr.baseRef,
            headSha: pr.headSha,
            mergeable: pr.mergeable,
            mergeState: pr.mergeState,
            mergeMethod: pr.mergeMethod,
            nodeId: pr.nodeId,
            createdAt: pr.createdAt,
            updatedAt: pr.updatedAt,
          },
          now,
        );
        repos.prs.setNodeAndMergeable(r.id, pr.nodeId, pr.mergeable);
        repos.prs.setLabels(r.id, pr.labels ?? []);
        if (act) repos.prs.setActivity(r.id, activityBaseline(act), now);
      }
    });

    // PRs that left the open set. Others' PRs (merged, closed, or no longer requested of me):
    // their rows are done. Mine: merged or closed (informational, fades after 24 h).
    const left = repos.prs.closeUnseen(now);
    for (const p of left) if (!p.isMine && baselineAt) resolved += repos.notifications.resolveBySource(p.id, 'pr_');
    const gone = left.filter((p) => p.isMine && p.nodeId);
    if (gone.length && baselineAt) {
      try {
        const finals = await gh.prActivity(gone.map((p) => p.nodeId!));
        for (const p of gone) {
          const f = finals.get(p.nodeId!);
          if (!f || f.state === 'OPEN') continue;
          const merged = f.state === 'MERGED';
          repos.prs.setFinalState(p.id, merged ? 'merged' : 'closed');
          // Merged or closed: everything about the PR is done.
          resolved += repos.notifications.resolveBySource(p.id, 'pr_');
          events.push({
            kind: merged ? 'pr_merged' : 'pr_closed',
            pr: p,
            marker: 'final',
            title: `${merged ? 'Merged' : 'Closed'}: ${p.repo}#${p.number}`,
            body: p.title,
            priority: 'low',
          });
        }
      } catch {
        /* informational only */
      }
    }

    // Unresolved review-thread counts: my PRs every poll (resolving a thread may not move
    // updatedAt), others when they changed or hourly. Shown in the PRs table.
    this.announce();
    const counts = repos.prs.threadCounts();
    const stale = rows.filter((r) => {
      const c = counts.get(r.id);
      return r.cur.isMine || !c?.checkedAt || !r.prev || r.cur.updatedAt > r.prev.updatedAt || now - c.checkedAt > THREADS_TTL_MS;
    });
    // Mine and never-checked PRs first (a table of "not checked yet" is useless), then the rest;
    // the table refreshes after each batch instead of only when the whole poll ends.
    const first = stale.filter((r) => r.cur.isMine || !counts.get(r.id)?.checkedAt);
    const rest = stale.filter((r) => !first.includes(r));
    for (const batch of [first, rest]) {
      if (!batch.length) continue;
      try {
        await this.refreshCounts(batch.map((r) => r.id));
      } catch (e) {
        pollError ??= `Unresolved-comment counts failed: ${e instanceof Error ? e.message : String(e)}`;
      }
      this.announce();
    }

    for (const e of events) this.raise(e, now, settings);
    if (events.length || resolved) this.deps.notifier?.changed?.();
    if (!baselineAt) repos.settings.set('github_baseline_at', String(now));
    repos.settings.set('github_last_poll_at', String(now));
    this.state = { ...this.state, lastPollAt: now, lastPollError: pollError };
  }

  /** Re-checks unresolved review threads for these PRs (also used right after actions run). */
  async refreshCounts(prIds: string[]): Promise<void> {
    const { repos, gh } = this.deps;
    const byNode = new Map<string, string>();
    for (const id of prIds) {
      const nodeId = repos.prs.get(id)?.nodeId;
      if (nodeId) byNode.set(nodeId, id);
    }
    if (!byNode.size) return;
    const counts = await gh.unresolvedCounts([...byNode.keys()]);
    const at = Date.now();
    const before = repos.prs.threadCounts();
    let resolved = 0;
    repos.transaction(() => {
      for (const [nodeId, n] of counts) {
        const id = byNode.get(nodeId)!;
        repos.prs.setUnresolved(id, n, at);
        // Every thread resolved: the comment rows about this PR are done.
        const was = before.get(id)?.unresolved;
        if (n === 0 && was !== null && was !== undefined && was > 0) resolved += repos.notifications.resolveKinds(id, ['pr_new_comment', 'pr_bot_comments']);
      }
    });
    if (resolved) this.deps.notifier?.changed?.();
  }

  /**
   * Every event goes to onEvent (agent triggers); the inbox gets it at its tier. Bot
   * comments on my PRs coalesce into one open row per PR; bot reviews keep one row per
   * (PR, reviewer) updated in place and never re-raised.
   */
  private raise(e: PrEvent, now: number, s: GitHubSettings): void {
    this.deps.onEvent?.(e);
    const { repos, notifier } = this.deps;
    if (!notifier || BUS_ONLY.has(e.kind)) return;
    if (e.bot && e.kind === 'pr_new_comment') return this.botComments(e, s);
    if (e.bot && (e.kind === 'pr_approved' || e.kind === 'pr_changes_requested')) return this.botReview(e, s);
    const tier = tierFor(s.inboxTiers, e.kind, { starred: e.starred, starredAttention: s.starredAttention, bot: e.bot });
    if (tier === 'off') return;
    const created = notifier.notify({
      sourceKind: e.kind,
      sourceId: e.pr.id,
      dedupeKey: `${e.pr.id}|${e.kind}|${e.marker}`,
      title: e.title,
      body: e.body,
      target: { view: 'prs', prId: e.pr.id },
      priority: e.priority,
      autoResolveAt: e.priority === 'low' ? now + DAY : null,
      tier,
    });
    if (created) this.deps.tracker?.track('pr_notification', { refKind: 'pr', refId: e.pr.id, meta: { kind: e.kind, tier } });
    // "Ready to merge" replaces the approval rows it came from.
    if (created && e.kind === 'pr_ready_to_merge') repos.notifications.resolveKinds(e.pr.id, ['pr_approved', 'pr_bot_review']);
  }

  private botComments(e: PrEvent, s: GitHubSettings): void {
    const { repos, notifier } = this.deps;
    const tier = tierFor(s.inboxTiers, 'pr_bot_comments');
    if (tier === 'off' || !notifier) return;
    const ref = `${e.pr.repo}#${e.pr.number}`;
    const open = repos.notifications.findOpen('pr_bot_comments', e.pr.id);
    const prev = (open?.meta ?? {}) as { count?: number; bots?: string[] };
    const count = (prev.count ?? 0) + (e.count ?? 1);
    const bots = [...new Set([...(prev.bots ?? []), ...(e.actors ?? [])])];
    const title = `${count} bot comment${count === 1 ? '' : 's'} awaiting comment review: ${ref}`;
    const body = `${bots.join(', ')} · ${e.pr.title}`;
    if (open) {
      repos.notifications.updateInPlace(open.id, { title, body, meta: { count, bots } });
      return;
    }
    const created = notifier.notify({
      sourceKind: 'pr_bot_comments',
      sourceId: e.pr.id,
      dedupeKey: `${e.pr.id}|pr_bot_comments|${e.marker}`,
      title,
      body,
      target: { view: 'prs', prId: e.pr.id },
      tier,
      meta: { count, bots },
    });
    if (created) this.deps.tracker?.track('pr_notification', { refKind: 'pr', refId: e.pr.id, meta: { kind: 'pr_bot_comments', tier } });
  }

  private botReview(e: PrEvent, s: GitHubSettings): void {
    const { repos, notifier } = this.deps;
    const tier = tierFor(s.inboxTiers, 'pr_bot_review');
    if (tier === 'off' || !notifier) return;
    const reviewer = e.actors?.[0] ?? 'a bot';
    const key = `${e.pr.id}|pr_bot_review|${reviewer.toLowerCase()}`;
    const existing = repos.notifications.byDedupeKey(key);
    if (existing) {
      // Re-approvals on every push update the same row; a row you've seen stays seen.
      repos.notifications.updateInPlace(existing.id, { title: e.title, body: e.body });
      return;
    }
    const created = notifier.notify({
      sourceKind: 'pr_bot_review',
      sourceId: e.pr.id,
      dedupeKey: key,
      title: e.title,
      body: e.body,
      target: { view: 'prs', prId: e.pr.id },
      priority: 'low',
      tier,
    });
    if (created) this.deps.tracker?.track('pr_notification', { refKind: 'pr', refId: e.pr.id, meta: { kind: 'pr_bot_review', tier } });
  }
}
