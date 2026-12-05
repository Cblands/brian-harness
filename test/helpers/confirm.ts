import type { Confirm, Confirmation } from '../../src/main/platform/confirm';

/** Stands in for the main-process dialog: records each question and answers `answer.yes` (yes unless a test changes it). */
export function recordingConfirm(): { confirm: Confirm; asked: Confirmation[]; answer: { yes: boolean } } {
  const asked: Confirmation[] = [];
  const answer = { yes: true };
  return { confirm: async (c) => (asked.push(c), answer.yes), asked, answer };
}

/** A dialog that always answers yes, for tests that are not about the question. */
export const yes: Confirm = async () => true;
