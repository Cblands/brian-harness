import OpenAI from 'openai';
import type { Account } from '@shared/types';
import { apiBaseUrl, apiKeyFor } from '../backends/types';

export const EMBEDDING_MODEL = 'text-embedding-3-small';
/** Inputs per request (well under the API's limit; keeps a failed batch cheap to retry). */
export const EMBED_BATCH = 32;

export interface Embedder {
  readonly model: string;
  /** One vector per text, in order. Texts must already be redacted. */
  embed(texts: string[], signal?: AbortSignal): Promise<{ vectors: Float32Array[]; tokens: number }>;
}

/** OpenAI (or an OpenAI-compatible provider) embeddings through one of the user's API-key accounts. */
export class OpenAiEmbedder implements Embedder {
  readonly model = EMBEDDING_MODEL;
  private readonly client: OpenAI;

  constructor(account: Account, secret: string | null, fetchImpl?: typeof fetch) {
    if (account.family !== 'openai' || account.kind !== 'api') throw new Error(`${account.label} can't make embeddings: pick an OpenAI API-key account`);
    this.client = new OpenAI({ apiKey: apiKeyFor(account, secret), baseURL: apiBaseUrl(account), maxRetries: 2, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<{ vectors: Float32Array[]; tokens: number }> {
    if (!texts.length) return { vectors: [], tokens: 0 };
    const r = await this.client.embeddings.create({ model: this.model, input: texts, encoding_format: 'float' }, { signal });
    const vectors = [...r.data].sort((a, b) => a.index - b.index).map((d) => Float32Array.from(d.embedding));
    if (vectors.length !== texts.length) throw new Error(`Expected ${texts.length} embeddings, got ${vectors.length}`);
    return { vectors, tokens: r.usage?.total_tokens ?? 0 };
  }
}
