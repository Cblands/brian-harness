import type { RateLimitWindow } from './types';

/**
 * Whether a window constrains a turn on `modelId`: general windows always do; per-model
 * windows (seven_day_fable, seven_day_opus, …) only when the model id contains that name.
 * With the backend's default model (null) only general windows count.
 */
export function windowApplies(kind: string, modelId: string | null): boolean {
  const m = /^seven_day_(.+)$/.exec(kind);
  if (!m) return true;
  if (!modelId) return false;
  const name = m[1]!.replace(/_/g, '-');
  return modelId.toLowerCase().includes(name);
}

/**
 * The most-used applicable window, ignoring windows that have already reset.
 * `used` is null when nothing applicable is known.
 */
export function worstWindow(windows: RateLimitWindow[], modelId: string | null, now: number): { used: number | null; window: RateLimitWindow | null } {
  let worst: { used: number; window: RateLimitWindow } | null = null;
  for (const w of windows) {
    if (w.resetsAt !== null && w.resetsAt <= now) continue;
    if (!windowApplies(w.kind, modelId)) continue;
    const used = w.remaining !== null ? 1 - w.remaining : w.status === 'rejected' ? 1 : null;
    if (used === null) continue;
    if (!worst || used > worst.used) worst = { used, window: w };
  }
  return worst ? { used: worst.used, window: worst.window } : { used: null, window: null };
}
