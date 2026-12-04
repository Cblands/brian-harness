import { app } from 'electron';
import type { Core } from './context';

/** Quit: stop the timers and services in order, then close the database. */
export function wireShutdown(d: {
  core: Core;
  /** Windows stop hiding on close from here on. */
  setQuitting(): void;
}): void {
  const { db } = d.core;

  app.on('before-quit', () => {
    d.setQuitting();
  });
  app.on('will-quit', () => db.close());
}
