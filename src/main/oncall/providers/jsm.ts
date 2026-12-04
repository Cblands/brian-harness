import { isAlertPriority, type AlertResponder } from '@shared/oncall';
import { ScheduleCache, arr, baseUrl, checkSchedules, currentPeriodEnd, followWrite, ms, requestJson, s, throwForStatus, type J } from './shared';
import { OnCallError, type OnCallCheck, type OnCallProvider, type ProviderAlert, type ProviderAlertDetail, type WriteResult } from './types';

const PAGE = 100;
/** Alerts read per query (an on-call list never needs more). */
const MAX_ALERTS = 500;

/** "acme.atlassian.net", "https://acme.atlassian.net/jira/…" → "acme.atlassian.net" (null when it isn't a host). */
export function normalizeSite(input: string): string | null {
  const t = input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase();
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(t) ? t : null;
}

/**
 * Jira Service Management Operations REST API (OpsGenie's successor; the OpsGenie REST API ends
 * 2027-04-05), https://developer.atlassian.com/cloud/jira/service-desk-ops/rest/v2/intro/. Auth is
 * the user's own Atlassian account: email + a classic API token (basic auth), so it sees and does
 * what the user may, and writes are the user's. The cloud id comes from the site's public
 * /_edge/tenant_info; the user's account id (on-call schedules list account ids) from the site's
 * /rest/api/3/myself.
 */
export class JsmOpsClient implements OnCallProvider {
  readonly id = 'jsm-ops';
  private cloudId: string | null = null;
  private me: { accountId: string; email: string } | null = null;
  private readonly names = new Map<string, string | null>();

  constructor(
    private readonly opts: {
      /** The Atlassian site, e.g. acme.atlassian.net. */
      site: string;
      email: string;
      token: string;
      /** Test overrides (e2e/fakes/fake-opsgenie.mjs serves both). */
      apiBase?: string | null;
      siteBase?: string | null;
      fetchImpl?: typeof fetch;
      /** How long to follow a write's request status. */
      writeWaitMs?: number;
    },
  ) {}

  private get siteBase(): string {
    return baseUrl(this.opts.siteBase, `https://${this.opts.site}`);
  }

  private get apiBase(): string {
    return `${baseUrl(this.opts.apiBase, 'https://api.atlassian.com')}/jsm/ops/api/${this.cloudId}/v1`;
  }

  private async request(
    method: 'GET' | 'POST',
    url: string,
    opts: { body?: unknown; auth?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ status: number; json: J }> {
    const auth: Record<string, string> =
      opts.auth === false ? {} : { Authorization: `Basic ${Buffer.from(`${this.opts.email}:${this.opts.token}`).toString('base64')}` };
    const { res, json } = await requestJson({
      service: 'Atlassian',
      fetchImpl: this.opts.fetchImpl,
      method,
      url,
      headers: { Accept: 'application/json', ...auth },
      contentType: 'application/json',
      body: opts.body,
      signal: opts.signal,
      rawKey: 'message',
    });
    const errors = arr(json.errors)
      .map((e) => s(e.title) ?? s(e.detail) ?? s(e.code))
      .filter(Boolean);
    const msg = s(json.message) ?? (errors.length ? errors.join('; ') : null) ?? `HTTP ${res.status}`;
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new OnCallError('throttled', `Atlassian throttled the request (${msg})`, Number.isFinite(after) && after > 0 ? after * 1000 : 60_000);
    }
    if (res.status === 401)
      throw new OnCallError(
        'auth',
        `Atlassian refused the email and API token (401: ${msg}). Use a classic API token (not one with scopes) and the email you sign in with.`,
      );
    if (res.status === 403) throw new OnCallError('auth', `Your Atlassian account may not do this in Operations (403: ${msg})`);
    throwForStatus(res.status, msg, 'Jira Service Management');
    return { status: res.status, json };
  }

