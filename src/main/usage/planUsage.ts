import type { RateLimitWindow } from '@shared/types';

/** A window as parsed from a provider, before it's tied to an account. */
export type ParsedWindow = Omit<RateLimitWindow, 'accountId' | 'source' | 'updatedAt'>;

/** A window name as the UI shows it: Session (5h), Week, Week (Opus). */
export function claudeWindowLabel(kind: string): string {
  if (kind === 'five_hour') return 'Session (5h)';
  if (kind === 'seven_day') return 'Week';
  const m = /^seven_day_(.+)$/.exec(kind);
  if (m)
    return `Week (${m[1]!
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')})`;
  return kind;
}

/**
 * Claude Code's `rate_limit_event.rate_limit_info.unifiedWindows` (2.1.2xx+, every turn):
 * `{ five_hour: { utilization: 0.07, resetsAt: <epoch s> }, seven_day: {…}, seven_day_opus: {…} }`.
 * `rejectedKind`: the window the event says is exhausted, if any.
 */
export function windowsFromUnified(unified: unknown, rejectedKind: string | null = null): ParsedWindow[] {
  if (!unified || typeof unified !== 'object') return [];
  const out: ParsedWindow[] = [];
  for (const [kind, v] of Object.entries(unified as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const w = v as { utilization?: unknown; resetsAt?: unknown };
    const used = typeof w.utilization === 'number' ? Math.min(1, Math.max(0, w.utilization)) : null;
    out.push({
      kind,
      label: claudeWindowLabel(kind),
      resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null,
      remaining: used === null ? null : Math.round((1 - used) * 10_000) / 10_000,
      status: kind === rejectedKind ? 'rejected' : used === null ? null : statusFor(used),
    });
  }
  return out;
}

function statusFor(used: number): string {
  return used >= 1 ? 'rejected' : used >= 0.8 ? 'allowed_warning' : 'allowed';
}

interface CodexLimit {
  used_percent?: number;
  window_minutes?: number;
  resets_at?: number;
}

function codexWindowKind(minutes: number | undefined): { kind: string; label: string } {
  if (minutes === 300) return { kind: 'five_hour', label: 'Session (5h)' };
  if (minutes === 10080) return { kind: 'seven_day', label: 'Week' };
  if (!minutes) return { kind: 'window', label: 'Limit' };
  const label = minutes % 1440 === 0 ? `${minutes / 1440}-day window` : minutes % 60 === 0 ? `${minutes / 60}h window` : `${minutes}m window`;
  return { kind: `window_${minutes}m`, label };
}

/**
 * Parses one Codex session-log line carrying `payload.rate_limits` (written after every
 * turn). A window whose reset time has passed is reported as fresh (0% used).
 */
export function parseCodexRateLimits(line: string, now: number): { windows: ParsedWindow[]; observedAt: number | null } | null {
  let obj: { timestamp?: string; payload?: { rate_limits?: { primary?: CodexLimit | null; secondary?: CodexLimit | null } } };
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  const rl = obj.payload?.rate_limits;
  if (!rl) return null;
  const windows: ParsedWindow[] = [];
  for (const lim of [rl.primary, rl.secondary]) {
    if (!lim || typeof lim.used_percent !== 'number') continue;
    const { kind, label } = codexWindowKind(lim.window_minutes);
    const resetsAt = typeof lim.resets_at === 'number' ? lim.resets_at * 1000 : null;
    const used = resetsAt !== null && resetsAt <= now ? 0 : Math.min(1, lim.used_percent / 100);
    windows.push({ kind, label, resetsAt: resetsAt !== null && resetsAt <= now ? null : resetsAt, remaining: 1 - used, status: statusFor(used) });
  }
  const observedAt = obj.timestamp ? Date.parse(obj.timestamp) : null;
  return { windows, observedAt: Number.isFinite(observedAt) ? observedAt : null };
}

/** Anthropic cost_report pages → USD. Amounts are decimal strings in cents. */
export function sumAnthropicCost(pages: { data?: { results?: { amount?: string | number; currency?: string }[] }[] }[]): number {
  let cents = 0;
  for (const p of pages) for (const b of p.data ?? []) for (const r of b.results ?? []) cents += Number(r.amount ?? 0) || 0;
  return cents / 100;
}

/** OpenAI organization/costs pages → USD. `amount.value` is dollars (number or numeric string). */
export function sumOpenAICost(pages: { data?: { results?: { amount?: { value?: number | string } }[] }[] }[]): number {
  let usd = 0;
  for (const p of pages) for (const b of p.data ?? []) for (const r of b.results ?? []) usd += Number(r.amount?.value ?? 0) || 0;
  return usd;
}

export { worstWindow } from '@shared/limits';
