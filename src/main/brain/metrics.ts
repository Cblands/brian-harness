import type { BrainMetrics } from '@shared/brain';
import type { DB } from '../db/db';

type Row = Record<string, unknown>;
const DAY = 86_400_000;

/**
 * Metrics › Brain, derived at query time: notes by kind, retrievals and the tokens they
 * added, prompt-cache hits, what caching and trimming saved, and what the background work did.
 */
export function brainMetrics(db: DB, range: { from: number | null; to: number }): BrainMetrics {
  const to = range.to;
  const first = (db.prepare('SELECT MIN(created_at) AS t FROM app_events').get() as { t: number | null }).t;
  const from = range.from ?? first ?? to - DAY;
  const days = Math.max(1, (to - from) / DAY);
  const events = (kind: string) =>
    db.prepare('SELECT meta_json FROM app_events WHERE kind = ? AND created_at >= ? AND created_at <= ?').all(kind, from, to) as { meta_json: string }[];
  const metas = (kind: string) => events(kind).map((e) => JSON.parse(e.meta_json) as Record<string, unknown>);
  const sum = (xs: Record<string, unknown>[], k: string) => xs.reduce((n, x) => n + (Number(x[k]) || 0), 0);

  const notesByKind = Object.fromEntries(
    (db.prepare('SELECT kind, COUNT(*) AS n FROM brain_notes GROUP BY kind ORDER BY n DESC').all() as Row[]).map((r) => [String(r.kind), Number(r.n)]),
  );
  const retrievals = metas('brain_retrieval');
  const u = db
    .prepare(
      `SELECT COALESCE(SUM(u.input), 0) AS input, COALESCE(SUM(u.cache_read), 0) AS cr, COALESCE(SUM(u.cache_write), 0) AS cw,
              COALESCE(SUM(CASE WHEN m.in_price IS NOT NULL THEN u.cache_read * (m.in_price - COALESCE(m.cache_price, m.in_price)) - u.cache_write * (COALESCE(m.cache_write_price, m.in_price) - m.in_price) END), 0) / 1e6 AS usd
       FROM usage_events u LEFT JOIN accounts a ON a.id = u.account_id LEFT JOIN models m ON m.provider = a.provider AND m.id = u.model_id
       WHERE u.created_at >= ? AND u.created_at <= ?`,
    )
    .get(from, to) as { input: number; cr: number; cw: number; usd: number };
  const allInput = u.input + u.cr + u.cw;
  const trims = metas('context_trimmed');
  const cons = metas('consolidation_run');
  const eps = metas('episodic_written');
  return {
    from,
    to,
    notesByKind,
    retrievals: retrievals.length,
    retrievalsPerDay: retrievals.length / days,
    avgTokensInjected: retrievals.length ? Math.round(sum(retrievals, 'tokens') / retrievals.length) : null,
    cacheHitPct: allInput ? u.cr / allInput : null,
    cacheReadTokens: u.cr,
    // A cache read bills about a tenth of an input token, a 5-minute write a quarter more.
    tokensSavedByCaching: Math.max(0, Math.round(0.9 * u.cr - 0.25 * u.cw)),
    usdSavedByCaching: Math.max(0, u.usd),
    trimmedTurns: trims.length,
    tokensSavedByTrimming: sum(trims, 'tokens'),
    consolidation: { runs: cons.length, merged: sum(cons, 'merged'), deleted: sum(cons, 'deleted'), suggestions: sum(cons, 'suggestions') },
    digestsRefreshed: events('digest_refreshed').length,
    episodic: { written: eps.filter((e) => !e.skipped).length, nothingNew: eps.filter((e) => e.skipped).length },
    exemplars: events('exemplar_captured').length,
    profileSuggestionsApplied: events('profile_suggestion_applied').length,
  };
}