  private call(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal) {
    return this.request(method, `${this.apiBase}${path}`, { body, signal });
  }

  /** Cloud id and my account id, once per client. */
  async prepare(signal?: AbortSignal): Promise<void> {
    if (!this.cloudId) {
      const { json } = await this.request('GET', `${this.siteBase}/_edge/tenant_info`, { auth: false, signal }).catch((e: unknown) => {
        if (e instanceof OnCallError && e.kind === 'not_found') throw new OnCallError('not_found', `${this.opts.site} is not an Atlassian site`);
        throw e;
      });
      const id = s(json.cloudId);
      if (!id) throw new OnCallError('not_found', `${this.opts.site} did not say its cloud id; check the site`);
      this.cloudId = id;
    }
    if (!this.me) {
      const { json } = await this.request('GET', `${this.siteBase}/rest/api/3/myself`, { signal });
      const accountId = s(json.accountId);
      if (!accountId) throw new OnCallError('auth', 'Atlassian did not say who the API token belongs to');
      this.me = { accountId, email: s(json.emailAddress) ?? this.opts.email };
      this.names.set(accountId, this.me.email);
    }
  }

  /** An account id as something readable (me → my email; others by display name, cached; best effort). */
  private async nameOf(id: string | null, signal?: AbortSignal): Promise<string | null> {
    if (!id) return null;
    if (this.names.has(id)) return this.names.get(id) ?? id;
    // Account ids are 24 hex chars or "<n>:<uuid>"; anything else (a team, "System") is shown as is.
    if (!/^[0-9a-f]{24}$|^\d+:[0-9a-f-]{36}$/i.test(id)) return id;
    try {
      const { json } = await this.request('GET', `${this.siteBase}/rest/api/3/user?accountId=${encodeURIComponent(id)}`, { signal });
      this.names.set(id, s(json.emailAddress) ?? s(json.displayName));
    } catch (e) {
      if (e instanceof OnCallError && (e.kind === 'throttled' || e.kind === 'network')) return id;
      this.names.set(id, null);
    }
    return this.names.get(id) ?? id;
  }

  private async parseAlert(a: J, signal?: AbortSignal): Promise<ProviderAlert> {
    const closed = a.status === 'closed' || a.status === 'resolved';
    const acknowledged = a.acknowledged === true || a.status === 'acked';
    const owner = await this.nameOf(s(a.owner), signal);
    const createdAt = ms(a.createdAt);
    const closeTime = a.closeTime;
    return {
      id: String(a.id),
      tinyId: s(a.tinyId),
      alias: s(a.alias),
      message: String(a.message ?? ''),
      description: s(a.description),
      priority: isAlertPriority(a.priority) ? a.priority : 'P3',
      status: closed ? 'closed' : 'open',
      acknowledged,
      // The alert has no "acknowledged by"; acknowledging takes ownership, so the owner is the best answer.
      acknowledgedBy: acknowledged ? owner : null,
      owner,
      responders: Array.isArray(a.responders)
        ? (a.responders as J[]).map((r): AlertResponder => ({ type: String(r.type ?? ''), id: s(r.id), name: s(r.name), username: s(r.username) }))
        : [],
      tags: Array.isArray(a.tags) ? (a.tags as unknown[]).map(String) : [],
      source: s(a.source),
      details:
        a.extraProperties && typeof a.extraProperties === 'object'
          ? Object.fromEntries(Object.entries(a.extraProperties as J).map(([k, v]) => [k, String(v)]))
          : {},
      entity: s(a.entity),
      count: typeof a.count === 'number' ? a.count : null,
      createdAt,
      updatedAt: ms(a.updatedAt, createdAt),
      closedAt: closed ? (typeof closeTime === 'number' ? createdAt + closeTime : ms(closeTime, 0) || ms(a.updatedAt, createdAt)) : null,
    };
  }

