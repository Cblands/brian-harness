import { execFile } from 'node:child_process';
import { mkdir, open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import { serializeForCli } from '../chat/transcript';
import { cliBaseEnv, directLoopback, which, envForUntrustedCode } from '../platform/shellEnv';
import { parseCodexRateLimits } from '../usage/planUsage';
import { runNdjson } from './cliRunner';
import { cliExitEvent, errorEventFromText } from './errors';
import { codexGitEnvArgs, codexSandboxArgs, toml, toolchainDirs } from './codexSandbox';
import { cliConfigDir, type BackendContext, type ChatBackend, type PlanUsageResult, type TurnRequest, promptWithContext } from './types';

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
  private readonly toolsSeen = new Set<string>();

  /** MCP tool calls (item type mcp_tool_call): a tool_use when it starts, a tool_result when it ends. */
  private mcpCall(phase: string, item: Record<string, unknown>): StreamEvent[] {
    const id = String(item.id);
    const out: StreamEvent[] = [];
    if (!this.toolsSeen.has(id)) {
      this.toolsSeen.add(id);
      out.push({ type: 'tool_use', id, name: String(item.tool ?? 'tool'), input: item.arguments ?? {} });
    }
    if (phase === 'item.completed') {
      const result = item.result as { content?: { text?: string }[] } | null | undefined;
      const error = item.error as { message?: string } | string | null | undefined;
      const text = Array.isArray(result?.content) ? result!.content.map((c) => c.text ?? '').join('') : '';
      const errText = typeof error === 'string' ? error : (error?.message ?? '');
      out.push({ type: 'tool_result', toolUseId: id, output: errText || text, isError: !!errText || item.status === 'failed' });
      // Text after a tool step starts a new paragraph.
      if (this.messages > 0) this.messages = 1;
    }
    return out;
  }
  private messages = 0;
  private usage: StreamEvent | null = null;

  parse(obj: unknown): StreamEvent[] {
    const ts = ThreadStarted.safeParse(obj);
    if (ts.success) return [{ type: 'session', sessionId: ts.data.thread_id }];

    const it = Item.safeParse(obj);
    if (it.success && it.data.item.type === 'mcp_tool_call') return this.mcpCall(it.data.type, it.data.item);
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

/** The variable a Codex run reads the turn's MCP token from. */
export const CODEX_MCP_TOKEN_ENV = 'BRIAN_MCP_TOKEN';

/**
 * Brian's MCP server for codex. The account's config.toml is ignored on Brian's turns
 * (--ignore-user-config), so the server comes in as -c overrides: its address on 127.0.0.1, and the
 * name of the variable that holds the turn's token (the token itself is never in argv; see
 * `codexMcpEnv`). Only this turn's tools are enabled. Commands the model runs do not get the variable.
 */
export function codexMcpArgs(mcp: NonNullable<TurnRequest['mcp']>): string[] {
  return [
    '-c',
    `mcp_servers.brian.url=${toml(mcp.url)}`,
    '-c',
    `mcp_servers.brian.bearer_token_env_var=${toml(CODEX_MCP_TOKEN_ENV)}`,
    '-c',
    `mcp_servers.brian.enabled_tools=[${mcp.tools.map(toml).join(', ')}]`,
    // Codex would otherwise ask to approve each MCP call (impossible under exec). Brian's
    // server only offers this turn's tools, and writes become proposals behind it.
    '-c',
    'mcp_servers.brian.default_tools_approval_mode="approve"',
    '-c',
    `shell_environment_policy.exclude=[${toml(CODEX_MCP_TOKEN_ENV)}]`,
  ];
}

/** The environment a Codex turn with Brian's tools runs in: the same, plus the turn's token. */
export function codexMcpEnv(env: NodeJS.ProcessEnv, mcp: TurnRequest['mcp']): NodeJS.ProcessEnv {
  return mcp?.tools.length ? { ...env, [CODEX_MCP_TOKEN_ENV]: mcp.token } : env;
}

/**
 * Tools Codex gives a run by itself, which no run of Brian's may have. Signed in with ChatGPT, Codex
 * offers a web tool that opens any address it is asked to, the account's apps (pages, sites and
 * settings on the ChatGPT account, many of them writes), a request to install a plugin, image
 * generation, goals and a sleep tool. None of them is the sandbox's business, and with the approval
 * policy `never` Codex runs them without asking: a model steered by a pull request could send out
 * what it read, or change the account. A run gets the tools Brian gives it and nothing else.
 *
 * Written as `features.<name>=false`, not `--disable <name>`: Codex refuses to start on a feature
 * name it does not know, and ignores an unknown one written this way.
 */
export const CODEX_OWN_TOOLS_OFF: readonly string[] = [
  'web_search="disabled"',
  ...['apps', 'plugins', 'image_generation', 'goals', 'sleep_tool'].map((feature) => `features.${feature}=false`),
];

/**
 * What every Codex run starts with. The account's config.toml (notify hooks, MCP servers) and any rules
 * files are not loaded, hooks are off, and `AGENTS.md` files are not read into the prompt: on a chat turn
 * there are none, and in a checkout they are the pull request author's text. Codex does not load a
 * project's own `.codex` configuration unless the project is trusted, and Brian never trusts one.
 * With the approval policy `never`, a command the sandbox stops fails; nothing runs outside it.
 */
const COMMON = [
  '--json',
  '--ignore-user-config',
  '--ignore-rules',
  '--skip-git-repo-check',
  '--disable',
  'hooks',
  '-c',
  'project_doc_max_bytes=0',
  '-c',
  'approval_policy="never"',
  ...CODEX_OWN_TOOLS_OFF.flatMap((setting) => ['-c', setting]),
];

/**
 * A chat turn. `cwd` is Brian's scratch folder. Codex's command and image tools are off: the turn has
 * Brian's tools through its MCP server and nothing else, like a chat turn on Claude Code. The one
 * exception is an account with skills (`skillsDir`): Codex reads a skill's files with its command tool,
 * so that stays, in a sandbox that reads the skills folder and the scratch folder and writes nothing.
 *
 * `exec` never prompts for approval. `exec resume` has no --sandbox flag; the profile comes in as -c
 * overrides on both.
 */
export function codexArgs(req: TurnRequest, run: { cwd: string; skillsDir: string | null }): string[] {
  const common = [...COMMON, ...codexSandboxArgs({ read: [run.cwd, ...(run.skillsDir ? [run.skillsDir] : [])] }), '--disable', 'view_image'];
  if (!run.skillsDir) common.push('--disable', 'shell_tool');
  if (req.model) common.push('-m', req.model);
  if (req.system) common.push('-c', `developer_instructions=${JSON.stringify(req.system)}`);
  if (req.mcp?.tools.length) common.push(...codexMcpArgs(req.mcp));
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
    // Brian's MCP server is on 127.0.0.1: a proxy named in the environment must not sit in between.
    const env = directLoopback(cliBaseEnv(await this.ctx.shellPath()));
    const dir = cliConfigDir(account, this.ctx);
    if (dir) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      env.CODEX_HOME = dir;
    }
    return env;
  }

  async logout(account: Account): Promise<void> {
    const bin = await this.binary();
    if (!bin) return;
    const env = await this.env(account);
    await new Promise<void>((done) => execFile(bin, ['logout'], { env, timeout: 15_000 }, () => done()));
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

  /**
   * Codex records the plan's rate limits in its own session log after every turn. The
   * newest entry is read from this account's CODEX_HOME: free, but only as fresh as the
   * account's last turn (by Brian or by the user's own codex use).
   */
  async planUsage(account: Account): Promise<PlanUsageResult> {
    const home = cliConfigDir(account, this.ctx) ?? join(homedir(), '.codex');
    const files = await newestSessionFiles(join(home, 'sessions'), 8);
    const now = Date.now();
    for (const file of files) {
      const lines = (await readTail(file, 512 * 1024)).split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]!.includes('"rate_limits"')) continue;
        const parsed = parseCodexRateLimits(lines[i]!, now);
        if (parsed && parsed.windows.length) return { status: 'ok', windows: parsed.windows, observedAt: parsed.observedAt ?? now };
      }
    }
    return { status: 'no_data', detail: 'No Codex turns recorded for this account yet; limits appear after its first turn' };
  }

  /**
   * Runs Codex as a coding agent in `cwd` (a throwaway worktree). Its commands read `cwd` and
   * `readDirs` and nothing else under the home folder, with no network; `writable` lets them edit
   * `cwd` and, to build and test, read the toolchains on PATH. Like chat turns, the account's own
   * config.toml is ignored.
   */
  async *agent(account: Account, opts: CodexAgentOptions & { prompt: string }, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const bin = await this.binary();
    if (!bin) {
      yield { type: 'error', kind: 'unavailable', message: 'codex CLI not found on PATH (npm i -g @openai/codex)' };
      return;
    }
    const parser = new CodexStreamParser();
    // The run works in a checkout of someone's branch: it gets no credentials from Brian's environment.
    const env = envForUntrustedCode(await this.env(account));
    yield* runNdjson({
      procs: this.ctx.procs,
      command: bin,
      args: codexAgentArgs(opts, env),
      env,
      cwd: opts.cwd,
      stdin: opts.prompt,
      signal,
      onLine: (obj) => [...codexAgentToolEvents(obj), ...parser.parse(obj)],
      onExit: (code, stderr) => cliExitEvent('codex', code, stderr, stderr.slice(-1000)),
    });
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const bin = await this.binary();
    if (!bin) {
      yield { type: 'error', kind: 'unavailable', message: 'codex CLI not found on PATH (npm i -g @openai/codex)' };
      return;
    }
    const parser = new CodexStreamParser();
    const prompt = req.resumeSessionId ? promptWithContext(req) : serializeForCli(req.history, promptWithContext(req));
    // Codex loads the account's skills by itself; its own bundled ones are in a dot folder.
    const skillsDir = join(cliConfigDir(req.account, this.ctx) ?? join(homedir(), '.codex'), 'skills');
    const hasSkills = (await readdir(skillsDir).catch(() => [])).some((name) => !name.startsWith('.'));
    yield* runNdjson({
      procs: this.ctx.procs,
      command: bin,
      args: codexArgs(req, { cwd: this.ctx.cliWorkDir, skillsDir: hasSkills ? skillsDir : null }),
      // A chat reads web pages and tool output, and with skills Codex keeps its command tool: the turn gets the
      // same named list of variables an agent does, not everything in Brian's environment.
      env: codexMcpEnv(envForUntrustedCode(await this.env(req.account)), req.mcp),
      cwd: this.ctx.cliWorkDir,
      stdin: prompt,
      signal,
      onLine: (obj) => parser.parse(obj),
      onExit: (code, stderr) => cliExitEvent('codex', code, stderr, stderr.slice(-1000)),
    });
  }
}

