import Anthropic from '@anthropic-ai/sdk';
import type { Account, StreamEvent } from '@shared/types';
import { sdkErrorEvent } from './errors';
import { apiBaseUrl, apiKeyFor, type ChatBackend, type TranscriptTurn, type TurnRequest } from './types';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5';

/** Haiku 4.5 and older take budget_tokens (or nothing); 4.6+ / 5.x take adaptive. */
function supportsAdaptiveThinking(model: string): boolean {
  return !/haiku-4-5|-4-5|-4-1|-4-0|-3-/.test(model);
}

/** Server-side refusal fallbacks (default mode) for models with safety classifiers. */
function wantsRefusalFallback(model: string): boolean {
  return model === 'claude-fable-5-1' || model === 'claude-opus-5';
}

function maxTokensFor(model: string): number {
  return model.includes('haiku') ? 32_000 : 64_000;
}

export function toAnthropicMessages(history: TranscriptTurn[], prompt: string): Anthropic.Beta.BetaMessageParam[] {
  // Text-only replay: no thinking blocks are sent, so model switches and Fable 5.1's
  // preserved-thinking prefix check can never 400 a request.
  return [...history.map((t) => ({ role: t.role, content: t.text })), { role: 'user' as const, content: prompt }];
}

export class AnthropicApiBackend implements ChatBackend {
  readonly id = 'anthropic-api' as const;
  readonly provider = 'anthropic' as const;
  readonly kind = 'api' as const;

  private client(account: Account, secret: string | null): Anthropic {
    return new Anthropic({ apiKey: apiKeyFor(secret), baseURL: apiBaseUrl(account), maxRetries: 1 });
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const model = req.model ?? DEFAULT_ANTHROPIC_MODEL;
    let client: Anthropic;
    try {
      client = this.client(req.account, req.secret);
    } catch (e) {
      yield { type: 'error', kind: 'auth', message: (e as Error).message };
      return;
    }
    // Beta features only against Anthropic's own API; proxies may reject unknown fields.
    const official = !apiBaseUrl(req.account);
    const fallback = official && wantsRefusalFallback(model);
    const params: Anthropic.Beta.MessageCreateParamsStreaming = {
      model,
      max_tokens: maxTokensFor(model),
      messages: toAnthropicMessages(req.history, req.prompt),
      stream: true,
      ...(req.system ? { system: req.system } : {}),
      ...(supportsAdaptiveThinking(model) ? { thinking: { type: 'adaptive', display: 'summarized' } } : {}),
      ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    };
    try {
      const stream = client.beta.messages.stream(params, { signal });
      for await (const ev of stream) {
        if (ev.type === 'content_block_delta') {
          if (ev.delta.type === 'text_delta') yield { type: 'text_delta', text: ev.delta.text };
          else if (ev.delta.type === 'thinking_delta') yield { type: 'thinking_delta', text: ev.delta.thinking };
        }
      }
      const final = await stream.finalMessage();
      const u = final.usage;
      yield {
        type: 'usage',
        usage: {
          input: u.input_tokens,
          output: u.output_tokens,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
        },
      };
      yield { type: 'done', stopReason: final.stop_reason ?? undefined, servedModel: final.model, raw: { blocks: final.content } };
    } catch (e) {
      yield anthropicErrorEvent(e);
    }
  }
}

export function anthropicErrorEvent(e: unknown): StreamEvent {
  // 402 is a billing problem with the account.
  return sdkErrorEvent(e, Anthropic, { authStatus: 402 });
}
