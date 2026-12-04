import { ipcMain, type WebContents } from 'electron';
import { requestSchemas, type InvokeChannel, type InvokeResult } from '@shared/ipc';
import type { Handlers } from './handlers';

/**
 * Every invoke is zod-validated, and failures come back as values ({ok:false}), not throws.
 * `mainOnly` channels answer only the main window (never the tray popover).
 */
export function registerIpc(handlers: Handlers, opts: { mainOnly?: InvokeChannel[]; isMainWindow?(sender: WebContents): boolean } = {}): void {
  const mainOnly = new Set(opts.mainOnly ?? []);
  for (const channel of Object.keys(requestSchemas) as InvokeChannel[]) {
    ipcMain.handle(channel, async (event, payload: unknown): Promise<InvokeResult<unknown>> => {
      if (mainOnly.has(channel) && !opts.isMainWindow?.(event.sender)) return { ok: false, error: `${channel} is only available from Brian's Settings page` };
      const parsed = requestSchemas[channel].safeParse(payload);
      if (!parsed.success) return { ok: false, error: `Invalid ${channel} payload: ${parsed.error.message}` };
      try {
        const handler = handlers[channel] as (req: unknown) => unknown;
        return { ok: true, value: await handler(parsed.data) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
  }
}
