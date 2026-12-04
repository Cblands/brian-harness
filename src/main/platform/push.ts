import { BrowserWindow } from 'electron';
import type { PushChannel, PushPayloads } from '@shared/ipc';

/** Main → renderer pushes. */
export class PushBus {
  send<C extends PushChannel>(channel: C, payload: PushPayloads[C]): void {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload);
    }
  }
}
