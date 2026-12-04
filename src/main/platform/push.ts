import { BrowserWindow } from 'electron';
import type { ChatEvent, TurnEvent } from '@shared/types';
import type { PushChannel, PushPayloads } from '@shared/ipc';

const DELTA_FLUSH_MS = 30;

/** Main → renderer pushes. Chat deltas are coalesced per turn and flushed every ~30 ms. */
export class PushBus {
  private readonly pending = new Map<string, ChatEvent>();
  private timer: NodeJS.Timeout | null = null;

  send<C extends PushChannel>(channel: C, payload: PushPayloads[C]): void {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload);
    }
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
