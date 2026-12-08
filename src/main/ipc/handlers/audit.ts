import { AUDIT_PAGE, auditTerms, auditWhat, type AuditEntry } from '@shared/audit';
import type { auditRequests } from '@shared/ipc/audit';
import type { AreaHandlers, HandlerDeps } from './deps';

export function auditHandlers(d: HandlerDeps) {
  return {
    'audit:recent': (r): AuditEntry[] =>
      d.repos.audit.page({ limit: AUDIT_PAGE, terms: auditTerms(r?.query), before: r?.before }).map((row) => ({
        id: row.id,
        at: row.at,
        actor: row.actor === 'user' ? 'user' : 'agent',
        taskKind: row.taskKind,
        integration: row.integration,
        what: auditWhat(row.taskKind, row.action),
        result: row.result === 'ok' ? 'ok' : 'error',
        detail: row.detail,
        proposalId: row.proposalId,
      })),
  } satisfies AreaHandlers<typeof auditRequests>;
}
