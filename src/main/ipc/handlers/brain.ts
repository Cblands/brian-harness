import type { brainRequests } from '@shared/ipc/brain';
import { brainMetrics } from '../../brain/metrics';
import type { AreaHandlers, HandlerDeps } from './deps';

export function brainHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'brain:status': () => d.brain.indexer.status(),
    'brain:settings': () => d.brain.indexer.settings(),
    'brain:setSettings': (r) => {
      const set = (k: string, v: string) => repos.settings.set(k, v);
      if (r.embeddingAccountId !== undefined) {
        const a = r.embeddingAccountId ? repos.accounts.get(r.embeddingAccountId) : null;
        if (r.embeddingAccountId && (!a || a.kind !== 'api' || a.family !== 'openai'))
          throw new Error('Embeddings need an OpenAI (or OpenAI-compatible) API-key account');
        set('embedding_account_id', r.embeddingAccountId ?? '');
      }
      if (r.embeddings !== undefined) {
        if (r.embeddings === null) d.db.prepare("DELETE FROM settings WHERE key = 'brain_embeddings_enabled'").run();
        else set('brain_embeddings_enabled', r.embeddings ? '1' : '0');
      }
      if (r.autoContextDefault !== undefined) set('brain_auto_context', r.autoContextDefault ? '1' : '0');
      if (r.contextK !== undefined) set('brain_context_k', String(r.contextK));
      if (r.contextMaxTokens !== undefined) set('brain_context_max_tokens', String(r.contextMaxTokens));
      if (r.contextMinSimilarity !== undefined) set('brain_context_min_similarity', String(r.contextMinSimilarity));
      // Turning embeddings on (or picking an account) embeds what is already there.
      d.brain.indexer.backfill();
      return d.brain.indexer.settings();
    },
    'brain:backfill': () => ({ jobId: d.brain.indexer.backfill() }),
    'brain:metrics': (r) => brainMetrics(d.db, { from: r.from, to: r.to }),
  } satisfies AreaHandlers<typeof brainRequests>;
}
