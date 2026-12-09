import { describe, expect, it } from 'vitest';
import type { Account, RateLimitWindow } from '@shared/types';
import type { ChatBackend, PlanUsageResult } from '../src/main/backends/types';
import { orderCandidates } from '../src/main/chat/accountPolicy';
import { windowApplies } from '@shared/limits';
import { windowsFromUnified, parseCodexRateLimits, sumAnthropicCost, sumOpenAICost, type ParsedWindow } from '../src/main/usage/planUsage';
import { UsageSync } from '../src/main/usage/usageSync';
import { testRegistry } from './helpers/backends';
import { testDb } from './helpers/db';

// Captured from a codex-cli 0.158 session log (token_count event).
const CODEX_LINE = JSON.stringify({
  timestamp: '2026-09-28T17:56:41.263Z',
  type: 'event_msg',
  payload: {
    type: 'token_count',
    rate_limits: {
      limit_id: 'codex',
      primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1790640000 },
      secondary: { used_percent: 40, window_minutes: 10080, resets_at: 1791219280 },
      plan_type: 'pro',
    },
  },
});

const NOW = Date.parse('2026-09-28T17:00:00Z');

/** A subscription's plan windows as a sync reports them. */
const PLAN_WINDOWS: ParsedWindow[] = [
  { kind: 'five_hour', label: 'Session (5h)', resetsAt: Date.parse('2026-09-28T18:59:00Z'), remaining: 0.73, status: 'allowed' },
  { kind: 'seven_day', label: 'Week', resetsAt: Date.parse('2026-10-01T11:59:00Z'), remaining: 0.75, status: 'allowed' },
  { kind: 'seven_day_fable', label: 'Week (Fable)', resetsAt: Date.parse('2026-10-01T11:59:00Z'), remaining: 0.54, status: 'allowed' },
];

describe('plan usage parsing', () => {
  it('parses the Codex session-log rate limits and treats elapsed windows as reset', () => {
    const r = parseCodexRateLimits(CODEX_LINE, NOW)!;
    expect(r.observedAt).toBe(Date.parse('2026-09-28T17:56:41.263Z'));
    expect(r.windows.map((w) => [w.kind, w.label, w.remaining])).toEqual([
      ['five_hour', 'Session (5h)', 0.875],
      ['seven_day', 'Week', 0.6],
    ]);
    const later = parseCodexRateLimits(CODEX_LINE, Date.parse('2026-10-15T00:00:00Z'))!;
    expect(later.windows.every((w) => w.remaining === 1 && w.resetsAt === null)).toBe(true);
    expect(parseCodexRateLimits('not json', NOW)).toBeNull();
  });

  it('sums provider cost reports in the right units', () => {
    expect(sumAnthropicCost([{ data: [{ results: [{ amount: '123.45' }, { amount: '76.55' }] }] }, { data: [{ results: [] }] }])).toBeCloseTo(2);
    expect(sumOpenAICost([{ data: [{ results: [{ amount: { value: 0.06 } }, { amount: { value: '1.5' } }] }] }])).toBeCloseTo(1.56);
  });

  it('applies per-model windows only to matching models', () => {
    expect(windowApplies('seven_day', null)).toBe(true);
    expect(windowApplies('seven_day_fable', 'claude-fable-5-1')).toBe(true);
    expect(windowApplies('seven_day_fable', 'claude-sonnet-5')).toBe(false);
    expect(windowApplies('seven_day_fable', null)).toBe(false);
  });
});

const win = (accountId: string, kind: string, used: number, resetsAt: number | null = NOW + 3_600_000): RateLimitWindow => ({
  accountId,
  kind,
  label: kind === 'five_hour' ? 'Session (5h)' : kind === 'seven_day' ? 'Week' : 'Week (Fable)',
  resetsAt,
  remaining: 1 - used,
  status: null,
  source: 'sync',
  updatedAt: NOW,
});

