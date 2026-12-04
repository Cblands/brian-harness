export interface UsageReport {
  /** Uncached input tokens (normalised across providers). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Cost reported by the backend itself (claude CLI total_cost_usd). */
  reportedCostUsd?: number;
}
