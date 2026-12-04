#!/usr/bin/env node
// A fake New Relic NerdGraph for the unit tests and the smoke suite: POST /graphql with an
// API-Key header; answers the three query shapes Brian sends (actor.account.nrql,
// actor.entitySearch, actor.user) from scripted state. A bad key gets HTTP 401
// {"errors":[{"message":"authentication required"}]}, like the real endpoint.
//   node e2e/fakes/fake-newrelic.mjs [port]
import { createServer } from 'node:http';

export async function startFakeNewRelic({ port = 0, key = 'NRAK-FAKE' } = {}) {
  const state = {
    key,
    /** Rows per NRQL "FROM <EventType>" (case-insensitive), or a function (nrql) => rows. */
    nrql: {},
    entities: [],
    /** Every call: { accountId, nrql } or { kind } */
    calls: [],
  };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.headers['api-key'] !== state.key) return send(401, { errors: [{ message: 'authentication required' }] });
      const { query = '' } = raw ? JSON.parse(raw) : {};
      const nrqlM = /account\(id:\s*(\d+)\)\s*\{\s*nrql\(query:\s*("(?:[^"\\]|\\.)*")/.exec(query);
      if (nrqlM) {
        const accountId = Number(nrqlM[1]);
        const nrql = JSON.parse(nrqlM[2]);
        state.calls.push({ kind: 'nrql', accountId, nrql });
        const from = /\bFROM\s+(\w+)/i.exec(nrql)?.[1]?.toLowerCase() ?? '';
        const src = typeof state.nrql === 'function' ? state.nrql(nrql) : (Object.entries(state.nrql).find(([k]) => k.toLowerCase() === from)?.[1] ?? []);
        if (/\bSELEKT\b/.test(nrql))
          return send(200, {
            data: { actor: { account: { nrql: null } } },
            errors: [{ message: 'NRQL Syntax Error: Error at line 1 position 1', path: ['actor', 'account', 'nrql'] }],
          });
        return send(200, { data: { actor: { account: { nrql: { results: src } } } } });
      }
      const searchM = /entitySearch\(query:\s*("(?:[^"\\]|\\.)*")/.exec(query);
      if (searchM) {
        const q = JSON.parse(searchM[1]);
        const needle = (/LIKE '%?([^%']*)%?'/.exec(q)?.[1] ?? '').toLowerCase();
        state.calls.push({ kind: 'entitySearch', q });
        const entities = state.entities.filter((e) => e.name.toLowerCase().includes(needle));
        return send(200, { data: { actor: { entitySearch: { count: entities.length, results: { entities, nextCursor: null } } } } });
      }
      if (/user\s*\{\s*email/.test(query)) {
        state.calls.push({ kind: 'user' });
        return send(200, { data: { actor: { user: { email: 'someone@example.com' } } } });
      }
      send(200, { errors: [{ message: 'Unsupported query in fake-newrelic' }] });
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/graphql`, state, close: () => server.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeNewRelic({ port: Number(process.argv[2] ?? 0) });
  s.state.nrql.Transaction = [{ count: 42 }];
  console.log(`${s.url} (API-Key: ${s.state.key})`);
}