function acct(id: string, kind: 'cli' | 'api', priority: number): Account {
  return {
    id,
    provider: 'anthropic',
    kind,
    label: id,
    config: {},
    enabled: true,
    priority,
    cooldownUntil: null,
    cooldownReason: null,
    budgetUsd: null,
    budgetPeriod: 'month',
    createdAt: priority,
    family: 'anthropic',
    providerBaseUrl: null,
    providerBuiltin: true,
    providerEnabled: true,
  };
}

describe('limit-aware failover policy', () => {
  const accounts = [acct('Personal', 'cli', 10), acct('Work', 'cli', 20), acct('Key', 'api', 10)];
  const windows: Record<string, RateLimitWindow[]> = {
    Personal: [win('Personal', 'five_hour', 0.05), win('Personal', 'seven_day', 0.43), win('Personal', 'seven_day_fable', 0.96)],
    Work: [win('Work', 'five_hour', 0.27), win('Work', 'seven_day', 0.25), win('Work', 'seven_day_fable', 0.46)],
  };
  const run = (modelId: string | null, extra: Partial<Parameters<typeof orderCandidates>[0]> = {}) =>
    orderCandidates({
      accounts,
      provider: 'anthropic',
      preferredAccountId: null,
      now: NOW,
      spend: () => 0,
      hasSecret: () => true,
      windows: (id) => windows[id] ?? [],
      modelId,
      ...extra,
    });

  it('skips a subscription at ≥95% of a limit that applies to the model', () => {
    const r = run('claude-fable-5-1');
    expect(r.candidates.map((a) => a.id)).toEqual(['Work', 'Key']);
    expect(r.skipped).toEqual([{ accountId: 'Personal', reason: expect.stringMatching(/^Week \(Fable\) 96% used, resets /) }]);
  });

  it('ignores the Fable window for other models and orders by headroom', () => {
    // Sonnet: Personal worst = 43% (week), Work worst = 27% (session) → Work has more headroom.
    expect(run('claude-sonnet-5').candidates.map((a) => a.id)).toEqual(['Work', 'Personal', 'Key']);
  });

  it('keeps the picked account first when eligible, and honours the threshold setting', () => {
    expect(run('claude-sonnet-5', { preferredAccountId: 'Personal' }).candidates[0]!.id).toBe('Personal');
    expect(run('claude-sonnet-5', { limitThreshold: 0.4 }).skipped.map((s) => s.accountId)).toEqual(['Personal']);
  });

  it('ignores windows that already reset', () => {
    const stale = { Personal: [win('Personal', 'seven_day', 0.99, NOW - 1000)] };
    const r = run(null, { windows: (id) => stale[id as 'Personal'] ?? [] });
    expect(r.skipped).toEqual([]);
  });
});

