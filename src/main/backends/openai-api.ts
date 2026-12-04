import OpenAI from 'openai';
import type { Account, StreamEvent } from '@shared/types';
import { apiBaseUrl, apiKeyFor, type ChatBackend, type TranscriptTurn, type TurnRequest } from './types';
import { errorEventFromText, sdkErrorEvent } from './errors';

export const DEFAULT_OPENAI_MODEL = 'gpt-5.5';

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

  private client(account: Account, secret: string | null): OpenAI {
    return new OpenAI({ apiKey: apiKeyFor(secret), baseURL: apiBaseUrl(account), maxRetries: 1 });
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
