import { Notification } from 'electron';
import type { NavTarget } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { Notifier } from '../chat/orchestrator';

export interface NotificationHooks {
  /** A new row was stored (recount inbox). */
  onCreated(n: { id: string; sourceKind: string; sourceId: string | null; title: string; body: string }): void;
  /** The native banner was clicked. */
  onClick(target: NavTarget | null): void;
}

/** Persists notifications (idempotent via dedupe key). */
export class NotificationCenter implements Notifier {
  constructor(
    private readonly repos: Repos,
    private readonly hooks: NotificationHooks,
  ) {}

  notify(n: Parameters<Notifier['notify']>[0]): boolean {
    const row = this.repos.notifications.create(n);
    if (!row) return false;
    this.hooks.onCreated({ id: row.id, sourceKind: row.sourceKind, sourceId: row.sourceId, title: row.title, body: row.body });
    // Low-priority items (e.g. a PR merged) go to the inbox quietly.
    if (row.priority !== 'low') this.banner(row.title, row.body, row.target);
    return true;
  }

  private banner(title: string, body: string, target: NavTarget | null): void {
    if (!Notification.isSupported()) return;
    const banner = new Notification({ title, body, silent: false });
    banner.on('click', () => this.hooks.onClick(target));
    banner.show();
  }
}
