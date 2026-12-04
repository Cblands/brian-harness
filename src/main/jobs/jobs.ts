import type { JobInfo, JobKind, NavTarget, ProcessLog } from '@shared/types';
import { errorHint } from '@shared/errorHints';
import type { Repos } from '../db/repos/index';

export const STOPPED = 'Stopped by you';
/** Model and agent jobs that may run at once; the rest wait as Pending. */
export const MAX_CONCURRENT = 3;
const MAX_LOG_CHARS = 4000;
const MAX_LOG_ENTRIES = 2000;

export class JobCancelled extends Error {
  constructor() {
    super(STOPPED);
  }
}

export interface JobHandle {
  readonly id: string;
  readonly signal: AbortSignal;
  /** Resolves when the job gets a slot (immediately when one is free); rejects if stopped while pending. */
  readonly ready: Promise<void>;
  /** Throws JobCancelled when the job was stopped; call between steps. */
  check(): void;
  /** Current step (shown on the PR row and in Processes); also logged. */
  progress(text: string | null): void;
  log(text: string, level?: ProcessLog['level']): void;
  setModel(accountId: string | null, modelId: string | null): void;
  /** Extra teardown for a stop (e.g. abort an orchestrator turn). */
  onCancel(fn: () => void): void;
  /** Records the outcome: stopped if the job was stopped, failed with `error`, else completed. */
  end(outcome?: { error?: string | null }): void;
}

export interface JobStart {
  id: string;
  kind: JobKind;
  prId: string | null;
  title: string;
  detail: string | null;
  target: NavTarget | null;
  /** What Retry in Processes re-runs; omit when the job can't be retried from there. */
  args?: Record<string, unknown> | null;
  accountId?: string | null;
  modelId?: string | null;
  /** false = run at once, outside the concurrency limit (quick GitHub writes). */
  queued?: boolean;
  cancellable?: boolean;
}

interface Entry {
  info: JobInfo;
  controller: AbortController;
  cancels: (() => void)[];
  queued: boolean;
  start: () => void;
  logged: number;
}

/**
 * Background work (PR reviews, comment reviews and their GitHub actions, conflict
 * resolutions): each job is a `processes` row with a log, runs when one of MAX_CONCURRENT
 * slots is free, and can be stopped (its AbortController aborts the model turn or agent).
 */
export class Jobs {
  private readonly active = new Map<string, Entry>();
  private readonly waiting: string[] = [];

  constructor(
    private readonly repos: Pick<Repos, 'processes'>,
    private readonly onChanged: () => void,
    private readonly maxConcurrent = MAX_CONCURRENT,
  ) {}

  private runningQueued(): number {
    return [...this.active.values()].filter((e) => e.queued && e.info.status === 'running').length;
  }

  start(input: JobStart): JobHandle {
    const { repos } = this;
    const row = repos.processes.create({
      id: input.id,
      kind: input.kind,
      prId: input.prId,
      title: input.title,
      detail: input.detail,
      target: input.target,
      args: input.args ?? null,
      accountId: input.accountId ?? null,
      modelId: input.modelId ?? null,
    });
    const controller = new AbortController();
    let resolveReady!: () => void;
    let rejectReady!: (e: unknown) => void;
    const ready = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    ready.catch(() => {}); // callers that never await it must not trip unhandled rejections
    const entry: Entry = {
      info: { ...row, status: 'pending', cancellable: input.cancellable ?? true, stopping: false },
      controller,
      cancels: [],
      queued: input.queued ?? true,
      logged: 0,
      start: () => {
        const startedAt = Date.now();
        entry.info = { ...entry.info, status: 'running', startedAt };
        repos.processes.update(input.id, { status: 'running', startedAt });
        resolveReady();
        this.onChanged();
      },
    };
    this.active.set(input.id, entry);
    const log = (text: string, level: ProcessLog['level'] = 'info') => {
      if (entry.logged >= MAX_LOG_ENTRIES) return;
      entry.logged++;
      if (entry.logged === MAX_LOG_ENTRIES) {
        repos.processes.log(input.id, 'warn', 'Log limit reached; later entries dropped');
        return;
      }
      const t = text.length > MAX_LOG_CHARS ? `${text.slice(0, MAX_LOG_CHARS)}… (${text.length - MAX_LOG_CHARS} more characters)` : text;
      repos.processes.log(input.id, level, t);
    };
    controller.signal.addEventListener('abort', () => {
      if (entry.info.status === 'pending') rejectReady(new JobCancelled());
    });

    if (!entry.queued || this.runningQueued() < this.maxConcurrent) entry.start();
    else {
      this.waiting.push(input.id);
      log(`Queued: ${this.maxConcurrent} jobs are already running`);
      this.onChanged();
    }

    return {
      id: input.id,
      signal: controller.signal,
      ready,
      check: () => {
        if (controller.signal.aborted) throw new JobCancelled();
      },
      progress: (text) => {
        entry.info = { ...entry.info, progress: text };
        repos.processes.update(input.id, { progress: text });
        if (text) log(text);
        this.onChanged();
      },
      log,
      setModel: (accountId, modelId) => {
        entry.info = { ...entry.info, accountId, modelId };
        repos.processes.update(input.id, { accountId, modelId });
      },
      onCancel: (fn) => {
        if (controller.signal.aborted) fn();
        else entry.cancels.push(fn);
      },
      end: (outcome = {}) => {
        if (this.active.get(input.id) !== entry) return;
        this.active.delete(input.id);
        const i = this.waiting.indexOf(input.id);
        if (i >= 0) this.waiting.splice(i, 1);
        const status = controller.signal.aborted ? 'stopped' : outcome.error ? 'failed' : 'completed';
        const errorText = status === 'stopped' ? STOPPED : status === 'failed' ? outcome.error! : null;
        if (status === 'stopped') log(STOPPED, 'warn');
        else if (status === 'failed') {
          log(errorText!, 'error');
          const hint = errorHint(errorText);
          if (hint) log(`How to fix: ${hint}`, 'warn');
        } else log('Completed');
        repos.processes.update(input.id, { status, errorText, progress: null, finishedAt: Date.now() });
        this.startWaiting();
        this.onChanged();
      },
    };
  }

  private startWaiting(): void {
    while (this.waiting.length && this.runningQueued() < this.maxConcurrent) {
      const id = this.waiting.shift()!;
      this.active.get(id)?.start();
    }
  }

  /** Pending and running jobs, oldest first. */
  list(): JobInfo[] {
    return [...this.active.values()].map((j) => j.info).sort((a, b) => a.createdAt - b.createdAt);
  }

  cancel(id: string): boolean {
    const j = this.active.get(id);
    if (!j || !j.info.cancellable) return false;
    if (j.controller.signal.aborted) return true;
    j.info = { ...j.info, stopping: true, progress: 'Stopping…' };
    this.repos.processes.log(id, 'warn', 'Stop requested');
    j.controller.abort();
    for (const fn of j.cancels.splice(0)) {
      try {
        fn();
      } catch {
        // best effort
      }
    }
    // A pending job never started, so nothing else will end it.
    if (j.info.status === 'pending') {
      const i = this.waiting.indexOf(id);
      if (i >= 0) this.waiting.splice(i, 1);
    }
    this.onChanged();
    return true;
  }

  cancelAll(): void {
    for (const id of [...this.active.keys()]) this.cancel(id);
  }
}
