import { ulid } from 'ulid';
import {
  ALL_APP_EVENT_KINDS,
  APP_EVENT_KINDS,
  type AppEventKind,
  type MetricsBreakdownRow,
  type MetricsKindRow,
  type MetricsSummary,
  type MetricsTile,
} from '@shared/types';
import type { DB } from '../db/db';

export interface TrackInput {
  refKind?: string | null;
  refId?: string | null;
  accountId?: string | null;
  modelId?: string | null;
  meta?: Record<string, unknown>;
  /** Tests and backfills only; defaults to now. */
  at?: number;
}

export interface AppEventRow {
  id: string;
  kind: AppEventKind;
  refKind: string | null;
  refId: string | null;
  accountId: string | null;
  modelId: string | null;
  meta: Record<string, unknown>;
  createdAt: number;
}

export const BUCKETS = 12;
const DAY = 86_400_000;
const areaOf = new Map<AppEventKind, keyof typeof APP_EVENT_KINDS>(
  (Object.entries(APP_EVENT_KINDS) as [keyof typeof APP_EVENT_KINDS, readonly AppEventKind[]][]).flatMap(([p, ks]) => ks.map((k) => [k, p] as const)),
);

/**
 * Main-process activity log. Call `track` where an action completes, never from the
 * renderer. Failures are swallowed: metrics must never break the action being measured.
 */
export class Tracker {
  private lastSearch: { q: string; at: number; id: string } | null = null;

  constructor(private readonly db: DB) {}

