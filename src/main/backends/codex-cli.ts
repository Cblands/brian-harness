import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { z } from 'zod';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import { serializeForCli } from '../chat/transcript';
import { cliBaseEnv, which } from '../platform/shellEnv';
import { runNdjson } from './cliRunner';
import { cliExitEvent, errorEventFromText } from './errors';
import { cliConfigDir, type BackendContext, type ChatBackend, type TurnRequest } from './types';

const ThreadStarted = z.object({ type: z.literal('thread.started'), thread_id: z.string() });
const Item = z.object({
  type: z.enum(['item.started', 'item.updated', 'item.completed']),
  item: z.looseObject({ id: z.string(), type: z.string(), text: z.string().optional() }),
});
const TurnCompleted = z.object({
  type: z.literal('turn.completed'),
  usage: z.looseObject({
    input_tokens: z.number().default(0),
    cached_input_tokens: z.number().default(0),
    cache_write_input_tokens: z.number().default(0),
    output_tokens: z.number().default(0),
  }),
});
const TurnFailed = z.object({ type: z.literal('turn.failed'), error: z.looseObject({ message: z.string() }) });
const ErrorEv = z.object({ type: z.literal('error'), message: z.string() });

/**
 * codex exec --json emits whole items (no token deltas as of 0.158). Tracks how much of each
 * item's text was already emitted so item.updated partials, if a version sends them, stream.
 */
export class CodexStreamParser {
  private readonly emitted = new Map<string, number>();
  private messages = 0;
  private usage: StreamEvent | null = null;

  parse(obj: unknown): StreamEvent[] {
    const ts = ThreadStarted.safeParse(obj);
    if (ts.success) return [{ type: 'session', sessionId: ts.data.thread_id }];

    const it = Item.safeParse(obj);
    if (it.success) {
      const { item } = it.data;
      if (!item.text || (item.type !== 'agent_message' && item.type !== 'reasoning')) return [];
      const already = this.emitted.get(item.id);
      const out: StreamEvent[] = [];
      if (already === undefined && item.type === 'agent_message' && this.messages++ > 0) {
        out.push({ type: 'text_delta', text: '\n\n' });
      }
      const text = item.text.slice(already ?? 0);
      this.emitted.set(item.id, item.text.length);
      if (text) out.push(item.type === 'agent_message' ? { type: 'text_delta', text } : { type: 'thinking_delta', text });
      return out;
    }

    const tc = TurnCompleted.safeParse(obj);
    if (tc.success) {
      const u = tc.data.usage;
      this.usage = {
        type: 'usage',
        usage: {
          // Codex reports input inclusive of cached tokens; normalise to uncached input.
          input: Math.max(0, u.input_tokens - u.cached_input_tokens),
          output: u.output_tokens,
          cacheRead: u.cached_input_tokens,
          cacheWrite: u.cache_write_input_tokens,
        },
      };
      return [this.usage, { type: 'done' }];
    }

    const tf = TurnFailed.safeParse(obj);
    const er = ErrorEv.safeParse(obj);
    const message = tf.success ? tf.data.error.message : er.success ? er.data.message : null;
    if (message !== null) {
      // Codex emits transient "Reconnecting..." errors before retrying; only turn.failed is final.
      if (!tf.success && /reconnecting|retrying/i.test(message)) return [];
      return [errorEventFromText(message)];
    }
    return [];
  }
}

export function codexArgs(req: TurnRequest): string[] {
  // --ignore-user-config: the account's config.toml (e.g. notify hooks) doesn't run on
  // Brian's turns.
  // `exec` never prompts for approval, so the plan's `-a never` isn't needed (and isn't a
  // flag on `exec` in 0.158). `exec resume` has no --sandbox flag, hence -c sandbox_mode.
  const common = ['--json', '--ignore-user-config', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"'];
  if (req.model) common.push('-m', req.model);
  if (req.system) common.push('-c', `developer_instructions=${JSON.stringify(req.system)}`);
  return req.resumeSessionId ? ['exec', 'resume', ...common, req.resumeSessionId, '-'] : ['exec', ...common, '-'];
}

export class CodexCliBackend implements ChatBackend {
  readonly id = 'codex-cli' as const;
  readonly provider = 'openai' as const;
  readonly kind = 'cli' as const;

  constructor(private readonly ctx: BackendContext) {}

  private async binary(): Promise<string | null> {
    return which('codex', await this.ctx.shellPath());
  }

  async availability() {
    const bin = await this.binary();
    return bin ? { available: true, detail: bin } : { available: false, detail: 'codex not found on PATH. Install: npm i -g @openai/codex' };
  }

  async env(account: Account): Promise<NodeJS.ProcessEnv> {
    const env = cliBaseEnv(await this.ctx.shellPath());
    const dir = cliConfigDir(account, this.ctx);
    if (dir) {
      await mkdir(dir, { recursive: true });
      env.CODEX_HOME = dir;
    }
    return env;
  }

  async loginState(account: Account): Promise<LoginState> {
    const bin = await this.binary();
    if (!bin) return { status: 'unavailable', detail: 'codex not on PATH (npm i -g @openai/codex)' };
    const env = await this.env(account);
    return new Promise((resolve) => {
      execFile(bin, ['login', 'status'], { env, timeout: 15_000 }, (err, stdout, stderr) => {
        const text = `${stdout}${stderr}`.trim();
        if (!err && /logged in/i.test(text) && !/not logged in/i.test(text)) resolve({ status: 'logged_in', detail: text });
        else resolve({ status: 'logged_out', detail: text || undefined });
      });
    });
  }

  async listModels(): Promise<ModelInfo[]> {
    return this.ctx.knownModels('openai');
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const bin = await this.binary();
    if (!bin) {
      yield { type: 'error', kind: 'unavailable', message: 'codex CLI not found on PATH (npm i -g @openai/codex)' };
      return;
    }
    const parser = new CodexStreamParser();
    const prompt = req.resumeSessionId ? req.prompt : serializeForCli(req.history, req.prompt);
    yield* runNdjson({
      procs: this.ctx.procs,
      command: bin,
      args: codexArgs(req),
      env: await this.env(req.account),
      cwd: this.ctx.cliWorkDir,
      stdin: prompt,
      signal,
      onLine: (obj) => parser.parse(obj),
      onExit: (code, stderr) => cliExitEvent('codex', code, stderr, stderr.slice(-1000)),
    });
  }
}
