import type { ChatEvent, TurnEvent } from '@shared/types';
import type { PushChannel, PushPayloads } from '@shared/ipc';

const DELTA_FLUSH_MS = 30;

/** A window, as far as pushes go (Electron's BrowserWindow is one). */
export interface PushWindow {
  readonly id: number;
  isDestroyed(): boolean;
  webContents: { send(channel: string, payload: unknown): void };
}

/**
 * Pushes a hidden window still gets as they happen. Every other push means "this changed, load it
 * again" or carries the whole new value, so the last one is enough. A chat event is one piece of
 * a reply, and a navigation is for a window that is about to be shown.
 */
const NEVER_HELD: ReadonlySet<PushChannel> = new Set<PushChannel>(['chat:event', 'app:navigate']);

/**
 * Main → renderer pushes. Chat deltas are coalesced per turn and flushed every ~30 ms.
 *
 * A window Brian has hidden (the main window after it is closed, the tray popover after it loses
 * focus) is not sent its pushes: each would make its page load data and render for nobody. The
 * bus keeps the last payload of each channel the window missed and sends those when the window is
 * shown again, so it comes back up to date with one load per channel.
 */
export class PushBus {
  private readonly pending = new Map<string, ChatEvent>();
  private timer: NodeJS.Timeout | null = null;
  /** Hidden windows by id, each with what it has missed: the last payload per channel. */
  private readonly owed = new Map<number, Map<PushChannel, unknown>>();

  constructor(private readonly windows: () => PushWindow[]) {}

  send<C extends PushChannel>(channel: C, payload: PushPayloads[C]): void {
    for (const w of this.windows()) {
      if (w.isDestroyed()) continue;
      const owed = this.owed.get(w.id);
      if (owed && !NEVER_HELD.has(channel)) owed.set(channel, payload);
      else w.webContents.send(channel, payload);
    }
  }

  /** Brian hid this window: from now on its pushes are kept for it, not sent. */
  windowHidden(id: number): void {
    if (!this.owed.has(id)) this.owed.set(id, new Map());
  }

  /** The window is on screen again: it gets each channel it missed once, with the latest payload. */
  windowShown(id: number): void {
    const owed = this.owed.get(id);
    if (!owed) return;
    this.owed.delete(id);
    const w = this.windows().find((x) => x.id === id);
    if (!w || w.isDestroyed()) return;
    for (const [channel, payload] of owed) w.webContents.send(channel, payload);
  }

  /** The window is gone. */
  windowClosed(id: number): void {
    this.owed.delete(id);
  }

  chatEvent(turnId: string, conversationId: string, messageId: string, event: TurnEvent): void {
    let batch = this.pending.get(turnId);
    if (!batch) {
      batch = { turnId, conversationId, messageId, events: [] };
      this.pending.set(turnId, batch);
    }
    const last = batch.events[batch.events.length - 1];
    if (last && (event.type === 'text_delta' || event.type === 'thinking_delta') && last.type === event.type) {
      last.text += event.text;
    } else {
      batch.events.push({ ...event });
    }
    if (event.type === 'text_delta' || event.type === 'thinking_delta') {
      this.timer ??= setTimeout(() => this.flush(), DELTA_FLUSH_MS);
    } else {
      this.flush(); // Control events (attempt, failover, final) go out immediately, in order.
    }
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const batch of this.pending.values()) this.send('chat:event', batch);
    this.pending.clear();
  }
}
