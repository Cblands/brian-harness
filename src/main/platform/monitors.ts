import { Cron } from 'croner';

/**
 * A poller for an external source (GitHub, the model catalog).
 * poll() fetches, dedupes into the database, and raises inbox items; it must not throw.
 */
export interface Monitor {
  readonly id: string;
  poll(): Promise<void>;
}

/** Runs monitors on croner schedules. Overlapping runs of one monitor are skipped. */
export class MonitorScheduler {
  private readonly jobs = new Map<string, Cron>();

  /** (Re)schedules `monitor` every `minutes` (1–60; 0 disables). Runs once immediately. */
  schedule(monitor: Monitor, minutes: number, runNow = true): void {
    this.clear(monitor.id);
    if (minutes > 0) {
      const m = Math.min(60, Math.max(1, Math.round(minutes)));
      // Every m minutes; for m that doesn't divide 60 the last gap before the hour is shorter.
      const job = new Cron(m === 60 ? '0 * * * *' : `*/${m} * * * *`, { protect: true }, () => monitor.poll());
      this.jobs.set(monitor.id, job);
    }
    if (runNow) void monitor.poll();
  }

  private clear(id: string): void {
    this.jobs.get(id)?.stop();
    this.jobs.delete(id);
  }

  stopAll(): void {
    for (const j of this.jobs.values()) j.stop();
    this.jobs.clear();
  }
}
