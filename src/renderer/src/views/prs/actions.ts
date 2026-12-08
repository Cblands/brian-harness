import { DEFAULT_MUTE_DAYS } from '@shared/mutes';
import type { PrListItem } from '@shared/types';
import { api } from '../../api';
import { levelOf, useData } from '../../stores/data';
import { canWrite } from '../Autonomy';
import type { MenuItem } from './shared';

/** Mute this PR, its repo or its author for a week (its future events go to Activity). Settings › GitHub › Muted changes how long. */
export function muteItems(p: PrListItem): MenuItem[] {
  const { notify, showError } = useData.getState();
  const mute = (kind: 'pr' | 'repo' | 'author', value: string, label: string) =>
    api
      .invoke('mutes:add', { kind, value, days: DEFAULT_MUTE_DAYS })
      .then(() => notify(`Muted ${label} for a week (Settings › GitHub › Muted changes how long)`))
      .catch(showError);
  return [
    'sep',
    { key: 'mute-pr', label: 'Mute this PR for a week', hint: 'its events go to Activity', run: () => void mute('pr', p.id, `${p.repo}#${p.number}`) },
    { key: 'mute-repo', label: `Mute ${p.repo} for a week`, run: () => void mute('repo', p.repo, p.repo) },
    ...(p.authorLogin && !p.isMine
      ? [{ key: 'mute-author', label: `Mute @${p.authorLogin} for a week`, run: () => void mute('author', p.authorLogin!, `@${p.authorLogin}`) }]
      : []),
  ];
}

export function openOnGitHub(p: PrListItem): void {
  void api.invoke('prs:seen', { prId: p.id });
  window.open(p.url, '_blank');
}

/**
 * Merge or close, per the kind's autonomy: at Act with approval Brian asks in its own dialog (the
 * answer is the approval), at Act and report it runs, and at Propose it becomes a proposal in the Inbox.
 */
export async function writeAction(p: PrListItem, what: 'merge' | 'close'): Promise<void> {
  const { notify } = useData.getState();
  const kind = what === 'merge' ? 'github.merge' : 'github.close';
  const level = levelOf(await api.invoke('autonomy:list'), kind);
  if (!canWrite(level)) return;
  const r = await api.invoke(what === 'merge' ? 'prs:merge' : 'prs:close', { prId: p.id });
  notify(
    !r.executed
      ? `Proposal added to the Inbox (${kind} is set to Propose)`
      : what === 'merge'
        ? `Merged ${p.repo}#${p.number}`
        : `Closed ${p.repo}#${p.number}`,
  );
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
