import { check } from '../lib/check.mjs';
import { sleep, waitTurn } from '../lib/wait.mjs';

/** The Metrics page on a fresh profile: the zero state, counts after a few turns and a failover, and date ranges. */
export async function metrics({ app, page, invoke, shot, nav, mock }) {
  const range = (days) => ({ from: days === null ? null : Date.now() - days * 86_400_000, to: Date.now() + 1000 });
  const count = (m, k) => m.kinds.find((x) => x.kind === k).count;
  const tile = (m, key) => m.tiles.find((t) => t.key === key).value;

  await nav('Metrics');
  await sleep(600);
  const zero = await invoke('metrics:summary', range(30));
  const tilesShown = await page.locator('.tile').count();
  const rowsShown = await page.locator('table.events:not([data-testid="brain-metrics"]) tbody tr').count();
  check(
    'metrics zero state: all tiles 0 and every event kind listed',
    zero.tiles.every((t) => t.value === 0) && tilesShown === 9 && rowsShown === zero.kinds.length && rowsShown >= 30,
    `${tilesShown} tiles, ${rowsShown} event rows`,
  );
  await shot('metrics-zero');

  await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
  for (const id of ['mock-large', 'mock-small']) {
    await invoke('models:create', {
      provider: 'mockai',
      id,
      displayName: id,
      inPrice: 1,
      outPrice: 1,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: null,
    });
  }
  const a = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'Mock A' });
  const b = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'Mock B' });
  const conv = await invoke('conversations:create', {});
  const say = async (modelId) => {
    const r = await invoke('chat:send', { conversationId: conv.id, text: `hi ${modelId}`, accountId: a.id, providerId: 'mockai', modelId });
    return waitTurn(invoke, conv.id, r.assistantMessage.id);
  };
  await say('mock-large');
  await say('mock-small');
  await invoke('accounts:setCooldown', { id: a.id, minutes: 15 });
  const t3 = await say('mock-small');
  const m = await invoke('metrics:summary', range(7));
  check(
    'metrics: 3 turns, 1 model switch, 1 failover, 1 day active',
    count(m, 'chat_turn') === 3 &&
      count(m, 'model_switch') === 1 &&
      count(m, 'account_failover') === 1 &&
      tile(m, 'days_active') === 1 &&
      t3.accountId === b.id,
    `chat_turn=${count(m, 'chat_turn')} model_switch=${count(m, 'model_switch')} account_failover=${count(m, 'account_failover')} days_active=${tile(m, 'days_active')}`,
  );
  await app.evaluate((_e, at) => globalThis.__harnessTest.trackAt('chat_turn', at), Date.now() - 40 * 86_400_000);
  const week = await invoke('metrics:summary', range(7));
  const all = await invoke('metrics:summary', range(null));
  check(
    'metrics: 7d vs All differ after a backdated event',
    tile(week, 'chat_turns') === 3 && tile(all, 'chat_turns') === 4 && tile(all, 'days_active') === 2,
    `7d chat_turns=${tile(week, 'chat_turns')}, all=${tile(all, 'chat_turns')}, all days_active=${tile(all, 'days_active')}`,
  );
  await nav('Inbox');
  await nav('Metrics');
  await page.getByRole('radio', { name: 'All' }).click();
  await sleep(600);
  const uiTurns = await page.locator('.tile[data-key="chat_turns"] .tile-value').textContent();
  check('metrics view shows the All-range count', uiTurns === '4', `tile shows ${uiTurns}`);
  await shot('metrics');
}
