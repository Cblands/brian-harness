import type { Message, ReviewEffort } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { JobHandle } from '../jobs/jobs';

const label = (repos: Pick<Repos, 'accounts'>, id: string | null) => (id ? (repos.accounts.get(id)?.label ?? 'deleted account') : 'auto');

/** The account/model a turn is about to use, as chosen (auto = the orchestrator's policy). */
export function logTurnStart(job: JobHandle, repos: Pick<Repos, 'accounts'>, accountId: string | null, modelId: string | null, promptChars: number): void {
  job.setModel(accountId, modelId);
  job.log(`Sending ${promptChars.toLocaleString('en-US')} characters to ${label(repos, accountId)} · ${modelId ?? 'default model'}`);
}

/** Every account the orchestrator skipped or tried (with failover reasons), then the outcome. */
export function logTurnResult(job: JobHandle, repos: Pick<Repos, 'accounts'>, message: Message, outputChars: number): void {
  for (const s of message.meta.skipped ?? []) job.log(`Skipped ${label(repos, s.accountId)}: ${s.reason}`, 'warn');
  for (const a of message.meta.attempts ?? []) {
    job.log(
      `Attempt on ${label(repos, a.accountId)} · ${a.modelId ?? 'default model'}: ${a.outcome}${a.detail ? ` (${a.detail})` : ''}`,
      a.outcome === 'ok' ? 'info' : 'warn',
    );
  }
  job.setModel(message.accountId, message.meta.servedModel ?? message.modelId);
  if (message.status === 'complete')
    job.log(`Model replied: ${outputChars.toLocaleString('en-US')} characters (${message.meta.servedModel ?? message.modelId ?? 'model'})`);
}

/** The --effort to pass Claude Code ('default' = let the CLI decide). */
export function effortArg(e: ReviewEffort): string | null {
  return e === 'default' ? null : e;
}

/** One line per agent tool call for the process log: the path, pattern or command. */
export function toolSummary(input: unknown, cwd?: string): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const v = i.file_path ?? i.path ?? i.pattern ?? i.command ?? i.notebook_path;
  // Paths inside the worktree read better relative to it.
  const s = typeof v === 'string' ? (cwd ? v.split(`${cwd}/`).join('').split(cwd).join('.') : v) : '';
  return s.length > 300 ? `${s.slice(0, 300)}…` : s;
}
