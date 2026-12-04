import { minLevel, type AutonomyLevel } from './autonomy';

/**
 * PR pipelines on my own PRs: review → validate (N passes) → apply
 * confirmed fixes → watch CI and comments → validate again → human gate. Merge stays a
 * separate, approved action.
 */
export const STAGE_KINDS = ['review', 'apply', 'ci_watch', 'comments', 'gate'] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export const STAGE_LABELS: Record<StageKind, { label: string; explain: string }> = {
  review: { label: 'Review', explain: 'Reviews the PR, then validator passes confirm or dismiss each finding (with the repo and, if configured, its tests).' },
  apply: {
    label: 'Apply fixes',
    explain: 'A coding agent fixes the confirmed findings in a worktree of the PR branch, runs the tests, commits; pushing is a proposal.',
  },
  ci_watch: { label: 'Watch CI', explain: 'Waits for the PR’s checks; on failure a coding agent fixes them from the failing logs (push is a proposal).' },
  comments: {
    label: 'Comments',
    explain: 'Drafts replies to unresolved review threads (proposals); threads that need a code change go to the next fix cycle.',
  },
  gate: { label: 'Gate', explain: 'Stops for you with a message. The default pipeline ends here: ready to merge? Merge itself stays a separate proposal.' },
};

/** One review pass. Pass 1 of a review stage reviews; later passes validate the previous pass's findings. */
export interface ReviewPass {
  personaId: string | null;
  providerId: string | null;
  accountId: string | null;
  modelId: string | null;
}

export interface StageParams {
  /** review: explicit passes (missing ones use the stage's persona/model). */
  passes?: ReviewPass[];
  /** review: how many passes at most (default 2). */
  maxPasses?: number;
  /** review: stop once a validator pass adds no new confirmed finding (default true). */
  stopWhenNoNewConfirmed?: boolean;
  /** review: validator passes only, on the current diff (the pipeline's final check). */
  validatorOnly?: boolean;
  /** gate: what the gate asks. */
  message?: string;
  /** gate: the highest level a merge proposed at this gate may run at (default act_with_approval). */
  mergeLevel?: AutonomyLevel;
  /** ci_watch: give up waiting for checks after this many minutes (default 60). */
  timeoutMinutes?: number;
}

export interface PipelineStage {
  kind: StageKind;
  /** null = the stage kind's built-in persona. */
  personaId: string | null;
  /** null = pick (see `diversity`). */
  providerId: string | null;
  accountId: string | null;
  modelId: string | null;
  /** Lowers (never raises) the autonomy level of writes this stage proposes. */
  autonomyOverride: AutonomyLevel | null;
  /** Wait for your approval before this stage starts. */
  pause: boolean;
  /** Extra registry tools for model turns in this stage. */
  tools: string[];
  skills: string[];
  params: StageParams;
}

export interface Pipeline {
  id: string;
  name: string;
  isDefault: boolean;
  stages: PipelineStage[];
  /** apply → ci_watch → review loops (and CI fix attempts) before the run pauses for a human. */
  maxFixCycles: number;
  /** Start on my PRs when the monitor first sees them (or they leave draft). */
  autoStart: boolean;
  /** Stages without an explicit model pick a different provider/model from the previous stage. */
  diversity: boolean;
  /** Pause the run once its model spend reaches this (USD); null = no limit. */
  budgetUsd: number | null;
  createdAt: number;
  updatedAt: number;
}

export type PipelineInput = Omit<Pipeline, 'id' | 'isDefault' | 'createdAt' | 'updatedAt'>;

export const PIPELINE_RUN_STATUSES = ['running', 'paused', 'waiting_approval', 'done', 'failed', 'stopped'] as const;
export type PipelineRunStatus = (typeof PIPELINE_RUN_STATUSES)[number];

export type FindingVerdict = 'confirmed' | 'dismissed' | 'modified' | 'unvalidated';

/** A review finding as it moves through the pipeline. */
export interface Finding {
  /** F1… from the reviewer, N1… new from a validator, C1… from review comments, CI for checks. */
  id: string;
  severity: string | null;
  path: string | null;
  line: number | null;
  body: string;
  verdict: FindingVerdict;
  reason: string | null;
  proposedFix: string | null;
  /** Found by a validator rather than the reviewer. */
  isNew: boolean;
  source: 'review' | 'comment' | 'ci';
}

