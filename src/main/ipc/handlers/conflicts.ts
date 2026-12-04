import type { conflictsRequests } from '@shared/ipc/conflicts';
import type { AreaHandlers, HandlerDeps } from './deps';
import type { Helpers } from './helpers';

export function conflictsHandlers(d: HandlerDeps, h: Helpers) {
  const { repos } = d;
  const { openProposal } = h;

  return {
    'prs:resolveConflicts': (r) => d.conflictResolver.start(r.prId, { accountId: r.accountId, modelId: r.modelId }).run,
    'prs:getConflictResolution': (r) => {
      const run = repos.conflicts.get(r.id);
      if (!run) throw new Error('Conflict resolution not found');
      return {
        run,
        pr: repos.prs.get(run.prId),
        note: run.noteId ? repos.brainNotes.get(run.noteId) : null,
        autonomy: repos.autonomy.level('github.push'),
        proposal: openProposal('conflict', run.id),
        account: run.accountId ? (repos.accounts.get(run.accountId)?.label ?? 'deleted account') : null,
      };
    },
    'prs:pushConflictResolution': (r) => d.githubWrites.pushConflictResolution(r.id),
    'prs:discardConflictResolution': (r) => d.conflictResolver.discard(r.id),
  } satisfies AreaHandlers<typeof conflictsRequests>;
}
