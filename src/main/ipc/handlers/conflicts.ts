import type { conflictsRequests } from '@shared/ipc/conflicts';
import type { AreaHandlers, HandlerDeps } from './deps';

export function conflictsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'prs:resolveConflicts': (r) => d.conflictResolver.start(r.prId, { accountId: r.accountId, modelId: r.modelId }).run,
    'prs:getConflictResolution': (r) => {
      const run = repos.conflicts.get(r.id);
      if (!run) throw new Error('Conflict resolution not found');
      return {
        run,
        pr: repos.prs.get(run.prId),
        note: run.noteId ? repos.brainNotes.get(run.noteId) : null,
        account: run.accountId ? (repos.accounts.get(run.accountId)?.label ?? 'deleted account') : null,
      };
    },
    'prs:pushConflictResolution': (r) => d.conflictResolver.push(r.id),
    'prs:discardConflictResolution': (r) => d.conflictResolver.discard(r.id),
  } satisfies AreaHandlers<typeof conflictsRequests>;
}
