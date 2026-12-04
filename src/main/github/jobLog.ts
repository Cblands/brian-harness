import type { ReviewEffort } from '@shared/types';

/** The --effort to pass Claude Code ('default' = let the CLI decide). */
export function effortArg(e: ReviewEffort): string | null {
  return e === 'default' ? null : e;
}
