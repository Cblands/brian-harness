import type { PrListItem } from '@shared/types';
import { api } from '../../api';
import { useData } from '../../stores/data';

export function openOnGitHub(p: PrListItem): void {
  void api.invoke('prs:seen', { prId: p.id });
  window.open(p.url, '_blank');
}

/** Merge or close, after a confirm. */
export async function writeAction(p: PrListItem, what: 'merge' | 'close'): Promise<void> {
  const { notify } = useData.getState();
  const method = (p.mergeMethod ?? 'MERGE').toLowerCase();
  const q =
    what === 'merge'
      ? `Merge ${p.repo}#${p.number} into ${p.baseRef} (${method === 'merge' ? 'merge commit' : method})?`
      : `Close ${p.repo}#${p.number} without merging?`;
  if (!confirm(q)) return;
  await api.invoke(what === 'merge' ? 'prs:merge' : 'prs:close', { prId: p.id });
  notify(what === 'merge' ? `Merged ${p.repo}#${p.number}` : `Closed ${p.repo}#${p.number}`);
}

/** Starts a conflict resolution with the default Claude account after a confirm (the conflicts badge). */
export function startConflicts(p: PrListItem): void {
  const { showError, notify } = useData.getState();
  if (
    !confirm(
      `Have Claude resolve the merge conflicts in ${p.repo}#${p.number}?\n\nIt merges ${p.baseRef} into ${p.headRef} in a separate worktree and fixes the conflicted files. Nothing is pushed until you review the result and click Push.`,
    )
  )
    return;
  api
    .invoke('prs:resolveConflicts', { prId: p.id, accountId: null, modelId: null })
    .then(() => notify('Resolving conflicts; see Processes'))
    .catch(showError);
}
