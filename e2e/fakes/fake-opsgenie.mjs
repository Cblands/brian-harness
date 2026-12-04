#!/usr/bin/env node
// A fake OpsGenie Alert API v2 for the unit tests and the smoke suite: GenieKey auth, alert list
// with a small query language (field:value, AND, OR, NOT, parentheses), alert detail, notes,
// logs, acknowledge / notes / close as asynchronous requests (202 + requestId) with request
// status, /v2/account, and on-demand throttling. Shapes follow https://docs.opsgenie.com/docs/alert-api.
// The same state is also served as Jira Service Management Operations
// (/jsm/ops/api/<cloudId>/v1/…, basic auth with an Atlassian email + API token) with the site's
// /_edge/tenant_info and /rest/api/3/myself and /user, and as Rootly (/v1/…, Bearer API key,
// JSON:API: users/me, alerts with urgency/teams/notified users, alert events, acknowledge,
// resolve, oncalls), so every connection can be tested.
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
    /** The Atlassian connection: cloud id and accounts (email → { token, accountId }). */
    cloudId: 'fake-cloud-id',
    atlassianUsers: { 'me@example.com': { token: 'atl-token', accountId: '5b10a2844c20165700ede21f' } },
  };
  /** Rootly users by email: their API key and user id. */
  state.rootlyUsers = { 'me@example.com': { token: 'rootly-token', id: '42' } };
  /** Rootly escalation policies: id → the team names they belong to. Alerts with `policy` page one. */
  state.rootlyPolicies = {};
  /** Rootly caps page[size] below what Brian asks for (as real APIs may). */
  state.rootlyMaxPage = 25;
  /** Account ids for emails (known users first; others get a stable made-up one). */
  const accountIdOf = (email) => state.atlassianUsers[String(email).toLowerCase()]?.accountId ?? (email ? `acc-${String(email).toLowerCase()}` : null);
  const emailOf = (accountId) => Object.entries(state.atlassianUsers).find(([, u]) => u.accountId === accountId)?.[0] ?? null;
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
        // Rootly only: the team attached by id only, and an escalation policy that paged it.
        teamIdsOnly: a.teamIdsOnly ?? false,
        policy: a.policy ?? null,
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
    const { notes, logs, recipients, teams, teamIdsOnly: _t, policy: _p, description, details, actions, entity, ...rest } = a;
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
      if (url.pathname === '/_edge/tenant_info' || url.pathname.startsWith('/rest/api/3/') || url.pathname.startsWith('/jsm/ops/api/'))
        return jsm(req, url, body, send);
      if (url.pathname.startsWith('/v1/')) return rootly(req, url, body, send);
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
  /** Jira Service Management Operations over the same alerts and schedules. */
  function jsm(req, url, body, send) {
    if (url.pathname === '/_edge/tenant_info') return send(200, { cloudId: state.cloudId });
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const [email, token] = basic ? Buffer.from(basic, 'base64').toString().split(':') : [];
    const user = email ? state.atlassianUsers[email.toLowerCase()] : null;
    state.calls.push({ method: req.method, path: url.pathname, key: email ? `basic:${email}` : undefined });
    if (!user || user.token !== token) return send(401, { code: 401, message: 'Client must be authenticated to access this resource.' });
    const me = email.toLowerCase();
    if (state.throttleNext > 0) {
      state.throttleNext--;
      return send(429, { code: 429, message: 'Rate limit exceeded' }, { 'retry-after': '1' });
    }
    if (url.pathname === '/rest/api/3/myself') return send(200, { accountId: user.accountId, emailAddress: me, displayName: me.split('@')[0], active: true });
    if (url.pathname === '/rest/api/3/user') {
      const id = url.searchParams.get('accountId');
      const e = emailOf(id) ?? (id?.startsWith('acc-') ? id.slice(4) : null);
      return e ? send(200, { accountId: id, emailAddress: e, displayName: e.split('@')[0] }) : send(404, { errorMessages: ['User does not exist'] });
    }
    const parts = url.pathname.split('/').filter(Boolean).slice(3); // jsm ops api → <cloudId>, v1, …
    if (parts[0] !== state.cloudId || parts[1] !== 'v1') return send(404, { errors: [{ title: 'Not found', code: 'NotFound' }] });
    const [, , kind, id, sub] = parts;
    const notFound = (title) => send(404, { errors: [{ title, code: 'NotFound' }] });
    const jsmAlert = (a) => ({
      id: a.id,
      tinyId: a.tinyId,
      createdAt: iso(a.createdAt),
      updatedAt: iso(a.updatedAt),
      lastOccuredAt: iso(a.lastOccurredAt),
      message: a.message,
      description: a.description,
      entity: a.entity,
      source: a.source,
      status: a.status === 'closed' ? 'closed' : a.acknowledged ? 'acked' : 'open',
      alias: a.alias,
      tags: a.tags,
      extraProperties: a.details,
      acknowledged: a.acknowledged,
      count: a.count,
      owner: a.owner ? accountIdOf(a.owner) : '',
      priority: a.priority,
      responders: a.responders.map((r) => ({ id: r.id ?? r.name, type: r.type })),
      actions: [],
      seen: a.isSeen,
    });
    if (kind === 'schedules') {
      if (!id) {
        const q = (url.searchParams.get('query') ?? '').toLowerCase();
        const list = state.schedules.filter((x) => !q || x.name.toLowerCase() === q);
        const expand = url.searchParams.getAll('expand').join(',').includes('rotation');
        return send(200, {
          values: list.map((x) => ({
            id: x.id,
            name: x.name,
            enabled: true,
            timezone: 'UTC',
            ...(expand ? { rotations: [{ id: 'r1', name: 'Rotation', participants: x.members.map((m) => ({ type: 'user', id: accountIdOf(m) })) }] } : {}),
          })),
          links: {},
        });
      }
      const sc = state.schedules.find((x) => x.id === decodeURIComponent(id));
      if (!sc) return notFound('Schedule not found');
      if (sub === 'on-calls')
        return send(
          200,
          url.searchParams.get('flat') === 'true'
            ? { onCallUsers: sc.onCall.map(accountIdOf) }
            : { onCallParticipants: sc.onCall.map((u) => ({ id: accountIdOf(u), type: 'user' })) },
        );
      if (sub === 'timeline')
        return send(200, {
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
                  type: 'base',
                  responder: { id: accountIdOf(p.user), type: 'user' },
                  flattenedResponders: [{ id: accountIdOf(p.user), type: 'user' }],
                })),
              },
            ],
          },
        });
      return notFound('Not found');
    }
    if (kind !== 'alerts') return notFound('Not found');
    if (req.method === 'GET' && !id) {
      const q = url.searchParams.get('query') ?? '';
      const size = Math.min(100, Number(url.searchParams.get('size') ?? 20));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      let list = state.alerts.filter((a) => matches(q, a)).sort((x, y) => x.createdAt - y.createdAt);
      if ((url.searchParams.get('order') ?? 'desc') === 'desc') list = list.reverse();
      return send(200, {
        values: list.slice(offset, offset + size).map(jsmAlert),
        count: list.length,
        links: offset + size < list.length ? { next: `?offset=${offset + size}` } : {},
      });
    }
    if (req.method === 'GET' && id === 'requests' && sub) {
      const r = state.requests[sub];
      return r ? send(200, r) : notFound('Request not found');
    }
    const a = api.get(decodeURIComponent(id ?? ''));
    if (!a) return notFound('Alert does not exist');
    if (req.method === 'GET' && !sub) return send(200, jsmAlert(a));
    if (req.method === 'GET' && sub === 'notes')
      return send(200, {
        values: a.notes.map((n, i) => ({ id: `n${i}`, createdAt: iso(n.createdAt), updatedAt: iso(n.createdAt), note: n.note, owner: accountIdOf(n.owner) })),
        links: {},
      });
    if (req.method === 'GET' && sub === 'logs')
      return send(200, {
        values: a.logs.map((l) => ({ logTime: iso(l.createdAt), logType: l.type, log: l.log, owner: l.owner === 'System' ? 'System' : accountIdOf(l.owner) })),
        links: {},
      });
    if (req.method === 'POST' && sub === 'notes') {
      const b = body ? JSON.parse(body) : {};
      if (!b.note) return send(422, { errors: [{ title: 'note is required', code: 'BadRequest' }] });
      a.notes.push({ note: b.note, owner: me, createdAt: Date.now() });
      api.touch(a.id);
      const n = a.notes.at(-1);
      return send(200, { id: `n${a.notes.length - 1}`, createdAt: iso(n.createdAt), updatedAt: iso(n.createdAt), note: n.note, owner: user.accountId });
    }
    if (req.method === 'POST' && (sub === 'acknowledge' || sub === 'close')) {
      if (sub === 'acknowledge') {
        api.ack(a.id, me);
        a.owner = me;
      } else api.closeAlert(a.id, me);
      const requestId = randomUUID();
      state.requests[requestId] = {
        action: sub === 'close' ? 'Close' : 'Acknowledge',
        processedAt: iso(Date.now()),
        integrationId: '',
        isSuccess: true,
        status: `${sub} processed`,
        alertId: a.id,
        alias: a.alias ?? '',
      };
      return send(202, { result: 'Request will be processed', requestId, took: 0.01 });
    }
    return notFound('Not found');
  }

  /** Rootly over the same alerts and schedules. */
  function rootly(req, url, body, send) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const entry = Object.entries(state.rootlyUsers).find(([, u]) => u.token === token);
    state.calls.push({ method: req.method, path: url.pathname, key: entry ? `rootly:${entry[0]}` : undefined });
    if (!entry) return send(401, { errors: [{ title: 'Unauthorized', detail: 'Invalid API key' }] });
    if (state.throttleNext > 0) {
      state.throttleNext--;
      return send(429, { errors: [{ title: 'Too many requests' }] }, { 'x-ratelimit-reset': '1' });
    }
    const [me, meUser] = entry;
    const idOf = (email) => state.rootlyUsers[String(email).toLowerCase()]?.id ?? `u-${String(email).toLowerCase()}`;
    const person = (email) => ({ id: idOf(email), email, full_name: String(email).split('@')[0] });
    const URGENCY = { P1: 'Critical', P2: 'High', P3: 'Medium', P4: 'Low', P5: 'Info' };
    const include = (url.searchParams.get('include') ?? '').split(',');
    const status = (a) => (a.status === 'closed' ? 'resolved' : a.acknowledged ? 'acknowledged' : 'triggered');
    const teamId = (name) =>
      `team-${String(name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')}`;
    const alertJson = (a, full) => ({
      id: a.id,
      type: 'alerts',
      attributes: {
        short_id: a.tinyId,
        summary: a.message,
        description: a.description,
        source: a.source,
        status: status(a),
        deduplication_key: a.alias,
        labels: (a.tags ?? []).map((t) => ({ key: t, value: '' })),
        alert_urgency: { name: URGENCY[a.priority] ?? 'Medium' },
        // `teamIdsOnly`: the team is attached by id only (no names); `policy`: paged through an escalation policy.
        groups: a.teamIdsOnly ? [] : (a.teams ?? []).map((name) => ({ id: teamId(name), name })),
        group_ids: (a.teams ?? []).map(teamId),
        notification_target_type: a.policy ? 'EscalationPolicy' : null,
        notification_target_id: a.policy ?? null,
        services: [],
        environments: [],
        ...(full || include.includes('notified_users') ? { notified_users: [...new Set([a.owner, ...(a.recipients ?? [])].filter(Boolean))].map(person) } : {}),
        ...(full || include.includes('responders') ? { responders: a.report?.acknowledgedBy ? [person(a.report.acknowledgedBy)] : [] } : {}),
        url: `https://rootly.example/alerts/${a.tinyId}`,
        started_at: iso(a.createdAt),
        created_at: iso(a.createdAt),
        updated_at: iso(a.updatedAt),
        acknowledged_at: a.acknowledged ? iso(a.updatedAt) : null,
        resolved_at: a.status === 'closed' ? iso(a.updatedAt) : null,
      },
    });
    const parts = url.pathname.split('/').filter(Boolean); // v1, …
    if (url.pathname === '/v1/users/me') return send(200, { data: { id: meUser.id, type: 'users', attributes: { email: me, full_name: me.split('@')[0] } } });
    if (url.pathname === '/v1/oncalls') {
      const uid = url.searchParams.get('filter[user_ids]');
      const since = Date.parse(url.searchParams.get('since') ?? '') || Date.now();
      const until = Date.parse(url.searchParams.get('until') ?? '') || since;
      const data = state.schedules.flatMap((sc) =>
        sc.periods
          .filter((p) => idOf(p.user) === uid && p.start <= until && p.end >= since)
          .map((p, i) => ({
            id: `${sc.id}-${i}`,
            type: 'oncalls',
            attributes: {
              schedule_id: sc.id,
              schedule_name: sc.name,
              user_id: Number(uid) || uid,
              escalation_level: 1,
              starts_at: iso(p.start),
              ends_at: iso(p.end),
            },
          })),
      );
      return send(200, { data });
    }
    if (url.pathname === '/v1/teams') {
      const want = (url.searchParams.get('filter[name]') ?? url.searchParams.get('filter[slug]') ?? '').toLowerCase();
      const names = [...new Set([...state.alerts.flatMap((a) => a.teams ?? []), ...Object.values(state.rootlyPolicies).flat()])];
      return send(200, {
        data: names
          .filter((n) => !want || n.toLowerCase() === want || teamId(n).slice(5) === want)
          .map((n) => ({ id: teamId(n), type: 'groups', attributes: { name: n, slug: teamId(n).slice(5) } })),
        meta: {},
      });
    }
    if (parts[1] === 'escalation_policies' && parts[2]) {
      const teams = state.rootlyPolicies[decodeURIComponent(parts[2])];
      return teams
        ? send(200, { data: { id: parts[2], type: 'escalation_policies', attributes: { name: parts[2], group_ids: teams.map(teamId) } } })
        : send(404, { errors: [{ title: 'Not found' }] });
    }
    if (parts[1] !== 'alerts') return send(404, { errors: [{ title: 'Not found' }] });
    if (req.method === 'GET' && parts.length === 2) {
      const size = Math.min(state.rootlyMaxPage, Number(url.searchParams.get('page[size]') ?? 25));
      const page = Number(url.searchParams.get('page[number]') ?? 1);
      let list = [...state.alerts].sort((x, y) => y.createdAt - x.createdAt);
      if (url.searchParams.get('filter[status][not_eq]') === 'resolved') list = list.filter((a) => a.status !== 'closed');
      const total = Math.max(1, Math.ceil(list.length / size));
      return send(200, {
        data: list.slice((page - 1) * size, page * size).map((a) => alertJson(a, false)),
        meta: { current_page: page, next_page: page < total ? page + 1 : null, total_pages: total, total_count: list.length },
      });
    }
    const a = api.get(decodeURIComponent(parts[2] ?? ''));
    if (!a) return send(404, { errors: [{ title: 'Not found', detail: 'Alert not found' }] });
    if (req.method === 'GET' && parts.length === 3) return send(200, { data: alertJson(a, true) });
    if (parts[3] === 'events') {
      if (req.method === 'POST') {
        const b = body ? JSON.parse(body) : {};
        const at = b.data?.attributes ?? {};
        if (at.kind !== 'note' || !at.details) return send(422, { errors: [{ title: 'kind must be note and details is required' }] });
        a.notes.push({ note: at.details, owner: me, createdAt: Date.now() });
        api.touch(a.id);
        return send(201, {
          data: {
            id: `n${a.notes.length}`,
            type: 'alert_events',
            attributes: { kind: 'note', details: at.details, user_id: Number(meUser.id), created_at: iso(Date.now()) },
          },
        });
      }
      const events = [
        ...a.notes.map((n, i) => ({
          id: `n${i + 1}`,
          type: 'alert_events',
          attributes: { kind: 'note', details: n.note, user: { email: n.owner }, created_at: iso(n.createdAt) },
        })),
        ...a.logs.map((l, i) => ({
          id: `l${i + 1}`,
          type: 'alert_events',
          attributes: {
            kind: 'action',
            action: l.type === 'system' ? 'notified' : 'opened',
            details: l.log,
            user: l.owner === 'System' ? null : { email: l.owner },
            created_at: iso(l.createdAt),
          },
        })),
      ];
      // Paged like the alert list, with the same cap on the page size.
      const size = Math.min(state.rootlyMaxPage, Number(url.searchParams.get('page[size]') ?? 25));
      const page = Number(url.searchParams.get('page[number]') ?? 1);
      const total = Math.max(1, Math.ceil(events.length / size));
      return send(200, {
        data: events.slice((page - 1) * size, page * size),
        meta: { current_page: page, next_page: page < total ? page + 1 : null, total_pages: total, total_count: events.length },
      });
    }
    if (req.method === 'POST' && parts[3] === 'acknowledge') {
      api.ack(a.id, me);
      return send(200, { data: alertJson(a, true) });
    }
    if (req.method === 'POST' && parts[3] === 'resolve') {
      const msg = (body ? JSON.parse(body) : {}).data?.attributes?.resolution_message;
      api.closeAlert(a.id, me);
      if (msg) a.logs.push({ log: `Resolved: ${msg}`, type: 'user', owner: me, createdAt: Date.now() });
      return send(200, { data: alertJson(a, true) });
    }
    return send(404, { errors: [{ title: 'Not found' }] });
  }

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, state, ...api, close: () => server.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeOpsGenie({ port: Number(process.argv[2] ?? 0) });
  s.addAlert({ message: 'Example alert', priority: 'P2', owner: 'me@example.com' });
  console.log(`${s.base} (keys: og-read, og-write)`);
}
