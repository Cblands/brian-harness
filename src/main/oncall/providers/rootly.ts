import type { AlertPriority, AlertResponder } from '@shared/oncall';
import { arr, baseUrl, ms, requestJson, throwForStatus, type J } from './shared';
import { OnCallError, type OnCallCheck, type OnCallProvider, type ProviderAlert, type ProviderAlertDetail, type WriteResult } from './types';

const PAGE = 100;
/** Pages read of one list (Rootly may cap the page size below PAGE; meta.next_page says when to stop). */
const MAX_PAGES = 30;
const INCLUDE = 'groups,services,environments,notified_users,responders,alert_urgency';

/** Unlike the shared reader, numbers count: Rootly's ids come as either. */
const s = (v: unknown) => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

/**
 * The page after `page` of a list response, or null at the end. Rootly may cap the page size, so
 * this goes by meta.next_page (or links.next) and never by how many rows came back.
 */
function nextPage(json: J, page: number, rows: number): number | null {
  const meta = (json.meta ?? {}) as J;
  const next = typeof meta.next_page === 'number' ? meta.next_page : s((json.links as J | undefined)?.next) ? page + 1 : null;
  return rows && next !== null && next !== page ? next : null;
}

/**
 * Rootly urgencies (names are per organization: Critical / High / Medium / Low by default) as
 * Brian's P1–P5. A name that already says P1–P5 or SEV0–4 is taken as is.
 */
export function urgencyToPriority(name: string | null | undefined): AlertPriority {
  const n = (name ?? '').trim().toLowerCase();
  const p = /\bp([1-5])\b/.exec(n);
  if (p) return `P${p[1]}` as AlertPriority;
  const sev = /\bsev(?:erity)?\s*-?\s*([0-4])\b/.exec(n);
  if (sev) return `P${Math.min(5, Number(sev[1]) + 1)}` as AlertPriority;
  if (/crit|emerg|page/.test(n)) return 'P1';
  if (/high|urgent|major/.test(n)) return 'P2';
  if (/low|minor/.test(n)) return 'P4';
  if (/info|none|trivial/.test(n)) return 'P5';
  return 'P3';
}

/** A query as filters: every field AND'd, the values of one field OR'd. */
export interface RootlyFilter {
  open: boolean;
  acknowledged: boolean | null;
  /** Alerts that notified (or were responded to by) these people; "me" = the key's owner. */
  notified: string[];
  teams: string[];
  services: string[];
  environments: string[];
  sources: string[];
  priorities: string[];
  labels: string[];
  message: string[];
}

const FIELD: Record<string, keyof RootlyFilter | 'status'> = {
  status: 'status',
  acknowledged: 'acknowledged',
  owner: 'notified',
  recipients: 'notified',
  notified: 'notified',
  responders: 'notified',
  teams: 'teams',
  team: 'teams',
  groups: 'teams',
  services: 'services',
  service: 'services',
  environments: 'environments',
  environment: 'environments',
  env: 'environments',
  source: 'sources',
  priority: 'priorities',
  urgency: 'priorities',
  tag: 'labels',
  tags: 'labels',
  label: 'labels',
  labels: 'labels',
  message: 'message',
};

/**
 * Brian's alert query (OpsGenie's syntax: field:value, AND, OR, parentheses) as Rootly filters.
 * Rootly has no search syntax, so Brian filters: AND between fields, OR only within one field
 * (owner/recipients/notified/responders all mean "notified"). Anything else is refused with why.
 */
