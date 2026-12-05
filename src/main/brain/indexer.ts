import { BRAIN_LIMITS, DEFAULT_BRAIN_SETTINGS, type BrainSettings, type BrainStatus } from '@shared/brain';
import type { Repos } from '../db/repos/index';
import type { Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import { EMBED_BATCH, EMBEDDING_MODEL, type Embedder } from './embedder';
import { redactSecrets } from '@shared/redact';
import { chunkText } from './text';
import { CONSOLIDATION_SEED } from './agents';
import type { VecStatus, VectorIndex } from './vectors';

/** Settings › Brain, read from the settings table. */
export function readBrainSettings(repos: Pick<Repos, 'settings' | 'accounts'> & Partial<Pick<Repos, 'agents'>>, vectorsAvailable: boolean): BrainSettings {
  const get = (k: string) => repos.settings.get(k);
  const cons = repos.agents?.bySeedKey(CONSOLIDATION_SEED) ?? null;
  const raw = get('brain_embeddings_enabled');
  const embeddings = raw === '1' ? true : raw === '0' ? false : null;
  const accountId = get('embedding_account_id') || null;
  const account = accountId ? repos.accounts.get(accountId) : null;
  const usable = !!account && account.enabled && account.kind === 'api' && account.family === 'openai';
  const num = (k: string, d: number, min: number, max: number) => {
    const v = Number(get(k));
    return Number.isFinite(v) && get(k) !== null && get(k) !== '' ? Math.min(max, Math.max(min, v)) : d;
  };
  return {
    embeddings,
    // Default on only when an embedding account exists.
    embeddingsActive: vectorsAvailable && usable && (embeddings ?? true),
    embeddingAccountId: accountId,
    autoContextDefault: get('brain_auto_context') !== '0',
    contextK: Math.round(num('brain_context_k', DEFAULT_BRAIN_SETTINGS.contextK, 1, BRAIN_LIMITS.maxK)),
    contextMaxTokens: Math.round(num('brain_context_max_tokens', DEFAULT_BRAIN_SETTINGS.contextMaxTokens, 200, BRAIN_LIMITS.maxTokens)),
    contextMinSimilarity: num('brain_context_min_similarity', DEFAULT_BRAIN_SETTINGS.contextMinSimilarity, 0, 1),
    digests: { repo: get('brain_digest_repo') !== '0', alert: get('brain_digest_alert') !== '0', agent: get('brain_digest_agent') !== '0' },
    episodic: get('brain_episodic') !== '0',
    exemplars: get('brain_exemplars') !== '0',
    consolidationCron: cons?.trigger.kind === 'cron' ? cons.trigger.expr : null,
    consolidationEnabled: !!cons?.enabled,
    consolidationBudgetUsd: num('brain_consolidation_budget_usd', 0.25, 0.01, 100),
  };
}

export interface BrainIndexerDeps {
  repos: Repos;
  vectors: VectorIndex | null;
  vecStatus: VecStatus;
  /** The embedding account's embedder (null without one). */
  embedder(): Embedder | null;
  jobs?: Pick<Jobs, 'start'>;
  tracker?: Pick<Tracker, 'track'>;
  /** Records embedding tokens as usage on the embedding account. */
  recordUsage?(tokens: number): void;
  onChanged?(): void;
  /** Embed-on-write waits this long for more writes (default 3 s). */
  debounceMs?: number;
}

/**
 * Keeps note vectors current: a backfill job (Processes) over notes without vectors,
 * then embed-on-write, batched and debounced. Only note titles and bodies are embedded, with
 * secret-looking strings redacted first. Everything is optional: without the extension, an
 * account or the switch, nothing runs and search stays full-text.
 */
export class BrainIndexer {
  private readonly queue = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private backfillJob: string | null = null;
  private lastError: string | null = null;

  constructor(private readonly deps: BrainIndexerDeps) {}

  settings(): BrainSettings {
    return readBrainSettings(this.deps.repos, this.deps.vecStatus.available);
  }

  /** Embeddings are in use right now. */
  active(): boolean {
    return !!this.deps.vectors && this.settings().embeddingsActive;
  }

  /** Repos listener: deletes drop vectors at once; writes are queued. */
  noteChanged(id: string, change: 'created' | 'updated' | 'deleted'): void {
    if (change === 'deleted') {
      this.queue.delete(id);
      try {
        this.deps.vectors?.remove(id);
      } catch {
        // The note's embedding rows go with it anyway (foreign key).
      }
      return;
    }
    if (!this.active()) return;
    this.queue.add(id);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, this.deps.debounceMs ?? 3000);
  }

  /** Embeds queued notes now (tests and shutdown call it directly). */
  drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = (async () => {
      try {
        while (this.queue.size && this.active() && !this.backfillJob) {
          const ids = [...this.queue].slice(0, EMBED_BATCH);
          for (const id of ids) this.queue.delete(id);
          await this.embedNotes(ids);
        }
      } catch (e) {
        this.fail(e);
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  /**
   * Starts the backfill job for every note without current vectors (no-op when inactive, when
   * one runs, or when nothing is stale). Returns the job id.
   */
  backfill(): string | null {
    const { vectors, jobs } = this.deps;
    if (!vectors || !jobs || !this.active() || this.backfillJob) return this.backfillJob;
    const total = vectors.stale(EMBEDDING_MODEL, 1_000_000).length;
    if (!total) return null;
    const job = jobs.start({
      id: `brain-backfill-${Date.now().toString(36)}`,
      kind: 'brain_backfill',
      prId: null,
      title: 'Brain: embed notes',
      detail: `${total} notes`,
      target: { view: 'brain' },
      queued: false,
    });
    this.backfillJob = job.id;
    this.deps.onChanged?.();
    void (async () => {
      let done = 0;
      let error: string | null = null;
      try {
        for (;;) {
          job.check();
          const ids = vectors.stale(EMBEDDING_MODEL, EMBED_BATCH);
          if (!ids.length || !this.active()) break;
          await this.embedNotes(ids, job.signal);
          done += ids.length;
          job.progress(`Embedded ${Math.min(done, total)} of ${total} notes`);
        }
        job.log(`Embedded ${done} notes`);
      } catch (e) {
        if (!job.signal.aborted) {
          error = e instanceof Error ? e.message : String(e);
          this.fail(e);
        }
      } finally {
        this.backfillJob = null;
        job.end({ error });
        this.deps.onChanged?.();
        // Writes that came in meanwhile.
        if (this.queue.size) void this.drain();
      }
    })();
    return job.id;
  }

  /** The query's vector (redacted first; never stored). Null when inactive or on failure. */
  async embedQuery(text: string, signal?: AbortSignal): Promise<Float32Array | null> {
    if (!this.active()) return null;
    const e = this.deps.embedder();
    if (!e) return null;
    try {
      const r = await e.embed([redactSecrets(text).slice(0, 8000)], signal);
      this.deps.recordUsage?.(r.tokens);
      this.lastError = null;
      return r.vectors[0] ?? null;
    } catch (err) {
      this.fail(err);
      return null;
    }
  }

  status(): BrainStatus {
    const { repos, vectors, vecStatus } = this.deps;
    const counts = vectors?.counts(EMBEDDING_MODEL) ?? {
      notes: Object.values(repos.brainNotes.countsByKind()).reduce((a, b) => a + b, 0),
      embedded: 0,
      chunks: 0,
    };
    return {
      vector: vecStatus,
      model: EMBEDDING_MODEL,
      notes: counts.notes,
      embedded: counts.embedded,
      chunks: counts.chunks,
      backfillJobId: this.backfillJob,
      lastError: this.lastError,
      countsByKind: repos.brainNotes.countsByKind(),
    };
  }

  private async embedNotes(ids: string[], signal?: AbortSignal): Promise<void> {
    const { repos, vectors } = this.deps;
    const embedder = this.deps.embedder();
    if (!vectors || !embedder) return;
    const notes = repos.brainNotes.getMany(ids);
    const parts = notes.map((n) => chunkText(n.body).map((c, i) => redactSecrets(`${n.title}${i ? ` (part ${i + 1})` : ''}\n\n${c}`)));
    const flat = parts.flat();
    const vecs: Float32Array[] = [];
    let tokens = 0;
    for (let i = 0; i < flat.length; i += EMBED_BATCH) {
      const r = await embedder.embed(flat.slice(i, i + EMBED_BATCH), signal);
      vecs.push(...r.vectors);
      tokens += r.tokens;
    }
    let at = 0;
    notes.forEach((n, i) => {
      const count = parts[i]!.length;
      // A note edited while it was being embedded is left for the next pass.
      const now = repos.brainNotes.get(n.id);
      if (now && now.updatedAt === n.updatedAt) vectors.put(n.id, n.updatedAt, embedder.model, vecs.slice(at, at + count));
      at += count;
    });
    this.deps.recordUsage?.(tokens);
    this.lastError = null;
    this.deps.tracker?.track('brain_embedded', { meta: { notes: notes.length, chunks: flat.length, tokens, model: embedder.model } });
    this.deps.onChanged?.();
  }

  private fail(e: unknown): void {
    this.lastError = e instanceof Error ? e.message : String(e);
    this.deps.onChanged?.();
  }
}
