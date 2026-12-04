import type { z } from 'zod';

/**
 * The IPC contract, composed from one file per feature area (src/main/ipc/handlers/ mirrors this folder).
 * Request schemas: every invoke payload is validated in main before the handler runs.
 */
export const requestSchemas = {} as const;

export type InvokeChannel = keyof typeof requestSchemas;
export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof requestSchemas)[C]>;

export type InvokeResponses = Record<InvokeChannel, never>;

export type InvokeResponse<C extends InvokeChannel> = InvokeResponses[C];

/** Main → renderer push channels. */
export type PushPayloads = Record<never, never>;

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
