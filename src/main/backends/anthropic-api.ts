import type Anthropic from '@anthropic-ai/sdk';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import { saveProducedFile } from './files';
import { cachedSystem, withBreakpoints } from './anthropicCache';
import { sdkErrorEvent } from './errors';
import { runToolCalls } from './toolLoop';
import { MAX_TOOL_CALLS, apiBaseUrl, apiKeyFor, type BackendContext, type ChatBackend, type TranscriptTurn, type TurnRequest } from './types';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5';

/** Haiku 4.5 and older take budget_tokens (or nothing); 4.6+ / 5.x take adaptive. */
function supportsAdaptiveThinking(model: string): boolean {
  return !/haiku-4-5|-4-5|-4-1|-4-0|-3-/.test(model);
}

/** Server-side refusal fallbacks (default mode) for models with safety classifiers. */
function wantsRefusalFallback(model: string): boolean {
  return model === 'claude-fable-5-1' || model === 'claude-opus-5';
}

export function maxTokensFor(model: string): number {
  return model.includes('haiku') ? 32_000 : 64_000;
}

export function toAnthropicMessages(history: TranscriptTurn[], prompt: string, context?: string | null): Anthropic.Beta.BetaMessageParam[] {
  // Text-only replay: no thinking blocks are sent, so model switches and Fable 5.1's
  // preserved-thinking prefix check can never 400 a request. This turn's context (retrieved
  // notes) is a second block, after the cache breakpoint on the prompt's own text.
  const last: Anthropic.Beta.BetaMessageParam = context
    ? {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'text', text: context },
        ],
      }
    : { role: 'user', content: prompt };
  return [...history.map((t) => ({ role: t.role, content: t.text })), last];
}

export class AnthropicApiBackend implements ChatBackend {
  readonly id = 'anthropic-api' as const;
  readonly provider = 'anthropic' as const;
  readonly kind = 'api' as const;

  constructor(private readonly ctx: BackendContext) {}

  /** The SDK is loaded by the first call that needs it, not when the app starts (docs/architecture.md, "Startup"). */
  private async client(account: Account, secret: string | null): Promise<Anthropic> {
    const { default: Sdk } = await import('@anthropic-ai/sdk');
    return new Sdk({ apiKey: apiKeyFor(account, secret), baseURL: apiBaseUrl(account), maxRetries: 1 });
  }

  async availability() {
    return { available: true };
  }

  async loginState(account: Account, secret: string | null): Promise<LoginState> {
    if (!secret && account.providerBuiltin) return { status: 'logged_out', detail: 'No API key' };
    try {
      await (await this.client(account, secret)).models.list({ limit: 1 });
      return { status: 'logged_in', detail: 'API key valid' };
    } catch (e) {
      const { AuthenticationError, PermissionDeniedError } = await import('@anthropic-ai/sdk');
      if (e instanceof AuthenticationError || e instanceof PermissionDeniedError) {
        return { status: 'logged_out', detail: e.message };
      }
      return { status: 'unknown', detail: e instanceof Error ? e.message : String(e) };
    }
  }

  async listModels(account: Account, secret: string | null): Promise<ModelInfo[]> {
    const client = await this.client(account, secret);
    const known = new Map(this.ctx.knownModels(account.provider).map((m) => [m.id, m]));
    const out: ModelInfo[] = [];
    for await (const m of client.models.list()) {
      const k = known.get(m.id);
      const ctxWindow = (m as { max_input_tokens?: number }).max_input_tokens ?? null;
      out.push(
        k ?? {
          id: m.id,
          provider: account.provider,
          displayName: m.display_name,
          inPrice: null,
          outPrice: null,
          cacheReadPrice: null,
          cacheWritePrice: null,
          contextWindow: ctxWindow,
          source: 'api',
          enabled: true,
        },
      );
    }
    return out;
  }

