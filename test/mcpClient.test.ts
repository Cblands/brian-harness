import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Proposals } from '../src/main/autonomy/proposals';
import { Jobs } from '../src/main/jobs/jobs';
import { McpClients } from '../src/main/mcp/client';
import type { KeyedSecrets } from '../src/main/providers/secrets';
import { ToolRegistry } from '../src/main/tools/registry';
import { testDb } from './helpers/db';

type Fake = { url: string; base: string; stats: Record<string, number>; revokeAll(): void; close(): void };
const fakeOAuth = async (): Promise<Fake> => {
  const path = resolve(__dirname, '../e2e/fakes/fake-mcp-oauth.mjs');
  return ((await import(path)) as { startFakeOAuthMcp(): Promise<Fake> }).startFakeOAuthMcp();
};

class MemorySecrets implements KeyedSecrets {
  readonly map = new Map<string, string>();
  get(k: string) {
    return this.map.get(k) ?? null;
  }
  set(k: string, v: string) {
    this.map.set(k, v);
  }
  delete(k: string) {
    this.map.delete(k);
  }
}

function setup() {
  const { repos, tracker } = testDb();
  const proposals = new Proposals({ repos, jobs: new Jobs(repos, () => {}), tracker, onChanged: () => {} });
  const registry = new ToolRegistry({ tracker });
  registry.attachProposals(proposals);
  const secrets = new MemorySecrets();
  const opened: string[] = [];
  const notes: { title: string; sourceKind: string }[] = [];
  const mcp = new McpClients({
    repos,
    registry,
    secrets,
    // The "browser": follow the authorization redirect to the loopback callback.
    openExternal: async (url) => {
      opened.push(url);
      await fetch(url);
    },
    notifier: { notify: (n) => (notes.push({ title: n.title, sourceKind: n.sourceKind }), true) },
    onChanged: () => {},
  });
  return { repos, registry, secrets, mcp, opened, notes, proposals };
}

const chat = { source: 'chat' as const, conversationId: 'c' };

describe('MCP client: stdio', () => {
  it('connects, registers <server>__<tool>, passes secret env, and routes a tool marked as write through proposals', async () => {
    const { mcp, registry, repos, secrets, proposals } = setup();
    const s = mcp.create({
      name: 'fake',
      transport: 'stdio',
      command: process.execPath,
      args: [resolve(__dirname, '../e2e/fakes/fake-mcp-stdio.mjs')],
      env: [
        { key: 'ELECTRON_RUN_AS_NODE', value: '1', secret: false },
        { key: 'FAKE_TOKEN', value: 'shh-123', secret: true },
      ],
    });
    expect(s.env.find((e) => e.key === 'FAKE_TOKEN')).toEqual({ key: 'FAKE_TOKEN', value: '', secret: true });
    expect(repos.mcpServers.get(s.id)!.env.find((e) => e.key === 'FAKE_TOKEN')!.value).toBe('');
    expect(secrets.get(`mcp:${s.id}:env:FAKE_TOKEN`)).toBe('shh-123');
    await mcp.connect(s.id);
    expect(mcp.list()[0]).toMatchObject({
      status: 'connected',
      tools: [
        { name: 'add', write: false },
        { name: 'create_note', write: false },
        { name: 'delete_all', write: true },
        { name: 'env_check', write: false },
      ],
    });
    expect(
      registry
        .list()
        .filter((t) => t.source === 'mcp:fake')
        .map((t) => t.name),
    ).toEqual(['fake__add', 'fake__create_note', 'fake__delete_all', 'fake__env_check']);
    // A tool the server declares destructive starts as a write (proposal, observe by default).
    expect(registry.list().find((t) => t.name === 'fake__delete_all')?.taskKind).toBe('mcp.fake.delete_all');
    expect(await registry.call('fake__add', { a: 2, b: 3 }, chat)).toEqual({ output: '5', isError: false });
    expect((await registry.call('fake__env_check', {}, chat)).output).toBe('FAKE_TOKEN set (7 chars)');

    // Per-tool disable and write marking.
    mcp.setTool(s.id, 'env_check', { enabled: false });
    expect(registry.get('fake__env_check')).toBeNull();
    mcp.setTool(s.id, 'create_note', { write: true });
    expect(repos.autonomy.level('mcp.fake.create_note')).toBe('observe');
    expect(await registry.call('fake__create_note', { text: 'hi' }, chat)).toMatchObject({ isError: true, output: expect.stringMatching(/Observe/) });
    repos.autonomy.set('mcp.fake.create_note', 'act_with_approval');
    const waiting = await registry.call('fake__create_note', { text: 'hi' }, chat);
    expect(waiting.output).toMatch(/Not done yet/);
    const p = repos.proposals.list({ status: 'proposed' })[0]!;
    expect(p.taskKind).toBe('mcp.fake.create_note');
    const done = await proposals.approve(p.id);
    expect(done.result).toBe('created note: hi');
    await mcp.stopAll();
  }, 20_000);

  it('imports a Claude Code mcpServers blob, storing credential-looking env as secrets', () => {
    const { mcp, secrets } = setup();
    const added = mcp.importJson(
      JSON.stringify({
        mcpServers: {
          eng: { command: 'node', args: ['dist/index.js'], env: { API_TOKEN: 't0k', REGION: 'eu' } },
          atlassian: { type: 'http', url: 'https://mcp.example.com/v1/mcp' },
        },
      }),
    );
    expect(added.map((s) => [s.name, s.transport])).toEqual([
      ['eng', 'stdio'],
      ['atlassian', 'http'],
    ]);
    expect(added[0]!.env).toEqual([
      { key: 'API_TOKEN', value: '', secret: true },
      { key: 'REGION', value: 'eu', secret: false },
    ]);
    expect(secrets.get(`mcp:${added[0]!.id}:env:API_TOKEN`)).toBe('t0k');
    expect(() => mcp.importJson('{"mcpServers": {"x": {"url": "http://example.com/mcp"}}}')).toThrow(/https/);
    expect(() => mcp.create({ name: 'eng', transport: 'stdio', command: 'x' })).toThrow(/already exists/);
  });
});

