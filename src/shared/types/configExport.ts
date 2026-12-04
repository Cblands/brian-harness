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
}

export interface ImportSummary {
  providers: number;
  models: number;
  personas: number;
  accounts: number;
}