  async listOpenAlerts(query: string, signal?: AbortSignal): Promise<ProviderAlert[]> {
    await this.prepare(signal);
    const out: ProviderAlert[] = [];
    for (let offset = 0; offset < MAX_ALERTS; offset += PAGE) {
      const q = new URLSearchParams({ query, size: String(PAGE), offset: String(offset), sort: 'createdAt', order: 'desc' });
      const { json } = await this.call('GET', `/alerts?${q}`, undefined, signal);
      const values = arr(json.values);
      for (const v of values) out.push(await this.parseAlert(v, signal));
      if (values.length < PAGE || !(json.links as J | undefined)?.next) break;
    }
    return out;
  }

  async getAlert(id: string, signal?: AbortSignal): Promise<ProviderAlertDetail | null> {
    await this.prepare(signal);
    try {
      const { json } = await this.call('GET', `/alerts/${encodeURIComponent(id)}`, undefined, signal);
      const alert = await this.parseAlert(json, signal);
      return { alert, description: alert.description, details: alert.details, entity: alert.entity, acknowledgedBy: alert.acknowledgedBy };
    } catch (e) {
      if (e instanceof OnCallError && e.kind === 'not_found') return null;
      throw e;
    }
  }

  /** Notes and logs page with an `after` key taken from links.next. */
  private async pages(path: string, signal?: AbortSignal): Promise<J[]> {
    await this.prepare(signal);
    const out: J[] = [];
    let after: string | null = null;
    for (let i = 0; i < 5; i++) {
      const q = new URLSearchParams({ size: String(PAGE), ...(after ? { after } : {}) });
      const { json } = await this.call('GET', `${path}?${q}`, undefined, signal);
      out.push(...arr(json.values));
      const next = s((json.links as J | undefined)?.next);
      const nextAfter = next ? new URL(next, 'http://x').searchParams.get('after') : null;
      if (!nextAfter || nextAfter === after) break;
      after = nextAfter;
    }
    return out;
  }

