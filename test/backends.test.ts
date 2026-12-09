import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import type { Message, StreamEvent } from '@shared/types';
import { anthropicErrorEvent } from '../src/main/backends/anthropic-api';
import { ClaudeStreamParser, agentToolEvents, claudeAgentArgs, claudeArgs } from '../src/main/backends/claude-cli';
import { CodexCliBackend, CodexStreamParser, codexArgs, codexMcpEnv } from '../src/main/backends/codex-cli';
import { directLoopback } from '../src/main/platform/shellEnv';
import { runNdjson } from '../src/main/backends/cliRunner';
import { classifyErrorText } from '../src/main/backends/errors';
import { openaiErrorEvent } from '../src/main/backends/openai-api';
import type { TurnRequest } from '../src/main/backends/types';
import { buildHistory, resumableSession, serializeForCli } from '../src/main/chat/transcript';
import { ProcessRegistry } from '../src/main/platform/procs';

// Shapes captured from claude 2.1.212 and codex-cli 0.158.0 on 2026-09-28.
const CLAUDE_LINES = [
  { type: 'system', subtype: 'init', session_id: 'S1', model: 'claude-haiku-4-5' },
  { type: 'stream_event', event: { type: 'message_start', message: { model: 'claude-haiku-4-5-20251001' } } },
  { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } } },
  { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1790623200, rateLimitType: 'five_hour' } },
  { type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } } },
  { type: 'assistant', message: { model: 'claude-haiku-4-5-20251001', content: [{ type: 'text', text: 'ok' }] } },
  { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 3 },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
    stop_reason: 'end_turn',
    session_id: 'S1',
    total_cost_usd: 0.01355,
    usage: { input_tokens: 9, cache_creation_input_tokens: 6380, cache_read_input_tokens: 0, output_tokens: 40 },
  },
];

const CODEX_LINES = [
  { type: 'thread.started', thread_id: 'T1' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'ok' } },
  { type: 'turn.completed', usage: { input_tokens: 17568, cached_input_tokens: 12288, cache_write_input_tokens: 0, output_tokens: 5 } },
];

const account = {
  id: 'A1',
  provider: 'anthropic' as const,
  kind: 'cli' as const,
  label: 'x',
  config: {},
  enabled: true,
  priority: 10,
  cooldownUntil: null,
  cooldownReason: null,
  budgetUsd: null,
  budgetPeriod: 'month' as const,
  createdAt: 0,
  family: 'anthropic' as const,
  providerBaseUrl: null,
  providerBuiltin: true,
  providerEnabled: true,
};

const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  account,
  secret: null,
  model: 'claude-sonnet-5',
  system: 'Be terse.',
  history: [],
  prompt: 'hi',
  resumeSessionId: null,
  ...over,
});

