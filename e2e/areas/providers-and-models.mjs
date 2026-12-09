import { check } from '../lib/check.mjs';
import { errText, textOf } from '../lib/ipc.mjs';
import { sleep, waitTurn } from '../lib/wait.mjs';

/**
 * Custom providers and models: a keyless OpenAI-compatible provider (the mock), its model list,
 * a turn priced from user-entered rates, and the delete rules for models and providers.
 */
export async function providersAndModels({ page, invoke, shot, nav, mock }) {
  await invoke('providers:create', { id: 'tmp', label: 'Tmp', family: 'openai', baseUrl: mock.base });
  const cliOnCustom = await invoke('accounts:create', { provider: 'tmp', kind: 'cli', label: 'x' }).then(() => 'accepted', errText);
  check('CLI accounts refused on custom providers', /only work with the built-in/.test(cliOnCustom), cliOnCustom.slice(0, 90));
  await invoke('providers:delete', { id: 'tmp' });

  // ---- Custom provider + user model + priced turn ----
  await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
  const mockAcct = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'MockAI (keyless)' });
  const refreshed = await invoke('models:refresh', { accountId: mockAcct.id });
  check('models:refresh works on a custom provider', refreshed.added === 2, `added=${refreshed.added}: ${refreshed.models.map((m) => m.id).join(', ')}`);
  // Replace the discovered (unpriced) row with a user-created, priced one.
  await invoke('models:delete', { provider: 'mockai', id: 'mock-large' });
  await invoke('models:create', {
    provider: 'mockai',
    id: 'mock-large',
    displayName: 'Mock Large',
    inPrice: 3,
    outPrice: 15,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextWindow: 32000,
  });
  const conv = await invoke('conversations:create', {});
  const sent = await invoke('chat:send', { conversationId: conv.id, text: 'price me', accountId: null, providerId: 'mockai', modelId: 'mock-large' });
  const mt = await waitTurn(invoke, conv.id, sent.assistantMessage.id);
  const usage1 = await invoke('usage:summary', { period: 'month' });
  const ev = usage1.recent.find((e) => e.messageId === mt.id);
  const expected = (1000 * 3 + 200 * 15) / 1e6;
  check(
    'turn on a custom OpenAI-compatible provider is priced from user-entered rates',
    mt.status === 'complete' && textOf(mt) === 'Mock reply to: price me' && ev?.costSource === 'computed' && Math.abs(ev.costUsd - expected) < 1e-12,
    `status=${mt.status} "${textOf(mt)}" cost=$${ev?.costUsd} (${ev?.costSource}), expected $${expected}`,
  );
  const hitChat = mock.requests.find((r) => r.url === '/v1/chat/completions');
  check('the turn names the chosen model to the provider', hitChat?.body?.model === 'mock-large', hitChat?.body?.model);
  await nav('Chat');
  await sleep(500);
  await shot('chat-custom-provider');

  // ---- Delete a model referenced by past messages ----
  const total = (u) => u.models.reduce((n, m) => n + m.costUsd, 0);
  await invoke('models:delete', { provider: 'mockai', id: 'mock-large' });
  const usage2 = await invoke('usage:summary', { period: 'month' });
  const stillListed = (await invoke('models:list')).some((m) => m.provider === 'mockai' && m.id === 'mock-large');
  await nav('Inbox');
  await nav('Chat');
  await sleep(500);
  const options = await page.locator('.composer select').nth(1).locator('option').allTextContents();
  check(
    'deleting a used model: usage totals unchanged, picker no longer offers it',
    total(usage2) === total(usage1) && !stillListed && !options.some((t) => t === 'Mock Large'),
    `total $${total(usage1)} → $${total(usage2)}; picker: ${options.filter((t) => /mock/i.test(t)).join(' | ') || '(no mock entries)'}`,
  );
  const msgAfter = (await invoke('conversations:get', { id: conv.id })).messages.find((m) => m.id === mt.id);
  check('past message keeps its model id', msgAfter.modelId === 'mock-large', msgAfter.modelId);

  // ---- Delete a provider with accounts ----
  const refused = await invoke('providers:delete', { id: 'mockai' }).then(() => 'deleted', errText);
  check('deleting a provider with accounts is refused with a clear message', /still has 1 account\(s\)/.test(refused), refused);
  await invoke('accounts:delete', { id: mockAcct.id });
  await invoke('models:delete', { provider: 'mockai', id: 'mock-small' });
  const deleted = await invoke('providers:delete', { id: 'mockai' }).then(() => 'deleted', errText);
  check('after removing them, provider delete succeeds', deleted === 'deleted', deleted);
}
