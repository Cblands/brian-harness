import { ipcMain, type WebContents } from 'electron';
import { requestSchemas, type InvokeChannel } from '@shared/ipc';
import { dispatch, type Caller, type IpcPolicy } from './dispatch';
import type { Handlers } from './handlers';
import { isAppPage, type AppPage } from './sender';

/**
 * Registers every channel. A call is answered only when it comes from the top frame of one of Brian's
 * two windows and that frame shows Brian's own page; the rest is in `dispatch`.
 */
export function registerIpc(handlers: Handlers, opts: { policy: IpcPolicy; page: AppPage; callerOf(sender: WebContents): Caller | null }): void {
  for (const channel of Object.keys(requestSchemas) as InvokeChannel[]) {
    ipcMain.handle(channel, (event, payload: unknown) => {
      const frame = event.senderFrame;
      const ours = !!frame && frame === event.sender.mainFrame && isAppPage(frame.url, opts.page);
      return dispatch(handlers, opts.policy, ours ? opts.callerOf(event.sender) : null, channel, payload);
    });
  }
}
