/**
 * Onboarding wizard: the steps, their saved state and the Inbox banner.
 * State lives in `settings.onboarding_json`; nothing here touches autonomy levels.
 */

export const ONBOARDING_STEPS = [
  { id: 'welcome', title: 'Welcome', why: 'Brian only reads until you raise a dial, and nothing leaves this Mac except calls to the services you connect.' },
  { id: 'start', title: 'Fresh or import', why: "A teammate's config file brings providers, models, personas and autonomy levels, never keys or logins." },
  { id: 'model', title: 'Connect a model', why: 'Every chat, review and investigation needs at least one account that can answer.' },
  { id: 'failover', title: 'Second account', why: 'When one account hits its usage limit, Brian moves the turn to the next account of the same provider.' },
  { id: 'github', title: 'GitHub', why: 'The PRs tab, reviews and pipelines read GitHub through your own gh login.' },
  { id: 'oncall', title: 'On-call', why: 'Alerts assigned to you arrive already investigated, and only while you are on call.' },
  { id: 'logs', title: 'Logs', why: 'Investigations read CloudWatch and New Relic, read-only, to back each finding with evidence.' },
  { id: 'autonomy', title: 'Autonomy', why: 'Each kind of write has its own dial; raising one is the only way Brian acts by itself.' },
  { id: 'notify', title: 'Notifications', why: 'Banners are for things that need you; quiet hours keep evenings and weekends calm.' },
  { id: 'done', title: 'Done', why: 'Anything skipped can be set up later from Settings.' },
] as const;

/** The same ids as a tuple (for zod enums); a unit test keeps the two in step. */
export const ONBOARDING_STEP_IDS = ['welcome', 'start', 'model', 'failover', 'github', 'oncall', 'logs', 'autonomy', 'notify', 'done'] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];
export type StepOutcome = 'done' | 'skipped';

export interface OnboardingState {
  startedAt: number;
  step: OnboardingStepId;
  done: Partial<Record<OnboardingStepId, StepOutcome>>;
  finishedAt: number | null;
}

/** What each step is already set up with (prefilled values on "Run setup again"). */
export type OnboardingConnected = Partial<Record<OnboardingStepId, string>>;

export interface OnboardingView {
  state: OnboardingState | null;
  /** Open the wizard at launch: a first run, or a started run not finished yet. */
  autoOpen: boolean;
  banner: { show: boolean; done: number; total: number };
  connected: OnboardingConnected;
}

/** Steps with something to set up (not the welcome and done pages). */
export const CONFIGURABLE_STEPS: readonly OnboardingStepId[] = ['start', 'model', 'failover', 'github', 'oncall', 'logs', 'autonomy', 'notify'];

export function isStepId(s: unknown): s is OnboardingStepId {
  return typeof s === 'string' && (ONBOARDING_STEP_IDS as readonly string[]).includes(s);
}

/** Reads the stored JSON; anything malformed counts as "never started". */
export function parseOnboarding(raw: string | null): OnboardingState | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<OnboardingState>;
    if (typeof o.startedAt !== 'number' || !isStepId(o.step)) return null;
    const done: OnboardingState['done'] = {};
    for (const [k, v] of Object.entries(o.done ?? {})) if (isStepId(k) && (v === 'done' || v === 'skipped')) done[k] = v;
    return { startedAt: o.startedAt, step: o.step, done, finishedAt: typeof o.finishedAt === 'number' ? o.finishedAt : null };
  } catch {
    return null;
  }
}

/**
 * The Inbox banner ("Setup is N of 10 steps done — Continue"): while a started setup isn't finished,
 * and also after finishing with every configurable step skipped (nothing was set up at all).
 * Installs that never started the wizard (upgrades) never see it.
 */
export function bannerOf(state: OnboardingState | null): OnboardingView['banner'] {
  const total = ONBOARDING_STEPS.length;
  if (!state) return { show: false, done: 0, total };
  const done = ONBOARDING_STEP_IDS.filter((id) => state.done[id] === 'done').length;
  const nothingSetUp = CONFIGURABLE_STEPS.every((id) => state.done[id] !== 'done');
  return { show: !state.finishedAt || nothingSetUp, done, total };
}

export function nextStep(step: OnboardingStepId): OnboardingStepId {
  const i = ONBOARDING_STEP_IDS.indexOf(step);
  return ONBOARDING_STEP_IDS[Math.min(i + 1, ONBOARDING_STEP_IDS.length - 1)]!;
}

export function prevStep(step: OnboardingStepId): OnboardingStepId {
  const i = ONBOARDING_STEP_IDS.indexOf(step);
  return ONBOARDING_STEP_IDS[Math.max(i - 1, 0)]!;
}

/** Task kinds people usually raise first, with the level suggested for each (the Autonomy step). */
export const FIRST_RAISES: { kind: string; level: 'act_with_approval' | 'act_and_report'; label: string; why: string }[] = [
  {
    kind: 'brain.write',
    level: 'act_and_report',
    label: 'Let models save brain notes',
    why: 'Local only: notes stay on this Mac and can be edited or deleted.',
  },
  {
    kind: 'github.pr_review_post',
    level: 'act_with_approval',
    label: 'Post PR reviews I approve',
    why: 'Your click and confirm on Post review is the approval.',
  },
  {
    kind: 'github.thread_reply',
    level: 'act_with_approval',
    label: 'Post follow-up replies I approve',
    why: 'Drafted replies on the Threads page post when you click them.',
  },
  {
    kind: 'github.comment_actions',
    level: 'act_with_approval',
    label: 'Reply to and resolve comments on my PRs',
    why: 'Perform on a comment review posts the replies you ticked.',
  },
];

/** CLIs found through the login shell's PATH, and the AWS profiles in ~/.aws/config. */
export interface OnboardingDetect {
  claude: string | null;
  codex: string | null;
  gh: string | null;
  aws: string | null;
  awsProfiles: { name: string; region: string | null }[];
}

export interface OnboardingMetrics {
  started: number;
  finished: number;
  medianElapsedMs: number | null;
  steps: { step: string; done: number; skipped: number; testOk: number; testFailed: number }[];
}
