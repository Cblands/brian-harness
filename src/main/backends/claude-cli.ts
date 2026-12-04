import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { z } from 'zod';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import { serializeForCli } from '../chat/transcript';
import { cliBaseEnv, which } from '../platform/shellEnv';
import { runNdjson } from './cliRunner';
import { cliExitEvent, errorEventFromText } from './errors';
import { cliConfigDir, type BackendContext, type ChatBackend, type TurnRequest } from './types';

// zod per line (plan risk: CLI stream schema drift). Unknown or malformed lines are skipped.
const Init = z.object({ type: z.literal('system'), subtype: z.literal('init'), session_id: z.string(), model: z.string().optional() });
const ApiRetry = z.object({
  type: z.literal('system'),
  subtype: z.literal('api_retry'),
  error: z.string().optional(),
  error_status: z.number().nullable().optional(),
});
const StreamEv = z.object({
  type: z.literal('stream_event'),
  event: z.looseObject({ type: z.string() }),
});
const RateLimit = z.object({
  type: z.literal('rate_limit_event'),
  rate_limit_info: z.looseObject({
    status: z.string(),
    resetsAt: z.number().nullable().optional(),
    rateLimitType: z.string().optional(),
    utilization: z.number().nullable().optional(),
  }),
});
const Assistant = z.object({
  type: z.literal('assistant'),
  message: z.looseObject({ model: z.string().optional(), content: z.array(z.looseObject({ type: z.string() })) }),
});
const Usage = z.looseObject({
  input_tokens: z.number().default(0),
  output_tokens: z.number().default(0),
  cache_read_input_tokens: z.number().default(0),
  cache_creation_input_tokens: z.number().default(0),
});
const Result = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean().default(false),
  result: z.string().optional(),
  session_id: z.string().optional(),
  stop_reason: z.string().nullable().optional(),
  total_cost_usd: z.number().optional(),
  usage: Usage.optional(),
  errors: z.array(z.string()).optional(),
});

/** Per-run parser state: served model and raw assistant blocks for storage. */
export class ClaudeStreamParser {
  servedModel: string | undefined;
  readonly rawBlocks: unknown[] = [];

  parse(obj: unknown): StreamEvent[] {
    const init = Init.safeParse(obj);
    if (init.success) return [{ type: 'session', sessionId: init.data.session_id }];

    const se = StreamEv.safeParse(obj);
    if (se.success) {
      const ev = se.data.event as { type: string; delta?: { type?: string; text?: string; thinking?: string }; message?: { model?: string } };
      if (ev.type === 'message_start' && ev.message?.model) this.servedModel = ev.message.model;
      if (ev.type === 'content_block_delta' && ev.delta) {
        if (ev.delta.type === 'text_delta' && ev.delta.text) return [{ type: 'text_delta', text: ev.delta.text }];
        if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) return [{ type: 'thinking_delta', text: ev.delta.thinking }];
      }
      return [];
    }

    const rl = RateLimit.safeParse(obj);
    if (rl.success) {
      const info = rl.data.rate_limit_info;
      const resetsAt = info.resetsAt ? info.resetsAt * 1000 : null;
      const kind = info.rateLimitType ?? 'unknown';
      const remaining = typeof info.utilization === 'number' ? Math.max(0, 1 - info.utilization) : null;
      const events: StreamEvent[] = [{ type: 'rate_limit_window', kind, resetsAt, status: info.status, remaining }];
      if (info.status === 'rejected') {
        events.push({ type: 'rate_limited', resetsAt, message: `Subscription ${kind} limit reached` });
      }
      return events;
    }

    const retry = ApiRetry.safeParse(obj);
    if (retry.success && (retry.data.error === 'rate_limit' || retry.data.error_status === 429)) {
      return [{ type: 'rate_limited', resetsAt: null, message: 'Rate limited (api_retry)' }];
    }

    const asst = Assistant.safeParse(obj);
    if (asst.success) {
      this.servedModel ??= asst.data.message.model;
      this.rawBlocks.push(...asst.data.message.content);
      return [];
    }

