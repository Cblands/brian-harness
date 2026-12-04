import { app } from 'electron';
import type { NavTarget } from '@shared/types';
import type { Proposals } from '../autonomy/proposals';
import { AgentRunsSource, Inbox, NotificationsSource, PipelineRunsSource, ProposalsSource } from '../inbox/inbox';
import { NotificationCenter } from '../inbox/notifications';
import type { PipelineEngine } from '../pipeline/engine';
import type { Core, Ref } from './context';

/** The attention inbox (its count drives the tray and the dock badge) and the notification centre. */
export function wireInbox(d: {
  core: Core;
  proposalsRef: Ref<Proposals>;
  pipelineRef: Ref<PipelineEngine>;
  openMain(target?: NavTarget): void;
  /** Writes the count to the tray title. It is called during startup too, so the tray must already exist. */
  setTrayCount(count: number): void;
}) {
  const { repos, push, tracker } = d.core;
  const { proposalsRef, pipelineRef, openMain } = d;

  const inbox = new Inbox(
    [
      new NotificationsSource(repos),
      new ProposalsSource(repos, { targetOf: (p) => proposalsRef.current!.targetOf(p), reject: (id) => proposalsRef.current!.reject(id) }),
      new AgentRunsSource(repos),
      new PipelineRunsSource(repos, { markSeen: (id) => pipelineRef.current?.markSeen(id) }),
    ],
    (count) => {
      d.setTrayCount(count);
      app.dock?.setBadge(count > 0 ? String(count) : '');
      push.send('inbox:changed', { count });
    },
  );
  const notifier = new NotificationCenter(repos, {
    onCreated: (n) => {
      if (n.sourceKind === 'budget') tracker.track('budget_alert', { refKind: 'account', refId: n.sourceId, meta: { title: n.title } });
      inbox.changed();
    },
    onChanged: () => inbox.changed(true),
    onClick: (target) => openMain(target ?? { view: 'inbox' }),
  });

  return { inbox, notifier };
}
