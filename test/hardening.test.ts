import { mkdirSync, mkdtempSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestSchemas } from '@shared/ipc';
import { openDatabase } from '../src/main/db/db';
import { oauthFetch } from '../src/main/mcp/client';
import { startLoopback } from '../src/main/mcp/oauth';
import { gatedChanges } from '../src/main/pipeline/testGate';
import { envForUntrustedCode } from '../src/main/platform/shellEnv';
import { managedLoginDir, removeAllCliLogins, removeCliLogin } from '../src/main/providers/cliLogins';

const accepts = (channel: keyof typeof requestSchemas, payload: unknown) => requestSchemas[channel].safeParse(payload).success;

describe('addresses and names a window may send', () => {
  it('an API key goes over https, or to this Mac', () => {
    const provider = (baseUrl: string) => accepts('providers:create', { id: 'p1', label: 'P', family: 'openai', baseUrl });
    expect(provider('https://api.example.com/v1')).toBe(true);
    expect(provider('http://localhost:11434/v1')).toBe(true);
    expect(provider('http://127.0.0.1:1234/v1')).toBe(true);
    expect(provider('http://[::1]:1234/v1')).toBe(true);
    // Plain http to another machine: the key could be read on the way.
    expect(provider('http://api.example.com/v1')).toBe(false);
    expect(provider('http://192.168.1.20:11434/v1')).toBe(false);
    expect(provider('http://localhost.example.com/v1')).toBe(false);
    expect(provider('ftp://api.example.com')).toBe(false);
    expect(provider('https://key@api.example.com/v1')).toBe(false);
  });

  it('a repository is owner/repo, and the repo part is never a dot folder', () => {
    const repo = (slug: string) => accepts('repos:add', { slug });
    expect(repo('acme/web')).toBe(true);
    expect(repo('acme/web.js')).toBe(true);
    expect(repo('acme/.github')).toBe(true);
    for (const slug of ['acme/.', 'acme/..', 'acme/', '/web', 'acme/web/extra', '../web', 'acme/we b', `acme/${'a'.repeat(200)}`])
      expect(repo(slug), slug).toBe(false);
  });

  it('a place to open in the main window is a known view with short text fields', () => {
    const nav = (target: unknown) => accepts('app:openMain', { target });
    expect(nav({ view: 'inbox' })).toBe(true);
    expect(nav({ view: 'prs', prId: 'acme/web#12' })).toBe(true);
    expect(nav({ view: 'settings', tab: 'accounts', modelsAddedSince: 1700000000000 })).toBe(true);
    expect(accepts('app:openMain', undefined)).toBe(true);
    for (const target of [
      { view: 'nowhere' },
      { view: 'chat', conversationId: { $ne: null } },
      { view: 'brain', q: 'x'.repeat(5000) },
      { view: ['inbox'] },
      { prId: 'a/b#1' },
      'inbox',
    ])
      expect(nav(target), JSON.stringify(target).slice(0, 60)).toBe(false);
  });
});

describe('MCP sign-in', () => {
  const get = (url: string) =>
    new Promise<number>((done, fail) => {
      const req = request(url, (res) => (res.resume(), done(res.statusCode ?? 0)));
      req.on('error', fail);
      req.end();
    });

  it('a callback without this sign-in’s state neither supplies a code nor ends the wait', async () => {
    const loopback = await startLoopback();
    try {
      const waiting = loopback.waitForCode(5_000);
      // Another page on this Mac found the port.
      expect(await get(`${loopback.redirectUri}?code=stolen&state=guess`)).toBe(400);
      expect(await get(`${loopback.redirectUri}?error=access_denied`)).toBe(400);
      expect(await get(`${loopback.redirectUri}?code=stolen`)).toBe(400);
      // The browser that was sent to the sign-in page comes back afterwards, and still signs in.
      expect(await get(`${loopback.redirectUri}?code=real&state=${loopback.state}`)).toBe(200);
      expect(await waiting).toBe('real');
    } finally {
      loopback.close();
    }
  });

  it('a refusal that carries the state ends the sign-in with the reason', async () => {
    const loopback = await startLoopback();
    try {
      const waiting = loopback.waitForCode(5_000).catch((e: Error) => e.message);
      expect(await get(`${loopback.redirectUri}?error=access_denied&error_description=No&state=${loopback.state}`)).toBe(400);
      expect(await waiting).toBe('Authorization failed: access_denied (No)');
    } finally {
      loopback.close();
    }
  });

  describe('requests', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('go to https or to this Mac only, whatever endpoints the server names', async () => {
      const sent: string[] = [];
      vi.stubGlobal('fetch', async (input: string | URL) => (sent.push(String(input)), new Response('{}')));
      await oauthFetch('https://auth.example.com/token', { method: 'POST' });
      await oauthFetch(new URL('http://127.0.0.1:8123/token'));
      await expect(oauthFetch('http://auth.example.com/token', { method: 'POST', body: 'code=abc' })).rejects.toThrow(/not https/);
      await expect(oauthFetch('file:///etc/hosts')).rejects.toThrow(/not https/);
      await expect(oauthFetch('nonsense')).rejects.toThrow(/not https/);
      expect(sent).toEqual(['https://auth.example.com/token', 'http://127.0.0.1:8123/token']);
    });
  });
});

