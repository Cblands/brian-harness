import type { CommentActionKind, PrRow, ReviewThread } from './types';

export const ACTION_LABEL: Record<CommentActionKind, string> = {
  reply: 'Reply only',
  reply_and_resolve: 'Reply and resolve',
  resolve: 'Resolve (no reply)',
  change_code: 'Code change',
  none: 'No action',
};

export interface PromptThread {
  label: string;
  thread: ReviewThread;
  kind: CommentActionKind;
  rationale: string;
  reply: string;
}

const MAX_HUNK_LINES = 30;

/**
 * A self-contained prompt for a coding agent working in the user's own checkout: validate
 * each review comment against the code, change code only where the comment holds, and
 * report per thread with a reply to post. Built from the comment review, so it needs no
 * model call. Stopgap until Brian runs this itself.
 */
export function buildFixPrompt(pr: Pick<PrRow, 'repo' | 'number' | 'title' | 'url' | 'headRef' | 'baseRef'>, threads: PromptThread[]): string {
  // Code changes first: they're the reason to hand this to an agent.
  const ordered = [...threads].sort((a, b) => Number(b.kind === 'change_code') - Number(a.kind === 'change_code'));
  const branch = pr.headRef ?? 'the PR branch';
  const lines: string[] = [
    `Review comments on pull request ${pr.repo}#${pr.number} ("${pr.title}", ${pr.url}) need to be addressed on branch \`${branch}\`${pr.baseRef ? ` (base \`${pr.baseRef}\`)` : ''}.`,
    '',
    `Work in a local checkout of ${pr.repo} on \`${branch}\` with the latest commits (for example \`git fetch origin && git switch ${branch} && git pull --ff-only\`). If there are uncommitted changes, stop and tell me.`,
    '',
    'For each thread below:',
    "1. Read the reviewer's comment and the code it points at. The code may have moved since the comment was written: find where it is now.",
    '2. Decide whether the comment is right. Check it against the code (callers, types, tests) instead of assuming either way. The suggested handling comes from an earlier automated pass and can be wrong.',
    '3. If it is right and needs a code change, make the smallest change that fully addresses it, following the conventions of the surrounding code, and add or update tests where the change warrants it. If it is wrong, already handled, or only needs an answer, change nothing and say why.',
    '',
    'Do not make unrelated changes or refactors. Run the tests and linters that cover what you changed and fix what you broke. Do not commit or push.',
    '',
    'When you are done, reply with one section per thread (in the order below):',
    '- **T<n> · path:line**: Changed (files and what) / No change (why).',
    '- **Reply**: a short reply I can post on the thread, in the first person, saying what was done or why not.',
    'End with the list of files you changed and the test commands you ran with their results.',
    '',
    '## Threads',
  ];
  for (const t of ordered) {
    const where = `${t.thread.path ?? '(general comment)'}${t.thread.line ? `:${t.thread.line}` : ''}`;
    lines.push('', `### ${t.label} · ${where}${t.thread.isOutdated ? ' (outdated: the code changed after this comment)' : ''}`);
    const link = t.thread.comments[0]?.url;
    if (link) lines.push(`Thread: ${link}`);
    for (const c of t.thread.comments) {
      lines.push(
        '',
        `**${c.author ?? 'someone'}:**`,
        ...c.body
          .trim()
          .split('\n')
          .map((l) => `> ${l}`),
      );
    }
    if (t.thread.diffHunk) {
      const hunk = t.thread.diffHunk.split('\n');
      const shown = hunk.length > MAX_HUNK_LINES ? hunk.slice(-MAX_HUNK_LINES) : hunk;
      lines.push('', 'Code at the time of the comment:', '```diff', ...shown, '```');
    }
    lines.push('', `Suggested handling: **${ACTION_LABEL[t.kind]}**${t.rationale.trim() ? `: ${t.rationale.trim()}` : ''}`);
    if (t.reply.trim() && t.kind !== 'resolve' && t.kind !== 'none') lines.push(`Draft reply: "${t.reply.trim()}"`);
  }
  return lines.join('\n');
}