/** What the engine carries between stages (stored with the run). */
export interface PipelineRunState {
  /** Confirmed findings waiting for the next apply stage. */
  pending: Finding[];
  /** Findings an apply stage skipped, with why (context for the next review). */
  skipped: { id: string; body: string; reason: string }[];
  /** Applied fixes the final validator should check. */
  applied: Finding[];
  /** The commit the latest push sent (ci_watch waits for checks on it). */
  pushedSha: string | null;
  /** A merge proposal made at a gate. */
  mergeProposalId: string | null;
  /** The user approved continuing into the current stage (a `pause` stage or a resume). */
  approvedStage: number | null;
  /**
   * What a waiting or paused run waits for: approval to start a stage, a gate, a proposal (its
   * own Inbox row is the action), or the user (paused: gave up, budget, failure, Pause).
   */
  waitingOn: 'stage' | 'gate' | 'proposal' | 'user' | null;
}

export const EMPTY_RUN_STATE: PipelineRunState = {
  pending: [],
  skipped: [],
  applied: [],
  pushedSha: null,
  mergeProposalId: null,
  approvedStage: null,
  waitingOn: null,
};

export interface PipelineRun {
  id: string;
  pipelineId: string | null;
  /** The pipeline as it was when the run started (editing a pipeline doesn't change running runs). */
  pipeline: Pick<Pipeline, 'name' | 'stages' | 'maxFixCycles' | 'diversity' | 'budgetUsd'>;
  prId: string;
  status: PipelineRunStatus;
  currentStage: number;
  cycle: number;
  costUsd: number;
  /** Why it is paused or waiting (shown on the PR row and in the Inbox). */
  waitReason: string | null;
  state: PipelineRunState;
  summary: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** The Inbox row for a pause/gate was acknowledged. */
  seenAt: number | null;
}

export const STAGE_RUN_STATUSES = ['running', 'waiting', 'done', 'failed', 'stopped', 'skipped'] as const;
export type StageRunStatus = (typeof STAGE_RUN_STATUSES)[number];

export interface StageRun {
  id: string;
  runId: string;
  stageIndex: number;
  stageKind: StageKind;
  pass: number;
  cycle: number;
  status: StageRunStatus;
  processId: string | null;
  noteId: string | null;
  proposalId: string | null;
  findings: Finding[] | null;
  providerId: string | null;
  accountId: string | null;
  modelId: string | null;
  /** How the model was chosen (explicit, diversity, default). */
  choice: string | null;
  costUsd: number;
  summary: string | null;
  errorText: string | null;
  repoPath: string | null;
  worktreePath: string | null;
  /** apply / CI fix: the local commit waiting to be pushed. */
  headSha: string | null;
  startedAt: number;
  finishedAt: number | null;
}

/** A repository Brian works in. */
export interface CodeRepo {
  id: string;
  /** owner/repo */
  slug: string;
  /** The user's own clone (its objects are reused; its working tree is never touched). */
  localPath: string | null;
  defaultBranch: string | null;
  testCommand: string | null;
  lintCommand: string | null;
  setupCommand: string | null;
  /** Pipeline override for this repo (null = the default pipeline). */
  pipelineId: string | null;
  /** Repos a review of this one always reads (read-only), besides those its diff names. */
  related: string[];
  /** Added by hand, or by Brian from PR activity, a team's repos or a clone it found. */
  source: RepoSource;
  createdAt: number;
}

export type RepoSource = 'manual' | 'prs' | 'team' | 'clone';

/** Settings › Repos' automatic adding. */
export interface RepoDiscoveryInfo {
  enabled: boolean;
  /** Repos removed from the list, never added back automatically. */
  dismissed: string[];
  teamCheckedAt: number | null;
  clonesScannedAt: number | null;
}

export type CodeRepoInput = Omit<CodeRepo, 'id' | 'createdAt' | 'source'>;