describe('UsageSync', () => {
  class PlanBackend implements ChatBackend {
    readonly id = 'claude-cli' as const;
    readonly provider = 'anthropic';
    readonly kind = 'cli' as const;
    result: PlanUsageResult = { status: 'ok', windows: PLAN_WINDOWS, observedAt: NOW };
    calls = 0;
    fail: Error | null = null;
    async availability() {
      return { available: true };
    }
    async loginState() {
      return { status: 'logged_in' as const };
    }
    async listModels() {
      return [];
    }
    async *stream() {
      yield { type: 'done' as const };
    }
    probes: (boolean | undefined)[] = [];
    async planUsage(_a: unknown, opts?: { probe?: boolean }) {
      this.probes.push(opts?.probe);
      this.calls++;
      if (this.fail) throw this.fail;
      return this.result;
    }
  }

  function setup(fetchImpl?: typeof fetch) {
    const { repos } = testDb();
    const plan = new PlanBackend();
    const registry = testRegistry([plan]);
    let changed = 0;
    const keys = new Map<string, string>();
    const sync = new UsageSync({ repos, registry, adminKeys: { get: (id) => keys.get(id) ?? null }, onChanged: () => changed++, fetch: fetchImpl });
    return { repos, plan, sync, keys, changed: () => changed };
  }

  it('stores synced windows, replaces stale ones, and shares concurrent runs', async () => {
    const { repos, plan, sync } = setup();
    const a = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Personal', config: { configDir: null } });
    repos.rateLimits.replaceSynced(a.id, [{ kind: 'seven_day_opus', label: 'Week (Opus)', resetsAt: null, remaining: 0.1, status: null }], NOW);
    const [x, y] = await Promise.all([sync.syncAccount(a.id), sync.syncAccount(a.id)]);
    expect(plan.calls).toBe(1);
    expect(x).toBe(y);
    expect(x.status).toBe('ok');
    expect(repos.rateLimits.forAccount(a.id).map((w) => w.kind)).toEqual(['five_hour', 'seven_day', 'seven_day_fable']);
    expect(repos.usageSync.get(a.id)).toMatchObject({ status: 'ok', asOf: NOW });
  });

  it('keeps synced utilisation when a live stream event for the same window has none', () => {
    const { repos } = testDb();
    const a = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'P', config: {} });
    repos.rateLimits.replaceSynced(a.id, [{ kind: 'five_hour', label: 'Session (5h)', resetsAt: 1000, remaining: 0.7, status: 'allowed' }], NOW);
    repos.rateLimits.upsertFromStream({ accountId: a.id, kind: 'five_hour', resetsAt: 1000, remaining: null, status: 'allowed' });
    expect(repos.rateLimits.forAccount(a.id)[0]).toMatchObject({ remaining: 0.7, label: 'Session (5h)' });
    repos.rateLimits.upsertFromStream({ accountId: a.id, kind: 'five_hour', resetsAt: 2000, remaining: null, status: 'allowed' });
    expect(repos.rateLimits.forAccount(a.id)[0]!.remaining).toBeNull(); // new window: old number no longer valid
  });

  it('uses windows from a recent Claude Code turn instead of asking again; else asks (probe per setting)', async () => {
    const { repos, plan, sync } = setup();
    const a = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Busy', config: {} });
    repos.rateLimits.upsertFromStream({ accountId: a.id, kind: 'five_hour', label: 'Session (5h)', resetsAt: 1000, remaining: 0.6, status: 'allowed' });
    expect(await sync.syncAccount(a.id)).toMatchObject({ status: 'ok', detail: 'From the last Claude Code turn' });
    expect(plan.calls).toBe(0);
    const idle = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Idle', config: {} });
    await sync.syncAccount(idle.id);
    repos.settings.set('claude_usage_probe', '0');
    const idle2 = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Idle 2', config: {} });
    await sync.syncAccount(idle2.id);
    expect(plan.probes).toEqual([true, false]);
  });

  it('syncs once a day by default: scheduled runs (startup, interval) skip accounts synced within it; Sync usage always runs', async () => {
    const { repos, plan, sync } = setup();
    expect(repos.settings.get('usage_sync_minutes')).toBe('1440');
    repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Idle', config: {} });
    plan.result = { status: 'ok', windows: PLAN_WINDOWS, observedAt: Date.now() };
    await sync.syncAll({ scheduled: true });
    await sync.syncAll({ scheduled: true });
    expect(plan.calls).toBe(1);
    await sync.syncAll();
    expect(plan.calls).toBe(2);
  });

  it('stores an error, missing data and an exception from the CLI as the result of the sync, without throwing', async () => {
    const { repos, plan, sync } = setup();
    const a = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Work', config: {} });
    for (const result of [
      { status: 'error', detail: 'Not logged in' },
      { status: 'no_data', detail: 'No usage reported yet' },
    ] as const) {
      plan.result = result;
      expect(await sync.syncAccount(a.id)).toMatchObject(result);
      expect(repos.usageSync.get(a.id)).toMatchObject(result);
    }
    plan.fail = new Error('claude exited with code 1');
    expect(await sync.syncAccount(a.id)).toMatchObject({ status: 'error', detail: 'claude exited with code 1' });
    expect(repos.usageSync.get(a.id)).toMatchObject({ status: 'error', detail: 'claude exited with code 1' });
  });

  it('fetches organization spend with an admin key (Anthropic, paginated)', async () => {
    const urls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      urls.push(url);
      expect((init?.headers as Record<string, string>)['x-api-key']).toBe('sk-' + 'ant-admin-test');
      const second = url.includes('page=p2');
      return new Response(JSON.stringify({ data: [{ results: [{ amount: second ? '50' : '1250.5' }] }], has_more: !second, next_page: second ? null : 'p2' }), {
        status: 200,
      });
    }) as typeof fetch;
    const { repos, sync, keys } = setup(fake);
    const a = repos.accounts.create({ provider: 'anthropic', kind: 'api', label: 'Key', config: {} });
    expect((await sync.syncAccount(a.id)).detail).toMatch(/admin key/);
    keys.set(a.id, 'sk-' + 'ant-admin-test');
    const info = await sync.syncAccount(a.id);
    expect(info).toMatchObject({ status: 'ok', orgSpendUsd: 13.005 });
    expect(urls[0]).toContain('/v1/organizations/cost_report?starting_at=');
    expect(urls).toHaveLength(2);
  });

  it('reports a rejected admin key clearly', async () => {
    const fake = (async () => new Response('{"error":"nope"}', { status: 401 })) as unknown as typeof fetch;
    const { repos, sync, keys } = setup(fake);
    const a = repos.accounts.create({ provider: 'openai', kind: 'api', label: 'OAI', config: {} });
    keys.set(a.id, 'sk-admin-bad');
    expect(await sync.syncAccount(a.id)).toMatchObject({ status: 'error', detail: 'Admin key rejected (401)' });
  });

  it('syncs all enabled accounts and signals a change once', async () => {
    const { repos, sync, changed } = setup();
    repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'A', config: {} });
    const b = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'B', config: {} });
    repos.accounts.update(b.id, { enabled: false });
    const out = await sync.syncAll();
    expect(out).toHaveLength(1);
    expect(changed()).toBe(1);
  });
});

