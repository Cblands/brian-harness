import { app } from 'electron';
import type { AgentScheduler } from '../agents/scheduler';
import type { Orchestrator } from '../chat/orchestrator';
import type { Discussions } from '../discussions/discussions';
import type { Jobs } from '../jobs/jobs';
import type { McpBridge } from '../mcp/bridge';
import type { McpClients } from '../mcp/client';
import type { PipelineEngine } from '../pipeline/engine';
import type { MonitorScheduler } from '../platform/monitors';
import type { Retention } from '../retention/retention';
import type { UsageSync } from '../usage/usageSync';
import type { Core } from './context';

type Interval = ReturnType<typeof setInterval>;
type Timeout = ReturnType<typeof setTimeout>;

/** Quit: stop the timers and services in order, wait for child processes, then close the database. */
export function wireShutdown(d: {
  core: Core;
  /** Windows stop hiding on close from here on. */
  setQuitting(): void;
  usageSync: UsageSync;
  retention: Retention;
  expiryTimer: Interval;
  discussionSweep: Interval;
  brainBackfillTimer: Timeout;
  digestTimer: Interval;
  digestFirst: Timeout;
  clearThreadsTimer(): void;
  discussions: Discussions;
  agentScheduler: AgentScheduler;
  pipeline: PipelineEngine;
  mcpBridge: McpBridge;
  mcp: McpClients;
  monitors: MonitorScheduler;
  jobs: Jobs;
  orchestrator: Orchestrator;
}): void {
  const { db, procs } = d.core;
  const {
    usageSync,
    expiryTimer,
    discussionSweep,
    brainBackfillTimer,
    digestTimer,
    digestFirst,
    discussions,
    agentScheduler,
    pipeline,
    mcpBridge,
    mcp,
    monitors,
    jobs,
    orchestrator,
  } = d;

  app.on('before-quit', (e) => {
    d.setQuitting();
    usageSync.stop();
    d.retention.stop();
    clearInterval(expiryTimer);
    clearInterval(discussionSweep);
    clearTimeout(brainBackfillTimer);
    clearInterval(digestTimer);
    clearTimeout(digestFirst);
    d.clearThreadsTimer();
    void discussions.sweep(true);
    agentScheduler.stop();
    // Before jobs are cancelled: interrupted pipeline runs resume on the next launch.
    pipeline.shutdown();
    mcpBridge.stop();
    void mcp.stopAll();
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
