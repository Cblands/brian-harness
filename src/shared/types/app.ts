export type ThemePref = 'system' | 'light' | 'dark';

export interface GeneralSettings {
  theme: ThemePref;
  /** Cheap tier for the brain's background work (digests, consolidation), as provider + model. */
  cheapProviderId: string | null;
  cheapModelId: string | null;
  cheapModelAccountId: string | null;
  /** OpenAI-family API account used for embeddings. */
  embeddingAccountId: string | null;
  /** Minutes between automatic usage syncs (0 = off). */
  usageSyncMinutes: number;
  /** Claude accounts with no recent turn: ask Claude Code for the limits with one tiny Haiku turn. */
  claudeUsageProbe: boolean;
  /** Subscriptions at or above this fraction of an applicable limit are skipped (0..1). */
  limitSkipThreshold: number;
  /** Read-only: where the database and CLI account dirs live. */
  dataDir: string;
  /** Banners are suppressed in quiet hours; items still accrue. */
  quietHours: import('../quietHours').QuietHours;
  /** Days between automatic model-list refreshes (0 = off). */
  modelsRefreshDays: number;
  modelsLastRefreshAt: number | null;
}