describe('Claude Code limits from replies (2.1.284 dropped them from /usage)', () => {
  // Captured from Claude Code 2.1.284 on 2026-10-07 (one Haiku turn, --output-format stream-json).
  const EVENT = {
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed',
      resetsAt: 1791406800,
      rateLimitType: 'five_hour',
      overageStatus: 'rejected',
      isUsingOverage: false,
      unifiedWindows: {
        five_hour: { utilization: 0.07, resetsAt: 1791406800 },
        seven_day: { utilization: 0.02, resetsAt: 1791846000 },
        seven_day_opus: { utilization: 0.85, resetsAt: 1791846000 },
      },
    },
  };

  it('reads every window with its utilization and label', () => {
    expect(windowsFromUnified(EVENT.rate_limit_info.unifiedWindows)).toEqual([
      { kind: 'five_hour', label: 'Session (5h)', resetsAt: 1791406800000, remaining: 0.93, status: 'allowed' },
      { kind: 'seven_day', label: 'Week', resetsAt: 1791846000000, remaining: 0.98, status: 'allowed' },
      { kind: 'seven_day_opus', label: 'Week (Opus)', resetsAt: 1791846000000, remaining: 0.15, status: 'allowed_warning' },
    ]);
    expect(windowsFromUnified(undefined)).toEqual([]);
  });

  it('turn into one rate_limit_window event per window during a turn', async () => {
    const { ClaudeStreamParser } = await import('../src/main/backends/claude-cli');
    const ev = new ClaudeStreamParser().parse(EVENT);
    expect(ev.map((e) => (e.type === 'rate_limit_window' ? [e.kind, e.label, e.remaining] : e.type))).toEqual([
      ['five_hour', 'Session (5h)', 0.93],
      ['seven_day', 'Week', 0.98],
      ['seven_day_opus', 'Week (Opus)', 0.15],
    ]);
  });
});
