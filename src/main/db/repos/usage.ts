import { ulid } from 'ulid';
import type { UsageEventRow } from '@shared/types';
import type { DB } from '../db';
import { str, type Row } from './row';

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
            `SELECT COALESCE(model_id, '(default)') AS model_id, COUNT(*) AS turns, SUM(input) AS input, SUM(output) AS output, SUM(cost_usd) AS cost
             FROM usage_events WHERE created_at >= ? GROUP BY COALESCE(model_id, '(default)') ORDER BY cost DESC`,
          )
          .all(since) as Row[]
      ).map((r) => ({
        modelId: String(r.model_id),
        turns: Number(r.turns),
        input: Number(r.input),
        output: Number(r.output),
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

  return { usage };
}