/** A repo as Settings › Repos shows it: where Brian's own clone lives and whether it exists. */
export interface RepoInfo extends CodeRepo {
  clonePath: string;
  cloned: boolean;
}

/** The latest pipeline run on a PR, as the PR row shows it. */
export interface PipelineRowInfo {
  runId: string;
  status: PipelineRunStatus;
  pipelineName: string;
  stageIndex: number;
  stageCount: number;
  stageTitle: string | null;
  cycle: number;
  waitReason: string | null;
  waitingOn: PipelineRunState['waitingOn'];
  costUsd: number;
  summary: string | null;
  /** The stage run whose job is running now (for Stop and the progress line). */
  runningStageRunId: string | null;
  finishedAt: number | null;
}

/**
 * The writes each stage kind proposes. Reviews of my own
 * PR are internal artifacts: github.pr_review_post is never proposed by a pipeline. CI fixes go
 * through the apply stage, so they push under that stage's level.
 */
export const STAGE_WRITES: Record<StageKind, readonly string[]> = {
  review: [],
  apply: ['github.push'],
  ci_watch: [],
  comments: ['github.comment_actions'],
  gate: ['github.merge'],
};

/** Merge from a gate stays at approval unless the pipeline raises it (with a warning). */
export const DEFAULT_MERGE_LEVEL: AutonomyLevel = 'act_with_approval';

/**
 * The cap a stage puts on one of its writes: its override, and for a gate's merge also its
 * merge level. Caps only lower the task kind's own level (Settings › Autonomy), never raise it.
 */
export function stageCap(s: Pick<PipelineStage, 'kind' | 'autonomyOverride' | 'params'>, taskKind: string): AutonomyLevel | null {
  const caps = [s.autonomyOverride, s.kind === 'gate' && taskKind === 'github.merge' ? (s.params.mergeLevel ?? DEFAULT_MERGE_LEVEL) : null].filter(
    (x): x is AutonomyLevel => !!x,
  );
  return caps.length ? caps.reduce((a, b) => minLevel(a, b)) : null;
}

/** What a stage's write will actually do: the kind's level, lowered by the stage's cap. */
export function effectiveStageLevel(kindLevel: AutonomyLevel, s: Pick<PipelineStage, 'kind' | 'autonomyOverride' | 'params'>, taskKind: string): AutonomyLevel {
  const cap = stageCap(s, taskKind);
  return cap ? minLevel(kindLevel, cap) : kindLevel;
}

function stage(kind: StageKind, params: StageParams = {}, pause = true): PipelineStage {
  return { kind, personaId: null, providerId: null, accountId: null, modelId: null, autonomyOverride: null, pause, tools: [], skills: [], params };
}

/**
 * The default pipeline: review (2 passes) → apply → ci_watch → comments → review (1
 * validator pass on the new diff) → gate. Every stage waits for approval by default (the
 * first one is approved by Start).
 */
export function defaultStages(): PipelineStage[] {
  return [
    stage('review', { maxPasses: 2, stopWhenNoNewConfirmed: true }),
    stage('apply'),
    stage('ci_watch', { timeoutMinutes: 60 }),
    stage('comments'),
    stage('review', { maxPasses: 1, validatorOnly: true }),
    // A gate waits for you by itself.
    stage('gate', { message: 'Ready to merge?', mergeLevel: 'act_with_approval' }, false),
  ];
}

export function blankStage(kind: StageKind): PipelineStage {
  if (kind === 'review') return stage('review', { maxPasses: 2, stopWhenNoNewConfirmed: true });
  if (kind === 'ci_watch') return stage('ci_watch', { timeoutMinutes: 60 });
  if (kind === 'gate') return stage('gate', { message: 'Continue?', mergeLevel: 'act_with_approval' }, false);
  return stage(kind);
}

/** One line per stage for the PR row and editor ("Review ×2 → Apply → …"). */
export function stageTitle(s: Pick<PipelineStage, 'kind' | 'params'>): string {
  const base = STAGE_LABELS[s.kind].label;
  if (s.kind === 'review') return s.params.validatorOnly ? 'Validate' : `Review${(s.params.maxPasses ?? 2) > 1 ? ` ×${s.params.maxPasses ?? 2}` : ''}`;
  return base;
}