describe('claude stream parser', () => {
  it('maps a captured transcript to events', () => {
    const p = new ClaudeStreamParser();
    const events = CLAUDE_LINES.flatMap((l) => p.parse(l));
    expect(events.map((e) => e.type)).toEqual(['session', 'thinking_delta', 'rate_limit_window', 'text_delta', 'session', 'usage', 'done']);
    const usage = events.find((e) => e.type === 'usage') as Extract<StreamEvent, { type: 'usage' }>;
    expect(usage.usage).toMatchObject({ input: 9, output: 40, cacheWrite: 6380, reportedCostUsd: 0.01355 });
    const done = events.at(-1) as Extract<StreamEvent, { type: 'done' }>;
    expect(done.servedModel).toBe('claude-haiku-4-5-20251001');
  });

  it('treats a rejected rate-limit window as rate_limited with reset time', () => {
    const p = new ClaudeStreamParser();
    const ev = p.parse({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1790623200, rateLimitType: 'five_hour' } });
    expect(ev[1]).toEqual({ type: 'rate_limited', resetsAt: 1790623200_000, message: 'Subscription five_hour limit reached' });
  });

  it('classifies error results', () => {
    const p = new ClaudeStreamParser();
    const limit = p.parse({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached|1790623200' });
    expect(limit.at(-1)).toMatchObject({ type: 'rate_limited', resetsAt: 1790623200_000 });
    const auth = p.parse({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login' });
    expect(auth.at(-1)).toMatchObject({ type: 'error', kind: 'auth' });
  });

  it('skips unknown and malformed lines (schema drift)', () => {
    const p = new ClaudeStreamParser();
    expect(p.parse({ type: 'something_new', x: 1 })).toEqual([]);
    expect(p.parse({ type: 'result' })).toEqual([]);
    expect(p.parse(null)).toEqual([]);
  });

  it('builds args: new session vs resume, replaced system prompt, no tools', () => {
    const fresh = claudeArgs(req(), 'U1');
    expect(fresh).toContain('--session-id');
    expect(fresh).not.toContain('--resume');
    expect(fresh[fresh.indexOf('--tools') + 1]).toBe('');
    expect(fresh[fresh.indexOf('--system-prompt') + 1]).toBe('Be terse.');
    expect(fresh).not.toContain('--bare');
    const resumed = claudeArgs(req({ resumeSessionId: 'S1' }), 'U1');
    expect(resumed[resumed.indexOf('--resume') + 1]).toBe('S1');
    expect(resumed).not.toContain('--session-id');
  });
});

describe('codex stream parser', () => {
  it('maps a captured transcript and normalises cached input', () => {
    const p = new CodexStreamParser();
    const events = CODEX_LINES.flatMap((l) => p.parse(l));
    expect(events.map((e) => e.type)).toEqual(['session', 'text_delta', 'usage', 'done']);
    const usage = events[2] as Extract<StreamEvent, { type: 'usage' }>;
    expect(usage.usage).toMatchObject({ input: 5280, cacheRead: 12288, output: 5 });
  });

  it('streams item.updated partials without duplicating text', () => {
    const p = new CodexStreamParser();
    const a = p.parse({ type: 'item.updated', item: { id: 'i', type: 'agent_message', text: 'Hel' } });
    const b = p.parse({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'Hello' } });
    expect([...a, ...b]).toEqual([
      { type: 'text_delta', text: 'Hel' },
      { type: 'text_delta', text: 'lo' },
    ]);
  });

  it('classifies failures and ignores reconnect noise', () => {
    const p = new CodexStreamParser();
    expect(p.parse({ type: 'error', message: 'Reconnecting... 1/5' })).toEqual([]);
    expect(p.parse({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again in 2 hours." } })[0]).toMatchObject({
      type: 'rate_limited',
    });
  });

  it('builds exec and resume args', () => {
    const run = { cwd: '/data/cli-work', skillsDir: null };
    const a = codexArgs(req({ model: 'gpt-6-sol', system: 'Say "hi"' }), run);
    expect(a.slice(0, 2)).toEqual(['exec', '--json']);
    expect(a).toContain('developer_instructions="Say \\"hi\\""');
    expect(a.at(-1)).toBe('-');
    const r = codexArgs(req({ model: null, system: null, resumeSessionId: 'T1' }), run);
    expect(r.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(r.slice(-2)).toEqual(['T1', '-']);
    expect(r).not.toContain('--sandbox');
  });

  it('reaches Brian’s tools over HTTP on this Mac, with the token in its environment and not on the command line', () => {
    const mcp = { url: 'http://127.0.0.1:51234/mcp', token: 'b'.repeat(64), configFile: '/data/mcp-tokens/1f.json', tools: ['brain_search'] };
    const args = codexArgs(req({ mcp }), { cwd: '/data/cli-work', skillsDir: null });
    expect(args).toEqual(
      expect.arrayContaining([
        'mcp_servers.brian.url="http://127.0.0.1:51234/mcp"',
        'mcp_servers.brian.bearer_token_env_var="BRIAN_MCP_TOKEN"',
        'mcp_servers.brian.enabled_tools=["brain_search"]',
        // A command the model runs does not inherit the token.
        'shell_environment_policy.exclude=["BRIAN_MCP_TOKEN"]',
      ]),
    );
    expect(args.join(' ')).not.toContain(mcp.token);
    expect(args.join(' ')).not.toMatch(/mcp_servers\.brian\.(command|args|env)\b/);
    expect(codexMcpEnv({ PATH: '/usr/bin' }, mcp)).toEqual({ PATH: '/usr/bin', BRIAN_MCP_TOKEN: mcp.token });
    // A turn with no tools gets no token.
    expect(codexMcpEnv({ PATH: '/usr/bin' }, { ...mcp, tools: [] })).toEqual({ PATH: '/usr/bin' });
    expect(codexMcpEnv({ PATH: '/usr/bin' }, null)).toEqual({ PATH: '/usr/bin' });
  });

  it('a Codex chat turn gets the named variables, not everything in Brian’s environment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brian-codex-env-'));
    // A stand-in for codex that answers with the names of the variables it was started with.
    const names = `$(env | cut -d= -f1 | tr '\\n' ' ')`;
    writeFileSync(
      join(dir, 'codex'),
      `#!/bin/sh\ncat >/dev/null\nprintf '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"%s"}}\\n' "${names}"\n`,
      { mode: 0o755 },
    );
    process.env.ACME_DATABASE_URL = 'postgres://acme.test/db';
    try {
      const backend = new CodexCliBackend({
        userDataDir: join(dir, 'data'),
        cliWorkDir: dir,
        procs: new ProcessRegistry(),
        shellPath: async () => `${dir}:/bin:/usr/bin`,
        knownModels: () => [],
      });
      let text = '';
      const mcp = { url: 'http://127.0.0.1:51234/mcp', token: 'b'.repeat(64), configFile: join(dir, 'mcp.json'), tools: ['brain_search'] };
      for await (const e of backend.stream(req({ mcp }), new AbortController().signal)) if (e.type === 'text_delta') text += e.text;
      const got = text.trim().split(' ');
      expect(got).toEqual(expect.arrayContaining(['PATH', 'CODEX_HOME', 'BRIAN_MCP_TOKEN']));
      expect(got).not.toContain('ACME_DATABASE_URL');
    } finally {
      delete process.env.ACME_DATABASE_URL;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the environment a CLI is started with', () => {
  it('a proxy named in the environment is not put between a CLI and Brian’s own server', () => {
    expect(directLoopback({ HTTPS_PROXY: 'http://proxy.example:3128' })).toMatchObject({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' });
    expect(directLoopback({ NO_PROXY: 'internal.example, 127.0.0.1', no_proxy: '*' })).toMatchObject({ NO_PROXY: 'internal.example,127.0.0.1', no_proxy: '*' });
  });
});

describe('claude agent runs', () => {
  const opts = {
    cwd: '/data/worktrees/o__r-7-review',
    prompt: 'Review this.',
    model: null,
    appendSystem: 'persona',
    tools: ['Read', 'Glob', 'Grep'],
    allowedTools: ['Glob', 'Grep'],
    settingsAllow: ['Read(//data/worktrees/o__r-7-review/**)'],
    settingsDeny: ['Read(~/.aws/**)'],
    addDirs: ['/data/worktrees/o__lib-related/'],
  };
  const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

  // The working folder is a checkout of someone else's branch. In -p mode Claude Code would use a
  // committed .claude/settings.local.json (hooks, env, helper commands) if that source were loaded.
  it('load nothing the checkout carries: user settings only, hooks off, its memory files excluded', () => {
    const args = claudeAgentArgs(opts);
    expect(flag(args, '--setting-sources')).toBe('user');
    expect(flag(args, '--permission-mode')).toBe('dontAsk');
    expect(args).toContain('--strict-mcp-config');
    expect(JSON.parse(flag(args, '--settings')!)).toEqual({
      // The two blocks hold whatever the user's own settings allow: allow rules add up across sources.
      permissions: {
        allow: opts.settingsAllow,
        deny: opts.settingsDeny,
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
      },
      disableAllHooks: true,
      claudeMdExcludes: ['/data/worktrees/o__r-7-review/**', '/data/worktrees/o__lib-related/**'],
    });
    expect(flag(args, '--tools')).toBe('Read,Glob,Grep');
    expect(args).not.toContain('--mcp-config');
    // Hooks stay off even for a run with no rules of its own.
    expect(JSON.parse(flag(claudeAgentArgs({ ...opts, settingsAllow: [], settingsDeny: [], addDirs: [] }), '--settings')!)).toMatchObject({
      disableAllHooks: true,
    });
  });

  // Glob and Grep are allowed by bare name, and a bare rule covers every path; so do the read-only
  // shell commands Claude Code runs without asking. The setting keeps all of them in the run's folders.
  it('refuse reads outside the working folders, whatever rules the run has', () => {
    for (const o of [opts, { ...opts, settingsAllow: [], settingsDeny: [], addDirs: [] }, { ...opts, tools: ['Read', 'Edit', 'Write'], allowedTools: [] }]) {
      const settings = JSON.parse(flag(claudeAgentArgs(o), '--settings')!) as { permissions: Record<string, unknown> };
      expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    }
    // Related checkouts are working folders too, so the block leaves them readable.
    expect(claudeAgentArgs(opts)).toContain('--add-dir=/data/worktrees/o__lib-related/');
  });

  it('are never given a shell, as a tool or as a rule', () => {
    expect(() => claudeAgentArgs({ ...opts, tools: [...opts.tools, 'Bash'] })).toThrow(/never given a shell/);
    expect(() => claudeAgentArgs({ ...opts, allowedTools: ['Bash(git log:*)'] })).toThrow(/never given a shell/);
    expect(() => claudeAgentArgs({ ...opts, settingsAllow: ['Bash(npm test)'] })).toThrow(/never given a shell/);
  });

  it('get Brian’s tools through its MCP server, each one allowed by name', () => {
    const mcp = { url: 'http://127.0.0.1:51234/mcp', token: 'a'.repeat(64), configFile: '/data/mcp-tokens/1f.json', tools: ['repo_diff', 'repo_log'] };
    const args = claudeAgentArgs({ ...opts, mcp });
    expect(flag(args, '--allowedTools')).toBe('Glob,Grep,mcp__brian__repo_diff,mcp__brian__repo_log');
    // Claude Code reads the address and the token from the bridge's file; neither is on the command line.
    expect(flag(args, '--mcp-config')).toBe('/data/mcp-tokens/1f.json');
    expect(args.join(' ')).not.toContain(mcp.token);
    // The log and the coverage check see the tool under its own name.
    const line = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'mcp__brian__repo_diff', input: { path: 'a.ts' } }] } };
    expect(agentToolEvents(line)).toEqual([{ type: 'tool_use', id: 't', name: 'repo_diff', input: { path: 'a.ts' } }]);
  });
});

describe('error classification', () => {
  it.each([
    ['429 Too Many Requests', 'rate_limit'],
    ['insufficient_quota: You exceeded your current quota', 'rate_limit'],
    ['401 invalid x-api-key', 'auth'],
    ['Overloaded', 'overloaded'],
    ['socket hang up', 'other'],
  ])('%s → %s', (text, kind) => {
    expect(classifyErrorText(text).kind).toBe(kind);
  });

  // 402 is "no credits" on Anthropic and on OpenAI-compatible providers such as OpenRouter. It is
  // the account's problem, so the turn moves to the next account instead of ending.
  it('HTTP 402 from either SDK is an account error', async () => {
    const body = { error: { message: 'Insufficient credits' } };
    expect(await openaiErrorEvent(OpenAI.APIError.generate(402, body, undefined, new Headers()))).toMatchObject({ type: 'error', kind: 'auth' });
    expect(await anthropicErrorEvent(Anthropic.APIError.generate(402, body, undefined, new Headers()))).toMatchObject({ type: 'error', kind: 'auth' });
    expect(await openaiErrorEvent(OpenAI.APIError.generate(500, body, undefined, new Headers()))).toMatchObject({ type: 'error', kind: 'other' });
  });
});

const msg = (seq: number, role: Message['role'], text: string, over: Partial<Message> = {}): Message => ({
  id: `M${seq}`,
  conversationId: 'C',
  seq,
  role,
  content: { blocks: [{ type: 'text', text }] },
  accountId: null,
  modelId: null,
  backendSessionId: null,
  status: 'complete',
  errorText: null,
  meta: {},
  createdAt: seq,
  ...over,
});

describe('transcript', () => {
  it('drops failed turns, merges consecutive users, keeps aborted partials', () => {
    const h = buildHistory([
      msg(1, 'user', 'q1'),
      msg(2, 'assistant', '', { status: 'error' }),
      msg(3, 'user', 'q1 again'),
      msg(4, 'assistant', 'partial', { status: 'aborted' }),
      msg(5, 'user', 'q2'),
      msg(6, 'assistant', 'a2'),
    ]);
    expect(h).toEqual([
      { role: 'user', text: 'q1\n\nq1 again' },
      { role: 'assistant', text: 'partial\n\n[response interrupted]' },
      { role: 'user', text: 'q2' },
      { role: 'assistant', text: 'a2' },
    ]);
  });

  it('resumes only when the previous assistant turn was this account', () => {
    const ms = [msg(1, 'user', 'q'), msg(2, 'assistant', 'a', { accountId: 'A1', backendSessionId: 'S1' })];
    expect(resumableSession(ms, 'A1')).toBe('S1');
    expect(resumableSession(ms, 'A2')).toBeNull();
    expect(resumableSession([...ms, msg(3, 'user', 'q'), msg(4, 'assistant', 'b', { accountId: 'A2' })], 'A1')).toBeNull();
  });

  it('serializes history for CLI replay', () => {
    expect(serializeForCli([], 'hi')).toBe('hi');
    const s = serializeForCli(
      [
        { role: 'user', text: 'a' },
        { role: 'assistant', text: 'b' },
      ],
      'c',
    );
    expect(s).toContain('<turn role="assistant">\nb\n</turn>');
    expect(s.endsWith('c')).toBe(true);
  });
});

describe('cli runner', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('kills the process group on abort and leaves no orphans', async () => {
    const procs = new ProcessRegistry();
    const ac = new AbortController();
    const pids: number[] = [];
    const events: StreamEvent[] = [];
    // The child spawns a grandchild `sleep`; both must die on abort.
    const script = 'sleep 30 & echo "{\\"type\\":\\"pid\\",\\"pid\\":$!}"; wait';
    for await (const e of runNdjson({
      procs,
      command: '/bin/sh',
      args: ['-c', script],
      env: { PATH: '/bin:/usr/bin' },
      cwd: '/tmp',
      stdin: '',
      signal: ac.signal,
      onLine: (o) => {
        pids.push((o as { pid: number }).pid);
        setTimeout(() => ac.abort(), 10);
        return [];
      },
      onExit: () => ({ type: 'done' }),
    })) {
      events.push(e);
    }
    expect(events).toEqual([{ type: 'error', kind: 'aborted', message: 'Aborted' }]);
    expect(procs.size).toBe(0);
    await new Promise((r) => setTimeout(r, 100));
    expect(pids).toHaveLength(1);
    expect(alive(pids[0]!)).toBe(false);
  });

  it('emits exactly one terminal event when the CLI exits early', async () => {
    const procs = new ProcessRegistry();
    const events: StreamEvent[] = [];
    for await (const e of runNdjson({
      procs,
      command: '/bin/sh',
      args: ['-c', 'echo boom >&2; exit 3'],
      env: { PATH: '/bin:/usr/bin' },
      cwd: '/tmp',
      stdin: 'ignored',
      signal: new AbortController().signal,
      onLine: () => [],
      onExit: (code, stderr) => ({ type: 'error', kind: 'other', message: `${code}:${stderr}` }),
    })) {
      events.push(e);
    }
    expect(events).toEqual([{ type: 'error', kind: 'other', message: '3:boom' }]);
  });
});
