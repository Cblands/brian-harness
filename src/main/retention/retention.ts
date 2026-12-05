import { HISTORY_DAYS_DEFAULT, HISTORY_DAYS_MIN, type RetentionCounts, type RetentionInfo } from '@shared/retention';
import type { Repos } from '../db/repos/index';
import { periodStart } from '../usage/usage';

const DAY_MS = 86_400_000;
/** The first clean-up waits until startup is over. */
const FIRST_RUN_MS = 120_000;
/** A clock this far past the last scheduled clean-up is not believed until a day later. */
const CLOCK_JUMP_MS = 7 * DAY_MS;

/**
 * Deletes history that has aged out, so the database stops growing with every turn and every run.
 *
 * Three kinds of rows are written for each thing Brian does and were never deleted: activity
 * events (the Metrics view), usage records (the Usage view, budgets, the cost shown on a message)
 * and the records of finished agent and pipeline runs. They are deleted once they are older than
 * the `history_days` setting (a year unless changed; 0 keeps everything). The current calendar month
 * is always kept: a monthly budget adds up the usage since the 1st, and with the shortest period
 * (30 days) the first day of a 31-day month would otherwise go while the budget still counts it.
 *
 * Not deleted, whatever their age: chats and their messages, brain notes, pull requests, alerts
 * and their investigations, proposals, the audit log, a run that is still going, and a run the
 * Inbox still lists. Child-process records are trimmed by count elsewhere (`processes.prune`).
 */
export class Retention {
  private lastRunAt: number | null = null;
  private lastDeleted: number | null = null;
  private first: NodeJS.Timeout | null = null;
  private daily: NodeJS.Timeout | null = null;

  constructor(private readonly repos: Pick<Repos, 'retention' | 'settings'>) {}

  /** The period in days; 0 keeps everything. A stored value that makes no sense counts as the default. */
  days(): number {
    const stored = this.repos.settings.get('history_days');
    const days = stored === null || stored === '' ? HISTORY_DAYS_DEFAULT : Number(stored);
    return Number.isInteger(days) && (days === 0 || days >= HISTORY_DAYS_MIN) ? days : HISTORY_DAYS_DEFAULT;
  }

  info(): RetentionInfo {
    return { days: this.days(), lastRunAt: this.lastRunAt, lastDeleted: this.lastDeleted };
  }

  /** Stores a new period and cleans up with it at once. */
  setDays(days: number, now = Date.now()): RetentionInfo {
    this.repos.settings.set('history_days', String(days));
    this.run(now);
    return this.info();
  }

  /** One clean-up. Returns what it deleted, or null when everything is kept. */
  run(now = Date.now()): RetentionCounts | null {
    const days = this.days();
    this.lastRunAt = now;
    if (days === 0) {
      this.lastDeleted = 0;
      return null;
    }
    const counts = this.repos.retention.prune(Math.min(now - days * DAY_MS, periodStart('month', now)));
    this.lastDeleted = counts.events + counts.usage + counts.agentRuns + counts.pipelineRuns;
    return counts;
  }

  /**
   * A scheduled clean-up. What it deletes cannot be brought back, and how old a row is depends on
   * the Mac's clock: one set years ahead, by a mistake or a failed time sync, would age everything
   * out at once. So when the clock is more than a week past the last scheduled clean-up, this one
   * only notes the time, and the next, a day later, deletes if the clock still says so. A Mac that
   * was off for two weeks waits that day too.
   */
  tick(now = Date.now()): RetentionCounts | null {
    const stored = Number(this.repos.settings.get('history_cleaned_at'));
    const last = Number.isFinite(stored) && stored > 0 ? stored : null;
    this.repos.settings.set('history_cleaned_at', String(now));
    if (last !== null && now - last > CLOCK_JUMP_MS) {
      console.warn('History clean-up skipped once: the clock is more than a week past the last one.');
      return null;
    }
    return this.run(now);
  }

  /** Cleans up shortly after startup and once a day after that (Brian stays running in the menu bar). */
  start(): void {
    const tick = () => {
      try {
        this.tick();
      } catch (e) {
        console.warn(`History clean-up failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    this.first = setTimeout(tick, FIRST_RUN_MS);
    this.daily = setInterval(tick, DAY_MS);
  }

  stop(): void {
    if (this.first) clearTimeout(this.first);
    if (this.daily) clearInterval(this.daily);
    this.first = this.daily = null;
  }
}
