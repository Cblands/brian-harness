import { app } from 'electron';
import type { AgentScheduler } from '../agents/scheduler';
import type { Orchestrator } from '../chat/orchestrator';
import type { Jobs } from '../jobs/jobs';
import type { McpBridge } from '../mcp/bridge';
import type { MonitorScheduler } from '../platform/monitors';
import type { UsageSync } from '../usage/usageSync';
import type { Core } from './context';

type Interval = ReturnType<typeof setInterval>;

/** Quit: stop the timers and services in order, wait for child processes, then close the database. */
export function wireShutdown(d: {
  core: Core;
  /** Windows stop hiding on close from here on. */
  setQuitting(): void;
  usageSync: UsageSync;
  expiryTimer: Interval;
  agentScheduler: AgentScheduler;
  mcpBridge: McpBridge;
  monitors: MonitorScheduler;
  jobs: Jobs;
  orchestrator: Orchestrator;
}): void {
  const { db, procs } = d.core;
  const { usageSync, expiryTimer, agentScheduler, mcpBridge, monitors, jobs, orchestrator } = d;

  app.on('before-quit', (e) => {
    d.setQuitting();
    usageSync.stop();
    clearInterval(expiryTimer);
    agentScheduler.stop();
    mcpBridge.stop();
    monitors.stopAll();
    jobs.cancelAll();
    if (procs.size > 0) {
      e.preventDefault();
      orchestrator.abortAll();
      void procs.killAll().finally(() => app.quit());
    }
  });
  app.on('will-quit', () => db.close());
}
