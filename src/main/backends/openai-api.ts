import OpenAI from 'openai';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import { apiBaseUrl, apiKeyFor, type BackendContext, type ChatBackend, type TranscriptTurn, type TurnRequest } from './types';
import { errorEventFromText, sdkErrorEvent } from './errors';

export const DEFAULT_OPENAI_MODEL = 'gpt-5.5';

// Chat-capable families only; the list endpoint also returns embeddings, audio, images...
const CHAT_MODEL = /^(gpt-|o\d)/;
const NON_CHAT = /embedding|audio|realtime|transcribe|tts|image|search|moderation|instruct/;

export function toOpenAIInput(history: TranscriptTurn[], prompt: string): OpenAI.Responses.ResponseInputItem[] {
  return [
    ...history.map((t) => ({ role: t.role, content: t.text }) as OpenAI.Responses.EasyInputMessage),
    { role: 'user', content: prompt } as OpenAI.Responses.EasyInputMessage,
  ];
}

export class OpenAIApiBackend implements ChatBackend {
  readonly id = 'openai-api' as const;
  readonly provider = 'openai' as const;
  readonly kind = 'api' as const;

  constructor(private readonly ctx: BackendContext) {}

  private client(account: Account, secret: string | null): OpenAI {
    return new OpenAI({ apiKey: apiKeyFor(secret), baseURL: apiBaseUrl(account), maxRetries: 1 });
  }

  async availability() {
    return { available: true };
  }

  async loginState(account: Account, secret: string | null): Promise<LoginState> {
    if (!secret) return { status: 'logged_out', detail: 'No API key' };
    try {
      await this.client(account, secret).models.list();
      return { status: 'logged_in', detail: 'API key valid' };
    } catch (e) {
      if (e instanceof OpenAI.AuthenticationError || e instanceof OpenAI.PermissionDeniedError) {
        return { status: 'logged_out', detail: e.message };
      }
      return { status: 'unknown', detail: e instanceof Error ? e.message : String(e) };
    }
  }

  async listModels(account: Account, secret: string | null): Promise<ModelInfo[]> {
    const client = this.client(account, secret);
    const known = new Map(this.ctx.knownModels(account.provider).map((m) => [m.id, m]));
    const out: ModelInfo[] = [];
    for await (const m of client.models.list()) {
      // OpenAI's own list mixes in embeddings/audio/images.
      if (!CHAT_MODEL.test(m.id) || NON_CHAT.test(m.id)) continue;
      out.push(
        known.get(m.id) ?? {
          id: m.id,
          provider: account.provider,
          displayName: m.id,
          inPrice: null,
          outPrice: null,
          cacheReadPrice: null,
          cacheWritePrice: null,
          contextWindow: null,
          source: 'api',
        },
      );
    }
    return out;
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const model = req.model ?? DEFAULT_OPENAI_MODEL;
    let client: OpenAI;
    try {
      client = this.client(req.account, req.secret);
    } catch (e) {
      yield { type: 'error', kind: 'auth', message: (e as Error).message };
      return;
    }
    try {
      const stream = await client.responses.create(
        {
          model,
          input: toOpenAIInput(req.history, req.prompt),
          ...(req.system ? { instructions: req.system } : {}),
          ...(/^(gpt-5|gpt-6|o\d)/.test(model) ? { reasoning: { summary: 'auto' as const } } : {}),
          store: false,
          stream: true,
        },
        { signal },
      );
      let final: OpenAI.Responses.Response | null = null;
      let incomplete = false;
      for await (const ev of stream) {
        switch (ev.type) {
          case 'response.output_text.delta':
            yield { type: 'text_delta', text: ev.delta };
            break;
          case 'response.reasoning_summary_text.delta':
            yield { type: 'thinking_delta', text: ev.delta };
            break;
          case 'response.completed':
          case 'response.incomplete':
            final = ev.response;
            incomplete = ev.type === 'response.incomplete';
            break;
          case 'response.failed':
            yield errorEventFromText(ev.response.error?.message ?? 'Response failed');
            return;
          case 'error':
            yield errorEventFromText(ev.message);
            return;
        }
        if (final) break;
      }
      if (!final) {
        yield { type: 'error', kind: 'other', message: 'Stream ended without a completion event' };
        return;
      }
      const u = final.usage;
      if (u) {
        const cached = u.input_tokens_details?.cached_tokens ?? 0;
        yield { type: 'usage', usage: { input: Math.max(0, u.input_tokens - cached), output: u.output_tokens, cacheRead: cached, cacheWrite: 0 } };
      }
      yield { type: 'done', stopReason: incomplete ? (final.incomplete_details?.reason ?? 'incomplete') : 'completed', servedModel: final.model };
    } catch (e) {
      yield openaiErrorEvent(e);
    }
  }
}

export function openaiErrorEvent(e: unknown): StreamEvent {
  // insufficient_quota is a billing wall, not a transient limit: cool down for an hour.
  return sdkErrorEvent(e, OpenAI, { resetsAt: (limit) => (limit.code === 'insufficient_quota' ? Date.now() + 3_600_000 : null) });
}
