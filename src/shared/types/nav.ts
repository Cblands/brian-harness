import type { BrainTab } from './brain';

/** Every view a navigation target can name. */
export const NAV_VIEWS = [
  'inbox',
  'onboarding',
  'chat',
  'settings',
  'usage',
  'metrics',
  'brain',
  'prs',
  'prReview',
  'prCommentReview',
  'prThreads',
  'conflictResolution',
  'note',
  'personas',
  'agents',
  'processes',
  'search',
  'oncall',
  'issues',
] as const satisfies readonly NavTarget['view'][];

export type NavTarget =
  | { view: 'inbox' }
  /** The onboarding wizard, full window. */
  | { view: 'onboarding' }
  | { view: 'chat'; conversationId?: string; messageId?: string }
  | { view: 'settings'; tab?: SettingsTab; accountId?: string; modelsAddedSince?: number }
  | { view: 'usage'; accountId?: string }
  | { view: 'metrics' }
  /** The brain: search, notes, profile, digests, context log. */
  | { view: 'brain'; tab?: BrainTab; noteId?: string; q?: string }
  | { view: 'prs'; prId?: string }
  | { view: 'prReview'; reviewId: string }
  | { view: 'prCommentReview'; id: string }
  /** Review follow-up: the threads from my posted reviews on one PR. */
  | { view: 'prThreads'; prId: string }
  | { view: 'conflictResolution'; id: string }
  /** A brain note (pipeline reports, validations…). */
  | { view: 'note'; id: string }
  | { view: 'personas' }
  | { view: 'agents'; agentId?: string }
  | { view: 'processes'; focusId?: string }
  | { view: 'search'; q?: string }
  /** On-call: the alerts table, optionally with one alert's drawer open. */
  | { view: 'oncall'; alertId?: string }
  /** Issues: the issues assigned to me and the work started from them, optionally with one piece of work open. */
  | { view: 'issues'; workId?: string };

/** 'mcp' and 'skills' are sections of the 'tools' tab (kept so older links still land there). */
export type SettingsTab =
  'accounts' | 'providers' | 'models' | 'brain' | 'profile' | 'github' | 'oncall' | 'repos' | 'pipelines' | 'tools' | 'mcp' | 'skills' | 'autonomy' | 'general';
