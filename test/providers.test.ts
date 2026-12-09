import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StreamEvent } from '@shared/types';
import { OpenAIApiBackend } from '../src/main/backends/openai-api';
import type { BackendContext } from '../src/main/backends/types';
import { exportConfig, importConfig } from '../src/main/setup/configTransfer';
import { MIGRATIONS, migrate, openDatabase } from '../src/main/db/db';
import { createRepos } from '../src/main/db/repos/index';
import { yes } from './helpers/confirm';
import { testDb } from './helpers/db';

describe('migration v1 → v2', () => {
  it('keeps existing accounts, models, messages and usage, and adds providers', () => {
    const db = new Database(':memory:');
    migrate(db, 1);
    db.prepare("INSERT INTO accounts (id, provider, kind, label, config_json, created_at) VALUES ('A1', 'anthropic', 'cli', 'Max', '{}', 1)").run();
    db.prepare("INSERT INTO models (id, provider, display_name, in_price, out_price, source) VALUES ('gpt-x', 'openai', 'X', 1, 2, 'user')").run();
    db.prepare(
      "INSERT INTO conversations (id, title, default_account_id, default_model_id, created_at, updated_at) VALUES ('C1', 't', 'A1', 'claude-sonnet-5', 1, 1)",
    ).run();
    db.prepare(
      "INSERT INTO messages (id, conversation_id, seq, role, content_json, account_id, status, created_at) VALUES ('M1', 'C1', 1, 'assistant', '{\"blocks\":[]}', 'A1', 'complete', 1)",
    ).run();
    db.prepare(
      "INSERT INTO usage_events (id, message_id, account_id, model_id, cost_usd, cost_source, created_at) VALUES ('U1', 'M1', 'A1', 'claude-sonnet-5', 0.5, 'reported', 1)",
    ).run();
    db.prepare("INSERT INTO secrets (account_id, ciphertext) VALUES ('A1', x'00')").run();

    migrate(db);
    db.pragma('foreign_keys = ON');
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const repos = createRepos(db);
    const a = repos.accounts.get('A1')!;
    expect(a).toMatchObject({ provider: 'anthropic', family: 'anthropic', providerBuiltin: true, label: 'Max' });
    expect(repos.models.get('openai', 'gpt-x')).toMatchObject({ inPrice: 1, enabled: true, source: 'user' });
    expect(repos.conversations.get('C1')!.defaultProviderId).toBe('anthropic');
    expect(repos.usage.spendSince('A1', 0)).toBe(0.5);
    expect(repos.secrets.has('A1')).toBe(true);
    // Cascades still point at the rebuilt accounts table.
    repos.accounts.delete('A1');
    expect(repos.secrets.has('A1')).toBe(false);
    expect(repos.messages.get('M1')!.accountId).toBeNull();
  });
});

