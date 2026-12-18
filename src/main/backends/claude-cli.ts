import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { z } from 'zod';
import type { Account, LoginState, ModelInfo, StreamEvent } from '@shared/types';
import { serializeForCli } from '../chat/transcript';
import { cliBaseEnv, directLoopback, which, envForUntrustedCode } from '../platform/shellEnv';
import { testEnv } from '../platform/testMode';
import { windowsFromUnified } from '../usage/planUsage';
import { runCapture, runNdjson } from './cliRunner';
import { cliExitEvent, errorEventFromText } from './errors';
import { cliConfigDir, type BackendContext, type ChatBackend, type McpLaunch, type PlanUsageResult, type TurnRequest, promptWithContext } from './types';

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
    /** Every window with its utilization (Claude Code 2.1.2xx+). */
    unifiedWindows: z.record(z.string(), z.unknown()).optional(),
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
      const unified = windowsFromUnified(info.unifiedWindows, info.status === 'rejected' ? kind : null);
      const events: StreamEvent[] = unified.length
        ? unified.map((w) => ({
            type: 'rate_limit_window' as const,
            kind: w.kind,
            label: w.label,
            resetsAt: w.resetsAt,
            status: w.kind === kind ? info.status : w.status,
            remaining: w.remaining,
          }))
        : [{ type: 'rate_limit_window', kind, resetsAt, status: info.status, remaining }];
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

/**
 * Brian's MCP server as Claude Code names its tools: mcp__brian__<tool>. Claude Code is pointed at the
 * server with `--mcp-config <file>`: the bridge's 0600 file names the endpoint and the turn's token, so
 * neither is on the command line.
 */
export const BRIAN_MCP_PREFIX = 'mcp__brian__';

/** Claude Code permission rules for skill turns: read skills and attachments, edit attachments only. */
export function skillPathRules(attachDir: string, skillsDir: string): string[] {
  const abs = (p: string) => `//${p.replace(/^\/+/, '')}/**`;
  return [`Read(${abs(attachDir)})`, `Read(${abs(skillsDir)})`, `Edit(${abs(attachDir)})`, `Write(${abs(attachDir)})`];
}

export interface ClaudeAgentOptions {
  cwd: string;
  prompt: string;
  model: string | null;
  appendSystem: string;
  allowedTools: string[];
  /** Claude Code's own tools offered at all: file tools. Brian's agents are never given Bash (see worktreeAgent.ts). */
  tools: string[];
  /** Allow rules for paths, which may contain spaces, passed in --settings. */
  settingsAllow?: string[];
  /** Deny rules (credentials), passed in --settings; deny wins over allow. */
  settingsDeny?: string[];
  /** More folders the agent may work in besides `cwd` (--add-dir). */
  addDirs?: string[];
  /** Brian's MCP server with the tools this run may call: git with fixed arguments, and the repository's commands in the sandbox. */
  mcp?: McpLaunch | null;
  effort?: string | null;
}

/**
 * Arguments for an agent run. The working folder is a checkout, often of someone else's branch,
 * and in `-p` mode Claude Code trusts the folder it starts in: a committed
 * `.claude/settings.local.json` would have its hooks, `env` block and helper commands used. So:
 * - only the user's own settings load (`--setting-sources user`), which leaves out the checkout's
 *   settings files, its skills, commands and subagents, and its `.mcp.json`;
 * - hooks are off for the run, whichever settings file defines them;
 * - memory files under the run's folders (CLAUDE.md, CLAUDE.local.md) are excluded, so the
 *   checkout cannot add instructions;
 * - Read, Grep and Glob are refused outside the working folder and the added folders
 *   (`blockReadsOutsideWorkingDirectories`, Claude Code 2.1.257 or later; an older version ignores
 *   it and is left with the allow and deny rules);
 * - so are Edit and Write (`blockWritesOutsideWorkingDirectories`, 2.1.314 or later). The user's own
 *   settings still load, and allow rules add up across sources: without this a bare `Edit` there
 *   would let an agent write anywhere the user can;
 * - there is no shell: `--tools` lists file tools only, and a Bash rule is refused here.
 */
