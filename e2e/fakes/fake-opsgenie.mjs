#!/usr/bin/env node
// A fake OpsGenie Alert API v2 for the unit tests and the smoke suite: GenieKey auth, alert list
// with a small query language (field:value, AND, OR, NOT, parentheses), alert detail, notes,
// logs, acknowledge / notes / close as asynchronous requests (202 + requestId) with request
// status, /v2/account, and on-demand throttling. Shapes follow https://docs.opsgenie.com/docs/alert-api.
//   node e2e/fakes/fake-opsgenie.mjs [port]
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const iso = (ms) => new Date(ms).toISOString();

/** Parses and evaluates the subset of OpsGenie's alert search syntax Brian's queries use. */
export function matches(query, alert) {
  const tokens = query.match(/\(|\)|"[^"]*"|[^\s()]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const field = (name) => {
    const n = name.toLowerCase();
    if (n === 'status') return [alert.status];
    if (n === 'owner') return [alert.owner];
    if (n === 'recipients') return alert.recipients ?? [];
    if (n === 'teams') return alert.teams ?? [];
    if (n === 'tag' || n === 'tags') return alert.tags ?? [];
    if (n === 'priority') return [alert.priority];
    if (n === 'alias') return [alert.alias];
    if (n === 'source') return [alert.source];
    if (n === 'message') return [alert.message];
    if (n === 'acknowledged') return [String(alert.acknowledged)];
    return [];
  };
  const term = () => {
    const t = tokens[i++];
    if (t === '(') {
      const v = or();
      i++; // ')'
      return v;
    }
    if (t?.toUpperCase() === 'NOT') return !term();
    let [name, ...rest] = (t ?? '').split(':');
    let value = rest.join(':');
    if (!value && peek() && peek() !== ')') value = tokens[i++]; // "field: value"
    value = value.replace(/^"|"$/g, '').toLowerCase();
    const vals = field(name)
      .filter((v) => v != null)
      .map((v) => String(v).toLowerCase());
    return value.endsWith('*') ? vals.some((v) => v.startsWith(value.slice(0, -1))) : vals.includes(value);
  };
  const and = () => {
    let v = term();
    while (peek()?.toUpperCase() === 'AND') {
      i++;
      v = term() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (peek()?.toUpperCase() === 'OR') {
      i++;
      v = and() || v;
    }
    return v;
  };
  return tokens.length ? or() : true;
}

