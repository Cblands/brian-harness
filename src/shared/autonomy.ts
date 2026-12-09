/**
 * The autonomy dial: how far Brian may go on its own for each kind of
 * write. Levels are ordered; enforcement lives in src/main/autonomy.ts.
 */
export const AUTONOMY_LEVELS = ['observe', 'propose', 'act_with_approval', 'act_and_report'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const AUTONOMY_LABELS: Record<AutonomyLevel, { label: string; explain: string }> = {
  observe: { label: 'Observe', explain: 'Read only. Brian never creates this action; its buttons are hidden.' },
  propose: { label: 'Propose', explain: 'Brian drafts the action as a proposal in the Inbox; it cannot run from the app.' },
  act_with_approval: {
    label: 'Act with approval',
    explain: 'Runs after you approve it. Brian asks in a dialog of its own, and your yes there is the approval.',
  },
  act_and_report: { label: 'Act and report', explain: 'Runs immediately without asking; an Inbox item reports what was done.' },
};

export function autonomyRank(level: AutonomyLevel): number {
  return AUTONOMY_LEVELS.indexOf(level);
}

export function isAutonomyLevel(v: unknown): v is AutonomyLevel {
  return typeof v === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(v);
}

/** The lower of two levels (agents and pipeline stages may only lower a task kind's level). */
export function minLevel(a: AutonomyLevel, b: AutonomyLevel): AutonomyLevel {
  return autonomyRank(a) <= autonomyRank(b) ? a : b;
}

/**
 * Every write-capable task kind. Kinds for integrations Brian does not have yet (Slack, Gmail,
 * Jira) are seeded at observe so the Autonomy page is complete; `placeholder` marks them.
 * MCP tools marked as writes add `mcp.<server>.<tool>` kinds at runtime.
 */
export const TASK_KINDS = [
  { kind: 'github.pr_review_post', integration: 'github', label: 'Post a review on a teammate’s PR', def: 'observe' },
  { kind: 'github.comment_actions', integration: 'github', label: 'Reply to and resolve review threads on my PR', def: 'observe' },
  { kind: 'github.thread_reply', integration: 'github', label: 'Reply in threads from reviews I posted on teammates’ PRs', def: 'observe' },
  {
    kind: 'github.thread_resolve',
    integration: 'github',
    label: 'Resolve threads from reviews I posted once Brian verified the fix in the code (on its own at Act and report)',
    def: 'observe',
  },
  { kind: 'github.pr_approve', integration: 'github', label: 'Approve a teammate’s PR with no comment (the end of a review follow-up)', def: 'observe' },
  { kind: 'github.merge', integration: 'github', label: 'Merge my PR', def: 'observe' },
  { kind: 'github.close', integration: 'github', label: 'Close my PR', def: 'observe' },
  { kind: 'github.push', integration: 'github', label: 'Push a local commit (conflict resolution, pipeline fixes) to my PR branch', def: 'observe' },
  {
    kind: 'github.open_pr',
    integration: 'github',
    label: 'Open a draft PR with a fix for an alert or the work for an issue (pushes a new branch)',
    def: 'observe',
  },
  {
    kind: 'code.run',
    integration: 'code',
    label:
      'Run a repository’s setup, test and lint commands on this Mac (in a sandbox: no home folder, no network after setup; off at Observe, on at any other level)',
    def: 'observe',
  },
  { kind: 'brain.write', integration: 'brain', label: 'Save a note to the brain (local only)', def: 'observe' },
  {
    kind: 'skills.use',
    integration: 'skills',
    label: 'Use skills in chats and agents (on Claude Code this also turns on its skill and file tools, limited to the chat’s attachments folder)',
    def: 'observe',
  },
  { kind: 'slack.post', integration: 'slack', label: 'Post a Slack reply', def: 'observe', placeholder: true },
  { kind: 'gmail.label', integration: 'gmail', label: 'Label an email', def: 'observe', placeholder: true },
  { kind: 'gmail.send', integration: 'gmail', label: 'Send an email', def: 'observe', placeholder: true },
  { kind: 'opsgenie.ack', integration: 'opsgenie', label: 'Acknowledge an OpsGenie alert', def: 'observe' },
  { kind: 'opsgenie.note', integration: 'opsgenie', label: 'Add a note to an OpsGenie alert', def: 'observe' },
  {
    kind: 'opsgenie.auto_ack',
    integration: 'opsgenie',
    label: 'Acknowledge my alerts automatically while I’m on call (as soon as a poll sees them; OpsGenie escalates after 5 minutes)',
    def: 'observe',
  },
  {
    kind: 'opsgenie.close',
    integration: 'opsgenie',
    label: 'Close an OpsGenie alert (investigations propose it only for noise, when the runbook allows)',
    def: 'observe',
  },
  { kind: 'jira.comment', integration: 'jira', label: 'Comment on a Jira ticket', def: 'observe', placeholder: true },
  { kind: 'jira.transition', integration: 'jira', label: 'Transition a Jira ticket', def: 'observe', placeholder: true },
] as const satisfies readonly { kind: string; integration: string; label: string; def: AutonomyLevel; placeholder?: boolean }[];

export interface TaskTypeInfo {
  kind: string;
  integration: string;
  label: string;
  autonomy: AutonomyLevel;
  /** No executor yet. */
  placeholder: boolean;
  updatedAt: number;
}
