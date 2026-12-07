import { z } from 'zod';
import type { ToolDef } from '../../tools/registry';
import { truncateResult, type LogSource, type SourceHealthInfo } from './types';

/** NerdGraph endpoints (https://docs.newrelic.com/docs/apis/nerdgraph/get-started/introduction-new-relic-nerdgraph/). */
export const NERDGRAPH_URLS = { us: 'https://api.newrelic.com/graphql', eu: 'https://api.eu.newrelic.com/graphql' } as const;
/** Seconds NerdGraph may spend on one NRQL query (its default is 5). */
const NRQL_TIMEOUT_S = 30;
const MAX_ROWS = 2000;

type J = Record<string, unknown>;

export interface NewRelicDeps {
  settings(): { region: 'us' | 'eu'; accountIds: number[] };
  apiKey(): string | null;
  /** Tests point it at e2e/fakes/fake-newrelic.mjs. */
  url?: string | null;
  fetchImpl?: typeof fetch;
}

/** Text that is safe inside a double-quoted GraphQL/NRQL string. */
function gqlString(s: string): string {
  return JSON.stringify(s);
}

/**
 * New Relic as a log source: NRQL, entity search and recent incidents
 * through NerdGraph with the user's User API key (`API-Key` header). Queries are limited to
 * the configured account ids.
 */
export class NewRelicSource implements LogSource {
  readonly id = 'newrelic';
  private last: SourceHealthInfo | null = null;

  constructor(private readonly deps: NewRelicDeps) {}

  describe(): string {
    const s = this.deps.settings();
    return this.deps.apiKey() && s.accountIds.length
      ? `New Relic accounts ${s.accountIds.join(', ')}: nr_nrql, nr_entity_search, nr_recent_incidents.`
      : 'New Relic: not configured.';
  }

  health(): SourceHealthInfo {
    const s = this.deps.settings();
    if (!this.deps.apiKey() || !s.accountIds.length) return { health: 'not_configured', detail: !this.deps.apiKey() ? 'No User API key' : 'No account ids' };
    return this.last ?? { health: 'ok', detail: 'not checked yet' };
  }

  /** Validates the key with a tiny query (Settings › On-call "Check"). */
  async check(): Promise<SourceHealthInfo> {
    if (this.health().health === 'not_configured') return this.health();
    try {
      await this.graphql('{ actor { user { email } } }');
    } catch {
      /* graphql() recorded the health */
    }
    return this.health();
  }

