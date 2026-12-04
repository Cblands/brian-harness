import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';
import type { Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import { EMBEDDING_MODEL, OpenAiEmbedder, type Embedder } from './embedder';
import { BrainIndexer, readBrainSettings } from './indexer';
import { BrainSearch } from './search';
import { VectorIndex, findVecExtension, loadVecExtension, type VecStatus } from './vectors';

/** OpenAI's list price for text-embedding-3-small (USD per million tokens), used when Settings › Models has no row for it. */
export const EMBEDDING_PRICE_PER_MTOK = 0.02;

export interface Brain {
  vecStatus: VecStatus;
  vectors: VectorIndex | null;
  indexer: BrainIndexer;
  search: BrainSearch;
}

export interface BrainDeps {
  db: DB;
  repos: Repos;
  /** The app's root (project in dev, app.asar when packaged); null skips the vector extension. */
  appPath: string | null;
  secret(accountId: string): string | null;
  jobs?: Pick<Jobs, 'start'>;
  tracker?: Pick<Tracker, 'track'>;
  onChanged?(): void;
  /** Tests inject an embedder. */
  embedder?: () => Embedder | null;
  debounceMs?: number;
}

/** Wires the brain's retrieval: extension, vector index, indexer and search. */
export function createBrain(d: BrainDeps): Brain {
  const vecStatus: VecStatus = d.appPath ? loadVecExtension(d.db, findVecExtension(d.appPath)) : { available: false, version: null, error: 'not loaded' };
  const vectors = vecStatus.available ? new VectorIndex(d.db) : null;
  const embedderOf = () => {
    const s = readBrainSettings(d.repos, vecStatus.available);
    const account = s.embeddingAccountId ? d.repos.accounts.get(s.embeddingAccountId) : null;
    if (!account) return null;
    try {
      return new OpenAiEmbedder(account, d.secret(account.id));
    } catch {
      return null;
    }
  };
  const indexer = new BrainIndexer({
    repos: d.repos,
    vectors,
    vecStatus,
    embedder: d.embedder ?? embedderOf,
    jobs: d.jobs,
    tracker: d.tracker,
    debounceMs: d.debounceMs,
    onChanged: d.onChanged,
    recordUsage: (tokens) => {
      const accountId = readBrainSettings(d.repos, vecStatus.available).embeddingAccountId;
      const account = accountId ? d.repos.accounts.get(accountId) : null;
      if (!account || !tokens) return;
      const price = d.repos.models.get(account.provider, EMBEDDING_MODEL)?.inPrice ?? EMBEDDING_PRICE_PER_MTOK;
      d.repos.usage.insert({
        messageId: null,
        accountId: account.id,
        modelId: EMBEDDING_MODEL,
        input: tokens,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        costUsd: (tokens * price) / 1_000_000,
        costSource: 'computed',
      });
    },
  });
  d.repos.brainNotes.onChange((id, change) => {
    indexer.noteChanged(id, change);
    if (change === 'created') d.tracker?.track('brain_note_created', { refKind: 'note', refId: id, meta: { kind: d.repos.brainNotes.get(id)?.kind ?? null } });
  });
  const search = new BrainSearch({ repos: d.repos, vectors, indexer });
  return { vecStatus, vectors, indexer, search };
}
