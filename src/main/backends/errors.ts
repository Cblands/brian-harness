import type { ErrorKind, StreamEvent } from '@shared/types';

export interface Classified {
  kind: Exclude<ErrorKind, 'aborted'>;
  resetsAt: number | null;
}

const RATE = /usage limit|rate[ _-]?limit|hit your (usage )?limit|limit reached|too many requests|\b429\b|quota|out of credits/i;
const AUTH =
  /not logged in|please run \/login|\/login|invalid api key|invalid x-api-key|authenticat|unauthori[sz]ed|\b401\b|\b403\b|oauth|login required|credit balance|billing|codex login/i;
const OVERLOADED = /overloaded|\b529\b|\b503\b/i;

/**
 * Classifies CLI/SDK error text. Rate limits and auth problems are account-specific and
 * trigger failover; overloads and other errors are not.
 */
export function classifyErrorText(text: string): Classified {
  if (RATE.test(text)) return { kind: 'rate_limit', resetsAt: parseReset(text) };
  if (AUTH.test(text)) return { kind: 'auth', resetsAt: null };
  if (OVERLOADED.test(text)) return { kind: 'overloaded', resetsAt: null };
  return { kind: 'other', resetsAt: null };
}

/** Claude CLI has used "Claude AI usage limit reached|<epoch seconds>". */
function parseReset(text: string): number | null {
  const m = /\|(\d{10})\b/.exec(text);
  if (m) return Number(m[1]) * 1000;
  const inMin = /try again in (\d+)\s*(second|minute|hour)s?/i.exec(text);
  if (inMin) {
    const n = Number(inMin[1]);
    const unit = inMin[2]!.toLowerCase();
    return Date.now() + n * (unit.startsWith('s') ? 1000 : unit.startsWith('m') ? 60_000 : 3_600_000);
  }
  return null;
}

/** The terminal event for a failure classified from `text`. `message` is what the user reads, when that is more than the text. */
export function errorEventFromText(text: string, message = text): StreamEvent {
  const c = classifyErrorText(text);
  return c.kind === 'rate_limit' ? { type: 'rate_limited', resetsAt: c.resetsAt, message } : { type: 'error', kind: c.kind, message };
}

/** The terminal event for a CLI that exited without producing one. `shown` is how much of stderr goes in the message. */
export function cliExitEvent(cli: string, code: number | null, stderr: string, shown = stderr): StreamEvent {
  return errorEventFromText(stderr, `${cli} exited with code ${code}${stderr ? `: ${shown}` : ''}`);
}

interface SdkError extends Error {
  status?: number | undefined;
  headers?: { get?(name: string): string | null } | undefined;
  code?: string | null | undefined;
}
type SdkErrorClass = abstract new (...args: never[]) => SdkError;

/** The error classes the Anthropic and OpenAI SDKs both export under these names (one generator made both). */
export interface SdkErrorClasses {
  APIUserAbortError: SdkErrorClass;
  RateLimitError: SdkErrorClass;
  AuthenticationError: SdkErrorClass;
  PermissionDeniedError: SdkErrorClass;
  APIConnectionError: SdkErrorClass;
  APIError: SdkErrorClass;
}

export interface SdkErrorQuirks {
  /** An HTTP status this vendor uses for an account problem, besides 401 and 403. */
  authStatus?: number;
  /** When a rate limit that is not transient lifts (null = go by the retry-after header). */
  resetsAt?(e: SdkError): number | null;
}

/** The terminal event for whatever a vendor SDK call threw. */
export function sdkErrorEvent(e: unknown, sdk: SdkErrorClasses, quirks: SdkErrorQuirks = {}): StreamEvent {
  if (e instanceof sdk.APIUserAbortError) return { type: 'error', kind: 'aborted', message: 'Aborted' };
  if (e instanceof sdk.RateLimitError) {
    const retryAfter = Number(e.headers?.get?.('retry-after'));
    const resetsAt = quirks.resetsAt?.(e) ?? (Number.isFinite(retryAfter) && retryAfter > 0 ? Date.now() + retryAfter * 1000 : null);
    return { type: 'rate_limited', resetsAt, message: e.message };
  }
  if (e instanceof sdk.AuthenticationError || e instanceof sdk.PermissionDeniedError) {
    return { type: 'error', kind: 'auth', message: e.message };
  }
  if (e instanceof sdk.APIConnectionError) return { type: 'error', kind: 'other', message: e.message };
  if (e instanceof sdk.APIError) {
    if (quirks.authStatus !== undefined && e.status === quirks.authStatus) return { type: 'error', kind: 'auth', message: e.message };
    if (e.status === 529 || e.status === 503) return { type: 'error', kind: 'overloaded', message: e.message };
    return { type: 'error', kind: 'other', message: e.message };
  }
  return { type: 'error', kind: 'other', message: e instanceof Error ? e.message : String(e) };
}