/** Codex's reasoning effort for an --effort-style level (it has no xhigh/max). */
export function codexEffort(e: string | null | undefined): string | null {
  if (!e) return null;
  return e === 'low' || e === 'medium' || e === 'high' ? e : 'high';
}

export interface CodexAgentOptions {
  cwd: string;
  model: string | null;
  system: string;
  writable: boolean;
  effort?: string | null;
  /** Other folders the run reads: related checkouts, and the clones the worktrees belong to (git reads them). */
  readDirs?: string[];
}

/**
 * An agent run. Skills are not listed in the prompt: Codex would add the ones in the checkout
 * (`.codex/skills`, `.agents/skills`), which are the pull request author's text.
 */
export function codexAgentArgs(opts: CodexAgentOptions, env: NodeJS.ProcessEnv = {}): string[] {
  const tools = opts.writable ? toolchainDirs(env.PATH ?? '') : { read: [], deny: [] };
  const sandbox = codexSandboxArgs({
    read: [...(opts.readDirs ?? []), ...tools.read, ...(opts.writable ? [] : [opts.cwd])],
    write: opts.writable ? [opts.cwd] : [],
    deny: tools.deny,
  });
  const args = ['exec', ...COMMON, ...sandbox, ...codexGitEnvArgs(env), '-c', 'skills.include_instructions=false'];
  if (opts.model) args.push('-m', opts.model);
  const effort = codexEffort(opts.effort);
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
  if (opts.system) args.push('-c', `developer_instructions=${JSON.stringify(opts.system)}`);
  args.push('-');
  return args;
}

