import { type ReactNode, useState } from 'react';
import type { PrListItem } from '@shared/types';
import { mergeBadge } from '@shared/mergeBadge';
import { api } from '../../api';
import { useData } from '../../stores/data';
import { openOnGitHub, writeAction } from './actions';
import { FailedLine, LinkLine, RunningLine } from './actionLines';
import { ActionsMenu } from './ActionsMenu';
import { ChoicePopover } from './ChoicePopover';
import { isClaudeSubscription, type Choice, type MenuItem } from './shared';

/** My PRs: comment review and conflict resolution status lines, and an Actions menu. */
export function MyActions({ p }: { p: PrListItem }) {
  const { navigate, accounts, showError, notify } = useData();
  const [picker, setPicker] = useState<'comments' | 'conflicts' | null>(null);
  const merge = mergeBadge(p);
  const c = p.latestCommentReview;
  const k = p.latestConflictResolution;
  const unresolved = p.unresolvedThreads ?? 0;
  const conflicts = !!merge?.conflicts;
  const kOpen = k && (k.status === 'ready' || k.status === 'clean') ? k : null;
  const cRunning = c?.status === 'running';
  const kRunning = k?.status === 'running';
  const hasClaude = accounts.some(isClaudeSubscription);

  const lines: ReactNode[] = [];
  if (c?.status === 'running') lines.push(<RunningLine key="c" text="Reviewing comments" />);
  else if (c?.status === 'done')
    lines.push(
      <LinkLine key="c" onClick={() => navigate({ view: 'prCommentReview', id: c.id })}>
        Comment review ready
      </LinkLine>,
    );
  else if (c?.status === 'error' && unresolved) lines.push(<FailedLine key="c" what="Comment review" error={c.errorText} />);
  if (kRunning) lines.push(<RunningLine key="k" text="Resolving conflicts" />);
  else if (kOpen)
    lines.push(
      <LinkLine key="k" onClick={() => navigate({ view: 'conflictResolution', id: kOpen.id })}>
        {kOpen.status === 'clean' ? 'Merged cleanly' : 'Conflicts resolved'} · review and push
      </LinkLine>,
    );
  else if (k?.status === 'error' && conflicts) lines.push(<FailedLine key="k" what="Conflict resolution" error={k.errorText} />);

  const startComments = (ch: Choice) => api.invoke('prs:commentReview', { prId: p.id, ...ch }).then(() => notify('Comment review started'));
  const startConflictsWith = (ch: Choice) =>
    api.invoke('prs:resolveConflicts', { prId: p.id, accountId: ch.accountId, modelId: ch.modelId }).then(() => notify('Resolving conflicts'));
  const method = (p.mergeMethod ?? 'MERGE').toLowerCase();
  const noComments = unresolved === 0 ? (p.unresolvedThreads === null ? 'unresolved threads not checked yet' : 'no unresolved threads') : false;
  const conflictBlock = !conflicts ? 'no merge conflicts' : kRunning ? 'already running' : !hasClaude ? 'needs a Claude subscription account' : false;
  const items: MenuItem[] = [
    {
      key: 'comments',
      label: c ? 'Re-run comment review' : 'Review comments',
      hint: unresolved ? `${unresolved} unresolved thread${unresolved === 1 ? '' : 's'}` : undefined,
      disabled: cRunning ? 'already running' : noComments,
      run: () =>
        api
          .invoke('prs:reviewDefaults')
          .then((d) => startComments(d))
          .catch(showError),
    },
    {
      key: 'comments-with',
      label: `${c ? 'Re-run comment review' : 'Review comments'} with…`,
      disabled: cRunning ? 'already running' : noComments,
      run: () => setPicker('comments'),
    },
    ...(c?.status === 'done' ? [{ key: 'open-c', label: 'Open comment review', run: () => navigate({ view: 'prCommentReview', id: c.id }) }] : []),
    'sep',
    ...(kOpen
      ? [{ key: 'open-k', label: 'Review and push conflict resolution', run: () => navigate({ view: 'conflictResolution', id: kOpen.id }) }]
      : [
          {
            key: 'conflicts',
            label: k?.status === 'error' ? 'Retry conflict resolution' : 'Resolve conflicts',
            hint: 'Claude Code in a separate worktree; nothing is pushed until you review',
            disabled: conflictBlock,
            run: () => startConflictsWith({ accountId: null, providerId: null, modelId: null }).catch(showError),
          },
          { key: 'conflicts-with', label: 'Resolve conflicts with…', disabled: conflictBlock, run: () => setPicker('conflicts') },
        ]),
    'sep',
    {
      key: 'merge',
      label: `Merge (${method === 'merge' ? 'merge commit' : method})`,
      disabled: merge?.canMerge ? false : `not mergeable: ${merge?.title ?? 'merge state unknown'}`,
      run: () => void writeAction(p, 'merge').catch(showError),
    },
    { key: 'close', label: 'Close PR', danger: true, run: () => void writeAction(p, 'close').catch(showError) },
    'sep',
    { key: 'gh', label: 'Open on GitHub ↗', run: () => openOnGitHub(p) },
  ];
  return (
    <div className="actions small">
      <div className="act-status">{lines.length ? lines : <div className="act-line muted">Nothing in progress</div>}</div>
      <div className="act-buttons">
        <ActionsMenu items={items} />
      </div>
      {picker === 'comments' && <ChoicePopover kind="review" title="Review comments with…" onStart={startComments} onClose={() => setPicker(null)} />}
      {picker === 'conflicts' && <ChoicePopover kind="agent" title="Resolve conflicts with…" onStart={startConflictsWith} onClose={() => setPicker(null)} />}
    </div>
  );
}