  async getNotes(id: string, signal?: AbortSignal) {
    const out = [];
    for (const n of await this.pages(`/alerts/${encodeURIComponent(id)}/notes`, signal)) {
      out.push({
        offset: String(n.id ?? n.createdAt ?? ''),
        owner: await this.nameOf(s(n.owner), signal),
        note: String(n.note ?? ''),
        createdAt: ms(n.createdAt),
      });
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  async getLogs(id: string, signal?: AbortSignal) {
    const out = [];
    for (const [i, l] of (await this.pages(`/alerts/${encodeURIComponent(id)}/logs`, signal)).entries()) {
      const at = ms(l.logTime ?? l.createdAt);
      out.push({
        offset: `${at}_${String(i).padStart(6, '0')}`,
        owner: await this.nameOf(s(l.owner), signal),
        log: String(l.log ?? ''),
        type: s(l.logType ?? l.type),
        createdAt: at,
      });
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Acknowledge and close are asynchronous (202 + requestId), followed for a few seconds. */
  private async action(id: string, action: 'acknowledge' | 'close', signal?: AbortSignal): Promise<WriteResult> {
    await this.prepare(signal);
    const { json } = await this.call('POST', `/alerts/${encodeURIComponent(id)}/${action}`, undefined, signal);
    return followWrite(json, {
      waitMs: this.opts.writeWaitMs ?? 8000,
      product: 'Jira Service Management',
      signal,
      status: async (requestId) => {
        const { json: st } = await this.call('GET', `/alerts/requests/${encodeURIComponent(requestId)}`, undefined, signal);
        return { done: st.isSuccess === true, failed: st.isSuccess === false, status: s(st.status) };
      },
    });
  }

  /** Writes are made as the token's owner (the user); `user` is not needed and nothing names Brian. */
  async ack(id: string, o: { user: string; note?: string }, signal?: AbortSignal) {
    const r = await this.action(id, 'acknowledge', signal);
    if (o.note) await this.addNote(id, { user: o.user, note: o.note }, signal);
    return r;
  }

  async addNote(id: string, o: { user: string; note: string }, signal?: AbortSignal): Promise<WriteResult> {
    await this.prepare(signal);
    const { json } = await this.call('POST', `/alerts/${encodeURIComponent(id)}/notes`, { note: o.note }, signal);
    return { requestId: s(json.id), done: true, detail: null };
  }

  async close(id: string, o: { user: string; note?: string }, signal?: AbortSignal) {
    if (o.note) await this.addNote(id, { user: o.user, note: o.note }, signal);
    return this.action(id, 'close', signal);
  }

  private readonly schedulesCache = new ScheduleCache();

  /**
   * Whether I'm on call: the schedules I'm a direct rotation participant in (or the named ones),
   * each one's current on-call users (flat, account ids), and the end of my period from the
   * schedule timeline. `username` is unused: the token says who I am.
   */
  async onCall(_username: string, scheduleNames: string[], signal?: AbortSignal): Promise<OnCallCheck> {
    await this.prepare(signal);
    const me = this.me!.accountId;
    const key = scheduleNames.join(',');
    let schedules = this.schedulesCache.get(key);
    if (!schedules) {
      schedules = [];
      if (scheduleNames.length) {
        for (const name of scheduleNames) {
          const { json } = await this.call('GET', `/schedules?${new URLSearchParams({ query: name.trim(), size: '50' })}`, undefined, signal);
          const hit = arr(json.values).find((x) => String(x.name ?? '').toLowerCase() === name.trim().toLowerCase());
          if (!hit) throw new OnCallError('not_found', `No schedule named "${name}" in Jira Service Management`);
          schedules.push({ id: String(hit.id), name: String(hit.name) });
        }
      } else {
        for (let offset = 0; offset < 1000; offset += 50) {
          const { json } = await this.call(
            'GET',
            `/schedules?${new URLSearchParams({ size: '50', offset: String(offset), expand: 'rotation' })}`,
            undefined,
            signal,
          );
          const values = arr(json.values);
          for (const x of values) {
            if (x.enabled === false) continue;
            const mine = arr(x.rotations).some((r) => arr(r.participants).some((p) => p.type === 'user' && p.id === me));
            if (mine) schedules.push({ id: String(x.id), name: String(x.name ?? '') });
          }
          if (values.length < 50 || !(json.links as J | undefined)?.next) break;
        }
      }
      this.schedulesCache.set(key, schedules);
    }
    return checkSchedules(
      schedules,
      async (id) => {
        const { json } = await this.call('GET', `/schedules/${encodeURIComponent(id)}/on-calls?flat=true`, undefined, signal);
        const users = (Array.isArray(json.onCallUsers) ? (json.onCallUsers as unknown[]) : []).map(String);
        return users.includes(me);
      },
      (id) => this.shiftEnd(id, me, signal),
    );
  }

  /** End of my current period in a schedule's final timeline (contiguous periods merged). */
  private async shiftEnd(scheduleId: string, me: string, signal?: AbortSignal): Promise<number | null> {
    const { json } = await this.call('GET', `/schedules/${encodeURIComponent(scheduleId)}/timeline?interval=1&intervalUnit=weeks`, undefined, signal);
    const rotations = ((json.finalTimeline as J | undefined)?.rotations ?? []) as J[];
    const periods = rotations
      .flatMap((r) => arr(r.periods))
      .filter((p) => {
        const who = [p.responder, ...(Array.isArray(p.flattenedResponders) ? p.flattenedResponders : [])] as (J | undefined)[];
        return who.some((r) => r?.type === 'user' && r.id === me);
      })
      .map((p) => ({ start: ms(p.startDate), end: ms(p.endDate) }));
    return currentPeriodEnd(periods);
  }

  alertUrl(id: string): string | null {
    if (this.opts.siteBase) return null;
    return `https://${this.opts.site}/jira/ops/alerts/${encodeURIComponent(id)}`;
  }
}