describe('files on disk', () => {
  it('the database, and the files SQLite keeps next to it, are readable by their owner only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brian-db-'));
    const path = join(dir, 'harness.db');
    const db = openDatabase(path);
    for (const file of [path, `${path}-wal`, `${path}-shm`]) expect(statSync(file).mode & 0o777, file).toBe(0o600);
    db.close();
    // A database made before this, with the default permissions, is tightened when it is opened.
    const old = join(dir, 'old.db');
    writeFileSync(old, '', { mode: 0o644 });
    openDatabase(old).close();
    expect(statSync(old).mode & 0o777).toBe(0o600);
  });

  it('removing an account signs out and deletes the login Brian made, and never a folder of yours', async () => {
    const userDataDir = mkdtempSync(join(tmpdir(), 'brian-data-'));
    const loggedOut: string[] = [];
    const d = { userDataDir, logout: async (a: { id: string }) => void loggedOut.push(a.id) };
    const cli = (id: string, family: 'anthropic' | 'openai', configDir?: string | null) => ({
      id,
      kind: 'cli' as const,
      family,
      config: configDir === undefined ? {} : { configDir },
    });
    const folder = join(userDataDir, 'claude-accounts', '01ACC');
    // The folder is recorded on the account when Brian makes it.
    const mine = cli('01ACC', 'anthropic', folder);
    expect(managedLoginDir(cli('01ACC', 'anthropic'), userDataDir)).toBe(folder);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.credentials.json'), '{}');
    expect(managedLoginDir(mine, userDataDir)).toBe(folder);
    expect(await removeCliLogin(mine, d)).toBe(folder);
    expect(existsSync(folder)).toBe(false);
    expect(loggedOut).toEqual(['01ACC']);

    // The tool's default login, a folder the user named, an API-key account, and paths that are not one folder inside Brian's.
    const own = mkdtempSync(join(tmpdir(), 'own-claude-'));
    for (const a of [
      cli('01DEF', 'anthropic', null),
      cli('01OWN', 'openai', own),
      { ...cli('01KEY', 'openai'), kind: 'api' as const },
      cli('../../01ESC', 'openai'),
      cli('..', 'anthropic'),
      cli('01UP', 'anthropic', join(userDataDir, 'claude-accounts', '..')),
      cli('01ALL', 'anthropic', join(userDataDir, 'claude-accounts')),
      cli('01DEEP', 'anthropic', join(userDataDir, 'claude-accounts', 'a', 'b')),
      // A Codex account pointed at the Claude folder is not a login Brian made for it.
      cli('01X', 'openai', join(userDataDir, 'claude-accounts', '01X')),
    ]) {
      expect(managedLoginDir(a, userDataDir), a.id).toBeNull();
      expect(await removeCliLogin(a, d)).toBeNull();
    }
    expect(existsSync(own)).toBe(true);
    expect(loggedOut).toEqual(['01ACC']);

    // Forget all credentials: every login Brian made, and folders left by accounts deleted earlier.
    mkdirSync(join(userDataDir, 'codex-accounts', '01COD'), { recursive: true });
    mkdirSync(join(userDataDir, 'claude-accounts', 'left-behind'), { recursive: true });
    writeFileSync(join(userDataDir, 'harness.db'), '');
    await removeAllCliLogins([cli('01COD', 'openai', join(userDataDir, 'codex-accounts', '01COD')), cli('01DEF', 'anthropic', null)], d);
    expect(loggedOut).toEqual(['01ACC', '01COD']);
    expect(existsSync(join(userDataDir, 'codex-accounts'))).toBe(false);
    expect(existsSync(join(userDataDir, 'claude-accounts'))).toBe(false);
    expect(existsSync(join(userDataDir, 'harness.db'))).toBe(true);
  });
});

