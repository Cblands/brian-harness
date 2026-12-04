import { app } from 'electron';
import type { NavTarget } from '@shared/types';
import { Inbox, NotificationsSource } from '../inbox/inbox';
import { NotificationCenter } from '../inbox/notifications';
import type { Core } from './context';

/** The attention inbox (its count drives the tray and the dock badge) and the notification centre. */
export function wireInbox(d: {
  core: Core;
  openMain(target?: NavTarget): void;
  /** The tray is made after everything else; the count reaches it through this. */
  setTrayCount(count: number): void;
}) {
  const { repos, push, tracker } = d.core;
  const { openMain } = d;

  const inbox = new Inbox([new NotificationsSource(repos)], (count) => {
    d.setTrayCount(count);
    app.dock?.setBadge(count > 0 ? String(count) : '');
    push.send('inbox:changed', { count });
  });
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
