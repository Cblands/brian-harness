import type { RetentionCounts } from '@shared/retention';
import type { DB } from '../db';

/** Deleting history that has aged out. What is kept, and why, is in src/main/retention/retention.ts. */
export function createRetentionRepo(db: DB) {
  const retention = {
    /** Deletes what is older than `cutoff` (milliseconds since the epoch) in one transaction, and says how many rows went. */
    prune(cutoff: number): RetentionCounts {
      return db.transaction(() => ({
        // The handful of onboarding events stay: "how long did setup take" is read from them for good.
        events: db.prepare("DELETE FROM app_events WHERE created_at < ? AND kind NOT IN ('onboarding_step', 'onboarding_finished')").run(cutoff).changes,
        usage: db.prepare('DELETE FROM usage_events WHERE created_at < ?').run(cutoff).changes,
        // A run the Inbox still lists (it needs attention, or failed, and was not opened) stays however old it is.
        agentRuns: db
          .prepare(
            `DELETE FROM agent_runs WHERE status IN ('done', 'error', 'stopped') AND COALESCE(finished_at, started_at) < ?
               AND NOT (seen_at IS NULL AND (needs_attention = 1 OR status = 'error'))`,
          )
          .run(cutoff).changes,
        // Their stage runs go with them (ON DELETE CASCADE).
        pipelineRuns: db
          .prepare("DELETE FROM pipeline_runs WHERE status IN ('done', 'failed', 'stopped') AND COALESCE(finished_at, started_at) < ?")
          .run(cutoff).changes,
      }))();
    },
  };
  return { retention };
}