    const res = Result.safeParse(obj);
    if (res.success) {
      const r = res.data;
      const events: StreamEvent[] = [];
      if (r.session_id) events.push({ type: 'session', sessionId: r.session_id });
      if (r.usage) {
        events.push({
          type: 'usage',
          usage: {
            input: r.usage.input_tokens,
            output: r.usage.output_tokens,
            cacheRead: r.usage.cache_read_input_tokens,
            cacheWrite: r.usage.cache_creation_input_tokens,
            reportedCostUsd: r.total_cost_usd,
          },
        });
      }
      if (r.is_error || r.subtype !== 'success') {
        events.push(errorEventFromText(r.result || r.errors?.join('; ') || r.subtype));
      } else {
        events.push({
          type: 'done',
          stopReason: r.stop_reason ?? undefined,
          servedModel: this.servedModel,
          raw: this.rawBlocks.length ? { blocks: this.rawBlocks } : undefined,
        });
      }
      return events;
    }
    return [];
  }
}

export function claudeArgs(req: TurnRequest, sessionId: string): string[] {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode',
    'dontAsk',
    // No MCP servers, and Claude Code's own tools stay off.
    '--strict-mcp-config',
    '--tools',
    '',
    // Only project settings, and cwd is an empty dir: the user's hooks and plugins from
    // ~/.claude/settings.json don't run on harness turns.
    '--setting-sources',
    'project',
  ];
  if (req.model) args.push('--model', req.model);
  // Replace (not append) Claude Code's coding-agent prompt: chat behaves like the API
  // backends, and a turn costs ~200 input tokens instead of ~6.4k cache-creation tokens.
  if (req.system) args.push('--system-prompt', req.system);
  if (req.resumeSessionId) args.push('--resume', req.resumeSessionId);
  else args.push('--session-id', sessionId);
  return args;
}

export class ClaudeCliBackend implements ChatBackend {
  readonly id = 'claude-cli' as const;
  readonly provider = 'anthropic' as const;
  readonly kind = 'cli' as const;

  constructor(private readonly ctx: BackendContext) {}

  private async binary(): Promise<string | null> {
    return which('claude', await this.ctx.shellPath());
  }

  async availability() {
    const bin = await this.binary();
    return bin ? { available: true, detail: bin } : { available: false, detail: 'claude not found on PATH. Install: brew install claude-code' };
  }

  async env(account: Account): Promise<NodeJS.ProcessEnv> {
    const env = cliBaseEnv(await this.ctx.shellPath());
    env.DISABLE_AUTOUPDATER = '1';
    const dir = cliConfigDir(account, this.ctx);
    if (dir) {
      await mkdir(dir, { recursive: true });
      env.CLAUDE_CONFIG_DIR = dir;
    }
    return env;
  }

  async loginState(account: Account): Promise<LoginState> {
    const bin = await this.binary();
    if (!bin) return { status: 'unavailable', detail: 'claude not on PATH' };
    const env = await this.env(account);
    return new Promise((resolve) => {
      execFile(bin, ['auth', 'status', '--json'], { env, timeout: 15_000 }, (err, stdout) => {
        try {
          const s = JSON.parse(stdout) as { loggedIn?: boolean; email?: string; subscriptionType?: string; authMethod?: string };
          if (s.loggedIn) {
            resolve({ status: 'logged_in', detail: [s.email, s.subscriptionType].filter(Boolean).join(' · ') || s.authMethod });
          } else resolve({ status: 'logged_out' });
        } catch {
          resolve({ status: 'unknown', detail: err?.message ?? 'Unparseable auth status' });
        }
      });
    });
  }

  async listModels(): Promise<ModelInfo[]> {
    return this.ctx.knownModels('anthropic');
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const bin = await this.binary();
    if (!bin) {
      yield { type: 'error', kind: 'unavailable', message: 'claude CLI not found on PATH' };
      return;
    }
    const parser = new ClaudeStreamParser();
    const sessionId = randomUUID();
    const prompt = req.resumeSessionId ? req.prompt : serializeForCli(req.history, req.prompt);
    yield* runNdjson({
      procs: this.ctx.procs,
      command: bin,
      args: claudeArgs(req, sessionId),
      env: await this.env(req.account),
      cwd: this.ctx.cliWorkDir,
      stdin: prompt,
      signal,
      onLine: (obj) => parser.parse(obj),
      onExit: (code, stderr) => cliExitEvent('claude', code, stderr),
    });
  }
}