describe('providers and models', () => {
  it('lets the same model id exist under two providers', () => {
    const { repos } = testDb();
    repos.providers.create({ id: 'proxy', label: 'Proxy', family: 'openai', baseUrl: 'http://127.0.0.1:1/v1' });
    repos.models.create({
      provider: 'proxy',
      id: 'gpt-5.5',
      displayName: 'GPT-5.5 via proxy',
      inPrice: 1,
      outPrice: 2,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: null,
    });
    expect(repos.models.get('proxy', 'gpt-5.5')!.inPrice).toBe(1);
    expect(repos.models.get('openai', 'gpt-5.5')!.inPrice).toBe(5);
  });

  it('refuses to delete a provider in use, and builtin providers entirely', () => {
    const { repos } = testDb();
    repos.providers.create({ id: 'groq', label: 'Groq', family: 'openai', baseUrl: 'https://api.groq.com/openai/v1' });
    repos.models.create({
      provider: 'groq',
      id: 'm',
      displayName: 'M',
      inPrice: null,
      outPrice: null,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: null,
    });
    const acct = repos.accounts.create({ provider: 'groq', kind: 'api', label: 'Groq key', config: {} });
    expect(() => repos.providers.delete('groq')).toThrow(/1 account\(s\) and 1 model\(s\)/);
    repos.accounts.delete(acct.id);
    repos.models.delete('groq', 'm');
    repos.providers.delete('groq');
    expect(repos.providers.get('groq')).toBeNull();
    expect(() => repos.providers.delete('anthropic')).toThrow(/built in/);
  });

  it('keeps deleted seed models deleted across restarts', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'harness-')), 'h.db');
    const first = openDatabase(path);
    createRepos(first).models.delete('openai', 'gpt-6-luna');
    first.close();
    const second = openDatabase(path); // startup seed runs again
    expect(createRepos(second).models.get('openai', 'gpt-6-luna')).toBeNull();
    expect(createRepos(second).models.get('openai', 'gpt-6-sol')).not.toBeNull();
    second.close();
  });

  it('exports without secrets or config dirs and imports into a fresh profile', async () => {
    const { repos: src } = testDb();
    src.providers.create({ id: 'ollama', label: 'Ollama', family: 'openai', baseUrl: 'http://localhost:11434/v1' });
    src.models.create({
      provider: 'ollama',
      id: 'llama3.1',
      displayName: 'Llama 3.1',
      inPrice: 0,
      outPrice: 0,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: 128000,
    });
    src.personas.create('Reviewer', 'Review code.');
    const cli = src.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: { configDir: '/private/secret/dir' } });
    src.secrets.set(cli.id, Buffer.from('ciphertext'));
    src.accounts.update(cli.id, { budgetUsd: 50 });
    const out = exportConfig(src);
    const json = JSON.stringify(out);
    expect(json).not.toContain('/private/secret/dir');
    expect(json).not.toContain('ciphertext');
    expect(json).not.toContain('configDir');

    const { db: dbDst, repos: dst } = testDb();
    const summary = await importConfig({ repos: dst, db: dbDst, confirm: yes, allocateCliDir: (a) => `/new/profile/${a.id}` }, JSON.parse(json));
    expect(summary!.accounts).toBe(1);
    expect(dst.providers.get('ollama')!.baseUrl).toBe('http://localhost:11434/v1');
    expect(dst.models.get('ollama', 'llama3.1')!.contextWindow).toBe(128000);
    expect(dst.personas.list().some((p) => p.name === 'Reviewer')).toBe(true);
    const imported = dst.accounts.get(cli.id)!;
    expect(imported).toMatchObject({ label: 'Max', budgetUsd: 50, config: { configDir: `/new/profile/${cli.id}` } });
    expect(dst.secrets.has(cli.id)).toBe(false);
    await expect(importConfig({ repos: dst, db: dbDst, confirm: yes, allocateCliDir: () => '' }, { format: 'something-else' })).rejects.toThrow(
      /Not a Brian config/,
    );
  });

  it('carries autonomy levels: export lists every kind, import sets them and counts what it raised', async () => {
    const { repos: src } = testDb();
    src.autonomy.set('github.merge', 'act_with_approval');
    src.autonomy.set('opsgenie.auto_ack', 'act_and_report');
    const out = exportConfig(src);
    expect(out.autonomy).toContainEqual({ kind: 'github.merge', level: 'act_with_approval' });
    expect(out.autonomy).toContainEqual({ kind: 'slack.post', level: 'observe' });

    const { db: dbDst, repos: dst } = testDb();
    dst.autonomy.set('github.close', 'propose');
    const into = { repos: dst, db: dbDst, confirm: yes, allocateCliDir: () => '' };
    const summary = await importConfig(into, JSON.parse(JSON.stringify(out)));
    expect(summary).toMatchObject({ autonomy: out.autonomy!.length, autonomyRaised: 2, autonomyKept: 0 });
    expect(dst.autonomy.level('github.merge')).toBe('act_with_approval');
    expect(dst.autonomy.level('opsgenie.auto_ack')).toBe('act_and_report');
    // The file's level wins, lower too (github.close was propose here, observe in the file).
    expect(dst.autonomy.level('github.close')).toBe('observe');

    // Files from before autonomy was exported still import, changing no level.
    const old = { ...JSON.parse(JSON.stringify(out)), autonomy: undefined };
    dst.autonomy.set('github.merge', 'propose');
    expect(await importConfig(into, old)).toMatchObject({ autonomy: 0, autonomyRaised: 0 });
    expect(dst.autonomy.level('github.merge')).toBe('propose');
    // Unknown levels are refused.
    await expect(importConfig(into, { format: 'brian-config', version: 1, autonomy: [{ kind: 'github.merge', level: 'yolo' }] })).rejects.toThrow(
      /Not a Brian config/,
    );
  });

  it('an autonomy-only preset (test/fixtures/autonomy-preset.json) imports on its own and raises only its five kinds', async () => {
    const preset = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'autonomy-preset.json'), 'utf8')) as unknown;
    const { db, repos } = testDb();
    expect(await importConfig({ repos, db, confirm: yes, allocateCliDir: () => '' }, preset)).toEqual({
      providers: 0,
      models: 0,
      personas: 0,
      accounts: 0,
      autonomy: 5,
      autonomyRaised: 5,
      autonomyKept: 0,
    });
    expect(
      repos.autonomy
        .list()
        .filter((t) => t.autonomy !== 'observe')
        .map((t) => `${t.kind}=${t.autonomy}`)
        .sort(),
    ).toEqual([
      'brain.write=act_and_report',
      'github.open_pr=act_with_approval',
      'github.pr_approve=act_with_approval',
      'github.thread_reply=act_with_approval',
      'github.thread_resolve=act_and_report',
    ]);
  });
});

