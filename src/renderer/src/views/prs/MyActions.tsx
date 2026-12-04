import { type ReactNode, useState } from 'react';
import type { PrListItem } from '@shared/types';
import type { AutonomyLevel } from '@shared/autonomy';
import { mergeBadge } from '@shared/mergeBadge';
import { api } from '../../api';
import { useData } from '../../stores/data';
import { writeLabel } from '../Autonomy';
import { muteItems, openOnGitHub, writeAction } from './actions';
import { FailedLine, JobStop, LinkLine, RunningLine } from './actionLines';
import { ActionsMenu } from './ActionsMenu';
import { ChoicePopover } from './ChoicePopover';
import { isClaudeSubscription, type Choice, type MenuItem, type WriteLevels } from './shared';

/** My PRs: comment review and conflict resolution status lines, and an Actions menu. */
export function MyActions({ p, write }: { p: PrListItem; write: WriteLevels }) {
  const { navigate, jobs, accounts, showError, notify } = useData();
  const [picker, setPicker] = useState<'comments' | 'conflicts' | null>(null);
  const merge = mergeBadge(p);
  const c = p.latestCommentReview;
  const k = p.latestConflictResolution;
  const posting = c ? (jobs.find((j) => j.kind === 'comment_actions' && j.id.startsWith(`${c.id}:actions`)) ?? null) : null;
  const unresolved = p.unresolvedThreads ?? 0;
  const conflicts = !!merge?.conflicts;
  const kOpen = k && (k.status === 'ready' || k.status === 'clean') ? k : null;
  const cRunning = c?.status === 'running' || !!posting;
  const kRunning = k?.status === 'running';
  const hasClaude = accounts.some(isClaudeSubscription);
  const stops = [
    ...(posting ? [{ id: posting.id, what: 'posting' }] : c?.status === 'running' ? [{ id: c.id, what: 'comments' }] : []),
    ...(kRunning ? [{ id: k.id, what: 'conflicts' }] : []),
  ];

  const lines: ReactNode[] = [];
  if (posting) lines.push(<RunningLine key="post" jobId={posting.id} fallback="Posting to GitHub" />);
  else if (c?.status === 'running') lines.push(<RunningLine key="c" jobId={c.id} fallback="Reviewing comments" />);
  else if (c?.status === 'done')
    lines.push(
      <LinkLine key="c" onClick={() => navigate({ view: 'prCommentReview', id: c.id })}>
        Comment review ready
      </LinkLine>,
    );
  else if (c?.status === 'error' && unresolved) lines.push(<FailedLine key="c" what="Comment review" processId={c.id} error={c.errorText} />);
  if (kRunning) lines.push(<RunningLine key="k" jobId={k.id} fallback="Resolving conflicts" />);
  else if (kOpen)
    lines.push(
      <LinkLine key="k" onClick={() => navigate({ view: 'conflictResolution', id: kOpen.id })}>
        {kOpen.status === 'clean' ? 'Merged cleanly' : 'Conflicts resolved'} · review and push
      </LinkLine>,
    );
  else if (k?.status === 'error' && conflicts) lines.push(<FailedLine key="k" what="Conflict resolution" processId={k.id} error={k.errorText} />);

  const startComments = (ch: Choice) => api.invoke('prs:commentReview', { prId: p.id, ...ch }).then(() => notify('Comment review started; see Processes'));
  const startConflictsWith = (ch: Choice) =>
    api.invoke('prs:resolveConflicts', { prId: p.id, accountId: ch.accountId, modelId: ch.modelId }).then(() => notify('Resolving conflicts; see Processes'));
  const method = (p.mergeMethod ?? 'MERGE').toLowerCase();
  const writeHint = (l: AutonomyLevel) =>
    l === 'propose' ? 'set to Propose: adds a proposal to the Inbox' : l === 'act_and_report' ? 'runs without asking (Act and report)' : undefined;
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
    ...(write.merge !== 'observe'
      ? [
          {
            key: 'merge',
            label: writeLabel(write.merge, `Merge (${method === 'merge' ? 'merge commit' : method})`),
            hint: writeHint(write.merge),
            disabled: merge?.canMerge ? false : `not mergeable: ${merge?.title ?? 'merge state unknown'}`,
            run: () => void writeAction(p, 'merge').catch(showError),
          },
        ]
      : []),
    ...(write.close !== 'observe'
      ? [
          {
            key: 'close',
            label: writeLabel(write.close, 'Close PR'),
            hint: writeHint(write.close),
            danger: true,
            run: () => void writeAction(p, 'close').catch(showError),
          },
        ]
      : []),
    ...(write.merge === 'observe' || write.close === 'observe'
      ? [{ key: 'observe', label: 'Merge / close hidden (Observe)', hint: 'Settings › Autonomy', run: () => navigate({ view: 'settings', tab: 'autonomy' }) }]
      : []),
    'sep',
    { key: 'gh', label: 'Open on GitHub ↗', run: () => openOnGitHub(p) },
    ...muteItems(p),
    ...(c || k
      ? [{ key: 'log', label: 'Process log', run: () => navigate({ view: 'processes', focusId: k && (!c || k.createdAt > c.createdAt) ? k.id : c!.id }) }]
      : []),
  ];
  return (
    <div className="actions small">
      <div className="act-status">{lines.length ? lines : <div className="act-line muted">Nothing in progress</div>}</div>
      <div className="act-buttons">
        <ActionsMenu items={items} />
        {stops.map((x) => (
          <JobStop key={x.id} jobId={x.id} what={stops.length > 1 ? x.what : undefined} />
        ))}
      </div>
      {picker === 'comments' && <ChoicePopover kind="review" title="Review comments with…" onStart={startComments} onClose={() => setPicker(null)} />}
      {picker === 'conflicts' && <ChoicePopover kind="agent" title="Resolve conflicts with…" onStart={startConflictsWith} onClose={() => setPicker(null)} />}
    </div>
  );
}
