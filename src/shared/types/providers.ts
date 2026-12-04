/** The two model providers. */
export type Provider = 'anthropic' | 'openai';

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
}
