import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type { InvokeChannel, InvokeRequest, InvokeResponse } from '@shared/ipc';
import { api } from '../api';

/** Channels that take no request (a settings getter). */
type GetterChannel = { [C in InvokeChannel]: undefined extends InvokeRequest<C> ? C : never }[InvokeChannel];
/** Channels that answer with the same settings object the getter `G` returns. */
type SetterFor<G extends InvokeChannel> = {
  [S in InvokeChannel]: InvokeResponse<S> extends InvokeResponse<G> ? (InvokeResponse<G> extends InvokeResponse<S> ? S : never) : never;
}[InvokeChannel];

export type SettingsPatch<S extends InvokeChannel> = NonNullable<InvokeRequest<S>>;

export interface SettingsState<T, P> {
  /** null until the first read answers. */
  settings: T | null;
  /** For other calls that answer with the whole settings object (saving a secret, say). */
  setSettings: Dispatch<SetStateAction<T | null>>;
  /** Saves a patch; resolves once the saved settings are in state (errors go to `onError`, never reject). */
  save(patch: P): Promise<void>;
}

type AnyInvoke = (channel: InvokeChannel, args?: unknown) => Promise<unknown>;

/**
 * A settings object read once on mount (`getChannel`) and saved in patches (`setChannel`); the
 * saved result from main replaces the state.
 *
 * With `optimistic`, the patch is merged into the state at once, so controls reflect the change
 * immediately, and a failed save reports the error and then reads the saved settings again
 * (silently) to roll the merge back. Without it the state only changes when the save answers,
 * and a failed save just reports the error.
 */
export function useSettings<G extends GetterChannel, S extends SetterFor<G>>(
  getChannel: G,
  setChannel: S,
  options: {
    /** Pass a stable function (the store's showError). */
    onError(e: unknown): void;
    optimistic?(current: InvokeResponse<G>, patch: SettingsPatch<S>): InvokeResponse<G>;
  },
): SettingsState<InvokeResponse<G>, SettingsPatch<S>> {
  type T = InvokeResponse<G>;
  const { onError, optimistic } = options;
  const [settings, setSettings] = useState<T | null>(null);
  const invoke = (channel: InvokeChannel, args?: unknown) => (api.invoke as unknown as AnyInvoke)(channel, args) as Promise<T>;
  useEffect(() => {
    invoke(getChannel).then(setSettings).catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the channels are constants, so only a new onError re-reads
  }, [onError]);
  const save = (patch: SettingsPatch<S>): Promise<void> => {
    if (!optimistic) return invoke(setChannel, patch).then(setSettings).catch(onError);
    setSettings((cur) => (cur ? optimistic(cur, patch) : cur));
    return invoke(setChannel, patch)
      .then(setSettings)
      .catch((e: unknown) => {
        onError(e);
        invoke(getChannel)
          .then(setSettings)
          .catch(() => {});
      });
  };
  return { settings, setSettings, save };
}
