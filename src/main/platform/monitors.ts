import { Cron } from 'croner';

/**
 * A poller for an external source (GitHub, the on-call system, the model catalog).
 * poll() fetches, dedupes into the database, and raises inbox items; it must not throw.
 */
export interface Monitor {
  readonly id: string;
  poll(): Promise<void>;
}

/** Runs monitors on croner schedules. Overlapping runs of one monitor are skipped. */
export class MonitorScheduler {
  private readonly jobs = new Map<string, Cron>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly busy = new Set<string>();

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

  /**
   * (Re)schedules `monitor` every `seconds` (0 disables), for sources polled more often than
   * once a minute (OpsGenie, default 60 s). A tick is skipped while the previous poll runs.
   */
  scheduleSeconds(monitor: Monitor, seconds: number, runNow = true): void {
    this.clear(monitor.id);
    const tick = () => {
      if (this.busy.has(monitor.id)) return;
      this.busy.add(monitor.id);
      void monitor.poll().finally(() => this.busy.delete(monitor.id));
    };
    if (seconds > 0) {
      const every = Math.max(5, Math.round(seconds)) * 1000;
      this.timers.set(monitor.id, setInterval(tick, every));
    }
    if (runNow) tick();
  }

  private clear(id: string): void {
    this.jobs.get(id)?.stop();
    this.jobs.delete(id);
    const t = this.timers.get(id);
    if (t) clearInterval(t);
    this.timers.delete(id);
  }

  stopAll(): void {
    for (const j of this.jobs.values()) j.stop();
    this.jobs.clear();
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }
}
