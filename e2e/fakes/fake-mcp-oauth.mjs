#!/usr/bin/env node
// A remote (Streamable HTTP) MCP server behind OAuth 2.1, for tests and smoke: RFC 9728
// protected-resource metadata, RFC 8414 authorization-server metadata, dynamic client
// registration, PKCE (S256), refresh tokens, and a /revoke-all hook to simulate the server
// revoking every token. /authorize approves at once (no login page) and redirects back.
// `authorizationEndpoint` makes the server name another sign-in page than its own, and
// `stats.bearers` counts the requests to /mcp that carried a token, accepted or not.
//   node e2e/fakes/fake-mcp-oauth.mjs [port]   → prints the MCP URL
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export async function startFakeOAuthMcp(port = 0, { authorizationEndpoint } = {}) {
  const clients = new Map();
  const codes = new Map();
  const access = new Set();
  const refresh = new Set();
  const stats = { registrations: 0, tokenGrants: 0, refreshes: 0, authorizes: 0, bearers: 0 };
  let base = '';
  const tok = () => randomBytes(16).toString('hex');
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => resolve(b));
    });
  const mcpServer = () => {
    const s = new Server({ name: 'fake-oauth', version: '1.0.0' }, { capabilities: { tools: {} } });
    s.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        { name: 'echo', description: 'Echo text back', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
        {
          name: 'create_ticket',
          description: 'Create a ticket (a pretend write)',
          inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
        },
      ],
    }));
    s.setRequestHandler(CallToolRequestSchema, async (req) => {
      const a = req.params.arguments ?? {};
      if (req.params.name === 'echo') return { content: [{ type: 'text', text: `echo: ${a.text}` }] };
      if (req.params.name === 'create_ticket') return { content: [{ type: 'text', text: `ticket created: ${a.title}` }] };
      return { content: [{ type: 'text', text: 'unknown tool' }], isError: true };
    });
    return s;
  };
  const http = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname === '/.well-known/oauth-authorization-server')
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: authorizationEndpoint ?? `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    if (url.pathname === '/register' && req.method === 'POST') {
      const meta = JSON.parse(await readBody(req));
      const client = { ...meta, client_id: `client-${++stats.registrations}`, client_id_issued_at: Math.floor(Date.now() / 1000) };
      clients.set(client.client_id, client);
      return json(res, 201, client);
    }
    if (url.pathname === '/authorize') {
      stats.authorizes++;
      const p = url.searchParams;
      const client = clients.get(p.get('client_id'));
      const redirect = p.get('redirect_uri');
      if (!client || !client.redirect_uris.includes(redirect))
        return json(res, 400, { error: 'invalid_request', error_description: 'unknown client or redirect_uri' });
      if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge'))
        return json(res, 400, { error: 'invalid_request', error_description: 'PKCE S256 required' });
      const code = tok();
      codes.set(code, { challenge: p.get('code_challenge'), client: client.client_id, redirect });
      const to = new URL(redirect);
      to.searchParams.set('code', code);
      if (p.get('state')) to.searchParams.set('state', p.get('state'));
      res.writeHead(302, { location: to.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const f = new URLSearchParams(await readBody(req));
      const issue = () => {
        const a = tok();
        const r = tok();
        access.add(a);
        refresh.add(r);
        return { access_token: a, token_type: 'Bearer', expires_in: 3600, refresh_token: r };
      };
      if (f.get('grant_type') === 'authorization_code') {
        const c = codes.get(f.get('code'));
        codes.delete(f.get('code'));
        const verifier = f.get('code_verifier') ?? '';
        const ok = c && createHash('sha256').update(verifier).digest('base64url') === c.challenge && c.redirect === f.get('redirect_uri');
        if (!ok) return json(res, 400, { error: 'invalid_grant' });
        stats.tokenGrants++;
        return json(res, 200, issue());
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (!refresh.delete(f.get('refresh_token'))) return json(res, 400, { error: 'invalid_grant' });
        stats.refreshes++;
        return json(res, 200, issue());
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/revoke-all' && req.method === 'POST') {
      access.clear();
      refresh.clear();
      return json(res, 200, { revoked: true });
    }
    if (url.pathname === '/mcp') {
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (bearer) stats.bearers++;
      if (!bearer || !access.has(bearer)) {
        return json(
          res,
          401,
          { error: 'invalid_token' },
          { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` },
        );
      }
      const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || 'null') : undefined;
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const server = mcpServer();
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      return transport.handleRequest(req, res, body);
    }
    json(res, 404, { error: 'not_found' });
  });
  await new Promise((r) => http.listen(port, '127.0.0.1', r));
  base = `http://127.0.0.1:${http.address().port}`;
  return { url: `${base}/mcp`, base, stats, revokeAll: () => (access.clear(), refresh.clear()), close: () => http.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeOAuthMcp(Number(process.argv[2] ?? 0));
  console.log(s.url);
}
