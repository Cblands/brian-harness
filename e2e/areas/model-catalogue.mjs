import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * Writes a price table for the app to load through BRIAN_PRICES_BUNDLE: the shipped one plus a
 * price for the fake provider's new model. Returns its path.
 */
export function writeTestPriceBundle(outDir) {
  const bundlePath = join(outDir, 'test-prices.json');
  const shipped = JSON.parse(readFileSync(resolve('src/main/providers/prices.json'), 'utf8'));
  shipped.models.push({
    family: 'openai',
    id: 'fake-new-model',
    inPrice: 1.25,
    outPrice: 5,
    cacheReadPrice: null,
    cacheWritePrice: null,
    asOf: '2026-09-01',
    sourceUrl: 'https://example.com/pricing',
  });
  writeFileSync(bundlePath, JSON.stringify(shipped));
  return bundlePath;
}

/**
 * The model catalogue check against a provider whose model list has grown (`fakeOpenAI`): the
 * new model arrives disabled and priced from the bundle, with one Inbox item and its row in
 * Settings › Models.
 */
export async function modelCatalogue({ page, invoke, shot, nav, fakeOpenAI }) {
  await invoke('providers:create', { id: 'fakeai', label: 'FakeAI', family: 'openai', baseUrl: fakeOpenAI.base });
  await invoke('models:create', {
    provider: 'fakeai',
    id: 'fake-listed',
    displayName: 'Fake listed',
    inPrice: 1,
    outPrice: 1,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextWindow: null,
  });
  const fa = await invoke('accounts:create', { provider: 'fakeai', kind: 'api', label: 'Fake' });
  const r = await invoke('models:checkNow');
  const m = (await invoke('models:list', { provider: 'fakeai' })).find((x) => x.id === 'fake-new-model');
  const item = (await invoke('inbox:list')).find((i) => i.sourceKind === 'models_new');
  check(
    'model check: the new model arrives disabled, priced from the bundle, and one Inbox item lists it',
    r.added >= 1 && m?.enabled === false && m.inPrice === 1.25 && m.priceSource === 'bundle' && !!item && item.title.includes('FakeAI'),
    `${JSON.stringify(r)} ${m?.enabled} ${m?.inPrice} ${item?.title}`,
  );
  await nav('Inbox');
  await sleep(300);
  await page.locator('details.inbox-activity > summary').click(); // it's an Activity item
  // The FakeAI item: in the packaged app the scheduled model check may add its own "new model" item.
  await page.locator('.inbox-item', { hasText: 'FakeAI' }).filter({ hasText: 'new model' }).getByRole('button', { name: 'Open' }).click();
  await sleep(600);
  const highlighted = await page.locator('tr.highlight[data-model="fake-new-model"]').count();
  await invoke('models:update', { provider: 'anthropic', id: 'claude-sonnet-5', patch: { inPrice: 9 } });
  await invoke('models:update', { provider: 'fakeai', id: 'fake-new-model', patch: { enabled: true } });
  await page.getByLabel('Only models added by the last check').uncheck();
  await sleep(500);
  const hint = await page
    .locator('tr[data-model="claude-sonnet-5"] [data-testid="bundle-differs"]')
    .textContent()
    .catch(() => null);
  await shot('settings-models-catalog');
  check(
    'Settings › Models: new rows highlighted; an edited price shows its source and a "bundle differs" hint',
    highlighted === 1 && /bundle differs/.test(hint ?? ''),
    `${highlighted} ${hint}`,
  );
  for (const it of (await invoke('inbox:list')).filter((x) => x.sourceKind === 'models_new')) await invoke('inbox:resolve', { id: it.id });
  await invoke('accounts:delete', { id: fa.id });
}
