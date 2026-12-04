import { app } from 'electron';

/** Quit: stop the timers and services in order. */
export function wireShutdown(d: {
  /** Windows stop hiding on close from here on. */
  setQuitting(): void;
}): void {
  app.on('before-quit', () => {
    d.setQuitting();
  });
}
