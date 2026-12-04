import { describe, expect, it } from 'vitest';
import { brainMetrics } from '../src/main/brain/metrics';
import { readBrainSettings } from '../src/main/brain/indexer';
import { seedBrainAgents } from '../src/main/brain/agents';
import { testDb } from './helpers/db';

describe('Metrics › Brain', () => {
  it('derives retrievals, tokens added, cache hit and savings, trimming and background work', () => {
    const { db, repos, tracker: t } = testDb();
    const now = Date.now();
    repos.brainNotes.create({ kind: 'service', title: 's', body: 'b', sourceRef: null });
    t.track('brain_retrieval', { meta: { tokens: 300, k: 2, sources: [] } });
    t.track('brain_retrieval', { meta: { tokens: 100, k: 1, sources: [] } });
    t.track('context_trimmed', { meta: { messages: 10, tokens: 50_000 } });
    t.track('consolidation_run', { meta: { merged: 3, deleted: 1, suggestions: 2 } });
    t.track('episodic_written', { meta: { skipped: false } });
    t.track('episodic_written', { meta: { skipped: true } });
    t.track('digest_refreshed', { meta: {} });
    const acct = repos.accounts.create({ provider: 'anthropic', kind: 'api', label: 'API', config: {} });
    // Opus 5: $5 in, $0.50 cache read, $6.25 cache write per million.
    repos.usage.insert({
      messageId: null,
      accountId: acct.id,
      modelId: 'claude-opus-5',
      input: 1000,
      output: 10,
      cacheRead: 8000,
      cacheWrite: 1000,
      costUsd: 0,
      costSource: 'computed',
    });
    const m = brainMetrics(db, { from: now - 86_400_000, to: now + 1000 });
    expect(m.notesByKind).toEqual({ service: 1 });
    expect(m).toMatchObject({
      retrievals: 2,
      avgTokensInjected: 200,
      trimmedTurns: 1,
      tokensSavedByTrimming: 50_000,
      digestsRefreshed: 1,
      episodic: { written: 1, nothingNew: 1 },
    });
    expect(m.consolidation).toEqual({ runs: 1, merged: 3, deleted: 1, suggestions: 2 });
    expect(m.cacheHitPct).toBeCloseTo(0.8);
    expect(m.tokensSavedByCaching).toBe(Math.round(0.9 * 8000 - 0.25 * 1000));
    const p = repos.models.get('anthropic', 'claude-opus-5')!;
    const usd = (8000 * (p.inPrice! - (p.cacheReadPrice ?? p.inPrice!)) - 1000 * ((p.cacheWritePrice ?? p.inPrice!) - p.inPrice!)) / 1e6;
    expect(m.usdSavedByCaching).toBeCloseTo(usd, 8);
  });

  it('Settings › Brain reads digest, learning and consolidation switches', () => {
    const { repos } = testDb();
    seedBrainAgents(repos);
    let s = readBrainSettings(repos, true);
    expect(s).toMatchObject({
      digests: { repo: true, alert: true, agent: true },
      episodic: true,
      exemplars: true,
      consolidationCron: '30 3 * * *',
      consolidationEnabled: true,
      consolidationBudgetUsd: 0.25,
      embeddingsActive: false,
    });
    repos.settings.set('brain_digest_alert', '0');
    repos.settings.set('brain_episodic', '0');
    repos.settings.set('brain_consolidation_budget_usd', '1.5');
    s = readBrainSettings(repos, true);
    expect(s).toMatchObject({ digests: { alert: false }, episodic: false, consolidationBudgetUsd: 1.5 });
  });
});