  private async graphql(query: string, signal?: AbortSignal): Promise<J> {
    const key = this.deps.apiKey();
    if (!key) throw new Error('New Relic is not set up (Settings › On-call › New Relic: User API key)');
    const s = this.deps.settings();
    const f = this.deps.fetchImpl ?? fetch;
    const timeout = AbortSignal.timeout((NRQL_TIMEOUT_S + 10) * 1000);
    let res: Response;
    try {
      res = await f(this.deps.url || NERDGRAPH_URLS[s.region], {
        method: 'POST',
        headers: { 'API-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (e) {
      this.last = { health: 'error', detail: 'New Relic is unreachable' };
      throw new Error(`New Relic is unreachable: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    const body = (await res.json().catch(() => ({}))) as {
      data?: J;
      errors?: { message?: string; extensions?: { errorClass?: string; error_code?: string } }[];
    };
    const errs = body.errors ?? [];
    if (
      res.status === 401 ||
      res.status === 403 ||
      errs.some((e) => e.extensions?.error_code === 'BAD_API_KEY' || /authentication required|api key/i.test(e.message ?? ''))
    ) {
      this.last = { health: 'needs_login', detail: 'New Relic refused the User API key' };
      throw new Error('New Relic refused the User API key (Settings › On-call › New Relic)');
    }
    if (res.status === 429) throw new Error('New Relic rate limit (25 concurrent requests per user); try again shortly');
    if (res.status >= 400) {
      this.last = { health: 'error', detail: `HTTP ${res.status}` };
      throw new Error(`New Relic error ${res.status}: ${errs.map((e) => e.message).join('; ') || 'no detail'}`);
    }
    this.last = { health: 'ok', detail: null };
    // NerdGraph answers 200 with the failed field null and the reason in errors (e.g. an NRQL syntax error).
    if (errs.length) throw new Error(`New Relic: ${errs.map((e) => e.message).join('; ')}`);
    return body.data ?? {};
  }

  private account(id: number): number {
    const ids = this.deps.settings().accountIds;
    if (!ids.includes(id)) throw new Error(`Account ${id} is not one of the configured New Relic accounts (${ids.join(', ') || 'none'})`);
    return id;
  }

  private async nrql(accountId: number, nrql: string, signal?: AbortSignal): Promise<J[]> {
    const data = await this.graphql(
      `{ actor { account(id: ${this.account(accountId)}) { nrql(query: ${gqlString(nrql)}, timeout: ${NRQL_TIMEOUT_S}) { results } } } }`,
      signal,
    );
    const results = ((((data.actor as J | undefined)?.account as J | undefined)?.nrql as J | undefined)?.results ?? []) as J[];
    return Array.isArray(results) ? results : [];
  }

  tools(): ToolDef<never>[] {
    const t = <S extends z.ZodType>(d: Omit<ToolDef<z.output<S>>, 'source' | 'readOnly' | 'inputSchema'> & { inputSchema: S }) =>
      ({ ...d, readOnly: true, source: 'oncall' }) as unknown as ToolDef<never>;
    const accountId = z.number().int().positive().describe('A configured New Relic account id');
    return [
      t({
        name: 'nr_nrql',
        description:
          'Run an NRQL query in a New Relic account, e.g. "SELECT count(*) FROM TransactionError FACET error.class SINCE 30 minutes ago". Max 2,000 rows; 30 s timeout.',
        inputSchema: z.object({ accountId, nrql: z.string().min(1).max(4000) }),
        timeoutMs: (NRQL_TIMEOUT_S + 15) * 1000,
        run: async (i, ctx) => {
          const rows = await this.nrql(i.accountId, i.nrql, ctx.signal);
          const shown = rows.slice(0, MAX_ROWS);
          return truncateResult(
            [
              `${rows.length} row(s) from account ${i.accountId} for: ${i.nrql}${rows.length > MAX_ROWS ? ` (first ${MAX_ROWS})` : ''}`,
              ...shown.map((r) => JSON.stringify(r)),
            ].join('\n'),
          );
        },
      }),
      t({
        name: 'nr_entity_search',
        description: 'Find New Relic entities (services, hosts, monitors…) whose name contains the text; returns guid, type, account and alert severity.',
        inputSchema: z.object({ name: z.string().min(1).max(200) }),
        run: async (i, ctx) => {
          // The name comes from a model. Quote and backslash are both escaped, so it stays inside the string it is put in.
          const like = `%${i.name.replace(/[\\']/g, '\\$&')}%`;
          const data = await this.graphql(
            `{ actor { entitySearch(query: ${gqlString(`name LIKE '${like}'`)}) { count results { entities { guid name entityType domain type accountId alertSeverity reporting permalink } } } } }`,
            ctx.signal,
          );
          const es = (((data.actor as J | undefined)?.entitySearch as J | undefined)?.results as J | undefined)?.entities as J[] | undefined;
          const allowed = new Set(this.deps.settings().accountIds);
          const list = (es ?? []).filter((e) => !allowed.size || allowed.has(Number(e.accountId)));
          if (!list.length) return `No New Relic entities match "${i.name}" in the configured accounts.`;
          return truncateResult(
            list
              .map(
                (e) =>
                  `- ${e.name} [${e.domain}/${e.type}] account ${e.accountId} · ${e.alertSeverity ?? 'unknown'}${e.reporting === false ? ' · not reporting' : ''} · guid ${e.guid}`,
              )
              .join('\n'),
          );
        },
      }),
      t({
        name: 'nr_recent_incidents',
        description:
          'New Relic alert incidents opened or closed in an account in the last N minutes (from NrAiIncident): title, priority, condition, policy, entity.',
        inputSchema: z.object({ accountId, minutes: z.number().int().min(1).max(10_080) }),
        run: async (i, ctx) => {
          const rows = await this.nrql(
            i.accountId,
            `SELECT timestamp, incidentId, event, priority, title, conditionName, policyName, entity.name, closeTime FROM NrAiIncident SINCE ${i.minutes} minutes ago LIMIT 100`,
            ctx.signal,
          );
          if (!rows.length) return `No New Relic incidents in account ${i.accountId} in the last ${i.minutes} minutes.`;
          return truncateResult(
            [
              `${rows.length} incident event(s) in account ${i.accountId}, last ${i.minutes} min:`,
              ...rows.map((r) => {
                const at = typeof r.timestamp === 'number' ? new Date(r.timestamp).toISOString() : String(r.timestamp ?? '?');
                return `${at} ${String(r.event ?? '').toLowerCase()} ${r.priority ?? ''} #${r.incidentId ?? '?'} ${r.title ?? ''} · ${r.conditionName ?? '?'} / ${r.policyName ?? '?'}${r['entity.name'] ? ` · ${r['entity.name']}` : ''}`;
              }),
            ].join('\n'),
          );
        },
      }),
    ];
  }
}