describe('MCP client: HTTP with OAuth', () => {
  it('background connect needs login (no browser); Log in does discovery, registration and PKCE; revoked tokens surface re-auth without crashing', async () => {
    const fake = await fakeOAuth();
    try {
      const { mcp, registry, opened, notes, secrets, repos } = setup();
      const s = mcp.create({ name: 'fake-oauth', transport: 'http', url: fake.url });
      await expect(mcp.connect(s.id)).rejects.toThrow();
      expect(mcp.list()[0]!.status).toBe('needs_login');
      expect(opened).toEqual([]);
      expect(notes.map((n) => n.sourceKind)).toEqual(['mcp_login']);

      const info = await mcp.login(s.id);
      expect(opened).toHaveLength(1);
      expect(new URL(opened[0]!).searchParams.get('code_challenge_method')).toBe('S256');
      expect(info).toMatchObject({ status: 'connected', auth: { loggedIn: true, issuer: fake.base, clientId: 'client-1' } });
      expect(fake.stats).toMatchObject({ registrations: 1, tokenGrants: 1 });
      // Tokens are only in the encrypted store, never in the row.
      expect(JSON.stringify(repos.mcpServers.get(s.id))).not.toMatch(/access_token/);
      expect(secrets.get(`mcp:${s.id}:tokens`)).toMatch(/access_token/);
      expect(await registry.call('fake-oauth__echo', { text: 'hi' }, chat)).toEqual({ output: 'echo: hi', isError: false });

      fake.revokeAll();
      const after = await registry.call('fake-oauth__echo', { text: 'again' }, chat);
      expect(after).toMatchObject({ isError: true, output: expect.stringMatching(/log in again/) });
      expect(mcp.list()[0]!.status).toBe('needs_login');
      expect(registry.get('fake-oauth__echo')).toBeNull();

      // Logging in again reuses the registered client (same loopback port).
      await mcp.login(s.id);
      expect(fake.stats.registrations).toBe(1);
      expect(await registry.call('fake-oauth__echo', { text: 'back' }, chat)).toEqual({ output: 'echo: back', isError: false });
      await mcp.stopAll();
    } finally {
      fake.close();
    }
  }, 30_000);
});
