import { AUDIT_PAGE, auditWhat, type AuditEntry } from '@shared/audit';
import type { auditRequests } from '@shared/ipc/audit';
import type { AreaHandlers, HandlerDeps } from './deps';

export function auditHandlers(d: HandlerDeps) {
  return {
    'audit:recent': (): AuditEntry[] =>
      d.repos.audit.recent(AUDIT_PAGE).map((r) => ({
        at: r.at,
        actor: r.actor === 'user' ? 'user' : 'agent',
        taskKind: r.taskKind,
        integration: r.integration,
        what: auditWhat(r.taskKind, r.action),
        result: r.result === 'ok' ? 'ok' : 'error',
        detail: r.detail,
        proposalId: r.proposalId,
      })),
  } satisfies AreaHandlers<typeof auditRequests>;
}
