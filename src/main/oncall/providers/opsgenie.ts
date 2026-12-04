import { isAlertPriority, type AlertResponder, type OpsGenieRegion } from '@shared/oncall';
import { ScheduleCache, arr, baseUrl, checkSchedules, currentPeriodEnd, followWrite, ms, requestJson, s, throwForStatus, type J } from './shared';
import { OnCallError, type OnCallCheck, type OnCallProvider, type ProviderAlert, type ProviderAlertDetail, type WriteResult } from './types';

/** OpsGenie REST hosts by region (https://docs.opsgenie.com/docs/api-overview). */
export const OPSGENIE_HOSTS: Record<OpsGenieRegion, string> = { us: 'https://api.opsgenie.com', eu: 'https://api.eu.opsgenie.com' };
const PAGE = 100;
/** Alerts read per query (OpsGenie caps offset + limit at 20,000; an on-call list never needs that). */
const MAX_ALERTS = 500;

export function parseAlert(a: J): ProviderAlert {
  const report = (a.report ?? {}) as J;
  return {
    id: String(a.id),
    tinyId: s(a.tinyId),
    alias: s(a.alias),
    message: String(a.message ?? ''),
    description: s(a.description),
    priority: isAlertPriority(a.priority) ? a.priority : 'P3',
    status: a.status === 'closed' ? 'closed' : 'open',
    acknowledged: a.acknowledged === true,
    acknowledgedBy: s(report.acknowledgedBy),
    owner: s(a.owner),
    responders: Array.isArray(a.responders)
      ? (a.responders as J[]).map((r): AlertResponder => ({ type: String(r.type ?? ''), id: s(r.id), name: s(r.name), username: s(r.username) }))
      : [],
    tags: Array.isArray(a.tags) ? (a.tags as unknown[]).map(String) : [],
    source: s(a.source),
    details: a.details && typeof a.details === 'object' ? Object.fromEntries(Object.entries(a.details as J).map(([k, v]) => [k, String(v)])) : {},
    entity: s(a.entity),
    count: typeof a.count === 'number' ? a.count : null,
    createdAt: ms(a.createdAt),
    updatedAt: ms(a.updatedAt, ms(a.createdAt)),
    closedAt: a.status === 'closed' && typeof report.closeTime === 'number' ? ms(a.createdAt) + (report.closeTime as number) : null,
  };
}

/**
 * OpsGenie Alert API v2 over fetch. Auth is an API integration key in a
 * `GenieKey` header. Writes are asynchronous in OpsGenie (202 + requestId); they are
 * followed up through the request-status endpoint for a few seconds.
 */
export class OpsGenieClient implements OnCallProvider {
  readonly id = 'opsgenie';
  private accountName: string | null | undefined;

  constructor(
    private readonly opts: {
      apiKey: string;
      region: OpsGenieRegion;
      /** Overrides the region host (tests point it at e2e/fakes/fake-opsgenie.mjs). */
      baseUrl?: string | null;
      fetchImpl?: typeof fetch;
      /** How long to follow a write's request status. */
      writeWaitMs?: number;
    },
  ) {}

