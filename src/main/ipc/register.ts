import { ipcMain } from 'electron';
import type { z } from 'zod';
import { requestSchemas, type InvokeChannel, type InvokeResult } from '@shared/ipc';
import type { Handlers } from './handlers';

/** Every invoke is zod-validated, and failures come back as values ({ok:false}), not throws. */
export function registerIpc(handlers: Handlers): void {
  for (const channel of Object.keys(requestSchemas) as InvokeChannel[]) {
    ipcMain.handle(channel, async (_event, payload: unknown): Promise<InvokeResult<unknown>> => {
      const parsed = (requestSchemas[channel] as z.ZodType).safeParse(payload);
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
