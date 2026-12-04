export interface UsageReport {
  /** Uncached input tokens (normalised across providers). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Cost reported by the backend itself (claude CLI total_cost_usd). */
  reportedCostUsd?: number;
}

export interface UsageEventRow {
  id: string;
  messageId: string | null;
  conversationId: string | null;
  accountId: string | null;
  modelId: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  costSource: 'reported' | 'computed' | 'estimated' | 'unpriced';
  createdAt: number;
}
