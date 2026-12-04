import { priorityRank, type AlertPriority } from './oncall';

/**
 * Agents: a prompt plus persona, account/model, tools and skills, run on a
 * cron schedule, on an event, or by hand. Events come from the GitHub monitor and the on-call
 * monitor.
 */
export const AGENT_EVENTS = [
  { event: 'pr.review_requested', label: 'My review was requested on a PR' },
  { event: 'pr.new_team_pr', label: 'A teammate opened a PR (or marked it ready)' },
  { event: 'pr.approved', label: 'My PR (or a starred teammate’s) was approved' },
  { event: 'pr.changes_requested', label: 'Changes were requested on my PR' },
  { event: 'pr.new_comment', label: 'New comments on my PR (bots included)' },
  { event: 'pr.ci_failed', label: 'CI failed on my PR' },
  { event: 'pr.merge_conflict', label: 'My PR has a merge conflict' },
  { event: 'pr.merged', label: 'My PR was merged' },
  { event: 'pr.closed', label: 'My PR was closed' },
  { event: 'pr.opened_by_me', label: 'I opened a PR (not a draft)' },
  { event: 'pr.ready_for_review', label: 'My draft PR was marked ready for review' },
  { event: 'alert.opened', label: 'An OpsGenie alert of mine opened' },
  { event: 'alert.updated', label: 'An alert of mine changed' },
  { event: 'alert.acked', label: 'An alert of mine was acknowledged' },
  { event: 'alert.closed', label: 'An alert of mine was closed' },
  { event: 'alert.escalated', label: 'An alert of mine was raised to a higher priority' },
] as const;

export type AgentEventName = (typeof AGENT_EVENTS)[number]['event'];

export interface AgentEventFilter {
  /** Repo globs, e.g. "acme/*" (empty = any). */
  repos?: string[];
  /** PR author logins (empty = any). */
  authors?: string[];
  /** Any of these labels (empty = any). */
  labels?: string[];
  /** Alert events: only this priority or higher (e.g. "P3" = P1–P3). */
  maxPriority?: AlertPriority;
}

export type AgentTrigger =
  { kind: 'cron'; expr: string; tz: string | null } | { kind: 'event'; event: AgentEventName; filter: AgentEventFilter } | { kind: 'manual' };

/**
 * What a run does: one model turn (default), start the existing PR review job for the event's
 * PR, or investigate the event's alert.
 */
export type AgentAction = 'turn' | 'pr_review' | 'investigate' | 'consolidate' | 'brief' | 'eod';
export const AGENT_ACTIONS: readonly AgentAction[] = ['turn', 'pr_review', 'investigate', 'consolidate', 'brief', 'eod'];

export interface Agent {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AgentTrigger;
  prompt: string;
  personaId: string | null;
  providerId: string | null;
  accountId: string | null;
  modelId: string | null;
  /** Registry tool names the agent may call. */
  tools: string[];
  /** Skill ids. */
  skills: string[];
  /** Skips the approval click at Act with approval; never raises a task kind's level. */
  trusted: boolean;
  action: AgentAction;
  /** auto: relevant brain notes are added to each run's prompt; off: none. */
  context: AgentContextMode;
  seedKey: string | null;
  conversationId: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type AgentContextMode = 'auto' | 'off';

export type AgentInput = Omit<Agent, 'id' | 'seedKey' | 'conversationId' | 'lastRunAt' | 'nextRunAt' | 'createdAt' | 'updatedAt' | 'context'> & {
  context?: AgentContextMode;
};

/** A bus event as an agent sees it (the payload is rendered into its prompt). */
export interface BrianEvent {
  name: AgentEventName;
  at: number;
  /** Dedupe marker from the source (same event never runs an agent twice). */
  key: string;
  title: string;
  payload: {
    prId?: string;
    repo?: string;
    number?: number;
    prTitle?: string;
    url?: string;
    author?: string | null;
    labels?: string[];
    isMine?: boolean;
    bot?: boolean;
    actors?: string[];
    direct?: boolean;
    detail?: string;
    /** Alert events. */
    alertId?: string;
    incidentId?: string;
    tinyId?: string | null;
    alias?: string | null;
    priority?: AlertPriority;
    previousPriority?: AlertPriority;
    tags?: string[];
    source?: string | null;
    acknowledgedBy?: string | null;
  };
}

export type AgentRunTrigger = { kind: 'cron'; at: number } | { kind: 'event'; event: BrianEvent } | { kind: 'manual' };

export interface AgentRun {
  id: string;
  agentId: string;
  trigger: AgentRunTrigger;
  processId: string | null;
  conversationId: string | null;
  messageId: string | null;
  status: 'pending' | 'running' | 'done' | 'error' | 'stopped';
  needsAttention: boolean;
  summary: string | null;
  errorText: string | null;
  startedAt: number;
  finishedAt: number | null;
  seenAt: number | null;
}

export function triggerSummary(t: AgentTrigger): string {
  if (t.kind === 'manual') return 'Manual only';
  if (t.kind === 'cron') return `Cron ${t.expr}${t.tz ? ` (${t.tz})` : ''}`;
  const label = AGENT_EVENTS.find((e) => e.event === t.event)?.label ?? t.event;
  const parts = [
    t.filter.maxPriority ? `${t.filter.maxPriority} or higher` : '',
    t.filter.repos?.length ? `repos ${t.filter.repos.join(', ')}` : '',
    t.filter.authors?.length ? `authors ${t.filter.authors.join(', ')}` : '',
    t.filter.labels?.length ? `labels ${t.filter.labels.join(', ')}` : '',
  ].filter(Boolean);
  return `On: ${label}${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
}

/** Glob where * matches any run of characters; case-insensitive. */
export function globMatch(glob: string, value: string): boolean {
  const re = new RegExp(
    `^${glob
      .split('*')
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  );
  return re.test(value);
}

/** Whether an event passes an agent's filter (every non-empty list must match). */
export function filterMatches(f: AgentEventFilter, e: BrianEvent): boolean {
  const p = e.payload;
  if (f.repos?.length && !(p.repo && f.repos.some((g) => globMatch(g.trim(), p.repo!)))) return false;
  if (f.authors?.length && !(p.author && f.authors.some((a) => a.trim().toLowerCase() === p.author!.toLowerCase()))) return false;
  if (f.labels?.length && !(p.labels ?? []).some((l) => f.labels!.some((x) => x.trim().toLowerCase() === l.toLowerCase()))) return false;
  if (f.maxPriority && !(p.priority && priorityRank(p.priority) <= priorityRank(f.maxPriority))) return false;
  return true;
}
