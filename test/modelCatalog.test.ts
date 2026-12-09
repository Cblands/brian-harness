import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyPriceBundle, type BundlePrice } from '../src/main/providers/prices';
import { ModelCatalog } from '../src/main/providers/catalog';
import { testRegistry } from './helpers/backends';
import { testDb } from './helpers/db';

type Fake = { base: string; state: { models: string[] }; close(): void };
const fakeOpenAI = async (models: string[]): Promise<Fake> =>
  ((await import(resolve(__dirname, '../e2e/fakes/fake-openai.mjs'))) as { startFakeOpenAI(o: object): Promise<Fake> }).startFakeOpenAI({ models });

const bundle = (inPrice: number): BundlePrice[] => [
  {
    family: 'openai',
    id: 'fake-new',
    inPrice,
    outPrice: inPrice * 4,
    cacheReadPrice: null,
    cacheWritePrice: null,
    asOf: '2026-09-01',
    sourceUrl: 'https://example.com/pricing',
  },
];

function setup() {
  const { db, repos, tracker } = testDb();
  const notes: { title: string; target: unknown; tier?: string }[] = [];
  let now = Date.now();
  const registry = testRegistry([], { knownModels: (p) => repos.models.list(p) });
  const catalog = new ModelCatalog({
    repos,
    db,
    registry,
    secrets: { get: () => null },
    notifier: { notify: (n) => (notes.push({ title: n.title, target: n.target, tier: n.tier }), true) },
    tracker,
    onChanged: () => {},
    now: () => now,
  });
  return { db, repos, catalog, notes, tick: (ms: number) => (now += ms) };
}

describe('price bundle', () => {
  it('prices seed models from prices.json and never overwrites a user-edited price', () => {
    const { db, repos } = setup();
    expect(repos.models.get('anthropic', 'claude-sonnet-5')).toMatchObject({ priceSource: 'bundle', priceAsOf: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    repos.models.update('anthropic', 'claude-sonnet-5', { inPrice: 99 });
    // Enabling or renaming doesn't count as a price edit.
    repos.models.update('anthropic', 'claude-opus-5', { enabled: false, displayName: 'Opus' });
    expect(repos.models.get('anthropic', 'claude-opus-5')!.priceSource).toBe('bundle');
    const changed: BundlePrice[] = [
      { family: 'anthropic', id: 'claude-sonnet-5', inPrice: 3, outPrice: 12, cacheReadPrice: 0.3, cacheWritePrice: 3.75, asOf: '2026-10-01', sourceUrl: 'u' },
      { family: 'anthropic', id: 'claude-opus-5', inPrice: 6, outPrice: 30, cacheReadPrice: 0.6, cacheWritePrice: 7.5, asOf: '2026-10-01', sourceUrl: 'u' },
    ];
    expect(applyPriceBundle(db, changed)).toBe(1);
    expect(repos.models.get('anthropic', 'claude-sonnet-5')).toMatchObject({ inPrice: 99, priceSource: 'user' });
    expect(repos.models.get('anthropic', 'claude-opus-5')).toMatchObject({ inPrice: 6, priceAsOf: '2026-10-01' });
    const back = repos.models.useBundlePrice('anthropic', 'claude-sonnet-5', changed[0]!);
    expect(back).toMatchObject({ inPrice: 3, priceSource: 'bundle' });
  });
});

describe('model catalog refresh', () => {
  it('weekly: a new model arrives disabled with its bundled price, one inbox item; a vanished one is marked, not deleted', async () => {
    const fake = await fakeOpenAI(['fake-old', 'fake-new']);
    const wasTest = process.env.BRIAN_TEST;
    process.env.BRIAN_TEST = '1'; // the switch is read only in a test run
    process.env.BRIAN_PRICES_BUNDLE = '';
    try {
      const { repos, catalog, notes, tick, db } = setup();
      repos.providers.create({ id: 'fakeai', label: 'FakeAI', family: 'openai', baseUrl: fake.base });
      repos.accounts.create({ provider: 'fakeai', kind: 'api', label: 'Fake', config: {} });
      repos.models.create({
        provider: 'fakeai',
        id: 'fake-old',
        displayName: 'Old',
        inPrice: null,
        outPrice: null,
        cacheReadPrice: null,
        cacheWritePrice: null,
        contextWindow: null,
      });
      // The first scheduled tick runs (never refreshed); the bundle knows fake-new.
      const dir = mkdtempSync(resolve(tmpdir(), 'brian-bundle-'));
      writeFileSync(`${dir}/prices.json`, JSON.stringify({ models: bundle(1.5) }));
      process.env.BRIAN_PRICES_BUNDLE = `${dir}/prices.json`;
      await catalog.poll();
      const m = repos.models.get('fakeai', 'fake-new')!;
      expect(m).toMatchObject({ enabled: false, source: 'api', inPrice: 1.5, outPrice: 6, priceSource: 'bundle' });
      expect(notes).toEqual([
        {
          title: '1 new model from FakeAI: review prices',
          target: { view: 'settings', tab: 'models', modelsAddedSince: expect.any(Number) },
          tier: 'activity',
        },
      ]);
      expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'models_refreshed'").get() as { n: number }).n).toBe(1);
      // Not due again for a week.
      await catalog.poll();
      expect(notes).toHaveLength(1);
      // An api-listed model that disappears is marked deprecated (a user-created one isn't).
      fake.state.models = ['fake-old'];
      tick(8 * 86_400_000);
      await catalog.poll();
      expect(repos.models.get('fakeai', 'fake-new')!.deprecatedAt).toEqual(expect.any(Number));
      expect(repos.models.get('fakeai', 'fake-old')!.deprecatedAt).toBeNull();
      expect(notes).toHaveLength(1);
      // Coming back clears it.
      fake.state.models = ['fake-old', 'fake-new'];
      await catalog.run();
      expect(repos.models.get('fakeai', 'fake-new')!.deprecatedAt).toBeNull();
    } finally {
      delete process.env.BRIAN_PRICES_BUNDLE;
      if (wasTest === undefined) delete process.env.BRIAN_TEST;
      else process.env.BRIAN_TEST = wasTest;
      fake.close();
    }
  });
});
