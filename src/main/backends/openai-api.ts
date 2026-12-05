import type OpenAI from 'openai';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import {
  MAX_TOOL_CALLS,
  apiBaseUrl,
  apiKeyFor,
  type BackendContext,
  type ChatBackend,
  type TranscriptTurn,
  type TurnRequest,
  promptWithContext,
} from './types';
import { errorEventFromText, sdkErrorEvent } from './errors';
import { saveProducedFile } from './files';
import { parseToolArguments, runToolCalls } from './toolLoop';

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

  /** The SDK is loaded by the first call that needs it, not when the app starts (docs/architecture.md, "Startup"). */
  private async client(account: Account, secret: string | null): Promise<OpenAI> {
    const { default: Sdk } = await import('openai');
    return new Sdk({ apiKey: apiKeyFor(account, secret), baseURL: apiBaseUrl(account), maxRetries: 1 });
  }

  async availability() {
    return { available: true };
  }

  async loginState(account: Account, secret: string | null): Promise<LoginState> {
    if (!secret && account.providerBuiltin) return { status: 'logged_out', detail: 'No API key' };
    try {
      await (await this.client(account, secret)).models.list();
      return { status: 'logged_in', detail: secret ? 'API key valid' : 'Endpoint reachable (no key)' };
    } catch (e) {
      const { AuthenticationError, PermissionDeniedError } = await import('openai');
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
      // OpenAI's own list mixes in embeddings/audio/images; other providers name models freely.
      if (account.providerBuiltin && (!CHAT_MODEL.test(m.id) || NON_CHAT.test(m.id))) continue;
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
          enabled: true,
        },
      );
    }
    return out;
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const model = req.model ?? DEFAULT_OPENAI_MODEL;
    let client: OpenAI;
    try {
      client = await this.client(req.account, req.secret);
    } catch (e) {
      yield { type: 'error', kind: 'auth', message: (e as Error).message };
      return;
    }
    // OpenAI itself gets the Responses API; OpenAI-compatible providers (Ollama, Groq,
    // OpenRouter, vLLM, ...) broadly support only Chat Completions.
    if (!req.account.providerBuiltin || apiBaseUrl(req.account)) {
      yield* this.streamChatCompletions(client, model, req, signal);
      return;
    }
    const tools = req.tools?.length && req.runTool ? req.tools : null;
    const builtins = req.skills?.openaiTools ?? [];
    const cited = new Map<string, { containerId: string; filename: string }>();
    const input = toOpenAIInput(req.history, promptWithContext(req));
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let calls = 0;
    let wroteText = false;
    try {
      for (;;) {
        const stream = await client.responses.create(
          {
            model,
            input,
            ...(req.system ? { instructions: req.system } : {}),
            ...(/^(gpt-5|gpt-6|o\d)/.test(model) ? { reasoning: { summary: 'auto' as const } } : {}),
            store: false,
            stream: true,
            ...(tools || builtins.length
              ? {
                  tools: [
                    ...builtins.map((b): OpenAI.Responses.Tool =>
                      b === 'code_interpreter' ? { type: 'code_interpreter', container: { type: 'auto' } } : { type: 'web_search' },
                    ),
                    ...(tools ?? []).map((t) => ({
                      type: 'function' as const,
                      name: t.name,
                      description: t.description,
                      parameters: t.inputSchema,
                      strict: false,
                    })),
                  ],
                  // With store: false, reasoning items must travel back encrypted between tool steps.
                  include: ['reasoning.encrypted_content' as const],
                  ...(tools && calls >= MAX_TOOL_CALLS ? { tool_choice: 'none' as const } : {}),
                }
              : {}),
          },
          { signal },
        );
        let final: OpenAI.Responses.Response | null = null;
        let incomplete = false;
        let started = false;
        for await (const ev of stream) {
          switch (ev.type) {
            case 'response.output_text.delta':
              if (!started && wroteText) yield { type: 'text_delta', text: '\n\n' };
              started = true;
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
        wroteText ||= started;
        // Files code interpreter made are cited in the answer; remember them for download.
        for (const item of final.output) {
          if (item.type !== 'message') continue;
          for (const part of item.content) {
            if (part.type !== 'output_text') continue;
            for (const a of part.annotations ?? []) {
              if (a.type === 'container_file_citation') cited.set(a.file_id, { containerId: a.container_id, filename: a.filename });
            }
          }
        }
        const u = final.usage;
        if (u) {
          const cached = u.input_tokens_details?.cached_tokens ?? 0;
          total.input += Math.max(0, u.input_tokens - cached);
          total.output += u.output_tokens;
          total.cacheRead += cached;
        }
        const fcalls = final.output.filter((o): o is OpenAI.Responses.ResponseFunctionToolCall => o.type === 'function_call');
        if (tools && !incomplete && fcalls.length) {
          input.push(...(final.output as unknown as OpenAI.Responses.ResponseInputItem[]));
          const requested = fcalls.map((fc) => ({ id: fc.call_id, name: fc.name, ...parseToolArguments(fc.arguments) }));
          // What the turn has used so far, before its tools run (see the Anthropic backend).
          yield { type: 'usage', usage: { ...total, cacheWrite: 0 } };
          calls = yield* runToolCalls(req, requested, calls, (c, r) => {
            input.push({ type: 'function_call_output', call_id: c.id, output: r.isError ? `Error: ${r.output}` : r.output });
          });
          continue;
        }
        if (req.skills && cited.size) {
          for (const [fileId, f] of cited) {
            try {
              const res = await client.containers.files.content.retrieve(fileId, { container_id: f.containerId });
              yield await saveProducedFile(req.skills.attachDir, f.filename, Buffer.from(await res.arrayBuffer()), null);
            } catch (e) {
              yield { type: 'text_delta', text: `\n\n[Could not download ${f.filename}: ${e instanceof Error ? e.message : String(e)}]` };
            }
          }
        }
        yield { type: 'usage', usage: { ...total, cacheWrite: 0 } };
        yield { type: 'done', stopReason: incomplete ? (final.incomplete_details?.reason ?? 'incomplete') : 'completed', servedModel: final.model };
        return;
      }
    } catch (e) {
      yield await openaiErrorEvent(e);
    }
  }

  private async *streamChatCompletions(client: OpenAI, model: string, req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      ...(req.system ? [{ role: 'system' as const, content: req.system }] : []),
      ...req.history.map((t) => ({ role: t.role, content: t.text })),
      { role: 'user', content: promptWithContext(req) },
    ];
    const tools = req.tools?.length && req.runTool ? req.tools : null;
    const total = { input: 0, output: 0, cacheRead: 0 };
    let calls = 0;
    let wroteText = false;
    try {
      for (;;) {
        const stream = await client.chat.completions.create(
          {
            model,
            messages,
            stream: true,
            stream_options: { include_usage: true },
            ...(tools
              ? {
                  tools: tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
                  ...(calls >= MAX_TOOL_CALLS ? { tool_choice: 'none' as const } : {}),
                }
              : {}),
          },
          { signal },
        );
        let served: string | undefined;
        let finish: string | undefined;
        let usage: OpenAI.Completions.CompletionUsage | undefined;
        let text = '';
        const pending = new Map<number, { id: string; name: string; args: string }>();
        for await (const chunk of stream) {
          served ??= chunk.model;
          if (chunk.usage) usage = chunk.usage;
          const choice = chunk.choices[0];
          if (!choice) continue;
          const delta = choice.delta as { content?: string | null; reasoning_content?: string | null; reasoning?: string | null } & Pick<
            OpenAI.Chat.ChatCompletionChunk.Choice.Delta,
            'tool_calls'
          >;
          const reasoning = delta.reasoning_content ?? delta.reasoning;
          if (reasoning) yield { type: 'thinking_delta', text: reasoning };
          if (delta.content) {
            if (!text && wroteText) yield { type: 'text_delta', text: '\n\n' };
            text += delta.content;
            yield { type: 'text_delta', text: delta.content };
          }
          for (const tc of delta.tool_calls ?? []) {
            const cur = pending.get(tc.index) ?? { id: '', name: '', args: '' };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name += tc.function.name;
            if (tc.function?.arguments) cur.args += tc.function.arguments;
            pending.set(tc.index, cur);
          }
          if (choice.finish_reason) finish = choice.finish_reason;
        }
        wroteText ||= !!text;
        if (usage) {
          const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
          total.input += Math.max(0, usage.prompt_tokens - cached);
          total.output += usage.completion_tokens;
          total.cacheRead += cached;
        }
        if (tools && pending.size && finish !== 'length') {
          const list = [...pending.entries()].sort(([a], [b]) => a - b).map(([, v], i) => ({ ...v, id: v.id || `call_${calls + i}` }));
          messages.push({
            role: 'assistant',
            content: text || null,
            tool_calls: list.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.args || '{}' } })),
          });
          const requested = list.map((c) => ({ id: c.id, name: c.name, ...parseToolArguments(c.args) }));
          yield { type: 'usage', usage: { ...total, cacheWrite: 0 } };
          calls = yield* runToolCalls(req, requested, calls, (c, r) => {
            messages.push({ role: 'tool', tool_call_id: c.id, content: r.isError ? `Error: ${r.output}` : r.output });
          });
          continue;
        }
        if (usage || total.input || total.output) {
          yield { type: 'usage', usage: { ...total, cacheWrite: 0 } };
        }
        yield { type: 'done', stopReason: finish ?? 'stop', servedModel: served };
        return;
      }
    } catch (e) {
      yield await openaiErrorEvent(e);
    }
  }
}

export async function openaiErrorEvent(e: unknown): Promise<StreamEvent> {
  // insufficient_quota is a billing wall, not a transient limit: cool down for an hour.
  return sdkErrorEvent(e, (await import('openai')).default, { resetsAt: (limit) => (limit.code === 'insufficient_quota' ? Date.now() + 3_600_000 : null) });
}
