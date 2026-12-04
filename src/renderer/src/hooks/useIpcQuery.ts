import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { InvokeChannel, InvokeRequest, InvokeResponse, PushChannel } from '@shared/ipc';
import { api } from '../api';

/** `args` is required exactly when the channel's request is. */
type ArgsOption<C extends InvokeChannel> = undefined extends InvokeRequest<C> ? { args?: InvokeRequest<C> } : { args: InvokeRequest<C> };

export type IpcQueryOptions<C extends InvokeChannel> = ArgsOption<C> & {
  /** Push channel(s) that re-run the query; subscribed in this order after the first load. */
  on: PushChannel | readonly PushChannel[];
  /** Gets a failed invoke's error. Pass a stable function (the store's showError); omitted, errors are ignored. */
  onError?: (e: unknown) => void;
};

export interface IpcQuery<T> {
  data: T;
  /** Runs the query again (also what the push channels call). */
  reload(): void;
  setData: Dispatch<SetStateAction<T>>;
}

type AnyInvoke = (channel: InvokeChannel, args?: unknown) => Promise<unknown>;

/**
 * Load and subscribe: invokes `channel` on mount and whenever the channel, `args` (compared by
 * value) or `onError` change, keeps the response in state, and invokes again each time one of the
 * `on` push channels fires. The state starts at `initial` (null without one) and is kept while a
 * re-load is in flight. Responses are applied as they arrive: there is no debounce and no
 * stale-response check, so sites that need either keep their own effect.
 */
export function useIpcQuery<C extends InvokeChannel>(channel: C, options: IpcQueryOptions<C> & { initial: InvokeResponse<C> }): IpcQuery<InvokeResponse<C>>;
export function useIpcQuery<C extends InvokeChannel>(channel: C, options: IpcQueryOptions<C>): IpcQuery<InvokeResponse<C> | null>;
export function useIpcQuery<C extends InvokeChannel>(
  channel: C,
  options: IpcQueryOptions<C> & { initial?: InvokeResponse<C> },
): IpcQuery<InvokeResponse<C> | null> {
  const { on, onError, initial } = options;
  const args: unknown = options.args;
  const [data, setData] = useState<InvokeResponse<C> | null>(initial ?? null);
  const argsKey = JSON.stringify(args ?? null);
  const pushKey = typeof on === 'string' ? on : on.join(' ');
  const reload = useCallback(() => {
    (api.invoke as unknown as AnyInvoke)(channel, args)
      .then((value) => setData(value as InvokeResponse<C>))
      .catch(onError ?? (() => {}));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- args are compared by value: argsKey stands in for them
  }, [channel, argsKey, onError]);
  useEffect(() => {
    reload();
    const offs = (pushKey.split(' ') as PushChannel[]).map((push) => api.on(push, reload));
    return () => offs.forEach((off) => off());
  }, [reload, pushKey]);
  return { data, reload, setData };
}
