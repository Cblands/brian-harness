import { requestSchemas, type InvokeChannel, type InvokeRequest, type InvokeResult } from '@shared/ipc';
import { CANCELLED } from '@shared/confirm';
import type { Confirm, Confirmation } from '../platform/confirm';
import type { Handlers } from './handlers';

/** Which of Brian's windows a call came from. */
export type Caller = 'main' | 'popover';

/** For a call that needs the user's yes: the question to ask, or null when this request needs none. */
export type Confirmations = { [C in InvokeChannel]?: (req: NonNullable<InvokeRequest<C>>) => Confirmation | null };

export interface IpcPolicy {
  /** The channels the tray popover may call: the ones its own screen uses. The main window may call all. */
  popover: ReadonlySet<InvokeChannel>;
  confirmations: Confirmations;
  confirm: Confirm;
}

/**
 * One call from a window. In order: the caller must be one of Brian's windows showing Brian's page,
 * the channel must be one that window may use, the payload must fit the channel's schema, and a call
 * on the confirmation list waits for the user's answer in a main-process dialog. Failures come back
 * as values ({ok: false}), not throws.
 */
export async function dispatch(
  handlers: Handlers,
  policy: IpcPolicy,
  caller: Caller | null,
  channel: InvokeChannel,
  payload: unknown,
): Promise<InvokeResult<unknown>> {
  if (!caller) return { ok: false, error: `${channel} was not called from one of Brian's windows` };
  if (caller === 'popover' && !policy.popover.has(channel)) return { ok: false, error: `${channel} is only available from Brian's main window` };
  const parsed = requestSchemas[channel].safeParse(payload);
  if (!parsed.success) return { ok: false, error: `Invalid ${channel} payload: ${parsed.error.message}` };
  try {
    const ask = policy.confirmations[channel] as ((req: unknown) => Confirmation | null) | undefined;
    const question = ask?.(parsed.data);
    if (question && !(await policy.confirm(question))) return { ok: false, error: CANCELLED };
    const handler = handlers[channel] as (req: unknown) => unknown;
    return { ok: true, value: await handler(parsed.data) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
