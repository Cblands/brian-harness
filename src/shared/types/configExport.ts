import type { AccountRecord } from './accounts';
import type { Persona } from './personas';
import type { ModelInfo, ProviderInfo } from './providers';

/**
 * Portable setup shared between people: no secrets, no CLI config dirs, no usage or chats.
 * Import merges by id.
 */
export interface ConfigExport {
  format: 'brian-config';
  version: 1;
  exportedAt: number;
  providers: Omit<ProviderInfo, 'createdAt'>[];
  models: ModelInfo[];
  personas: Pick<Persona, 'id' | 'name' | 'systemPrompt'>[];
  accounts: Pick<AccountRecord, 'id' | 'provider' | 'kind' | 'label' | 'enabled' | 'priority' | 'budgetUsd' | 'budgetPeriod'>[];
  /** Settings › Autonomy levels per task kind (older files have none). */
  autonomy?: { kind: string; level: import('../autonomy').AutonomyLevel }[];
}

export interface ImportSummary {
  providers: number;
  models: number;
  personas: number;
  accounts: number;
  /** Task kinds whose autonomy level the file set, and how many of those it raised. */
  autonomy: number;
  autonomyRaised: number;
  /** Levels the file would have raised that were kept as they are. */
  autonomyKept: number;
}