export async function startFakeOpsGenie({ port = 0, keys = { 'og-read': 'read', 'og-write': 'write' } } = {}) {
  const state = {
    keys: { ...keys },
    /** Full alerts (with description/details), plus recipients/teams for the query language. */
    alerts: [],
    requests: {},
    /** Answer the next N calls with 429 THROTTLED. */
    throttleNext: 0,
    /** Every call: { method, path, key }. */
    calls: [],
    accountName: 'acme-fake',
    /**
     * Schedules (who-is-on-call): { id, name, members: [usernames], onCall: [usernames],
     * periods: [{ start, end, user }] } — see setOnCall().
     */
    schedules: [],
    /** false = the key may not read configuration (schedules and users answer 403). */
    configAccess: true,
  };
  let tiny = 100;

  const api = {
    /** Puts `user` on call in a schedule (created if needed) for `hours`, or takes them off. */
    setOnCall(user, on, { schedule = 'Primary', hours = 8 } = {}) {
      let sc = state.schedules.find((x) => x.name === schedule);
      if (!sc) state.schedules.push((sc = { id: randomUUID(), name: schedule, members: [], onCall: [], periods: [] }));
      if (!sc.members.includes(user)) sc.members.push(user);
      sc.onCall = sc.onCall.filter((u) => u !== user);
      sc.periods = sc.periods.filter((p) => p.user !== user);
      if (on) {
        sc.onCall.push(user);
        const start = Date.now() - 3_600_000;
        sc.periods.push({ start, end: start + 3_600_000 + hours * 3_600_000, user });
      }
      return sc;
    },
    addAlert(a) {
      const now = Date.now();
      const alert = {
        id: a.id ?? randomUUID(),
        tinyId: String(a.tinyId ?? ++tiny),
        alias: a.alias ?? null,
        message: a.message,
        description: a.description ?? '',
        status: 'open',
        acknowledged: false,
        isSeen: false,
        tags: a.tags ?? [],
        snoozed: false,
        count: 1,
        source: a.source ?? 'fake-monitor',
        owner: a.owner ?? '',
        priority: a.priority ?? 'P3',
        responders: a.responders ?? [],
        recipients: a.recipients ?? [],
        teams: a.teams ?? [],
        integration: { id: 'int-1', name: 'Fake', type: 'API' },
        entity: a.entity ?? '',
        details: a.details ?? {},
        actions: [],
        createdAt: a.createdAt ?? now,
        updatedAt: a.createdAt ?? now,
        lastOccurredAt: a.createdAt ?? now,
        report: {},
        notes: [],
        logs: [{ log: 'Alert created', type: 'system', owner: 'System', createdAt: a.createdAt ?? now }],
      };
      state.alerts.push(alert);
      return alert;
    },
    get: (id) => state.alerts.find((x) => x.id === id || x.tinyId === id || x.alias === id),
    touch(id, patch = {}) {
      const a = api.get(id);
      Object.assign(a, patch, { updatedAt: Math.max(Date.now(), a.updatedAt + 1) });
      return a;
    },
    closeAlert(id, by = 'someone@example.com') {
      const a = api.touch(id, { status: 'closed' });
      a.report = { ...a.report, closeTime: a.updatedAt - a.createdAt, closedBy: by };
      a.logs.push({ log: `Alert closed by ${by}`, type: 'system', owner: by, createdAt: a.updatedAt });
      return a;
    },
    ack(id, by = 'someone@example.com') {
      const a = api.touch(id, { acknowledged: true });
      a.report = { ...a.report, ackTime: a.updatedAt - a.createdAt, acknowledgedBy: by };
      a.logs.push({ log: `Alert acknowledged by ${by}`, type: 'system', owner: by, createdAt: a.updatedAt });
      return a;
    },
  };

  const publicAlert = (a, full) => {
    const { notes, logs, recipients, teams, description, details, actions, entity, ...rest } = a;
    const out = { ...rest, createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt), lastOccurredAt: iso(a.lastOccurredAt) };
    return full ? { ...out, description, details, actions, entity } : out;
  };
  const withOffsets = (list) => list.map((x, i) => ({ ...x, offset: `${x.createdAt}_${String(i).padStart(6, '0')}`, createdAt: iso(x.createdAt) }));
  const page = (items, url) => {
    const order = url.searchParams.get('order') ?? 'desc';
    const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 20));
    const offset = url.searchParams.get('offset');
    let list = withOffsets(items);
    if (order === 'desc') list = list.reverse();
    if (offset) {
      const at = list.findIndex((x) => x.offset === offset);
      list = list.slice(at + 1);
    }
    const data = list.slice(0, limit);
    return { data, paging: list.length > limit ? { next: 'more', first: 'first' } : { first: 'first' }, took: 0.01, requestId: randomUUID() };
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', 'x-ratelimit-state': 'OK', ...headers });
        res.end(JSON.stringify(obj));
      };
      const key = /^GenieKey (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      state.calls.push({ method: req.method, path: url.pathname, key });
      if (!key || !state.keys[key]) return send(401, { message: 'Could not authenticate', took: 0, requestId: randomUUID() });
      if (state.throttleNext > 0) {
        state.throttleNext--;
        return send(
          429,
          { message: 'Too many requests', took: 0, requestId: randomUUID() },
          { 'x-ratelimit-state': 'THROTTLED', 'x-ratelimit-reason': 'INTEGRATION', 'x-ratelimit-period-in-sec': '1' },
        );
      }
      const parts = url.pathname.split('/').filter(Boolean); // v2, alerts, …
      if (req.method === 'GET' && url.pathname === '/v2/account')
        return send(200, { data: { name: state.accountName, userCount: 3, plan: { name: 'Fake' } }, took: 0, requestId: randomUUID() });
      if (parts[0] === 'v2' && (parts[1] === 'schedules' || parts[1] === 'users')) {
        if (!state.configAccess) return send(403, { message: 'You are not authorized to perform this action', took: 0, requestId: randomUUID() });
        const ok = (data) => send(200, { data, took: 0.01, requestId: randomUUID() });
        if (parts[1] === 'users' && parts[3] === 'schedules') {
          const u = decodeURIComponent(parts[2]).toLowerCase();
          return ok(state.schedules.filter((x) => x.members.includes(u)).map((x) => ({ id: x.id, name: x.name, enabled: true })));
        }
        if (parts[1] === 'schedules' && parts.length === 2) return ok(state.schedules.map((x) => ({ id: x.id, name: x.name, enabled: true, rotations: [] })));
        const sc = state.schedules.find((x) => x.id === decodeURIComponent(parts[2] ?? ''));
        if (!sc) return send(404, { message: 'Schedule not found' });
        if (parts[3] === 'on-calls') return ok({ _parent: { id: sc.id, name: sc.name, enabled: true }, onCallRecipients: [...sc.onCall] });
        if (parts[3] === 'timeline')
          return ok({
            _parent: { id: sc.id, name: sc.name, enabled: true },
            startDate: iso(Date.now() - 86_400_000),
            endDate: iso(Date.now() + 7 * 86_400_000),
            finalTimeline: {
              rotations: [
                {
                  id: 'r1',
                  name: 'Rotation',
                  order: 1,
                  periods: sc.periods.map((p) => ({
                    startDate: iso(p.start),
                    endDate: iso(p.end),
                    type: 'default',
                    recipient: { id: 'u', type: 'user', name: p.user },
                  })),
                },
              ],
            },
          });
        return send(404, { message: 'Not found' });
      }
      if (parts[0] !== 'v2' || parts[1] !== 'alerts') return send(404, { message: 'Not found' });
      if (req.method === 'GET' && parts.length === 2) {
        const q = url.searchParams.get('query') ?? '';
        const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 20));
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const order = url.searchParams.get('order') ?? 'desc';
        let list = state.alerts.filter((a) => matches(q, a)).sort((x, y) => x.createdAt - y.createdAt);
        if (order === 'desc') list = list.reverse();
        const data = list.slice(offset, offset + limit).map((a) => publicAlert(a, false));
        return send(200, {
          data,
          paging: offset + limit < list.length ? { next: 'next', first: 'first', last: 'last' } : { first: 'first', last: 'last' },
          took: 0.01,
          requestId: randomUUID(),
        });
      }
      if (req.method === 'GET' && parts[2] === 'requests' && parts[3]) {
        const r = state.requests[parts[3]];
        return r ? send(200, { data: r, took: 0, requestId: randomUUID() }) : send(404, { message: 'Request not found' });
      }
      const a = api.get(decodeURIComponent(parts[2] ?? ''));
      if (req.method === 'GET' && parts.length === 3)
        return a ? send(200, { data: publicAlert(a, true), took: 0, requestId: randomUUID() }) : send(404, { message: 'Alert does not exist' });
      if (req.method === 'GET' && parts[3] === 'notes') return a ? send(200, page(a.notes, url)) : send(404, { message: 'Alert does not exist' });
      if (req.method === 'GET' && parts[3] === 'logs') return a ? send(200, page(a.logs, url)) : send(404, { message: 'Alert does not exist' });
      if (req.method === 'POST' && ['acknowledge', 'notes', 'close'].includes(parts[3])) {
        if (state.keys[key] !== 'write') return send(403, { message: 'You are not authorized to perform this action', took: 0, requestId: randomUUID() });
        const b = body ? JSON.parse(body) : {};
        if (parts[3] === 'notes' && !b.note) return send(422, { message: 'note is required' });
        const requestId = randomUUID();
        const by = b.user || 'API';
        if (a) {
          if (parts[3] === 'acknowledge') api.ack(a.id, by);
          if (parts[3] === 'close') api.closeAlert(a.id, by);
          if (b.note) a.notes.push({ note: b.note, owner: by, createdAt: Date.now() });
          if (parts[3] === 'notes') api.touch(a.id);
        }
        state.requests[requestId] = a
          ? {
              success: true,
              isSuccess: true,
              action: parts[3] === 'notes' ? 'AddNote' : parts[3] === 'close' ? 'Close' : 'Acknowledge',
              processedAt: iso(Date.now()),
              integrationId: 'int-1',
              status: `${parts[3]} processed`,
              alertId: a.id,
              alias: a.alias ?? '',
              source: b.source ?? '',
              user: by,
            }
          : {
              success: false,
              isSuccess: false,
              action: parts[3],
              processedAt: iso(Date.now()),
              integrationId: 'int-1',
              status: 'Alert does not exist',
              alertId: '',
              alias: '',
            };
        return send(202, { result: 'Request will be processed', took: 0.01, requestId });
      }
      send(404, { message: 'Not found' });
    });
  });

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, state, ...api, close: () => server.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeOpsGenie({ port: Number(process.argv[2] ?? 0) });
  s.addAlert({ message: 'Example alert', priority: 'P2', owner: 'me@example.com' });
  console.log(`${s.base} (keys: og-read, og-write)`);
}
