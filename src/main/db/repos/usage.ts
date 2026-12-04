import { ulid } from 'ulid';
import type { UsageEventRow, UsageSyncInfo } from '@shared/types';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toUsageSync(r: Row): UsageSyncInfo {
  return {
    accountId: String(r.account_id),
    syncedAt: Number(r.synced_at),
    status: r.status as UsageSyncInfo['status'],
    detail: str(r.detail),
    asOf: num(r.as_of),
    orgSpendUsd: num(r.org_spend_usd),
    orgSpendSince: num(r.org_spend_since),
  };
}

function toUsageRow(r: Row): UsageEventRow {
  return {
    id: String(r.id),
    messageId: str(r.message_id),
    conversationId: str(r.conversation_id),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    input: Number(r.input),
    output: Number(r.output),
    cacheRead: Number(r.cache_read),
    cacheWrite: Number(r.cache_write),
    costUsd: Number(r.cost_usd),
    costSource: r.cost_source as UsageEventRow['costSource'],
    createdAt: Number(r.created_at),
  };
}

export function createUsageRepo(db: DB) {
  const usage = {
    insert(e: Omit<UsageEventRow, 'id' | 'createdAt' | 'conversationId'> & { createdAt?: number }): string {
      const id = ulid();
      db.prepare(
        `INSERT INTO usage_events (id, message_id, account_id, model_id, input, output, cache_read, cache_write, cost_usd, cost_source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, e.messageId, e.accountId, e.modelId, e.input, e.output, e.cacheRead, e.cacheWrite, e.costUsd, e.costSource, e.createdAt ?? Date.now());
      return id;
    },
    /** Cost of one orchestrated turn (its assistant message). */
    costForMessage(messageId: string): number {
      return (db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM usage_events WHERE message_id = ?').get(messageId) as { c: number }).c;
    },
    /** Cost of every turn in a conversation (e.g. a comment review's hidden one). */
    costForConversation(conversationId: string): number {
      return (
        db
          .prepare('SELECT COALESCE(SUM(u.cost_usd), 0) AS c FROM usage_events u JOIN messages m ON m.id = u.message_id WHERE m.conversation_id = ?')
          .get(conversationId) as { c: number }
      ).c;
    },
    spendSince(accountId: string, since: number): number {
      return (
        db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM usage_events WHERE account_id = ? AND created_at >= ?').get(accountId, since) as {
          c: number;
        }
      ).c;
    },
    accountTotals(accountId: string, since: number) {
      const t = db
        .prepare(
          `SELECT COUNT(*) AS turns, COALESCE(SUM(input),0) AS input, COALESCE(SUM(output),0) AS output,
                  COALESCE(SUM(cache_read),0) AS cache_read, COALESCE(SUM(cache_write),0) AS cache_write
           FROM usage_events WHERE account_id = ? AND created_at >= ?`,
        )
        .get(accountId, since) as Row;
      const bySource = db
        .prepare(`SELECT cost_source, SUM(cost_usd) AS c FROM usage_events WHERE account_id = ? AND created_at >= ? GROUP BY cost_source`)
        .all(accountId, since) as Row[];
      return {
        turns: Number(t.turns),
        input: Number(t.input),
        output: Number(t.output),
        cacheRead: Number(t.cache_read),
        cacheWrite: Number(t.cache_write),
        costBySource: Object.fromEntries(bySource.map((r) => [String(r.cost_source), Number(r.c)])),
      };
    },
    byModel(since: number) {
      return (
        db
          .prepare(
            `SELECT COALESCE(model_id, '(default)') AS model_id, COUNT(*) AS turns, SUM(input) AS input, SUM(output) AS output,
                    SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write, SUM(cost_usd) AS cost
             FROM usage_events WHERE created_at >= ? GROUP BY COALESCE(model_id, '(default)') ORDER BY cost DESC`,
          )
          .all(since) as Row[]
      ).map((r) => ({
        modelId: String(r.model_id),
        turns: Number(r.turns),
        input: Number(r.input),
        output: Number(r.output),
        cacheRead: Number(r.cache_read),
        cacheWrite: Number(r.cache_write),
        costUsd: Number(r.cost),
      }));
    },
    recent(limit: number): UsageEventRow[] {
      return (
        db
          .prepare(
            `SELECT u.*, m.conversation_id FROM usage_events u LEFT JOIN messages m ON m.id = u.message_id
             ORDER BY u.created_at DESC LIMIT ?`,
          )
          .all(limit) as Row[]
      ).map(toUsageRow);
    },
  };

  const usageSync = {
    upsert(i: UsageSyncInfo): void {
      db.prepare(
        `INSERT INTO usage_sync (account_id, synced_at, status, detail, as_of, org_spend_usd, org_spend_since)
         VALUES (@accountId, @syncedAt, @status, @detail, @asOf, @orgSpendUsd, @orgSpendSince)
         ON CONFLICT (account_id) DO UPDATE SET synced_at = excluded.synced_at, status = excluded.status, detail = excluded.detail,
           as_of = excluded.as_of, org_spend_usd = excluded.org_spend_usd, org_spend_since = excluded.org_spend_since`,
      ).run(i);
    },
    get(accountId: string): UsageSyncInfo | null {
      const r = db.prepare('SELECT * FROM usage_sync WHERE account_id = ?').get(accountId) as Row | undefined;
      return r ? toUsageSync(r) : null;
    },
  };
  return { usage, usageSync };
}