export function claudeAgentArgs(opts: ClaudeAgentOptions): string[] {
  // An agent works on text it did not write. A shell rule matches any arguments, so no agent run has one:
  // git and the repository's commands are Brian's own tools.
  if ([...opts.tools, ...opts.allowedTools, ...(opts.settingsAllow ?? [])].some((t) => /^Bash\b/.test(t)))
    throw new Error('Agent runs are never given a shell');
  const mcpTools = (opts.mcp?.tools ?? []).map((t) => `${BRIAN_MCP_PREFIX}${t}`);
  const allowed = [...opts.allowedTools, ...mcpTools];
  const settings = {
    permissions: {
      allow: opts.settingsAllow ?? [],
      ...(opts.settingsDeny?.length ? { deny: opts.settingsDeny } : {}),
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    },
    disableAllHooks: true,
    claudeMdExcludes: [opts.cwd, ...(opts.addDirs ?? [])].map((d) => `${d.replace(/\/+$/, '')}/**`),
  };
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages', // text arrives only as partial deltas
    '--permission-mode',
    'dontAsk',
    '--strict-mcp-config',
    ...(opts.mcp && mcpTools.length ? ['--mcp-config', opts.mcp.configFile] : []),
    '--setting-sources',
    'user',
    '--tools',
    opts.tools.join(','),
    ...(allowed.length ? ['--allowedTools', allowed.join(',')] : []),
    '--settings',
    JSON.stringify(settings),
    // `--add-dir=<dir>`: the option is variadic, so a separate value could swallow what follows.
    ...(opts.addDirs ?? []).map((d) => `--add-dir=${d}`),
    '--append-system-prompt',
    opts.appendSystem,
    '--no-session-persistence',
  ];
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort) args.push('--effort', opts.effort);
  return args;
}

export function claudeArgs(req: TurnRequest, sessionId: string): string[] {
  const skills = req.skills?.claude ?? null;
  const allowed = [...(req.mcp?.tools ?? []).map((t) => `${BRIAN_MCP_PREFIX}${t}`), ...(skills ? ['Skill'] : [])];
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode',
    'dontAsk',
    // Only Brian's MCP server, and only the tools selected for this turn (dontAsk refuses
    // anything else); Claude Code's own tools stay off.
    '--strict-mcp-config',
    ...(req.mcp?.tools.length ? ['--mcp-config', req.mcp.configFile] : []),
    ...(allowed.length ? ['--allowedTools', allowed.join(',')] : []),
    ...(skills
      ? [
          // Skills: the Skill tool plus file tools whose writes are confined to the
          // conversation's attachments folder (path rules go in --settings: the folder's path
          // has spaces, and --allowedTools splits on them).
          '--tools',
          'Skill,Read,Write,Edit',
          '--settings',
          JSON.stringify({ permissions: { allow: skillPathRules(req.skills!.attachDir, skills.skillsDir) } }),
          '--add-dir',
          req.skills!.attachDir,
          // The user source is where the account's skills live (CLAUDE_CONFIG_DIR/skills).
          '--setting-sources',
          'user,project',
        ]
      : [
          '--tools',
          '',
          // Only project settings, and cwd is an empty dir: the user's hooks and plugins from
          // ~/.claude/settings.json don't run on harness turns.
          '--setting-sources',
          'project',
        ]),
  ];
  if (req.model) args.push('--model', req.model);
  if (req.effort) args.push('--effort', req.effort);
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
    // Smoke tests run agents on a scripted stand-in (e2e/fakes/fake-claude.mjs).
    return process.env.BRIAN_CLAUDE_BIN ?? which('claude', await this.ctx.shellPath());
  }

  async availability() {
    const bin = await this.binary();
    return bin ? { available: true, detail: bin } : { available: false, detail: 'claude not found on PATH. Install: brew install claude-code' };
  }

  async env(account: Account): Promise<NodeJS.ProcessEnv> {
    // Brian's MCP server is on 127.0.0.1: a proxy named in the environment must not sit in between.
    const env = directLoopback(cliBaseEnv(await this.ctx.shellPath()));
    env.DISABLE_AUTOUPDATER = '1';
    const dir = cliConfigDir(account, this.ctx);
    if (dir) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      env.CLAUDE_CONFIG_DIR = dir;
    }
    return env;
  }

  async logout(account: Account): Promise<void> {
    const bin = await this.binary();
    if (!bin) return;
    const env = await this.env(account);
    await new Promise<void>((done) => execFile(bin, ['auth', 'logout'], { env, timeout: 15_000 }, () => done()));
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

  /**
   * Claude Code (2.1.284+) prints a usage breakdown in /usage, not the limits: the limits only come
   * with a model reply (rate_limit_event.unifiedWindows). Ask for the smallest one there is.
   */
  async planUsage(account: Account, opts: { probe?: boolean } = {}): Promise<PlanUsageResult> {
    const bin = await this.binary();
    if (!bin) return { status: 'error', detail: 'claude not on PATH' };
    if (opts.probe) return this.probeLimits(account, bin);
    // No probe: still say when the account is logged out (a local check, no model call).
    if ((await this.loginState(account)).status === 'logged_out') return { status: 'error', detail: 'Not logged in' };
    return {
      status: 'no_data',
      detail: "This Claude Code doesn't print limits in /usage; they come from Brian's own Claude Code turns (the idle-account check is off)",
    };
  }

  /** One tiny Haiku turn (no tools, a one-line system prompt) to read the account's limit windows. */
  private async probeLimits(account: Account, bin: string): Promise<PlanUsageResult> {
    const res = await runCapture(
      this.ctx.procs,
      bin,
      [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--model',
        'claude-haiku-4-5',
        '--system-prompt',
        'Reply with OK.',
        '--tools',
        '',
        '--strict-mcp-config',
        '--setting-sources',
        'project',
        '--no-session-persistence',
        '--max-turns',
        '1',
      ],
      { env: await this.env(account), cwd: this.ctx.cliWorkDir, stdin: 'OK', timeoutMs: 60_000 },
    );
    if (res.timedOut) return { status: 'error', detail: 'The limit check timed out' };
    for (const line of res.stdout.split('\n').reverse()) {
      if (!line.includes('"rate_limit_event"')) continue;
      try {
        const info = (JSON.parse(line) as { rate_limit_info?: { unifiedWindows?: unknown; status?: string; rateLimitType?: string } }).rate_limit_info;
        const windows = windowsFromUnified(info?.unifiedWindows, info?.status === 'rejected' ? (info.rateLimitType ?? null) : null);
        if (windows.length) return { status: 'ok', windows, observedAt: Date.now() };
      } catch {
        /* keep looking */
      }
    }
    if (/not logged in|\/login|invalid api key|authenticat/i.test(`${res.stdout}${res.stderr}`)) return { status: 'error', detail: 'Not logged in' };
    return { status: 'error', detail: `Claude Code's reply carried no limits (exit ${res.code})` };
  }

  /**
   * Runs Claude Code as a coding agent in `cwd` (a throwaway worktree): the tools listed, with the
   * listed rules pre-approved (dontAsk: anything else is refused). Nothing the checkout carries is
   * loaded as configuration (see claudeAgentArgs).
   */
  async *agent(account: Account, opts: ClaudeAgentOptions, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const bin = await this.binary();
    if (!bin) {
      yield { type: 'error', kind: 'unavailable', message: 'claude CLI not found on PATH' };
      return;
    }
    const parser = new ClaudeStreamParser();
    yield* runNdjson({
      procs: this.ctx.procs,
      command: bin,
      args: claudeAgentArgs(opts),
      // Auto memory is kept per repository and loaded into later runs: a run that read a hostile
      // pull request must not be able to leave notes for the next one.
      // The run works in a checkout of someone's branch: it gets no credentials from Brian's environment.
      env: { ...envForUntrustedCode(await this.env(account)), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
      cwd: opts.cwd,
      stdin: opts.prompt,
      signal,
      onLine: (obj) => [...agentToolEvents(obj), ...parser.parse(obj)],
      onExit: (code, stderr) => cliExitEvent('claude', code, stderr),
    });
  }

  async *stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const bin = await this.binary();
    if (!bin) {
      yield { type: 'error', kind: 'unavailable', message: 'claude CLI not found on PATH' };
      return;
    }
    const parser = new ClaudeStreamParser();
    let afterTool = false;
    const sessionId = randomUUID();
    const prompt = req.resumeSessionId ? promptWithContext(req) : serializeForCli(req.history, promptWithContext(req));
    yield* runNdjson({
      procs: this.ctx.procs,
      command: bin,
      args: claudeArgs(req, sessionId),
      env: await this.env(req.account),
      cwd: this.ctx.cliWorkDir,
      stdin: prompt,
      signal,
      onLine: (obj) => {
        if (!req.mcp) return parser.parse(obj);
        const tools = chatToolEvents(obj, BRIAN_MCP_PREFIX);
        const events = parser.parse(obj);
        if (tools.some((t) => t.type === 'tool_result')) afterTool = true;
        // Text after a tool step starts a new paragraph.
        if (afterTool && events[0]?.type === 'text_delta') {
          afterTool = false;
          events.unshift({ type: 'text_delta', text: '\n\n' });
        }
        return [...tools, ...events];
      },
      onExit: (code, stderr) => cliExitEvent('claude', code, stderr),
    });
  }
}

