import type { PrRow } from '@shared/types';
import type { GhPrDetails } from './client';
import { fileTier, splitDiff } from './diff';

const MAX_BODY_CHARS = 8000;

/**
 * Review prompt. Over `maxChars` of diff: every file is listed with +/- counts; source files
 * go first (then tests, then generated/lock files), largest first within each group, until
 * the cap, and the omission is stated so the review can say what it didn't see.
 */
export function buildReviewPrompt(
  pr: Pick<PrRow, 'repo' | 'number' | 'title' | 'url'>,
  d: GhPrDetails,
  diff: string,
  maxChars: number,
): { prompt: string; truncated: boolean; notReviewed: string[] } {
  const chunks = splitDiff(diff);
  let included = chunks;
  let notReviewed: string[] = [];
  if (diff.length > maxChars) {
    included = [];
    let used = 0;
    for (const c of [...chunks].sort((a, b) => fileTier(a.path) - fileTier(b.path) || b.changes - a.changes)) {
      if (used + c.text.length <= maxChars) {
        included.push(c);
        used += c.text.length;
      } else notReviewed.push(c.path);
    }
    // Keep the original file order for readability.
    included.sort((a, b) => chunks.indexOf(a) - chunks.indexOf(b));
    notReviewed = chunks.filter((c) => notReviewed.includes(c.path)).map((c) => c.path);
  }
  const truncated = notReviewed.length > 0;
  const adds = d.files.reduce((n, f) => n + f.additions, 0);
  const dels = d.files.reduce((n, f) => n + f.deletions, 0);
  const body = (d.body || '(no description)').slice(0, MAX_BODY_CHARS);
  const lines = [
    'Review this pull request.',
    '',
    `Repository: ${pr.repo}`,
    `PR #${pr.number}: ${d.title || pr.title}`,
    `Author: ${d.author ?? 'unknown'} · ${d.baseRefName} ← ${d.headRefName} · ${d.files.length} files, +${adds} −${dels}`,
    `URL: ${pr.url}`,
    '',
    '## Description',
    body,
    '',
    '## Commits',
    ...(d.commits.length ? d.commits.slice(-30).map((c) => `- ${c.messageHeadline}`) : ['(none listed)']),
    '',
    '## Changed files',
    ...d.files.map((f) => `- ${f.path} (+${f.additions} −${f.deletions})`),
    '',
    '## Diff',
  ];
  if (truncated) {
    lines.push(
      `The diff is ${diff.length.toLocaleString('en-US')} characters, over the ${maxChars.toLocaleString('en-US')}-character review limit. ` +
        `It was truncated: the largest file diffs that fit are included below. Files NOT included (list them under "Not reviewed"): ` +
        notReviewed.join(', '),
      '',
    );
  }
  lines.push('```diff', included.map((c) => c.text.trimEnd()).join('\n'), '```');
  return { prompt: lines.join('\n'), truncated, notReviewed };
}
