import type { SourceHealth } from '@shared/oncall';
import type { ToolDef } from '../../tools/registry';

/** Tool results are cut here, with a note, so one noisy log group can't flood a model turn. */
export const LOG_RESULT_CHARS = 20_000;

export function truncateResult(text: string, max = LOG_RESULT_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… (truncated: ${text.length - max} more characters; narrow the time window, pattern or query)`;
}

export interface SourceHealthInfo {
  health: SourceHealth;
  detail: string | null;
}

/**
 * Where investigations read evidence from: CloudWatch, New Relic, and
 * OpsGenie's own notes and logs. Every tool a source offers is read-only.
 */
export interface LogSource {
  readonly id: string;
  /** One line for prompts and Settings: what this source can read. */
  describe(): string;
  tools(): ToolDef<never>[];
  health(): SourceHealthInfo;
  /** Resolves once the source knows what it can do (e.g. the AWS CLI was looked up). */
  ready?(): Promise<void>;
  /** Tool-name prefixes this source replaces in investigations while it works (aws_cli over cw_*). */
  supersedes?(): string[];
}

/** A credential problem the user fixes outside Brian (e.g. `aws sso login`). Tool calls return it as text. */
export class NeedsLoginError extends Error {
  constructor(
    message: string,
    readonly fix: { command: string; profile: string },
  ) {
    super(message);
  }
}