  track(kind: AppEventKind, input: TrackInput = {}): string | null {
    try {
      const id = ulid();
      this.db
        .prepare(
          `INSERT INTO app_events (id, kind, ref_kind, ref_id, account_id, model_id, meta_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          kind,
          input.refKind ?? null,
          input.refId ?? null,
          input.accountId ?? null,
          input.modelId ?? null,
          JSON.stringify(input.meta ?? {}),
          input.at ?? Date.now(),
        );
      return id;
    } catch {
      return null;
    }
  }

  /**
   * One search_run per query the user settles on: the search box queries as you type, so a
   * query that extends or trims the previous one within 3 s replaces it instead of counting.
   * The row records that a search ran and how long the query was, not what was searched for: the
   * text is kept in memory only, to recognise the next keystroke.
   */
  trackSearch(q: string, now = Date.now()): void {
    const prev = this.lastSearch;
    const refining = prev && now - prev.at < 3000 && (q.startsWith(prev.q) || prev.q.startsWith(q));
    if (refining) {
      this.db.prepare('UPDATE app_events SET meta_json = ?, created_at = ? WHERE id = ?').run(JSON.stringify({ chars: q.length }), now, prev.id);
      this.lastSearch = { q, at: now, id: prev.id };
      return;
    }
    const id = this.track('search_run', { meta: { chars: q.length }, at: now });
    if (id) this.lastSearch = { q, at: now, id };
  }

  last(kind: AppEventKind, refKind: string, refId: string): AppEventRow | null {
    const r = this.db
      .prepare('SELECT * FROM app_events WHERE kind = ? AND ref_kind = ? AND ref_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(kind, refKind, refId) as Record<string, unknown> | undefined;
    return r ? toRow(r) : null;
  }
}

function toRow(r: Record<string, unknown>): AppEventRow {
  return {
    id: String(r.id),
    kind: r.kind as AppEventKind,
    refKind: (r.ref_kind as string | null) ?? null,
    refId: (r.ref_id as string | null) ?? null,
    accountId: (r.account_id as string | null) ?? null,
    modelId: (r.model_id as string | null) ?? null,
    meta: JSON.parse(String(r.meta_json)) as Record<string, unknown>,
    createdAt: Number(r.created_at),
  };
}

/**
 * Everything derived at query time. `from` null = since the first event (or 12 days back
 * when there are none, so the bucket strip still has a sensible span).
 */
export function metricsSummary(
  db: DB,
  range: { from: number | null; to: number },
  labels: { account(id: string): string; provider(id: string): string },
): MetricsSummary {
  const to = range.to;
  const first = (db.prepare('SELECT MIN(created_at) AS t FROM app_events').get() as { t: number | null }).t;
  const from = range.from ?? Math.min(first ?? to - BUCKETS * DAY, to - DAY);
  const span = Math.max(1, to - from);

  const counts = new Map<string, number>();
  for (const r of db.prepare('SELECT kind, COUNT(*) AS n FROM app_events WHERE created_at >= ? AND created_at <= ? GROUP BY kind').all(from, to) as {
    kind: string;
    n: number;
  }[]) {
    counts.set(r.kind, r.n);
  }
  const buckets = new Map<string, number[]>();
  for (const r of db
    .prepare(
      `SELECT kind, MIN(${BUCKETS - 1}, CAST((created_at - ?) * ${BUCKETS} / ? AS INTEGER)) AS b, COUNT(*) AS n
       FROM app_events WHERE created_at >= ? AND created_at <= ? GROUP BY kind, b`,
    )
    .all(from, span, from, to) as { kind: string; b: number; n: number }[]) {
    const arr = buckets.get(r.kind) ?? new Array<number>(BUCKETS).fill(0);
    arr[r.b] = r.n;
    buckets.set(r.kind, arr);
  }
  const count = (k: AppEventKind) => counts.get(k) ?? 0;

  const daysActive = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT date(created_at / 1000, 'unixepoch', 'localtime')) AS d
         FROM app_events WHERE created_at >= ? AND created_at <= ?`,
      )
      .get(from, to) as { d: number }
  ).d;

  const durations = (
    db
      .prepare(
        `SELECT CAST(json_extract(meta_json, '$.durationMs') AS REAL) AS ms FROM app_events
         WHERE kind = 'investigation_time_to_finding_ms' AND created_at >= ? AND created_at <= ? AND ms IS NOT NULL ORDER BY ms`,
      )
      .all(from, to) as { ms: number }[]
  ).map((r) => r.ms);
  const verdicts: Record<string, number> = {};
  for (const r of db
    .prepare(
      `SELECT json_extract(meta_json, '$.verdict') AS v, COUNT(*) AS n FROM app_events WHERE kind = 'alert_investigated' AND created_at >= ? AND created_at <= ? GROUP BY v`,
    )
    .all(from, to) as { v: string | null; n: number }[]) {
    verdicts[r.v ?? 'unknown'] = r.n;
  }

  const tiles: MetricsTile[] = [
    { key: 'days_active', label: 'Days active', value: daysActive },
    { key: 'chat_turns', label: 'Chat turns', value: count('chat_turn') },
    { key: 'drafts_created', label: 'Drafts created', value: count('slack_draft_created') },
    { key: 'prs_opened', label: 'PRs opened', value: count('pr_opened') },
    { key: 'prs_reviewed', label: 'PRs reviewed', value: count('pr_review_posted') },
    { key: 'alerts_investigated', label: 'Alerts investigated', value: count('alert_investigated') },
    timeToFindingTile(durations.length ? median(durations) : null),
    verdictMixTile(verdicts),
    reviewPrecisionTile(count('finding_confirmed'), count('finding_dismissed')),
  ];

  const kinds: MetricsKindRow[] = ALL_APP_EVENT_KINDS.map((kind) => ({
    kind,
    area: areaOf.get(kind)!,
    count: count(kind),
    buckets: buckets.get(kind) ?? new Array<number>(BUCKETS).fill(0),
  }));

  const unedited = count('slack_draft_sent_unedited');
  const edited = count('slack_draft_sent_edited');
  const approved = count('proposal_approved');
  const rejected = count('proposal_rejected');
  const weeks = span / (7 * DAY);

  const breakdown = (expr: string, label: (key: string) => string): MetricsBreakdownRow[] =>
    (
      db
        .prepare(
          `SELECT COALESCE(${expr}, '(unknown)') AS k,
                  SUM(kind = 'chat_turn') AS chat, SUM(kind = 'agent_run') AS agent
           FROM app_events WHERE kind IN ('chat_turn', 'agent_run') AND created_at >= ? AND created_at <= ?
           GROUP BY k ORDER BY chat + agent DESC`,
        )
        .all(from, to) as { k: string; chat: number; agent: number }[]
    ).map((r) => ({ key: r.k, label: r.k === '(unknown)' ? r.k : label(r.k), chatTurns: r.chat, agentRuns: r.agent }));

  return {
    from,
    to,
    tiles,
    kinds,
    derived: {
      daysActivePerWeek: daysActive ? daysActive / Math.max(1, weeks) : null,
      draftAcceptanceRate: unedited + edited ? unedited / (unedited + edited) : null,
      medianTimeToFirstFindingMs: durations.length ? median(durations) : null,
      proposals: approved + rejected ? { approved, rejected } : null,
      reviewPrecision: precision(count('finding_confirmed'), count('finding_dismissed')),
      pipelines:
        count('pipeline_converged') + count('pipeline_gave_up') + count('fix_cycle')
          ? { converged: count('pipeline_converged'), gaveUp: count('pipeline_gave_up'), fixCycles: count('fix_cycle') }
          : null,
      verdicts: Object.keys(verdicts).length ? verdicts : null,
    },
    breakdowns: {
      provider: breakdown(`json_extract(meta_json, '$.providerId')`, labels.provider),
      account: breakdown('account_id', labels.account),
      model: breakdown('model_id', (k) => k),
    },
  };
}

/** Of the findings validators judged, the share they confirmed (null before any verdict). */
export function precision(confirmed: number, dismissed: number): number | null {
  return confirmed + dismissed ? confirmed / (confirmed + dismissed) : null;
}

/** Alert created → investigation report done, median over the range. */
function timeToFindingTile(ms: number | null): MetricsTile {
  const min = ms === null ? null : ms / 60_000;
  return {
    key: 'time_to_finding',
    label: 'Median time to finding',
    value: min === null ? 0 : Math.round(min),
    display: min === null ? '—' : min < 1 ? `${Math.round(ms! / 1000)} s` : min < 120 ? `${min.toFixed(min < 10 ? 1 : 0)} min` : `${(min / 60).toFixed(1)} h`,
    hint: 'From the alert opening to its investigation report (median of investigations finished in the range)',
  };
}

const VERDICT_ORDER = ['needs_human', 'known', 'noise', 'unknown'];

/** Investigation verdicts, e.g. "2 known · 1 noise". */
function verdictMixTile(v: Record<string, number>): MetricsTile {
  const total = Object.values(v).reduce((a, b) => a + b, 0);
  const parts = Object.entries(v)
    .sort((a, b) => (VERDICT_ORDER.indexOf(a[0]) + 1 || 9) - (VERDICT_ORDER.indexOf(b[0]) + 1 || 9))
    .map(([k, n]) => `${n} ${k.replace('_', ' ')}`);
  return {
    key: 'verdict_mix',
    label: 'Verdict mix',
    value: total,
    display: total ? parts.join(' · ') : '—',
    hint: 'Investigation verdicts: needs human, known, noise, unknown',
  };
}

function reviewPrecisionTile(confirmed: number, dismissed: number): MetricsTile {
  const p = precision(confirmed, dismissed);
  return {
    key: 'review_precision',
    label: 'Review precision',
    value: p === null ? 0 : Math.round(p * 100),
    display: p === null ? '—' : `${Math.round(p * 100)}%`,
    hint: `Findings that pipeline validators confirmed, of those they judged: ${confirmed} confirmed / ${confirmed + dismissed}`,
  };
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