/** Tool calls and failed tool results from an agent run's stream-json (for its process log). */
export function agentToolEvents(obj: unknown): StreamEvent[] {
  return chatToolEvents(obj, BRIAN_MCP_PREFIX).filter((e) => e.type !== 'tool_result' || e.isError);
}

/** Every tool call and result in a chat turn's stream-json (MCP names shown without their prefix). */
export function chatToolEvents(obj: unknown, prefix: string): StreamEvent[] {
  if (!obj || typeof obj !== 'object') return [];
  const o = obj as { type?: string; message?: { content?: unknown } };
  const content = Array.isArray(o.message?.content) ? (o.message!.content as Record<string, unknown>[]) : [];
  const strip = (n: string) => (n.startsWith(prefix) ? n.slice(prefix.length) : n);
  if (o.type === 'assistant') {
    return content
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({ type: 'tool_use' as const, id: String(b.id ?? ''), name: strip(String(b.name ?? 'tool')), input: b.input }));
  }
  if (o.type === 'user') {
    return content
      .filter((b) => b.type === 'tool_result')
      .map((b) => ({
        type: 'tool_result' as const,
        toolUseId: String(b.tool_use_id ?? ''),
        output: typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c: { text?: string }) => c.text ?? '').join('') : '',
        isError: b.is_error === true,
      }));
  }
  return [];
}
