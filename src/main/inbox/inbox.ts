import type { InboxItem } from '@shared/types';
import type { NotificationRow, Repos } from '../db/repos/index';

/**
 * A producer of attention items: stored notifications.
 */
export interface InboxSource {
  readonly kind: string;
  list(): InboxItem[];
  /** What the badge, tray and popover count. */
  count(): number;
  resolve(localId: string): void;
}

export class NotificationsSource implements InboxSource {
  readonly kind = 'notification';
  constructor(private readonly repos: Repos) {}

  list(): InboxItem[] {
    return this.repos.notifications.listOpen().map((n) => this.single(n));
  }

  private single(n: NotificationRow): InboxItem {
    const actions: InboxItem['actions'] = n.target ? ['open'] : [];
    return {
      id: `${this.kind}:${n.id}`,
      sourceKind: n.sourceKind,
      title: n.title,
      body: n.body,
      createdAt: n.createdAt,
      actions,
      target: n.target,
      resolveLabel: 'Ack',
    };
  }

  count() {
    return this.repos.notifications.countOpen();
  }
  resolve(localId: string) {
    this.repos.notifications.markRead(localId);
  }
}

/** Aggregates sources, owns the attention count, and reports changes (tray, dock, UI). */
export class Inbox {
  private lastCount = -1;

  constructor(
    private readonly sources: InboxSource[],
    private readonly onChange: (count: number) => void,
  ) {}

  list(): InboxItem[] {
    return this.sources.flatMap((s) => s.list()).sort((a, b) => b.createdAt - a.createdAt);
  }

  count(): number {
    return this.sources.reduce((n, s) => n + s.count(), 0);
  }

  resolve(id: string): void {
    const { source, localId } = this.route(id);
    source.resolve(localId);
    this.changed();
  }

  /**
   * Mark all as read: acknowledges every given row. Rows that went away meanwhile are skipped.
   * Returns how many.
   */
  resolveMany(ids: string[]): number {
    let n = 0;
    const present = new Set(this.list().map((i) => i.id));
    for (const id of ids) {
      if (!present.has(id)) continue;
      try {
        const { source, localId } = this.route(id);
        source.resolve(localId);
        n++;
      } catch {
        /* gone already */
      }
    }
    if (n) this.changed(true);
    return n;
  }

  /** Recounts and notifies listeners when the count moved. */
  changed(force = false): void {
    const count = this.count();
    if (force || count !== this.lastCount) {
      this.lastCount = count;
      this.onChange(count);
    }
  }

  private route(id: string): { source: InboxSource; localId: string } {
    const idx = id.indexOf(':');
    const kind = id.slice(0, idx);
    const source = this.sources.find((s) => s.kind === kind);
    if (idx < 0 || !source) throw new Error(`Unknown inbox item ${id}`);
    return { source, localId: id.slice(idx + 1) };
  }
}
