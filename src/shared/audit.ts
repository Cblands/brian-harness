import { oneLine } from './untrusted';

/** One row of the audit log as the Autonomy page lists it. */
export interface AuditEntry {
  id: string;
  at: number;
  /** Who asked: the person at the keyboard, or an agent, a pipeline or a monitor. */
  actor: 'user' | 'agent';
  taskKind: string;
  integration: string;
  /** What was done, in one line. */
  what: string;
  result: 'ok' | 'error';
  detail: string | null;
  proposalId: string | null;
}

/** How many rows the page asks for at a time. A full page means there may be older rows. */
export const AUDIT_PAGE = 200;

/** The words of a search, at most eight: a row must hold every one of them. */
export function auditTerms(query: string | undefined): string[] {
  return (query ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
}

/**
 * One line for what a row did. A repository command reads as the command; any other action as its
 * stored fields, shortest first, so that ids and numbers come before a long body.
 */
export function auditWhat(taskKind: string, action: unknown): string {
  if (!action || typeof action !== 'object') return oneLine(action === null || action === undefined ? '' : String(action), 300);
  const a = action as Record<string, unknown>;
  if (taskKind === 'code.run' && typeof a.command === 'string')
    return oneLine(`${a.command}  (in ${String(a.checkout ?? 'a checkout')}${a.network ? ', with network' : ', no network'})`, 400);
  const fields = Object.entries(a)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .sort((x, y) => x.length - y.length);
  return oneLine(fields.join(' · '), 300);
}
