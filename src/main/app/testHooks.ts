import type { Core } from './context';

/** Test builds only (BRIAN_TEST=1): `globalThis.__harnessTest`, read by the end-to-end smoke suite. */
export function installTestHooks(d: { core: Core; paths: { preload: string; rendererFile: string } }): void {
  const { procs } = d.core;
  const { paths } = d;

  if (process.env.BRIAN_TEST === '1') {
    // Read-only hooks for e2e/smoke.mjs (Playwright evaluates in the main process).
    (globalThis as Record<string, unknown>).__harnessTest = {
      liveProcesses: () => procs.pids(),
      paths,
    };
  }
}
