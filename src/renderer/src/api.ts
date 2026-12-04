import type { HarnessBridge } from '@shared/ipc';

export const api: HarnessBridge = window.harness;

export function formatUsd(n: number): string {
  if (n === 0) return '$0.00';
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** Share of input tokens served from the prompt cache ("—" with no input). */
export function cacheHitPct(u: { input: number; cacheRead: number; cacheWrite: number }): string {
  const all = u.input + u.cacheRead + u.cacheWrite;
  return all ? `${Math.round((u.cacheRead / all) * 100)}%` : '—';
}

export function formatRelative(ts: number, now = Date.now()): string {
  const diff = ts - now;
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86_400_000, 'd'],
    [3_600_000, 'h'],
    [60_000, 'm'],
  ];
  for (const [ms, u] of units) {
    if (abs >= ms) {
      const v = Math.round(abs / ms);
      return diff > 0 ? `in ${v}${u}` : `${v}${u} ago`;
    }
  }
  return diff > 0 ? 'in <1m' : 'just now';
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
