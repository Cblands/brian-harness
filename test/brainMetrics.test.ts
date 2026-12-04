import { describe, expect, it } from 'vitest';
import { brainMetrics } from '../src/main/brain/metrics';
import { testDb } from './helpers/db';

describe('Metrics › Brain', () => {
  it('derives retrievals, tokens added, cache hit and savings, and trimming', () => {
    const { db, repos, tracker: t } = testDb();
    const now = Date.now();
    repos.brainNotes.create({ kind: 'service', title: 's', body: 'b', sourceRef: null });
    t.track('brain_retrieval', { meta: { tokens: 300, k: 2, sources: [] } });
    t.track('brain_retrieval', { meta: { tokens: 100, k: 1, sources: [] } });
    t.track('context_trimmed', { meta: { messages: 10, tokens: 50_000 } });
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
    });
    expect(m.cacheHitPct).toBeCloseTo(0.8);
    expect(m.tokensSavedByCaching).toBe(Math.round(0.9 * 8000 - 0.25 * 1000));
    const p = repos.models.get('anthropic', 'claude-opus-5')!;
    const usd = (8000 * (p.inPrice! - (p.cacheReadPrice ?? p.inPrice!)) - 1000 * ((p.cacheWritePrice ?? p.inPrice!) - p.inPrice!)) / 1e6;
    expect(m.usdSavedByCaching).toBeCloseTo(usd, 8);
  });
});
