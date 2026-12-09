// Waiting: fixed pauses and polling until the app reaches a state.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls `fn` until it returns something truthy and returns that; throws naming `what` after the timeout. */
export async function waitFor(what, fn, timeoutMs = 30_000, intervalMs = 250) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(intervalMs);
  }
}

/** Like waitFor, for a check: whether `fn` came true within the timeout. A state that is never reached fails its check and the area goes on. */
export const reaches = (fn, timeoutMs = 30_000) =>
  waitFor('', fn, timeoutMs).then(
    () => true,
    () => false,
  );

/** Waits for an assistant message to stop streaming and returns it. */
export async function waitTurn(invoke, conversationId, messageId, timeoutMs = 180_000) {
  const start = Date.now();
  for (;;) {
    const { messages } = await invoke('conversations:get', { id: conversationId });
    const m = messages.find((x) => x.id === messageId);
    if (m && m.status !== 'streaming' && m.status !== 'pending') return m;
    if (Date.now() - start > timeoutMs) throw new Error(`turn ${messageId} timed out`);
    await sleep(300);
  }
}