/** Commands and file edits from a Codex agent run (for its process log); failed commands as errors. */
export function codexAgentToolEvents(obj: unknown): StreamEvent[] {
  if (!obj || typeof obj !== 'object') return [];
  const o = obj as { type?: string; item?: Record<string, unknown> };
  const item = o.item;
  if (!item || typeof item !== 'object') return [];
  const id = String(item.id ?? '');
  if (item.type === 'command_execution') {
    if (o.type === 'item.started') return [{ type: 'tool_use', id, name: 'Bash', input: { command: String(item.command ?? '') } }];
    if (o.type === 'item.completed' && typeof item.exit_code === 'number' && item.exit_code !== 0) {
      const out = String(item.aggregated_output ?? '');
      return [{ type: 'tool_result', toolUseId: id, output: `exit ${item.exit_code}: ${out.slice(-1000)}`, isError: true }];
    }
    return [];
  }
  if (item.type === 'file_change' && o.type === 'item.completed') {
    const changes = Array.isArray(item.changes) ? (item.changes as { path?: string; kind?: string }[]) : [];
    return [{ type: 'tool_use', id, name: 'Edit', input: { path: changes.map((c) => `${c.kind ?? 'update'} ${c.path ?? '?'}`).join(', ') } }];
  }
  return [];
}

/** Newest session logs under sessions/YYYY/MM/DD, by modification time. */
async function newestSessionFiles(root: string, max: number): Promise<string[]> {
  const desc = async (dir: string) => {
    try {
      return (await readdir(dir)).sort().reverse();
    } catch {
      return [];
    }
  };
  const found: { path: string; mtime: number }[] = [];
  outer: for (const y of await desc(root)) {
    for (const m of await desc(join(root, y))) {
      for (const d of await desc(join(root, y, m))) {
        for (const f of await desc(join(root, y, m, d))) {
          if (!f.endsWith('.jsonl')) continue;
          const p = join(root, y, m, d, f);
          try {
            found.push({ path: p, mtime: (await stat(p)).mtimeMs });
          } catch {
            /* vanished */
          }
        }
        if (found.length >= max) break outer;
      }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).map((f) => f.path);
}

async function readTail(path: string, bytes: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    await fh.close();
  }
}
