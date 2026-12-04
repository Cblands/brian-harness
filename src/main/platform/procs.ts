import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';

const KILL_GRACE_MS = 2000;

/**
 * Tracks every CLI subprocess so abort and app quit leave no orphans. Children are
 * spawned in their own process group (detached) and signalled as a group, which also
 * reaches any grandchildren a CLI starts.
 */
export class ProcessRegistry {
  private readonly live = new Set<ChildProcessWithoutNullStreams>();

  spawn(command: string, args: string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams {
    const child = spawn(command, args, { ...options, detached: true, stdio: 'pipe' });
    this.live.add(child);
    const forget = () => this.live.delete(child);
    child.once('exit', forget);
    child.once('error', forget);
    return child;
  }

  /** SIGTERM the group, then SIGKILL after a grace period. Resolves once the child exited. */
  kill(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return Promise.resolve();
    const pid = child.pid;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        signalGroup(pid, 'SIGKILL');
        resolve();
      }, KILL_GRACE_MS);
      child.once('exit', () => {
        clearTimeout(timer);
        // The leader exited; make sure nothing else in its group lingers.
        signalGroup(pid, 'SIGKILL');
        resolve();
      });
      signalGroup(pid, 'SIGTERM');
    });
  }

  async killAll(): Promise<void> {
    await Promise.all([...this.live].map((c) => this.kill(c)));
  }

  /** Synchronous last resort for process 'exit' handlers. */
  killAllSync(): void {
    for (const c of this.live) if (c.pid !== undefined) signalGroup(c.pid, 'SIGKILL');
  }

  pids(): number[] {
    return [...this.live].map((c) => c.pid).filter((p): p is number => p !== undefined);
  }

  get size(): number {
    return this.live.size;
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}
