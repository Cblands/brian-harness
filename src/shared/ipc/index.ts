import type { z } from 'zod';
import { accountsRequests, type AccountsPushes, type AccountsResponses } from './accounts';
import { appRequests, type AppPushes, type AppResponses } from './app';
import { chatRequests, type ChatPushes, type ChatResponses } from './chat';
import { inboxRequests, type InboxPushes, type InboxResponses } from './inbox';
import { metricsRequests, type MetricsResponses } from './metrics';
import { modelsRequests, type ModelsPushes, type ModelsResponses } from './models';
import { settingsRequests, type SettingsPushes, type SettingsResponses } from './settings';
import { setupRequests, type SetupResponses } from './setup';
import { usageRequests, type UsagePushes, type UsageResponses } from './usage';

/**
 * The IPC contract, composed from one file per feature area (src/main/ipc/handlers/ mirrors this folder).
 * Request schemas: every invoke payload is validated in main before the handler runs.
 */
export const requestSchemas = {
  ...accountsRequests,
  ...appRequests,
  ...chatRequests,
  ...inboxRequests,
  ...metricsRequests,
  ...modelsRequests,
  ...settingsRequests,
  ...setupRequests,
  ...usageRequests,
} as const;

export type InvokeChannel = keyof typeof requestSchemas;
export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof requestSchemas)[C]>;

export interface InvokeResponses
  extends
    AccountsResponses,
    AppResponses,
    ChatResponses,
    InboxResponses,
    MetricsResponses,
    ModelsResponses,
    SettingsResponses,
    SetupResponses,
    UsageResponses {}

export type InvokeResponse<C extends InvokeChannel> = InvokeResponses[C];

/**
 * Compile-time checks on the contract. `Area` fails when an area's
 * responses do not cover exactly the channels of its request schemas; `Distinct` fails, naming the
 * channel, when two areas declare the same one. A new area goes in all three lists of this file.
 * Nothing reads `_ContractChecks`: declaring it is what makes the compiler run the checks.
 */
type Area<S extends Record<keyof R, unknown>, R extends Record<keyof S, unknown>> = S;
type Overlap<T extends readonly unknown[], Seen = never> = T extends readonly [infer H, ...infer Rest]
  ? (keyof H & Seen) | Overlap<Rest, Seen | keyof H>
  : never;
type Distinct<T extends never> = T;
type _ContractChecks = Distinct<
  Overlap<
    [
      Area<typeof accountsRequests, AccountsResponses>,
      Area<typeof appRequests, AppResponses>,
      Area<typeof chatRequests, ChatResponses>,
      Area<typeof inboxRequests, InboxResponses>,
      Area<typeof metricsRequests, MetricsResponses>,
      Area<typeof modelsRequests, ModelsResponses>,
      Area<typeof settingsRequests, SettingsResponses>,
      Area<typeof setupRequests, SetupResponses>,
      Area<typeof usageRequests, UsageResponses>,
    ]
  >
>;

/** Main → renderer push channels. */
export interface PushPayloads extends AccountsPushes, AppPushes, ChatPushes, InboxPushes, ModelsPushes, SettingsPushes, UsagePushes {}

export type PushChannel = keyof PushPayloads;

/** Wire envelope so renderer receives errors as values, not opaque Electron rejections. */
export type InvokeResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface HarnessBridge {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: undefined extends InvokeRequest<C> ? [InvokeRequest<C>?] : [InvokeRequest<C>]
  ): Promise<InvokeResponse<C>>;
  on<C extends PushChannel>(channel: C, listener: (payload: PushPayloads[C]) => void): () => void;
}
