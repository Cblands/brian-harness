import { ulid } from 'ulid';
import type { UsageEventRow } from '@shared/types';
import type { DB } from '../db';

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
  };

  return { usage };
}
