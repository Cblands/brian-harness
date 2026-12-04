/** Provider id: a row in the providers table ('anthropic', 'openai', or user-added). */
export type Provider = string;
/** Wire protocol a provider speaks; picks the backend. */
export type ProviderFamily = 'anthropic' | 'openai';

export interface ProviderInfo {
  id: Provider;
  label: string;
  family: ProviderFamily;
  /** Default endpoint for API accounts; null = the family's official API. */
  baseUrl: string | null;
  builtin: boolean;
  enabled: boolean;
  createdAt: number;
}

export interface ModelInfo {
  id: string;
  provider: Provider;
  displayName: string;
  /** USD per million tokens. null = unknown (cost recorded as 'unpriced'). */
  inPrice: number | null;
  outPrice: number | null;
  cacheReadPrice: number | null;
  cacheWritePrice: number | null;
  contextWindow: number | null;
  /** Where the row came from: the app's seed list, a provider's model list, or the user. */
  source: 'seed' | 'api' | 'user';
  /** Disabled models are hidden from pickers; pricing history is kept. */
  enabled: boolean;
  /** Where the prices came from: the bundled table, the user, or nothing yet (unpriced). */
  priceSource?: 'bundle' | 'user' | null;
  /** The bundled price's date. */
  priceAsOf?: string | null;
  /** When a catalog refresh added it (null for seed and older rows). */
  addedAt?: number | null;
  /** When it vanished from the provider's list (hidden from pickers 30 days later). */
  deprecatedAt?: number | null;
  /** The bundled price for this model, when there is one (Settings › Models compares). */
  bundle?: { inPrice: number; outPrice: number; cacheReadPrice: number | null; cacheWritePrice: number | null; asOf: string; sourceUrl: string } | null;
}
