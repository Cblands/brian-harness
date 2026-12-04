import type { StreamEvent } from '@shared/types';
import type { ProcessRegistry } from '../platform/procs';

export const isTerminal = (e: StreamEvent) => e.type === 'done' || e.type === 'error' || e.type === 'rate_limited';

export interface NdjsonRun {
  procs: ProcessRegistry;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdin: string;
  signal: AbortSignal;
  /** Maps one parsed JSON line to zero or more events. Unknown shapes should map to []. */
  onLine(obj: unknown): StreamEvent[];
  /** Called when the process exits without a terminal event having been produced. */
  onExit(code: number | null, stderrTail: string): StreamEvent;
}

/**
 * Spawns a CLI that writes NDJSON to stdout and yields mapped events. Guarantees exactly one
 * terminal event (done | error | rate_limited) and that the child is gone when it returns.
 */
export async function* runNdjson(run: NdjsonRun): AsyncGenerator<StreamEvent> {
  if (run.signal.aborted) {
    yield { type: 'error', kind: 'aborted', message: 'Aborted' };
    return;
  }
  const queue: StreamEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  const push = (events: StreamEvent[]) => {
    if (finished) return;
    for (const e of events) {
      queue.push(e);
      if (isTerminal(e)) {
        finished = true;
        break;
      }
    }
    wake?.();
  };

  const child = run.procs.spawn(run.command, run.args, { cwd: run.cwd, env: run.env });
  let stderr = '';
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        continue; // Non-JSON noise (warnings) is ignored; schema drift is handled by onLine.
      }
      push(run.onLine(obj));
    }
  });
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.on('error', (err) => push([{ type: 'error', kind: 'unavailable', message: `Failed to start ${run.command}: ${err.message}` }]));
  child.on('close', (code) => push([run.onExit(code, stderr.trim())]));
  const onAbort = () => push([{ type: 'error', kind: 'aborted', message: 'Aborted' }]);
  run.signal.addEventListener('abort', onAbort, { once: true });

  child.stdin.on('error', () => {
    /* EPIPE if the CLI exits before reading stdin; surfaced via exit code instead. */
  });
  child.stdin.end(run.stdin);

  try {
    for (;;) {
      while (queue.length) {
        const e = queue.shift()!;
        yield e;
        if (isTerminal(e)) return;
      }
      await new Promise<void>((r) => (wake = r));
      wake = null;
    }
  } finally {
    run.signal.removeEventListener('abort', onAbort);
    finished = true;
    await run.procs.kill(child);
  }
}