export function parseRootlyQuery(query: string): RootlyFilter {
  const f: RootlyFilter = {
    open: true,
    acknowledged: null,
    notified: [],
    teams: [],
    services: [],
    environments: [],
    sources: [],
    priorities: [],
    labels: [],
    message: [],
  };
  // A quoted value may follow its field directly (teams:"Platform Team") and may hold an escaped quote or
  // backslash (resolveQuery writes a user name that way).
  const tokens = query.match(/\(|\)|\w+:"(?:[^"\\]|\\.)*"|"(?:[^"\\]|\\.)*"|[^\s()]+/g) ?? [];
  let i = 0;
  const bad = (why: string) =>
    new OnCallError(
      'bad_request',
      `${why}. With Rootly, use field:value terms joined by AND (OR only between values of one field), e.g. status:open AND teams:"Platform" AND notified:<me>`,
    );
  type Term = { field: string; value: string };
  const term = (): Term => {
    let t = tokens[i++] ?? '';
    if (/^not$/i.test(t)) throw bad('NOT is not supported');
    const [name, ...rest] = t.split(':');
    let value = rest.join(':');
    if (!value && tokens[i] && tokens[i] !== ')' && !/^(and|or)$/i.test(tokens[i]!)) value = tokens[i++]!;
    if (!t || !name) throw bad('A filter is missing');
    t = name.toLowerCase();
    const field = FIELD[t];
    if (!field) throw bad(`"${name}" is not a field Brian can filter Rootly alerts by`);
    return {
      field,
      value: value
        .replace(/^"|"$/g, '')
        .replace(/\\(["\\])/g, '$1')
        .trim(),
    };
  };
  const group = (): Term[] => {
    if (tokens[i] === '(') {
      i++;
      const terms = [term()];
      while (/^or$/i.test(tokens[i] ?? '')) {
        i++;
        terms.push(term());
      }
      if (tokens[i++] !== ')') throw bad('Unbalanced parentheses or AND inside parentheses');
      return terms;
    }
    const terms = [term()];
    while (/^or$/i.test(tokens[i] ?? '')) {
      i++;
      terms.push(term());
    }
    return terms;
  };
  while (i < tokens.length) {
    const terms = group();
    const fields = new Set(terms.map((t) => t.field));
    if (fields.size > 1) throw bad(`OR between different fields (${[...fields].join(', ')}) is not supported`);
    const field = terms[0]!.field;
    const values = terms.map((t) => t.value);
    if (field === 'status') {
      const v = values.map((x) => x.toLowerCase());
      if (v.some((x) => x === 'closed' || x === 'resolved')) throw bad('Brian only lists open alerts');
      if (v.length === 1 && v[0] === 'acknowledged') f.acknowledged = true;
      else if (v.length === 1 && v[0] === 'triggered') f.acknowledged = false;
    } else if (field === 'acknowledged') {
      f.acknowledged = values[0]!.toLowerCase() === 'true';
    } else {
      (f[field as keyof RootlyFilter] as string[]).push(...values);
    }
    if (i < tokens.length) {
      if (!/^and$/i.test(tokens[i]!)) throw bad(`Expected AND before "${tokens[i]}"`);
      i++;
    }
  }
  return f;
}

/**
 * Rootly (https://docs.rootly.com/api-reference/overview): REST over JSON:API with a Bearer API
 * key. A personal key acts as its owner, so everything Brian reads is what the user may see and
 * every acknowledgement, note and resolve is the user's. "Am I on call" is `GET /v1/oncalls` for
 * the key's user; alerts are filtered by Brian (Rootly has no alert search syntax).
 */
export class RootlyClient implements OnCallProvider {
  readonly id = 'rootly';
  private me: { id: string; email: string | null } | null = null;
  private readonly urls = new Map<string, string>();
  /** Team name → its ids (cached for the client's life; teams rarely change). */
  private readonly teamIdCache = new Map<string, string[]>();
  /** Escalation policy → the teams it belongs to. */
  private readonly policyTeams = new Map<string, string[]>();

  constructor(
    private readonly opts: {
      token: string;
      /** Test override (e2e/fakes/fake-opsgenie.mjs serves the Rootly routes too). */
      baseUrl?: string | null;
      fetchImpl?: typeof fetch;
    },
  ) {}

  private get base(): string {
    return baseUrl(this.opts.baseUrl, 'https://api.rootly.com');
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<J> {
    const { res, json } = await requestJson({
      service: 'Rootly',
      fetchImpl: this.opts.fetchImpl,
      method,
      url: `${this.base}${path}`,
      headers: { Authorization: `Bearer ${this.opts.token}`, Accept: 'application/vnd.api+json' },
      contentType: 'application/vnd.api+json',
      body,
      signal,
      rawKey: 'error',
    });
    const errors = arr(json.errors)
      .map((e) => s(e.detail) ?? s(e.title))
      .filter(Boolean);
    const msg = errors.join('; ') || s(json.error) || s(json.message) || `HTTP ${res.status}`;
    if (res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      const wait = Number.isFinite(reset) && reset > 0 ? (reset > 1e9 ? reset * 1000 - Date.now() : reset * 1000) : 60_000;
      throw new OnCallError('throttled', `Rootly throttled the request (${msg})`, Math.max(1000, wait));
    }
    if (res.status === 401) throw new OnCallError('auth', `Rootly refused the API key (401: ${msg})`);
    if (res.status === 403) throw new OnCallError('auth', `Your Rootly API key may not do this (403: ${msg})`);
    throwForStatus(res.status, msg, 'Rootly');
    return json;
  }

  /** Who the key belongs to, once per client. */
  async prepare(signal?: AbortSignal): Promise<void> {
    if (this.me) return;
    const json = await this.call('GET', '/v1/users/me', undefined, signal);
    const d = (json.data ?? {}) as J;
    const id = s(d.id);
    if (!id) throw new OnCallError('auth', 'Rootly did not say who the API key belongs to');
    this.me = { id, email: s(((d.attributes ?? {}) as J).email) };
  }

  /** A relationship or attribute list, resolved against `included` (JSON:API) when needed. */
  private related(d: J, name: string, included: J[]): J[] {
    const attrs = (d.attributes ?? {}) as J;
    const inline = arr(attrs[name]);
    if (inline.length) return inline.map((x) => ((x.attributes as J | undefined) ? { id: x.id, ...(x.attributes as J) } : x));
    const rel = ((d.relationships as J | undefined)?.[name] as J | undefined)?.data;
    const refs = Array.isArray(rel) ? (rel as J[]) : rel ? [rel as J] : [];
    return refs.map((r) => {
      const hit = included.find((x) => x.id === r.id && x.type === r.type);
      return hit ? { id: hit.id, ...((hit.attributes ?? {}) as J) } : { id: r.id };
    });
  }

  private parse(
    d: J,
    included: J[] = [],
  ): ProviderAlert & {
    notified: string[];
    teams: string[];
    teamIds: string[];
    policyIds: string[];
    services: string[];
    environments: string[];
    urgency: string | null;
  } {
    const a = (d.attributes ?? {}) as J;
    const id = String(d.id);
    const url = s(a.url);
    if (url) this.urls.set(id, url);
    const urgencyObj = this.related(d, 'alert_urgency', included)[0] ?? ((a.alert_urgency ?? null) as J | null);
    const urgency = s(urgencyObj?.name);
    const status = s(a.status) ?? 'open';
    const people = (xs: J[]) => xs.map((u) => (s(u.email) ?? s(u.full_name) ?? s(u.name) ?? s(u.id) ?? '').toLowerCase()).filter(Boolean);
    const notifiedUsers = this.related(d, 'notified_users', included);
    const responders = this.related(d, 'responders', included);
    const groupObjs = this.related(d, 'groups', included);
    const teams = groupObjs.map((g) => s(g.name) ?? s(g.slug) ?? '').filter(Boolean);
    // A team reaches an alert by being attached, by being its notification target, or through
    // an escalation policy it owns (resolved later, from the policy).
    const targetType = s(a.notification_target_type);
    const targetId = s(a.notification_target_id);
    const targets = arr(a.alerting_targets);
    const teamIds = [
      ...groupObjs.map((g) => s(g.id) ?? '').filter(Boolean),
      ...(Array.isArray(a.group_ids) ? (a.group_ids as unknown[]).map(String) : []),
      ...(targetType === 'Group' && targetId ? [targetId] : []),
      ...targets.filter((t) => /group|team/i.test(String(t.type ?? ''))).map((t) => String(t.id ?? '')),
    ].filter(Boolean);
    const policyIds = [
      ...(targetType === 'EscalationPolicy' && targetId ? [targetId] : []),
      ...targets.filter((t) => /escalation/i.test(String(t.type ?? ''))).map((t) => String(t.id ?? '')),
    ].filter(Boolean);
    const services = this.related(d, 'services', included)
      .map((g) => s(g.name) ?? s(g.slug) ?? '')
      .filter(Boolean);
    const environments = this.related(d, 'environments', included)
      .map((g) => s(g.name) ?? s(g.slug) ?? '')
      .filter(Boolean);
    const labels = arr(a.labels)
      .map((l) => [String(l.key ?? ''), String(l.value ?? '')] as const)
      .filter(([k]) => k);
    const acknowledged = status === 'acknowledged' || (!!a.acknowledged_at && status !== 'triggered' && status !== 'open');
    const responderNames = people(responders);
    const createdAt = ms(a.started_at, ms(a.created_at));
    const closed = status === 'resolved';
    return {
      id,
      tinyId: s(a.short_id),
      alias: s(a.deduplication_key),
      message: String(a.summary ?? ''),
      description: s(a.description),
      priority: urgencyToPriority(urgency),
      status: closed ? 'closed' : 'open',
      acknowledged,
      acknowledgedBy: acknowledged ? (responderNames[0] ?? null) : null,
      owner: responderNames[0] ?? null,
      responders: [
        ...teams.map((name): AlertResponder => ({ type: 'team', id: null, name, username: null })),
        ...notifiedUsers.map((u): AlertResponder => ({ type: 'user', id: s(u.id), name: s(u.full_name) ?? s(u.name), username: s(u.email) })),
      ],
      tags: labels.map(([k, v]) => (v ? `${k}:${v}` : k)),
      source: s(a.source),
      details: Object.fromEntries([
        ...labels,
        ...(urgency ? [['urgency', urgency] as const] : []),
        ...(services.length ? [['services', services.join(', ')] as const] : []),
        ...(environments.length ? [['environments', environments.join(', ')] as const] : []),
        ...(teams.length ? [['teams', teams.join(', ')] as const] : []),
      ]),
      entity: services.join(', ') || null,
      count: null,
      createdAt,
      updatedAt: ms(a.updated_at, createdAt),
      closedAt: closed ? ms(a.resolved_at, ms(a.ended_at, ms(a.updated_at, createdAt))) : null,
      notified: [...new Set([...people(notifiedUsers), ...responderNames, ...notifiedUsers.map((u) => s(u.id) ?? '').filter(Boolean)])],
      teams,
      teamIds: [...new Set(teamIds)],
      policyIds: [...new Set(policyIds)],
      services,
      environments,
      urgency,
    };
  }

  /**
   * The ids of teams with these names (or slugs). A failed lookup throws and is not cached: an
   * empty answer would drop the team's alerts from the list, and the monitor takes an alert that
   * is missing from the list for one that closed or left the team.
   */
  private async teamIdsFor(names: string[], signal?: AbortSignal): Promise<Set<string>> {
    const out = new Set<string>();
    for (const name of names) {
      const key = name.toLowerCase();
      if (!this.teamIdCache.has(key)) {
        const ids = new Set<string>();
        for (const f of ['filter[name]', 'filter[slug]']) {
          const json = await this.call('GET', `/v1/teams?${new URLSearchParams({ [f]: name, 'page[size]': '25' })}`, undefined, signal);
          for (const t of arr(json.data)) {
            const at = (t.attributes ?? {}) as J;
            if ([s(at.name), s(at.slug)].some((x) => x?.toLowerCase() === key)) ids.add(String(t.id));
          }
        }
        this.teamIdCache.set(key, [...ids]);
      }
      for (const id of this.teamIdCache.get(key)!) out.add(id);
    }
    return out;
  }

  /** The teams of an escalation policy. A deleted policy has none; any other failure is the caller's. */
  private async teamsOfPolicy(id: string, signal?: AbortSignal): Promise<string[]> {
    if (!this.policyTeams.has(id)) {
      const json = await this.call('GET', `/v1/escalation_policies/${encodeURIComponent(id)}`, undefined, signal).catch((e: unknown) => {
        if (e instanceof OnCallError && e.kind === 'not_found') return {} as J;
        throw e;
      });
      const at = (((json.data ?? {}) as J).attributes ?? {}) as J;
      this.policyTeams.set(id, Array.isArray(at.group_ids) ? (at.group_ids as unknown[]).map(String) : []);
    }
    return this.policyTeams.get(id)!;
  }

  private matches(a: ReturnType<RootlyClient['parse']>, f: RootlyFilter, inTeam: boolean): boolean {
    const lc = (xs: string[]) => xs.map((x) => x.toLowerCase());
    const anyOf = (have: string[], want: string[]) =>
      !want.length || lc(want).some((w) => lc(have).some((h) => (w.endsWith('*') ? h.startsWith(w.slice(0, -1)) : h === w)));
    if (f.acknowledged !== null && a.acknowledged !== f.acknowledged) return false;
    if (f.notified.length) {
      const me = this.me;
      const wants = lc(f.notified).flatMap((w) =>
        w === '' || w === 'me' || w === '<me>' || (me?.email && w === me.email.toLowerCase()) ? [me?.id ?? '', (me?.email ?? '').toLowerCase()] : [w],
      );
      if (!a.notified.some((n) => wants.includes(n))) return false;
    }
    if (
      (f.teams.length && !inTeam) ||
      !anyOf(a.services, f.services) ||
      !anyOf(a.environments, f.environments) ||
      !anyOf(a.source ? [a.source] : [], f.sources)
    )
      return false;
    if (f.priorities.length && !f.priorities.some((p) => p.toUpperCase() === a.priority || (a.urgency ?? '').toLowerCase() === p.toLowerCase())) return false;
    if (!anyOf(a.tags, f.labels)) return false;
    if (f.message.length && !f.message.some((m) => a.message.toLowerCase().includes(m.toLowerCase()))) return false;
    return true;
  }

  async listOpenAlerts(query: string, signal?: AbortSignal): Promise<ProviderAlert[]> {
    const filter = parseRootlyQuery(query);
    await this.prepare(signal);
    const wantTeamIds = filter.teams.length ? await this.teamIdsFor(filter.teams, signal) : new Set<string>();
    const wantTeamNames = filter.teams.map((t) => t.toLowerCase());
    const inTeam = async (a: ReturnType<RootlyClient['parse']>) => {
      if (!filter.teams.length) return true;
      if (a.teams.some((t) => wantTeamNames.includes(t.toLowerCase())) || a.teamIds.some((id) => wantTeamIds.has(id))) return true;
      for (const p of a.policyIds) if ((await this.teamsOfPolicy(p, signal)).some((id) => wantTeamIds.has(id))) return true;
      return false;
    };
    const out: ProviderAlert[] = [];
    let page: number | null = 1;
    for (let n = 0; page !== null && n < MAX_PAGES; n++) {
      const q = new URLSearchParams({ 'filter[status][not_eq]': 'resolved', include: INCLUDE, 'page[size]': String(PAGE), 'page[number]': String(page) });
      const json = await this.call('GET', `/v1/alerts?${q}`, undefined, signal);
      const data = arr(json.data);
      const included = arr(json.included);
      for (const d of data) {
        const a = this.parse(d, included);
        if (a.status === 'open' && this.matches(a, filter, await inTeam(a))) {
          const { notified: _n, teams: _t, teamIds: _ti, policyIds: _p, services: _s, environments: _e, urgency: _u, ...alert } = a;
          out.push(alert);
        }
      }
      page = nextPage(json, page, data.length);
    }
    return out.sort((x, y) => y.createdAt - x.createdAt);
  }

  async getAlert(id: string, signal?: AbortSignal): Promise<ProviderAlertDetail | null> {
    await this.prepare(signal);
    try {
      const json = await this.call('GET', `/v1/alerts/${encodeURIComponent(id)}?include=${INCLUDE}`, undefined, signal);
      const {
        notified: _n,
        teams: _t,
        teamIds: _ti,
        policyIds: _p,
        services: _s,
        environments: _e,
        urgency: _u,
        ...alert
      } = this.parse((json.data ?? {}) as J, arr(json.included));
      return { alert, description: alert.description, details: alert.details, entity: alert.entity, acknowledgedBy: alert.acknowledgedBy };
    } catch (e) {
      if (e instanceof OnCallError && e.kind === 'not_found') return null;
      throw e;
    }
  }

  private async events(id: string, signal?: AbortSignal): Promise<J[]> {
    await this.prepare(signal);
    const out: J[] = [];
    let page: number | null = 1;
    for (let n = 0; page !== null && n < MAX_PAGES; n++) {
      const json = await this.call(
        'GET',
        `/v1/alerts/${encodeURIComponent(id)}/events?${new URLSearchParams({ 'page[size]': String(PAGE), 'page[number]': String(page) })}`,
        undefined,
        signal,
      );
      const data = arr(json.data);
      out.push(...data.map((d) => ({ id: d.id, ...((d.attributes ?? {}) as J) })));
      page = nextPage(json, page, data.length);
    }
    return out;
  }

  private static who(e: J): string | null {
    const u = (e.user ?? null) as J | null;
    const ua = ((u?.attributes as J | undefined) ?? u ?? {}) as J;
    return s(ua.email) ?? s(ua.full_name) ?? s(ua.name) ?? (e.user_id != null ? `user ${String(e.user_id)}` : null);
  }

  async getNotes(id: string, signal?: AbortSignal) {
    return (await this.events(id, signal))
      .filter((e) => e.kind === 'note')
      .map((e) => ({ offset: String(e.id ?? e.created_at ?? ''), owner: RootlyClient.who(e), note: String(e.details ?? ''), createdAt: ms(e.created_at) }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async getLogs(id: string, signal?: AbortSignal) {
    return (await this.events(id, signal))
      .filter((e) => e.kind !== 'note')
      .map((e) => ({
        offset: String(e.id ?? e.created_at ?? ''),
        owner: RootlyClient.who(e),
        log: [s(e.action)?.replace(/_/g, ' '), s(e.details)].filter(Boolean).join(': ') || String(e.kind ?? ''),
        type: s(e.kind),
        createdAt: ms(e.created_at),
      }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Writes are made with the key's owner (the user); nothing names Brian. */
  async ack(id: string, o: { user: string; note?: string }, signal?: AbortSignal): Promise<WriteResult> {
    await this.prepare(signal);
    await this.call('POST', `/v1/alerts/${encodeURIComponent(id)}/acknowledge`, { data: { type: 'alerts', attributes: {} } }, signal);
    if (o.note) await this.addNote(id, { user: o.user, note: o.note }, signal);
    return { requestId: null, done: true, detail: null };
  }

  async addNote(id: string, o: { user: string; note: string }, signal?: AbortSignal): Promise<WriteResult> {
    await this.prepare(signal);
    const json = await this.call(
      'POST',
      `/v1/alerts/${encodeURIComponent(id)}/events`,
      { data: { type: 'alert_events', attributes: { kind: 'note', details: o.note } } },
      signal,
    );
    return { requestId: s(((json.data ?? {}) as J).id), done: true, detail: null };
  }

  async close(id: string, o: { user: string; note?: string }, signal?: AbortSignal): Promise<WriteResult> {
    await this.prepare(signal);
    await this.call(
      'POST',
      `/v1/alerts/${encodeURIComponent(id)}/resolve`,
      { data: { type: 'alerts', attributes: { ...(o.note ? { resolution_message: o.note } : {}) } } },
      signal,
    );
    return { requestId: null, done: true, detail: null };
  }

  /**
   * On call = an on-call entry for the key's user now (any schedule or escalation level; with
   * names, only those schedules). `until` is the end of the current stretch, merging back-to-back
   * shifts over the next week.
   */
  async onCall(_username: string, scheduleNames: string[], signal?: AbortSignal): Promise<OnCallCheck> {
    await this.prepare(signal);
    const now = Date.now();
    const q = new URLSearchParams({ 'filter[user_ids]': this.me!.id, since: new Date(now).toISOString(), until: new Date(now + 7 * 86_400_000).toISOString() });
    const json = await this.call('GET', `/v1/oncalls?${q}`, undefined, signal);
    const want = scheduleNames.map((n) => n.trim().toLowerCase()).filter(Boolean);
    const entries = arr(json.data)
      .map((d) => ({ id: s(d.id), ...((d.attributes ?? {}) as J) }) as J)
      .filter((e) => !e.user_id || String(e.user_id) === this.me!.id)
      .map((e) => ({
        name: s(e.schedule_name) ?? s(e.escalation_policy_name) ?? 'On-call',
        id: s(e.schedule_id) ?? s(e.escalation_policy_id) ?? s(e.id) ?? 'oncall',
        start: ms(e.starts_at, now),
        end: e.ends_at ? ms(e.ends_at, Infinity) : Infinity,
      }))
      .filter((e) => !want.length || want.includes(e.name.toLowerCase()));
    const current = entries.filter((e) => e.start <= now && now < e.end);
    const out: OnCallCheck = { onCall: current.length > 0, until: null, schedules: [] };
    for (const e of entries)
      if (!out.schedules.some((x) => x.id === e.id)) out.schedules.push({ id: e.id, name: e.name, onCall: current.some((c) => c.id === e.id) });
    if (current.length) {
      let end = Math.max(...current.map((c) => c.end));
      for (const e of [...entries].sort((a, b) => a.start - b.start)) if (e.start <= end && e.end > end) end = e.end;
      out.until = Number.isFinite(end) ? end : null;
    }
    return out;
  }

  alertUrl(id: string): string | null {
    if (this.opts.baseUrl) return null;
    return this.urls.get(id) ?? null;
  }
}