  private get base(): string {
    return baseUrl(this.opts.baseUrl, OPSGENIE_HOSTS[this.opts.region]);
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<{ status: number; json: J }> {
    const { res, json } = await requestJson({
      service: 'OpsGenie',
      fetchImpl: this.opts.fetchImpl,
      method,
      url: `${this.base}${path}`,
      headers: { Authorization: `GenieKey ${this.opts.apiKey}` },
      contentType: 'application/json',
      body,
      signal,
      rawKey: 'message',
    });
    const msg = typeof json.message === 'string' ? json.message : `HTTP ${res.status}`;
    const state = res.headers.get('x-ratelimit-state');
    if (res.status === 429 || state === 'THROTTLED') {
      const period = Number(res.headers.get('x-ratelimit-period-in-sec'));
      throw new OnCallError('throttled', `OpsGenie throttled the request (${msg})`, Number.isFinite(period) && period > 0 ? period * 1000 : 60_000);
    }
    if (res.status === 401 || res.status === 403) throw new OnCallError('auth', `OpsGenie refused the API key (${res.status}: ${msg})`);
    throwForStatus(res.status, msg, 'OpsGenie');
    return { status: res.status, json };
  }

  async listOpenAlerts(query: string, signal?: AbortSignal): Promise<ProviderAlert[]> {
    const out: ProviderAlert[] = [];
    for (let offset = 0; offset < MAX_ALERTS; offset += PAGE) {
      const q = new URLSearchParams({ query, limit: String(PAGE), offset: String(offset), sort: 'createdAt', order: 'desc' });
      const { json } = await this.call('GET', `/v2/alerts?${q}`, undefined, signal);
      const data = arr(json.data);
      out.push(...data.map(parseAlert));
      if (data.length < PAGE || !(json.paging as J | undefined)?.next) break;
    }
    return out;
  }

  async getAlert(id: string, signal?: AbortSignal): Promise<ProviderAlertDetail | null> {
    try {
      const { json } = await this.call('GET', `/v2/alerts/${encodeURIComponent(id)}?identifierType=id`, undefined, signal);
      const d = (json.data ?? {}) as J;
      const alert = parseAlert(d);
      return { alert, description: alert.description, details: alert.details, entity: alert.entity, acknowledgedBy: alert.acknowledgedBy };
    } catch (e) {
      if (e instanceof OnCallError && e.kind === 'not_found') return null;
      throw e;
    }
  }

  private async pages(path: string, signal?: AbortSignal): Promise<J[]> {
    const out: J[] = [];
    let offset: string | null = null;
    for (let i = 0; i < 5; i++) {
      const q = new URLSearchParams({ limit: String(PAGE), order: 'asc', direction: 'next', ...(offset ? { offset } : {}) });
      const { json } = await this.call('GET', `${path}?${q}`, undefined, signal);
      const data = arr(json.data);
      out.push(...data);
      const next = (json.paging as J | undefined)?.next;
      const last = data.at(-1)?.offset;
      if (data.length < PAGE || !next || typeof last !== 'string' || last === offset) break;
      offset = last;
    }
    return out;
  }

  async getNotes(id: string, signal?: AbortSignal) {
    return (await this.pages(`/v2/alerts/${encodeURIComponent(id)}/notes`, signal)).map((n) => ({
      offset: String(n.offset ?? n.createdAt ?? ''),
      owner: s(n.owner),
      note: String(n.note ?? ''),
      createdAt: ms(n.createdAt),
    }));
  }

  async getLogs(id: string, signal?: AbortSignal) {
    return (await this.pages(`/v2/alerts/${encodeURIComponent(id)}/logs`, signal)).map((l) => ({
      offset: String(l.offset ?? l.createdAt ?? ''),
      owner: s(l.owner),
      log: String(l.log ?? ''),
      type: s(l.type),
      createdAt: ms(l.createdAt),
    }));
  }

  private async write(id: string, action: 'acknowledge' | 'notes' | 'close', body: J, signal?: AbortSignal): Promise<WriteResult> {
    // The request source is the user too (OpsGenie shows it next to the action); nothing names Brian.
    const source = typeof body.user === 'string' && body.user ? body.user : undefined;
    const { json } = await this.call(
      'POST',
      `/v2/alerts/${encodeURIComponent(id)}/${action}?identifierType=id`,
      { ...body, ...(source ? { source } : {}) },
      signal,
    );
    return followWrite(json, {
      waitMs: this.opts.writeWaitMs ?? 8000,
      product: 'OpsGenie',
      signal,
      status: async (requestId) => {
        const { json: st } = await this.call('GET', `/v2/alerts/requests/${encodeURIComponent(requestId)}`, undefined, signal);
        const d = (st.data ?? {}) as J;
        return { done: d.isSuccess === true || d.success === true, failed: d.isSuccess === false, status: s(d.status) };
      },
    });
  }

  ack(id: string, o: { user: string; note?: string }, signal?: AbortSignal) {
    return this.write(id, 'acknowledge', { ...(o.user ? { user: o.user } : {}), ...(o.note ? { note: o.note } : {}) }, signal);
  }
  addNote(id: string, o: { user: string; note: string }, signal?: AbortSignal) {
    return this.write(id, 'notes', { ...(o.user ? { user: o.user } : {}), note: o.note }, signal);
  }
  close(id: string, o: { user: string; note?: string }, signal?: AbortSignal) {
    return this.write(id, 'close', { ...(o.user ? { user: o.user } : {}), ...(o.note ? { note: o.note } : {}) }, signal);
  }

  private readonly schedulesCache = new ScheduleCache();

  /**
   * Who-is-on-call (https://docs.opsgenie.com/docs/who-is-on-call-api): the user's schedules
   * (GET /v2/users/{username}/schedules, cached 30 min) or the named ones, then each schedule's
   * current recipients (flat). The shift end comes from the schedule timeline. Needs a key that
   * may read configuration; OpsGenie answers 403 otherwise.
   */
  async onCall(username: string, scheduleNames: string[], signal?: AbortSignal): Promise<OnCallCheck> {
    const me = username.trim().toLowerCase();
    const key = `${me}|${scheduleNames.join(',')}`;
    let schedules = this.schedulesCache.get(key);
    if (!schedules) {
      if (scheduleNames.length) {
        const { json } = await this.call('GET', '/v2/schedules', undefined, signal);
        const all = arr(json.data).map((x) => ({ id: String(x.id), name: String(x.name ?? '') }));
        const want = new Set(scheduleNames.map((n) => n.trim().toLowerCase()));
        schedules = all.filter((x) => want.has(x.name.toLowerCase()));
        const missing = scheduleNames.filter((n) => !all.some((x) => x.name.toLowerCase() === n.trim().toLowerCase()));
        if (missing.length) throw new OnCallError('not_found', `No OpsGenie schedule named ${missing.map((m) => `"${m}"`).join(', ')}`);
      } else {
        const { json } = await this.call('GET', `/v2/users/${encodeURIComponent(username.trim())}/schedules`, undefined, signal);
        schedules = arr(json.data)
          .filter((x) => x.enabled !== false)
          .map((x) => ({ id: String(x.id), name: String(x.name ?? '') }));
      }
      this.schedulesCache.set(key, schedules);
    }
    return checkSchedules(
      schedules,
      async (id) => {
        const { json } = await this.call('GET', `/v2/schedules/${encodeURIComponent(id)}/on-calls?flat=true`, undefined, signal);
        const recipients = (((json.data as J | undefined)?.onCallRecipients ?? []) as unknown[]).map((r) => String(r).toLowerCase());
        return recipients.includes(me);
      },
      (id) => this.shiftEnd(id, me, signal),
    );
  }

  /** End of the user's current period in a schedule's final timeline (contiguous periods merged). */
  private async shiftEnd(scheduleId: string, me: string, signal?: AbortSignal): Promise<number | null> {
    const { json } = await this.call('GET', `/v2/schedules/${encodeURIComponent(scheduleId)}/timeline?interval=1&intervalUnit=weeks`, undefined, signal);
    const rotations = (((json.data as J | undefined)?.finalTimeline as J | undefined)?.rotations ?? []) as J[];
    const periods = rotations
      .flatMap((r) => arr(r.periods))
      .filter((p) => String((p.recipient as J | undefined)?.type ?? '') === 'user' && String((p.recipient as J | undefined)?.name ?? '').toLowerCase() === me)
      .map((p) => ({ start: ms(p.startDate), end: ms(p.endDate) }));
    return currentPeriodEnd(periods);
  }

  /** Learns the account's subdomain once (for alert links); quietly skipped when the key can't read it. */
  async loadAccountName(signal?: AbortSignal): Promise<string | null> {
    if (this.accountName !== undefined) return this.accountName;
    try {
      const { json } = await this.call('GET', '/v2/account', undefined, signal);
      this.accountName = s((json.data as J | undefined)?.name);
    } catch (e) {
      // A key without account access: plain links. Throttling or a network error: try again next time.
      if (e instanceof OnCallError && (e.kind === 'throttled' || e.kind === 'network')) return null;
      this.accountName = null;
    }
    return this.accountName;
  }

  async prepare(signal?: AbortSignal): Promise<void> {
    await this.loadAccountName(signal);
  }

  alertUrl(id: string): string | null {
    if (this.opts.baseUrl) return null;
    const host = this.opts.region === 'eu' ? 'app.eu.opsgenie.com' : 'app.opsgenie.com';
    return this.accountName ? `https://${this.accountName}.${host}/alert/detail/${id}/details` : `https://${host}/alert/detail/${id}/details`;
  }
}