  /**
   * Exact input tokens for this request (count_tokens endpoint; free). Used to decide whether
   * a long conversation must be trimmed. Null when the endpoint isn't available (proxies).
   */
  async countTokens(req: TurnRequest): Promise<number | null> {
    try {
      const model = req.model ?? DEFAULT_ANTHROPIC_MODEL;
      const client = await this.client(req.account, req.secret);
      const r = await client.beta.messages.countTokens({
        model,
        messages: toAnthropicMessages(req.history, req.prompt, req.context),
        ...(req.system ? { system: req.system } : {}),
        ...(req.tools?.length
          ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema })) }
          : {}),
      });
      return r.input_tokens;
    } catch {
      return null;
    }
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const model = req.model ?? DEFAULT_ANTHROPIC_MODEL;
    let client: Anthropic;
    try {
      client = await this.client(req.account, req.secret);
    } catch (e) {
      yield { type: 'error', kind: 'auth', message: (e as Error).message };
      return;
    }
    // Beta features only against Anthropic's own API; proxies may reject unknown fields.
    const official = req.account.providerBuiltin && !apiBaseUrl(req.account);
    const fallback = official && wantsRefusalFallback(model);
    const tools = req.tools?.length && req.runTool ? req.tools : null;
    const skills = req.skills?.anthropic?.length ? req.skills.anthropic : null;
    let containerId: string | null = null;
    const producedFileIds: string[] = [];
    const messages = toAnthropicMessages(req.history, req.prompt, req.context);
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const raw: unknown[] = [];
    let calls = 0;
    let wroteText = false;
    try {
      for (;;) {
        const params: Anthropic.Beta.MessageCreateParamsStreaming = {
          model,
          max_tokens: maxTokensFor(model),
          // Cache breakpoints on a copy: the stable prefix is read back on every step and turn.
          messages: withBreakpoints(messages, req.history.length),
          stream: true,
          ...(req.system ? { system: cachedSystem(req.system) } : {}),
          ...(supportsAdaptiveThinking(model) ? { thinking: { type: 'adaptive', display: 'summarized' } } : {}),
          ...(fallback || skills
            ? { betas: [...(fallback ? ['server-side-fallback-2026-07-01'] : []), ...(skills ? ['code-execution-2025-08-25'] : [])] }
            : {}),
          ...(fallback ? { fallbacks: 'default' } : {}),
          // Skills run in Anthropic's code execution container; the container carries over
          // between steps of one turn.
          ...(skills ? { container: { skills, ...(containerId ? { id: containerId } : {}) } } : {}),
          ...(tools || skills
            ? {
                tools: [
                  ...(skills ? [{ type: 'code_execution_20260521' as const, name: 'code_execution' as const }] : []),
                  ...(tools ?? []).map((t) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
                    // Large inputs stream as generated; the registry validates every input.
                    ...(official ? { eager_input_streaming: true } : {}),
                  })),
                ],
                // Past the call limit the model must answer with what it has.
                ...(tools && calls >= MAX_TOOL_CALLS ? { tool_choice: { type: 'none' as const } } : {}),
              }
            : {}),
        };
        const stream = client.beta.messages.stream(params, { signal });
        let started = false;
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta') {
            if (ev.delta.type === 'text_delta') {
              // Text from a later step of a tool loop starts a new paragraph.
              if (!started && wroteText) yield { type: 'text_delta', text: '\n\n' };
              started = true;
              yield { type: 'text_delta', text: ev.delta.text };
            } else if (ev.delta.type === 'thinking_delta') yield { type: 'thinking_delta', text: ev.delta.thinking };
          }
        }
        const final = await stream.finalMessage();
        const u = final.usage;
        total.input += u.input_tokens;
        total.output += u.output_tokens;
        total.cacheRead += u.cache_read_input_tokens ?? 0;
        total.cacheWrite += u.cache_creation_input_tokens ?? 0;
        raw.push(...final.content);
        wroteText ||= started;
        containerId = (final as { container?: { id?: string } | null }).container?.id ?? containerId;
        for (const b of final.content) {
          const r = (b as { type: string; content?: { type?: string; content?: { type?: string; file_id?: string }[] } }).content;
          if ((b.type === 'bash_code_execution_tool_result' || b.type === 'text_editor_code_execution_tool_result') && Array.isArray(r?.content)) {
            for (const f of r.content) if (f.file_id && !producedFileIds.includes(f.file_id)) producedFileIds.push(f.file_id);
          }
        }
        if (tools && final.stop_reason === 'tool_use') {
          const uses = final.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
          messages.push({ role: 'assistant', content: final.content as Anthropic.Beta.BetaContentBlockParam[] });
          const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
          // What the turn has used so far, before its tools run: a run with a cost limit is stopped between steps, not after the last.
          yield { type: 'usage', usage: { ...total } };
          calls = yield* runToolCalls(req, uses, calls, (use, r) => {
            results.push({ type: 'tool_result', tool_use_id: use.id, content: r.output, is_error: r.isError });
          });
          messages.push({ role: 'user', content: results });
          continue;
        }
        if (final.stop_reason === 'pause_turn') {
          messages.push({ role: 'assistant', content: final.content as Anthropic.Beta.BetaContentBlockParam[] });
          continue;
        }
        // Files the skills made: download each into the conversation's attachments folder.
        if (req.skills && producedFileIds.length) {
          for (const id of producedFileIds) {
            try {
              const meta = await client.files.retrieveMetadata(id);
              const res = await client.files.download(id);
              yield await saveProducedFile(req.skills.attachDir, meta.filename, Buffer.from(await res.arrayBuffer()), meta.mime_type ?? null);
            } catch (e) {
              yield { type: 'text_delta', text: `\n\n[Could not download a produced file (${id}): ${e instanceof Error ? e.message : String(e)}]` };
            }
          }
        }
        yield { type: 'usage', usage: { ...total } };
        yield { type: 'done', stopReason: final.stop_reason ?? undefined, servedModel: final.model, raw: { blocks: raw } };
        return;
      }
    } catch (e) {
      yield await anthropicErrorEvent(e);
    }
  }
}

export async function anthropicErrorEvent(e: unknown): Promise<StreamEvent> {
  return sdkErrorEvent(e, (await import('@anthropic-ai/sdk')).default);
}
