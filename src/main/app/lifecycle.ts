import { app } from 'electron';
import type { Core } from './context';

/** Quit: stop the timers and services in order, wait for child processes, then close the database. */
export function wireShutdown(d: {
  core: Core;
  /** Windows stop hiding on close from here on. */
  setQuitting(): void;
}): void {
  const { db, procs } = d.core;

  app.on('before-quit', (e) => {
    d.setQuitting();
    if (procs.size > 0) {
      e.preventDefault();
      void procs.killAll().finally(() => app.quit());
    }
  });
  app.on('will-quit', () => db.close());
}