describe('OpenAI-compatible provider (Chat Completions)', () => {
  let server: Server;
  let baseUrl = '';
  const seen: { path: string; auth: string | undefined; body: unknown }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
        if (req.url === '/v1/models') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-large', object: 'model', created: 0, owned_by: 'x' }] }));
          return;
        }
        res.setHeader('content-type', 'text/event-stream');
        const chunk = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        const base = { id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
        chunk({ ...base, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'hmm' }, finish_reason: null }] });
        chunk({ ...base, choices: [{ index: 0, delta: { content: 'Hello ' }, finish_reason: null }] });
        chunk({ ...base, choices: [{ index: 0, delta: { content: 'there' }, finish_reason: 'stop' }] });
        chunk({ ...base, choices: [], usage: { prompt_tokens: 120, completion_tokens: 7, total_tokens: 127, prompt_tokens_details: { cached_tokens: 20 } } });
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('streams a turn from a keyless custom provider with usage', async () => {
    const backend = new OpenAIApiBackend({ knownModels: () => [] } as unknown as BackendContext);
    const account = {
      id: 'A',
      provider: 'mock',
      kind: 'api' as const,
      label: 'Mock',
      config: {},
      enabled: true,
      priority: 10,
      cooldownUntil: null,
      cooldownReason: null,
      budgetUsd: null,
      budgetPeriod: 'month' as const,
      createdAt: 0,
      family: 'openai' as const,
      providerBaseUrl: baseUrl,
      providerBuiltin: false,
      providerEnabled: true,
    };
    const events: StreamEvent[] = [];
    for await (const e of backend.stream(
      {
        account,
        secret: null,
        model: 'mock-large',
        system: 'Be brief.',
        history: [
          { role: 'user', text: 'q0' },
          { role: 'assistant', text: 'a0' },
        ],
        prompt: 'hi',
        resumeSessionId: null,
      },
      new AbortController().signal,
    )) {
      events.push(e);
    }
    expect(
      events
        .filter((e) => e.type === 'text_delta')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).toBe('Hello there');
    expect(events.find((e) => e.type === 'thinking_delta')).toBeTruthy();
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ usage: { input: 100, cacheRead: 20, output: 7 } });
    expect(events.at(-1)).toMatchObject({ type: 'done', servedModel: 'mock-large' });
    const req = seen.find((s) => s.path === '/v1/chat/completions')!;
    // No key is stored: the SDK insists on a value, so a placeholder goes out.
    expect(req.auth).toBe('Bearer not-needed');
    expect(req.body).toMatchObject({
      model: 'mock-large',
      stream: true,
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'q0' },
        { role: 'assistant', content: 'a0' },
        { role: 'user', content: 'hi' },
      ],
    });
    const models = await backend.listModels(account, null);
    expect(models.map((m) => [m.provider, m.id])).toEqual([['mock', 'mock-large']]);
  });
});