describe('code Brian did not write', () => {
  it('is started with the variables it needs by name, and nothing else from Brian’s environment', () => {
    const env = envForUntrustedCode({
      PATH: '/usr/bin',
      HOME: '/Users/name',
      LANG: 'en_GB.UTF-8',
      LC_ALL: 'en_GB.UTF-8',
      NVM_DIR: '/Users/name/.nvm',
      NODE_EXTRA_CA_CERTS: '/etc/ssl/corp.pem',
      CLAUDE_CONFIG_DIR: '/Users/name/data/claude-accounts/01ACC',
      CI: '1',
      // Nothing about these names says "credential", and they are not passed on either.
      DATABASE_URL: 'postgres://app:hunter2@db.internal/prod',
      KUBECONFIG: '/Users/name/.kube/config',
      AWS_PROFILE: 'prod',
      npm_config_registry: 'https://npm.internal/',
      SENTRY_DSN: 'https://abc@sentry.internal/1',
      MY_SETTING: '1',
      // On the list, but the value is a key.
      TERM: `ghp_${'a1B2'.repeat(9)}`,
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/dev/null',
      HTTPS_PROXY: 'http://user:pw@proxy.example:3128',
      NO_PROXY: '127.0.0.1',
      GH_TOKEN: 'x',
      GITHUB_TOKEN: 'x',
      NPM_TOKEN: 'x',
      AWS_ACCESS_KEY_ID: 'x',
      AWS_SECRET_ACCESS_KEY: 'x',
      AWS_SESSION_TOKEN: 'x',
      DB_PASSWORD: 'x',
      STRIPE_API_KEY: 'x',
      SIGNING_KEY: 'x',
      KEY_ID: 'x',
      SSH_AUTH_SOCK: '/private/tmp/agent.1',
      DOCKER_AUTH_CONFIG: '{}',
      MY_PAT: 'x',
      // Named like nothing in particular, but the value is a key.
      DEPLOY: `ghp_${'a1B2'.repeat(9)}`,
      UNSET: undefined,
    });
    expect(Object.keys(env).sort()).toEqual(
      [
        'CI',
        'CLAUDE_CONFIG_DIR',
        'GIT_CONFIG_COUNT',
        'GIT_CONFIG_GLOBAL',
        'GIT_CONFIG_KEY_0',
        'GIT_CONFIG_NOSYSTEM',
        'GIT_CONFIG_VALUE_0',
        'GIT_LFS_SKIP_SMUDGE',
        'HOME',
        'HTTPS_PROXY',
        'LANG',
        'LC_ALL',
        'NODE_EXTRA_CA_CERTS',
        'NO_PROXY',
        'NVM_DIR',
        'PATH',
      ].sort(),
    );
    // Git started by that code reads no configuration of the user's, and Git LFS downloads nothing.
    expect(env).toMatchObject({ GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_LFS_SKIP_SMUDGE: '1' });
  });

  it('a fix may not change tests, or what the test command runs, unless a finding is about that file', () => {
    const changed = [
      'src/pay.ts',
      'src/pay.test.ts',
      'package.json',
      'packages/api/package.json',
      'vitest.config.ts',
      'jest.config.cjs',
      'playwright.config.ts',
      '.mocharc.json',
      'pytest.ini',
      'services/orders/pyproject.toml',
      'conftest.py',
      'Makefile',
      'README.md',
      'src/config.ts',
      'tsconfig.json',
    ];
    expect(gatedChanges(changed, [])).toEqual([
      'src/pay.test.ts',
      'package.json',
      'packages/api/package.json',
      'vitest.config.ts',
      'jest.config.cjs',
      'playwright.config.ts',
      '.mocharc.json',
      'pytest.ini',
      'services/orders/pyproject.toml',
      'conftest.py',
      'Makefile',
    ]);
    // A finding of the review about the file is a reason to change it.
    const about = (path: string, source: 'review' | 'comment' | 'ci' = 'review', isNew = false) => ({ path, source, isNew });
    const touched = ['package.json', 'src/pay.test.ts', 'vitest.config.ts'];
    expect(gatedChanges(touched, [about('package.json'), about('src/pay.test.ts')])).toEqual(['vitest.config.ts']);
    // A finding that came later, from a validator, a reviewer's comment or a CI log, can ask for a test to change,
    // but not for the files that decide what the test command runs.
    for (const late of [about('package.json', 'review', true), about('package.json', 'comment'), about('package.json', 'ci')])
      expect(gatedChanges(touched, [late, about('src/pay.test.ts', 'comment')])).toEqual(['package.json', 'vitest.config.ts']);
  });
});
