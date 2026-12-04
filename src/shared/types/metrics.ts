/**
 * App activity events, grouped by the area that emits them. Every kind is listed
 * up front so the Metrics view renders zero-state rows from day one.
 */
export const APP_EVENT_KINDS = {
  chat: ['chat_turn', 'account_failover', 'model_switch', 'conversation_created', 'persona_used', 'search_run', 'budget_alert'],
  /** Onboarding wizard: step meta {step, outcome: done|skipped|test_ok|test_failed}; finished meta {connected, elapsedMs}. */
  setup: ['onboarding_step', 'onboarding_finished'],
  agents: ['agent_run', 'proposal_created', 'proposal_approved', 'proposal_rejected', 'mcp_tool_call', 'skill_used', 'skill_created', 'models_refreshed'],
  pipelines: ['pipeline_run', 'pipeline_stage', 'finding_confirmed', 'finding_dismissed', 'fix_cycle', 'pipeline_converged', 'pipeline_gave_up'],
  brain: [
    'brain_note_created',
    'brain_retrieval',
    'context_trimmed',
    'brain_embedded',
    'digest_refreshed',
    'episodic_written',
    'exemplar_captured',
    'consolidation_run',
    'profile_suggestion_applied',
  ],
  comms: [
    'slack_thread_flagged',
    'slack_draft_created',
    'slack_draft_sent_unedited',
    'slack_draft_sent_edited',
    'email_categorized',
    'email_labeled',
    'brief_generated',
  ],
  oncall: ['alert_flagged', 'alert_investigated', 'alert_acked', 'investigation_time_to_finding_ms', 'runbook_matched', 'fix_planned', 'fix_pr_opened'],
  code: [
    'pr_opened',
    'pr_notification',
    'pr_comment_review_drafted',
    'pr_conflicts_resolved',
    'pr_merged_by_me',
    'pr_closed_by_me',
    'pr_review_drafted',
    'pr_review_opened',
    'pr_review_posted',
    'review_comment_addressed',
    'ticket_picked_up',
  ],
} as const;

export type AppEventKind = (typeof APP_EVENT_KINDS)[keyof typeof APP_EVENT_KINDS][number];
export const ALL_APP_EVENT_KINDS: readonly AppEventKind[] = Object.values(APP_EVENT_KINDS).flat();

export interface MetricsTile {
  key:
    | 'days_active'
    | 'chat_turns'
    | 'drafts_created'
    | 'prs_opened'
    | 'prs_reviewed'
    | 'alerts_investigated'
    | 'time_to_finding'
    | 'verdict_mix'
    | 'review_precision';
  label: string;
  value: number;
  /** Shown instead of the number when set (e.g. "67%", or "—" with no data yet). */
  display?: string;
  /** Hover text explaining the number. */
  hint?: string;
}

export interface MetricsKindRow {
  kind: AppEventKind;
  area: keyof typeof APP_EVENT_KINDS;
  count: number;
  /** 12 equal time buckets across the range, oldest first. */
  buckets: number[];
}

export interface MetricsDerived {
  daysActivePerWeek: number | null;
  /** sent_unedited / (sent_unedited + sent_edited). */
  draftAcceptanceRate: number | null;
  medianTimeToFirstFindingMs: number | null;
  proposals: { approved: number; rejected: number } | null;
  /** Validator verdicts: confirmed / (confirmed + dismissed). */
  reviewPrecision: number | null;
  /** Pipeline runs that converged vs gave up, and fix cycles started. */
  pipelines: { converged: number; gaveUp: number; fixCycles: number } | null;
  /** Investigation verdicts: verdict → count. */
  verdicts: Record<string, number> | null;
}

export interface MetricsBreakdownRow {
  key: string;
  label: string;
  chatTurns: number;
  agentRuns: number;
}

export interface MetricsSummary {
  from: number;
  to: number;
  tiles: MetricsTile[];
  kinds: MetricsKindRow[];
  derived: MetricsDerived;
  breakdowns: { provider: MetricsBreakdownRow[]; account: MetricsBreakdownRow[]; model: MetricsBreakdownRow[] };
}
