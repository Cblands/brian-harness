export type ThemePref = 'system' | 'light' | 'dark';

export interface GeneralSettings {
  theme: ThemePref;
  cheapProviderId: string | null;
  cheapModelId: string | null;
  cheapModelAccountId: string | null;
  /** OpenAI-family API account used for embeddings. */
  embeddingAccountId: string | null;
  /** Read-only: where the database and CLI account dirs live. */
  dataDir: string;
}
