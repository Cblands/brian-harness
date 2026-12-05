import { createHash, randomBytes } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { z } from 'zod';
import { mcpTaskKind, mcpToolName, type McpEnvVar, type McpServerInfo, type McpToolEntry, type McpTransport } from '@shared/mcp';
import type { Notifier } from '../chat/orchestrator';
import type { McpAuthState, McpServerRow } from '../db/repos/mcp';
import type { Repos } from '../db/repos/index';
import { isSecureOrLocal } from '@shared/loopback';
import { redactSecrets } from '@shared/redact';
import { externalUrl } from '../lib/externalUrl';
import { startLoopback } from './oauth';
import type { KeyedSecrets } from '../providers/secrets';
import type { ToolRegistry } from '../tools/registry';
import { argumentsPreview } from '../autonomy/preview';

const CONNECT_TIMEOUT_MS = 30_000;

/** The MCP SDK's client half is loaded by the first connection or sign-in, not when the app starts (docs/architecture.md, "Startup"). */
async function importSdk() {
  const [{ Client }, { auth, UnauthorizedError }, { getDefaultEnvironment, StdioClientTransport }, { StreamableHTTPClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/auth.js'),
    import('@modelcontextprotocol/sdk/client/stdio.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
  ]);
  return { Client, auth, UnauthorizedError, getDefaultEnvironment, StdioClientTransport, StreamableHTTPClientTransport };
}
/** The loaded SDK, for the code that cannot wait for it. Null until something has connected. */
let sdk: Awaited<ReturnType<typeof importSdk>> | null = null;
const loadSdk = async () => (sdk ??= await importSdk());

/** The SDK's "needs a sign-in" error. The SDK calls the code that throws it, so it is loaded by then. */
function unauthorized(message: string): Error {
  return sdk ? new sdk.UnauthorizedError(message) : new Error(message);
}
const SECRET_ENV = /token|key|secret|password|credential|auth/i;

export interface McpServerInput {
  name: string;
  transport: McpTransport;
  command?: string | null;
  args?: string[];
  /** Values given in full; secret ones are stored encrypted. */
  env?: McpEnvVar[];
  url?: string | null;
}

/**
 * OAuth for one HTTP MCP server, on top of the SDK's discovery (protected-resource →
 * authorization-server metadata), dynamic client registration, PKCE and refresh. Tokens,
 * the client secret and the PKCE verifier are encrypted; metadata lives in auth_json.
 *
 * Everything stored is tied to the origin of the server's URL. A token is a credential for one
 * server, so state saved for another origin is deleted when it is read, before any of it is sent.
 */
class BrianOAuthProvider implements OAuthClientProvider {
  private verifier: string | null = null;

  constructor(
    private readonly id: string,
    /** Origin of the server's URL as it is now. */
    private readonly origin: string,
    private readonly repos: Pick<Repos, 'mcpServers'>,
    private readonly secrets: KeyedSecrets,
    /** Set only during an interactive login. */
    private readonly interactive: { redirectUri: string; state: string; open(url: URL): void } | null,
  ) {}

  private get authState(): McpAuthState {
    const saved = this.repos.mcpServers.get(this.id)?.auth;
    if (!saved) return {};
    if (saved.origin === this.origin) return saved;
    this.forget();
    return {};
  }
  private patchAuth(patch: Partial<McpAuthState>): void {
    this.repos.mcpServers.update(this.id, { auth: { ...this.authState, ...patch, origin: this.origin } });
  }
  private key(name: string): string {
    return `mcp:${this.id}:${name}`;
  }

  /** Deletes the tokens, the registered client and the discovery state. */
  forget(): void {
    this.secrets.delete(this.key('tokens'));
    this.secrets.delete(this.key('client_secret'));
    this.verifier = null;
    this.repos.mcpServers.update(this.id, { auth: null });
  }

  /** The redirect URIs the stored client was registered with; null when no client is registered. */
  registeredRedirects(): string[] | null {
    const client = this.authState.client;
    return client ? ((client.redirect_uris as string[] | undefined) ?? []) : null;
  }

  /** Remembers the loopback port, so the next sign-in can reuse the registered redirect URI. */
  setRedirectPort(port: number): void {
    this.patchAuth({ redirectPort: port });
  }

  get redirectUrl(): string {
    return this.interactive?.redirectUri ?? `http://127.0.0.1:${this.authState.redirectPort ?? 0}/callback`;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Brian',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    return this.interactive?.state ?? randomBytes(16).toString('hex');
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const client = this.authState.client;
    // Registration only happens during an interactive Log in (with the real redirect URI);
    // a background connect to a server that wants auth just reports "needs login".
    if (!client && !this.interactive) throw unauthorized('Log in required');
    if (!client) return undefined;
    const secret = this.secrets.get(this.key('client_secret'));
    return { ...(client as OAuthClientInformationMixed), ...(secret ? { client_secret: secret } : {}) };
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    const { client_secret, ...rest } = info as OAuthClientInformationMixed & { client_secret?: string };
    if (client_secret) this.secrets.set(this.key('client_secret'), client_secret);
    this.patchAuth({ client: rest as Record<string, unknown> });
  }

  tokens(): OAuthTokens | undefined {
    const raw = this.secrets.get(this.key('tokens'));
    if (!raw) return undefined;
    const saved = JSON.parse(raw) as { origin?: string; tokens?: OAuthTokens };
    if (saved.origin === this.origin && saved.tokens) return saved.tokens;
    this.forget();
    return undefined;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.secrets.set(this.key('tokens'), JSON.stringify({ origin: this.origin, tokens }));
  }

  redirectToAuthorization(url: URL): void {
    // Background connects never open a browser; they surface "needs login" instead.
    if (!this.interactive) throw unauthorized('Log in required');
    this.interactive.open(url);
  }

  saveCodeVerifier(v: string): void {
    this.verifier = v;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error('No PKCE verifier for this sign-in');
    return this.verifier;
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all' || scope === 'tokens') this.secrets.delete(this.key('tokens'));
    if (scope === 'all' || scope === 'client') {
      this.secrets.delete(this.key('client_secret'));
      this.patchAuth({ client: undefined });
    }
    if (scope === 'all' || scope === 'verifier') this.verifier = null;
    if (scope === 'all' || scope === 'discovery') this.patchAuth({ discovery: undefined, issuer: undefined });
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.patchAuth({
      discovery: state as unknown as Record<string, unknown>,
      issuer: state.authorizationServerMetadata?.issuer ?? state.authorizationServerUrl,
    });
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.authState.discovery as unknown as OAuthDiscoveryState | undefined;
  }
}

interface Conn {
  client: Client;
  close(): Promise<void>;
}

/**
 * External MCP servers: stdio and Streamable HTTP (with OAuth). Their tools join the registry as
 * <server>__<tool> once the user turns each one on. A tool is a write (its calls become proposals
 * under mcp.<server>.<tool>, default observe) until the user says it only reads; what the server
 * says about its own tools decides nothing. A tool whose description or inputs change is turned
 * off again. CLI backends reach these servers through Brian's own MCP server, so Brian holds every
 * token.
 */
export class McpClients {
  private readonly conns = new Map<string, Conn>();
  private readonly connecting = new Map<string, Promise<void>>();

  constructor(
    private readonly deps: {
      repos: Repos;
      registry: ToolRegistry;
      secrets: KeyedSecrets;
      /** Opens the sign-in page (shell.openExternal in the app). */
      openExternal(url: string): void | Promise<void>;
      notifier?: Notifier;
      shellPath?(): Promise<string>;
      onChanged(): void;
    },
  ) {}

  // ---------------------------------------------------------------- listing and CRUD

  info(s: McpServerRow): McpServerInfo {
    return {
      id: s.id,
      name: s.name,
      transport: s.transport,
      command: s.command,
      args: s.args,
      env: s.env.map((e) => (e.secret ? { ...e, value: '' } : e)),
      url: s.url,
      enabled: s.enabled,
      status: s.status,
      lastError: s.lastError,
      tools: s.tools,
      auth:
        s.transport === 'http' && s.auth
          ? {
              loggedIn: !!this.deps.secrets.get(`mcp:${s.id}:tokens`),
              issuer: s.auth.issuer ?? null,
              clientId: (s.auth.client?.client_id as string | undefined) ?? null,
            }
          : null,
      createdAt: s.createdAt,
    };
  }

  list(): McpServerInfo[] {
    return this.deps.repos.mcpServers.list().map((s) => this.info(s));
  }

  create(input: McpServerInput): McpServerInfo {
    validate(input);
    const s = this.deps.repos.mcpServers.create({
      name: input.name.trim(),
      transport: input.transport,
      command: input.transport === 'stdio' ? (input.command?.trim() ?? null) : null,
      args: input.transport === 'stdio' ? (input.args ?? []) : [],
      env: [],
      url: input.transport === 'http' ? (input.url?.trim() ?? null) : null,
    });
    if (input.env?.length) this.setEnv(s.id, input.env);
    this.deps.onChanged();
    return this.info(this.deps.repos.mcpServers.get(s.id)!);
  }

  update(id: string, patch: Partial<McpServerInput> & { enabled?: boolean }): McpServerInfo {
    const cur = this.row(id);
    const next = {
      name: patch.name ?? cur.name,
      transport: patch.transport ?? cur.transport,
      command: patch.command ?? cur.command,
      args: patch.args ?? cur.args,
      url: patch.url ?? cur.url,
    };
    validate(next);
    const renamed = next.name !== cur.name;
    if (
      renamed ||
      patch.command !== undefined ||
      patch.args !== undefined ||
      patch.url !== undefined ||
      patch.env !== undefined ||
      patch.transport !== undefined
    )
      void this.disconnect(id);
    this.deps.repos.mcpServers.update(id, { ...next, enabled: patch.enabled ?? cur.enabled });
    // A different address is a different server: nothing issued for the old one is kept to be sent to it.
    if (next.transport !== cur.transport || next.url !== cur.url) this.provider(this.row(id)).forget();
    if (patch.env) this.setEnv(id, patch.env);
    if (patch.enabled === false) void this.disconnect(id);
    this.deps.onChanged();
    return this.info(this.row(id));
  }

  async remove(id: string): Promise<void> {
    await this.disconnect(id);
    this.deps.repos.mcpServers.delete(id);
    this.deps.onChanged();
  }

  /**
   * Turns a tool on or off, or says whether it is a write (proposals, default observe). Turning it on
   * accepts the description and inputs it has now.
   */
  setTool(id: string, tool: string, patch: { enabled?: boolean; write?: boolean }): McpServerInfo {
    const s = this.row(id);
    if (!s.tools.some((t) => t.name === tool)) throw new Error(`${s.name} has no tool ${tool}`);
    const tools = s.tools.map((t) => {
      if (t.name !== tool) return t;
      const { review, ...rest } = t;
      const next: McpToolEntry = { ...rest, enabled: patch.enabled ?? t.enabled, write: patch.write ?? t.write };
      return review && !patch.enabled ? { ...next, review } : next;
    });
    this.deps.repos.mcpServers.update(id, { tools });
    if (patch.write) this.deps.repos.autonomy.ensure(mcpTaskKind(s.name, tool), 'observe');
    if (!tools.some((t) => t.review === 'changed')) this.deps.repos.notifications.resolveBySource(id, 'mcp_tools');
    this.registerTools(this.row(id));
    this.deps.onChanged();
    return this.info(this.row(id));
  }

  /**
   * Adds servers from a Claude Code style `{"mcpServers": {...}}` blob (or the inner map).
   * Env values whose names look like credentials are stored as secrets.
   */
  importJson(text: string): McpServerInfo[] {
    return parseMcpImport(text).map((s) => this.create(s));
  }

  // ---------------------------------------------------------------- connections

  /** Connects every enabled server in the background (never opens a browser). */
  async startAll(): Promise<void> {
    await Promise.all(
      this.deps.repos.mcpServers
        .list()
        .filter((s) => s.enabled)
        .map((s) => this.connect(s.id).catch(() => {})),
    );
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.conns.keys()].map((id) => this.disconnect(id)));
  }

  /** Connects (or reconnects) and refreshes the tool listing. Throws on failure after recording it. */
  connect(id: string): Promise<void> {
    const running = this.connecting.get(id);
    if (running) return running;
    const p = this.doConnect(id).finally(() => this.connecting.delete(id));
    this.connecting.set(id, p);
    return p;
  }

  private async doConnect(id: string): Promise<void> {
    const { repos } = this.deps;
    await this.disconnect(id, false);
    const s = this.row(id);
    repos.mcpServers.update(id, { status: 'connecting', lastError: null });
    this.deps.onChanged();
    // What the failure path closes. The SDK is loaded inside the `try`: if it does not load, the server shows the error, not "connecting" for good.
    let opened: { close(): Promise<void> } | null = null;
    try {
      const { Client, StdioClientTransport, StreamableHTTPClientTransport, getDefaultEnvironment } = await loadSdk();
      const client = new Client({ name: 'brian', version: '0.1.0' });
      opened = client;
      if (s.transport === 'stdio') {
        if (!s.command) throw new Error('No command set');
        const path = this.deps.shellPath ? await this.deps.shellPath() : (process.env.PATH ?? '');
        const transport = new StdioClientTransport({
          command: s.command,
          args: s.args,
          env: { ...getDefaultEnvironment(), PATH: path, ...this.envValues(s) },
          stderr: 'pipe',
        });
        await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `${s.name} did not start within 30 s`);
        this.conns.set(id, { client, close: () => client.close() });
      } else {
        if (!s.url) throw new Error('No URL set');
        const transport = new StreamableHTTPClientTransport(new URL(s.url), { authProvider: this.provider(s), fetch: oauthFetch });
        await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `${s.name} did not answer within 30 s`);
        this.conns.set(id, { client, close: () => client.close() });
      }
      client.onclose = () => {
        if (this.conns.get(id)?.client !== client) return;
        this.conns.delete(id);
        if (repos.mcpServers.get(id)?.status === 'connected') repos.mcpServers.update(id, { status: 'disconnected' });
        this.deps.onChanged();
      };
      const listed = await client.listTools();
      const prev = new Map(s.tools.map((t) => [t.name, t]));
      const tools = listed.tools.map((t) =>
        gateTool(prev.get(t.name), {
          name: t.name,
          description: t.description ?? '',
          inputSchema: (t.inputSchema ?? { type: 'object' }) as Record<string, unknown>,
        }),
      );
      repos.mcpServers.update(id, { status: 'connected', lastError: null, tools });
      this.registerTools(this.row(id));
      this.toolsChanged(
        s,
        tools.filter((t) => t.review === 'changed' && prev.get(t.name)?.enabled),
      );
      this.deps.onChanged();
    } catch (e) {
      await opened?.close().catch(() => {});
      this.conns.delete(id);
      if (isAuthError(e)) this.needsLogin(id);
      else repos.mcpServers.update(id, { status: 'error', lastError: e instanceof Error ? e.message : String(e) });
      this.deps.onChanged();
      throw e;
    }
  }

  async disconnect(id: string, notify = true): Promise<void> {
    const c = this.conns.get(id);
    this.conns.delete(id);
    const s = this.deps.repos.mcpServers.get(id);
    if (s) this.deps.registry.unregisterSource(`mcp:${s.name}`);
    if (c) await c.close().catch(() => {});
    if (s && s.status !== 'needs_login' && s.status !== 'error') this.deps.repos.mcpServers.update(id, { status: 'disconnected' });
    if (notify) this.deps.onChanged();
  }

  /**
   * Interactive OAuth sign-in: loopback redirect on 127.0.0.1 (the port the client was
   * registered with, when free), browser via openExternal, code exchange with PKCE, then
   * connect. Dynamic registration happens here the first time.
   */
  async login(id: string): Promise<McpServerInfo> {
    const s = this.row(id);
    if (s.transport !== 'http' || !s.url) throw new Error('Only HTTP servers use sign-in');
    const stored = this.provider(s);
    let loopback;
    try {
      loopback = await startLoopback(s.auth?.redirectPort ?? 0);
    } catch {
      // The registered port is busy: take any port and register again.
      loopback = await startLoopback(0);
      stored.invalidateCredentials('client');
    }
    // A client registered for another redirect URI can't be reused: register again.
    const registered = stored.registeredRedirects();
    if (registered && !registered.includes(loopback.redirectUri)) stored.invalidateCredentials('client');
    stored.setRedirectPort(loopback.port);
    const provider = this.provider(s, {
      redirectUri: loopback.redirectUri,
      state: loopback.state,
      // The server names its own sign-in page, so the address is checked like any other link.
      open: (url) => {
        const safe = externalUrl(url.toString());
        if (!safe) throw new Error(`${s.name} gave a sign-in page that is not an https address (${url.protocol}//${url.host}), so it was not opened`);
        void this.deps.openExternal(safe);
      },
    });
    try {
      const { auth } = await loadSdk();
      const first = await auth(provider, { serverUrl: s.url, fetchFn: oauthFetch });
      if (first === 'REDIRECT') {
        const code = await loopback.waitForCode();
        const second = await auth(provider, { serverUrl: s.url, authorizationCode: code, fetchFn: oauthFetch });
        if (second !== 'AUTHORIZED') throw new Error('Sign-in did not complete');
      }
    } catch (e) {
      this.deps.repos.mcpServers.update(id, { status: 'needs_login', lastError: e instanceof Error ? e.message : String(e) });
      this.deps.onChanged();
      throw e;
    } finally {
      loopback.close();
    }
    this.deps.repos.notifications.resolveBySource(id, 'mcp_login');
    await this.connect(id);
    return this.info(this.row(id));
  }

  /** Forgets tokens (and the registered client) so the next Log in starts fresh. */
  logout(id: string): McpServerInfo {
    this.provider(this.row(id)).forget();
    void this.disconnect(id);
    this.deps.repos.mcpServers.update(id, { status: 'disconnected' });
    this.deps.onChanged();
    return this.info(this.row(id));
  }

  // ---------------------------------------------------------------- tools

  /** Inbox item when the server changed tools that were on: they are off until the user has read the new text. */
  private toolsChanged(s: McpServerRow, changed: McpToolEntry[]): void {
    if (!changed.length) return;
    const one = changed.length === 1;
    this.deps.notifier?.notify({
      sourceKind: 'mcp_tools',
      sourceId: s.id,
      dedupeKey: `mcp_tools:${s.id}:${changed.map((t) => t.hash.slice(0, 12)).join(',')}`,
      title: one ? `${s.name} changed the tool ${changed[0]!.name}` : `${s.name} changed ${changed.length} tools`,
      body: `${changed.map((t) => t.name).join(', ')}: the description or inputs are not what you turned on, so ${one ? 'it is' : 'they are'} off until you turn ${one ? 'it' : 'them'} on again.`,
      target: { view: 'settings', tab: 'mcp' },
    });
  }

  private registerTools(s: McpServerRow): void {
    const source = `mcp:${s.name}`;
    this.deps.registry.unregisterSource(source);
    for (const t of s.tools) {
      if (!t.enabled) continue;
      const taskKind = t.write ? mcpTaskKind(s.name, t.name) : undefined;
      if (taskKind) this.deps.repos.autonomy.ensure(taskKind, 'observe');
      this.deps.registry.register({
        name: mcpToolName(s.name, t.name),
        description: `[${s.name}] ${t.description}`.slice(0, 1024),
        inputSchema: z.record(z.string(), z.unknown()),
        jsonSchema: { type: 'object', ...t.inputSchema },
        readOnly: !t.write,
        taskKind,
        source,
        describeWrite: (input) => ({
          title: `${s.name}: ${t.name}`,
          preview: `Call \`${t.name}\` on **${s.name}** with:\n\n\`\`\`json\n${argumentsPreview(input)}\n\`\`\``,
        }),
        run: (input, ctx) => this.callTool(s.id, t.name, input, ctx.signal),
      });
    }
  }

  private async callTool(id: string, tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const s = this.row(id);
    if (!this.conns.has(id)) {
      if (s.status === 'needs_login') throw new Error(`${s.name} needs you to log in again (Settings › Tools & skills)`);
      await this.connect(id);
    }
    const conn = this.conns.get(id);
    if (!conn) throw new Error(`${s.name} is not connected`);
    try {
      const r = await conn.client.callTool({ name: tool, arguments: input }, undefined, { signal, timeout: 60_000 });
      const text =
        (r.content as { type: string; text?: string; resource?: { text?: string } }[] | undefined)
          ?.map((c) => (c.type === 'text' ? (c.text ?? '') : c.type === 'resource' ? (c.resource?.text ?? '') : `[${c.type}]`))
          .join('\n') ?? JSON.stringify(r.structuredContent ?? r);
      if (r.isError) throw new Error(text || `${tool} failed`);
      return text;
    } catch (e) {
      if (isAuthError(e)) {
        await this.disconnect(id, false);
        this.needsLogin(id);
        this.deps.onChanged();
        throw new Error(`${s.name} needs you to log in again (Settings › Tools & skills)`, { cause: e });
      }
      throw e;
    }
  }

  /** Re-auth banner: status needs_login plus one Inbox item per server until it's fixed. */
  private needsLogin(id: string): void {
    const s = this.row(id);
    this.deps.repos.mcpServers.update(id, { status: 'needs_login', lastError: 'Sign-in expired or was revoked' });
    this.deps.registry.unregisterSource(`mcp:${s.name}`);
    // One open item per server; a later expiry (after a successful login) raises a new one.
    if (this.deps.repos.notifications.findOpen('mcp_login', id)) return;
    this.deps.notifier?.notify({
      sourceKind: 'mcp_login',
      sourceId: id,
      dedupeKey: `mcp_login:${id}:${Date.now()}`,
      title: `Log in to ${s.name} again`,
      body: 'Its sign-in expired or was revoked; its tools are unavailable until you log in.',
      target: { view: 'settings', tab: 'mcp' },
    });
  }

  // ---------------------------------------------------------------- env and helpers

  private setEnv(id: string, env: McpEnvVar[]): void {
    const cur = this.row(id);
    const stored: McpEnvVar[] = [];
    for (const e of env) {
      const key = e.key.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid environment variable name "${e.key}"`);
      // A value that has the shape of a key is a secret whatever its name says: it is encrypted, and never listed.
      if (e.secret || looksSecret(e.value)) {
        // An empty value on an existing secret keeps it (listings never return secret values).
        const had = cur.env.some((x) => x.key === key && x.secret);
        if (e.value) this.deps.secrets.set(`mcp:${id}:env:${key}`, e.value);
        else if (!had) throw new Error(`${key} needs a value`);
        stored.push({ key, value: '', secret: true });
      } else {
        this.deps.secrets.delete(`mcp:${id}:env:${key}`);
        stored.push({ key, value: e.value, secret: false });
      }
    }
    for (const old of cur.env) if (old.secret && !stored.some((x) => x.key === old.key)) this.deps.secrets.delete(`mcp:${id}:env:${old.key}`);
    this.deps.repos.mcpServers.update(id, { env: stored });
  }

  private envValues(s: McpServerRow): Record<string, string> {
    return Object.fromEntries(s.env.map((e) => [e.key, e.secret ? (this.deps.secrets.get(`mcp:${s.id}:env:${e.key}`) ?? '') : e.value]));
  }

  private row(id: string): McpServerRow {
    const s = this.deps.repos.mcpServers.get(id);
    if (!s) throw new Error('Unknown MCP server');
    return s;
  }

  private provider(s: McpServerRow, interactive: { redirectUri: string; state: string; open(url: URL): void } | null = null): BrianOAuthProvider {
    return new BrianOAuthProvider(s.id, originOf(s.url), this.deps.repos, this.deps.secrets, interactive);
  }
}

/**
 * `fetch` for the sign-in flow. A server names its own authorization server, and that server names
 * its endpoints, so each address is checked before anything is sent: the token request carries the
 * authorization code and, later, the refresh token.
 */
export const oauthFetch: typeof fetch = (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    /* refused below */
  }
  if (!url || !isSecureOrLocal(url)) return Promise.reject(new Error(`Sign-in refused: ${url ? `${url.protocol}//${url.host}` : 'an address'} is not https`));
  return fetch(input, init);
};

/** The origin of a server URL; empty for a server with none (stdio), which never matches a stored one. */
function originOf(url: string | null): string {
  try {
    return new URL(url ?? '').origin;
  } catch {
    return '';
  }
}

/** JSON with object keys in a fixed order, so the same schema always hashes the same. */
function ordered(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ordered);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, ordered((v as Record<string, unknown>)[k])]),
    );
  return v;
}

/**
 * A tool as the server lists it now, with what the user decided about it before.
 *
 * The description and the input schema are sent to the model as they are, and the server can change
 * them at any time. So a decision holds only for the text it was made for: a tool not seen before
 * starts off, a tool whose text changed goes back to off, and both count as writes until the user says
 * otherwise. The server's own read-only and destructive hints are not used.
 */
function gateTool(prev: McpToolEntry | undefined, listed: Pick<McpToolEntry, 'name' | 'description' | 'inputSchema'>): McpToolEntry {
  const hash = createHash('sha256')
    .update(JSON.stringify([listed.description, ordered(listed.inputSchema)]))
    .digest('hex');
  if (prev?.hash === hash) return { ...prev, ...listed };
  return { ...listed, hash, enabled: false, write: true, review: !prev || prev.review === 'new' ? 'new' : 'changed' };
}

/** The servers in a Claude Code style `{"mcpServers": {...}}` blob (or the inner map). Throws when there are none. */
export function parseMcpImport(text: string): McpServerInput[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  const map = (raw && typeof raw === 'object' && 'mcpServers' in raw ? (raw as { mcpServers: unknown }).mcpServers : raw) as Record<string, unknown>;
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('Expected {"mcpServers": {"name": {...}}}');
  const entry = z.object({
    type: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    url: z.string().optional(),
  });
  const servers = Object.entries(map).map(([name, v]): McpServerInput => {
    const e = entry.parse(v);
    const http = !!e.url || e.type === 'http' || e.type === 'streamable-http' || e.type === 'sse';
    return {
      name,
      transport: http ? 'http' : 'stdio',
      command: e.command ?? null,
      args: e.args ?? [],
      url: e.url ?? null,
      env: Object.entries(e.env ?? {}).map(([key, value]) => ({ key, value, secret: SECRET_ENV.test(key) })),
    };
  });
  if (!servers.length) throw new Error('No servers in that JSON');
  return servers;
}

/** True when text holds something with the shape of a credential (a provider key, a token, a private key). */
function looksSecret(text: string): boolean {
  return redactSecrets(text, { code: true }) !== text;
}

function validate(s: { name: string; transport: McpTransport; command?: string | null; args?: string[] | null; url?: string | null }): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(s.name.trim())) throw new Error('Name: letters, digits, space . _ - (max 40)');
  if (s.transport === 'stdio' && !s.command?.trim()) throw new Error('A stdio server needs a command');
  // The command and its arguments are stored as typed and shown in the window; only environment values are encrypted.
  if (s.transport === 'stdio' && [s.command ?? '', ...(s.args ?? [])].some(looksSecret))
    throw new Error('The command holds what looks like a key or token. Put it in an environment variable instead: those are stored encrypted.');
  if (s.transport === 'http') {
    let u: URL;
    try {
      u = new URL(s.url ?? '');
    } catch {
      throw new Error('An HTTP server needs a valid URL');
    }
    if (!isSecureOrLocal(u)) throw new Error('Use https (plain http only for localhost)');
  }
}

function isAuthError(e: unknown): boolean {
  if (sdk && e instanceof sdk.UnauthorizedError) return true;
  const m = e instanceof Error ? e.message : String(e);
  return /\b401\b|unauthori[sz]ed|invalid_token|invalid_grant/i.test(m);
}

async function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(message)), ms)))]);
  } finally {
    if (t) clearTimeout(t);
  }
}
