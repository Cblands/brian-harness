import { OnCallError, type OnCallCheck, type WriteResult } from './types';

const TIMEOUT_MS = 20_000;

export type J = Record<string, unknown>;
export const s = (v: unknown) => (typeof v === 'string' && v ? v : null);
export const ms = (v: unknown, fallback = 0) => {
  const t = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(t) ? t : fallback;
};
export const arr = (v: unknown) => (Array.isArray(v) ? (v as J[]) : []);

/** An API's base URL without trailing slashes: the test override when there is one. */
export const baseUrl = (override: string | null | undefined, fallback: string) => (override || fallback).replace(/\/+$/, '');

/**
 * One JSON request with a 20 s timeout. A network failure is an OnCallError; an abort by the
 * caller's signal is a plain "Aborted". A body that is not JSON (a proxy's error page) is kept,
 * cut to 300 characters, under `rawKey`, where the provider's error message looks for it. The
 * status is left to the provider: each words throttling and refused credentials its own way.
 */
export async function requestJson(o: {
  /** The service as named in "… is unreachable". */
  service: string;
  fetchImpl?: typeof fetch;
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  /** Sent (after `headers`) only with a body. */
  contentType: string;
  body?: unknown;
  signal?: AbortSignal;
  rawKey: 'message' | 'error';
}): Promise<{ res: Response; json: J }> {
  const f = o.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await f(o.url, {
      method: o.method,
      headers: { ...o.headers, ...(o.body !== undefined ? { 'Content-Type': o.contentType } : {}) },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
    });
  } catch (e) {
    if (o.signal?.aborted) throw new Error('Aborted', { cause: e });
    throw new OnCallError('network', `${o.service} is unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  try {
    return { res, json: text ? (JSON.parse(text) as J) : {} };
  } catch {
    return { res, json: { [o.rawKey]: text.slice(0, 300) } };
  }
}

/** The failures every provider words alike. Throttling and refused credentials come first, in the provider. */
export function throwForStatus(status: number, msg: string, product: string): void {
  if (status === 404) throw new OnCallError('not_found', `Not found in ${product}: ${msg}`);
  if (status === 400 || status === 422) throw new OnCallError('bad_request', `${product} rejected the request: ${msg}`);
  if (status >= 400) throw new OnCallError('other', `${product} error ${status}: ${msg}`);
}

/**
 * Follows a write the provider accepted asynchronously (202 + requestId) until it has been
 * processed, or gives up quietly after `waitMs`: it was accepted.
 */
export async function followWrite(
  accepted: J,
  o: {
    waitMs: number;
    product: string;
    signal?: AbortSignal;
    /** The request's status now; `status` is the provider's wording of the outcome. */
    status: (requestId: string) => Promise<{ done: boolean; failed: boolean; status: string | null }>;
  },
): Promise<WriteResult> {
  const requestId = s(accepted.requestId);
  if (!requestId) return { requestId: null, done: false, detail: s(accepted.result) };
  const until = Date.now() + o.waitMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 500));
    if (o.signal?.aborted) break;
    try {
      const st = await o.status(requestId);
      if (st.done) return { requestId, done: true, detail: st.status };
      if (st.failed && st.status) throw new OnCallError('other', `${o.product} could not do it: ${st.status}`);
    } catch (e) {
      // The status endpoint 404s until the request is registered.
      if (e instanceof OnCallError && e.kind === 'not_found') continue;
      throw e;
    }
  }
  return { requestId, done: false, detail: s(accepted.result) };
}

export interface Schedule {
  id: string;
  name: string;
}

/** The schedules to check, kept per lookup. They change rarely: 30 min, but an empty answer (just added to a rotation?) only 1 min. */
export class ScheduleCache {
  private entry: { key: string; at: number; list: Schedule[] } | null = null;

  get(key: string): Schedule[] | null {
    const c = this.entry;
    return c?.key === key && Date.now() - c.at < (c.list.length ? 30 * 60_000 : 60_000) ? c.list : null;
  }

  set(key: string, list: Schedule[]): void {
    this.entry = { key, at: Date.now(), list };
  }
}

/**
 * Whether the user is on call in any of the schedules, and until when: the latest of the shift
 * ends. A shift end that can't be read leaves the schedule on call with no end.
 */
export async function checkSchedules(
  schedules: Schedule[],
  isOnCall: (scheduleId: string) => Promise<boolean>,
  shiftEnd: (scheduleId: string) => Promise<number | null>,
): Promise<OnCallCheck> {
  const out: OnCallCheck = { onCall: false, until: null, schedules: [] };
  for (const sc of schedules) {
    const on = await isOnCall(sc.id);
    out.schedules.push({ ...sc, onCall: on });
    if (!on) continue;
    out.onCall = true;
    const end = await shiftEnd(sc.id).catch(() => null);
    if (end && (out.until === null || end > out.until)) out.until = end;
  }
  return out;
}

/** End of the period that contains now, with the periods that follow it without a gap merged in. */
export function currentPeriodEnd(periods: { start: number; end: number }[]): number | null {
  const sorted = [...periods].sort((a, b) => a.start - b.start);
  const now = Date.now();
  const cur = sorted.find((p) => p.start <= now && now < p.end);
  if (!cur) return null;
  let end = cur.end;
  for (const p of sorted) if (p.start <= end && p.end > end) end = p.end;
  return end;
}
