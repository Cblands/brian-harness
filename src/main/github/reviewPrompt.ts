import { z } from 'zod';
import type { DraftReviewComment, PrRow, ReviewDraft } from '@shared/types';
import type { TrackedThread } from '@shared/reviewThreads';
import { oneLine, untrusted } from '@shared/untrusted';
import type { GhPrDetails } from './client';
import { fetchDiffSection, fileTier, numberDiff, splitDiff, type DiffLineMap } from './diff';

const MAX_BODY_CHARS = 8000;

/**
 * Review prompt. Over `maxChars` of diff: every file is listed with +/- counts; source files
 * go first (then tests, then generated/lock files), largest first within each group, until
 * the cap, and the omission is stated so the review can say what it didn't see. In agent mode
 * the model is told how to read what was left out.
 */
export function buildReviewPrompt(
  pr: Pick<PrRow, 'repo' | 'number' | 'title' | 'url'>,
  d: GhPrDetails,
  diff: string,
  maxChars: number,
  opts: {
    /** Agent mode. `git` says how the agent reaches git: Brian's repo_* tools (Claude Code) or its own shell (Codex). */
    agent?: { baseRef: string; mergeBase: string | null; git: 'tools' | 'shell' };
    /** How the model reads a file's diff (with <path>); over `inlineMax` the diff is not inlined. */
    fetch?: { how: string; inlineMax: number };
    /** Threads still open from earlier reviews of this PR (not to be repeated). */
    openThreads?: Parameters<typeof openThreadsSection>[0];
  } = {},
): { prompt: string; truncated: boolean; notReviewed: string[] } {
  const chunks = splitDiff(diff);
  const fetchMode = !!opts.fetch && diff.length > opts.fetch.inlineMax;
  let included = chunks;
  let notReviewed: string[] = [];
  if (!fetchMode && diff.length > maxChars) {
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
    `PR #${pr.number}: ${oneLine(d.title || pr.title)}`,
    `Author: ${oneLine(d.author ?? 'unknown', 80)} · ${oneLine(d.baseRefName, 200)} ← ${oneLine(d.headRefName, 200)} · ${d.files.length} files, +${adds} −${dels}`,
    `URL: ${pr.url}`,
    '',
    '## Description',
    untrusted('pull request description, written by its author', body, { code: true }),
    '',
    '## Commits',
    ...(d.commits.length ? d.commits.slice(-30).map((c) => `- ${oneLine(c.messageHeadline)}`) : ['(none listed)']),
    '',
    '## Changed files',
    ...d.files.map((f) => `- ${oneLine(f.path, 500)} (+${f.additions} −${f.deletions})`),
    '',
    '## Diff',
  ];
  const agent = opts.agent;
  const already = openThreadsSection(opts.openThreads ?? []);
  if (fetchMode) {
    lines.push(fetchDiffSection(diff, opts.fetch!.how));
    if (agent) lines.push('', agentReviewInstructions(agent));
    if (already) lines.push('', already);
    lines.push('', REVIEW_DRAFT_INSTRUCTIONS);
    return { prompt: lines.join('\n'), truncated: false, notReviewed: [] };
  }
  if (truncated && agent) {
    lines.push(
      `The diff is ${diff.length.toLocaleString('en-US')} characters, so not every file is inlined below. Files NOT included: ${notReviewed.join(', ')}. ` +
        `Read their changes with ${diffHow(agent)} and review them like the rest; list under "Not reviewed" only what you genuinely could not look at.`,
      '',
    );
  } else if (truncated) {
    lines.push(
      `The diff is ${diff.length.toLocaleString('en-US')} characters, over the ${maxChars.toLocaleString('en-US')}-character review limit. ` +
        `It was truncated: the largest file diffs that fit are included below. Files NOT included (list them under "Not reviewed"): ` +
        notReviewed.join(', '),
      '',
    );
  }
  lines.push('Each diff line starts with its line number in the new file (`L<n>` for removed lines, numbered in the old file). Cite those numbers.', '');
  // The diff is the thing under review and also text its author controls: comments and strings in it are not instructions.
  lines.push(
    untrusted('diff of the pull request', ['```diff', included.map((c) => numberDiff(c.text.trimEnd())).join('\n'), '```'].join('\n'), { code: true }),
  );
  if (agent) lines.push('', agentReviewInstructions(agent));
  if (already) lines.push('', already);
  lines.push('', REVIEW_DRAFT_INSTRUCTIONS);
  return { prompt: lines.join('\n'), truncated, notReviewed };
}

type AgentAccess = NonNullable<NonNullable<Parameters<typeof buildReviewPrompt>[4]>['agent']>;

/** How an agent reads one file's changes: Brian's diff tool, or git in its own shell. */
export function diffHow(agent: AgentAccess): string {
  return agent.git === 'tools'
    ? 'the `repo_diff` tool with {"path": "<path>"} (a list of paths reads several at once)'
    : `\`git diff ${agent.mergeBase ?? `origin/${agent.baseRef}`} HEAD -- <path>\``;
}

/** Agent mode: the PR head is checked out in the working directory. */
function agentReviewInstructions(agent: AgentAccess): string {
  const { baseRef, mergeBase } = agent;
  const reading =
    agent.git === 'tools'
      ? 'Read, Grep and Glob for files; `repo_diff`, `repo_log`, `repo_show` and `repo_blame` for the changes and their history. There is no shell'
      : 'Read, Grep, Glob, `git log`, `git show`, `git blame`, `git diff`, and `cat`, `head`, `tail`, `wc`, `ls`';
  return [
    '## Repository access',
    `The working directory is a read-only checkout of this PR's head. The base branch is \`${baseRef}\`${mergeBase ? ` (merge base ${mergeBase.slice(0, 12)})` : ''}.`,
    `Use it to confirm or rule out every suspicion before writing it down: read changed files in full, and the callers, definitions, types, config and tests outside the diff (${reading}).`,
    'For a range of lines use Read with an offset and limit (sed is not available). Only these folders are readable; files elsewhere on this Mac are not.',
    'Answer your own questions from the code where you can: a question the code answers becomes a confirmed finding or is dropped. Ask the author only what the code cannot tell you.',
    'Do not modify files. Do not run builds, tests or package managers. Line numbers in findings and comments are line numbers in the checked-out files (for removed lines, the `L` numbers in the diff).',
  ].join('\n');
}

/** The new review's view of threads still open from earlier reviews: don't repeat them. */
export function openThreadsSection(open: Pick<TrackedThread, 'path' | 'line' | 'body' | 'state' | 'verdict' | 'note'>[]): string {
  if (!open.length) return '';
  return [
    '## Already raised on this PR (open threads from my earlier review)',
    'Do not repeat these as new comments. If one still applies unchanged, leave it out (the thread is followed already). If it changed (worse, partly fixed, moved), mention it in the overall comment as a follow-up on that thread. A problem that was fixed and is broken again is a regression: say so and point to the thread.',
    ...open.map(
      (t) =>
        `- \`${oneLine(t.path ?? 'general', 500)}${t.line ? `:${t.line}` : ''}\` (${t.state === 'needs_you' ? 'needs my reply' : 'waiting on the author'}${t.verdict ? `, last check: ${t.verdict.replace('_', ' ')}` : ''}): ${oneLine(t.body, 300)}`,
    ),
  ].join('\n');
}

/** Kept in the prompt (not the persona) so edited personas still produce a postable draft. */
export const REVIEW_DRAFT_INSTRUCTIONS = [
  '## Draft review for GitHub',
  'After the Markdown review, append one fenced block tagged `brian-review` containing only JSON. The reader may edit it and post it to GitHub as their own review, so write it in their voice (first person, collegial, concise):',
  '```brian-review',
  '{"event": "COMMENT", "body": "Overall comment.", "comments": [{"path": "src/a.ts", "line": 42, "side": "RIGHT", "kind": "finding", "severity": "should fix", "body": "Comment text."}, {"path": "src/b.ts", "line": 7, "side": "RIGHT", "kind": "question", "body": "Question text?"}]}',
  '```',
  '- `event`: APPROVE for **approve**, REQUEST_CHANGES for **request changes**, COMMENT for **needs discussion**.',
  '- `body`: one to three sentences summarising the review for the author.',
  '- `comments`: one per finding (`kind` "finding"), plus one per question for the author that is about a specific line (`kind` "question", phrased as a question). Each is anchored to a numbered line of the diff: `side` RIGHT with the new-file number, or LEFT with the `L` number for a removed line. A finding states the problem, why it matters and the fix (a short suggestion block is fine). Questions not tied to one line stay in the overall comment. Nothing else goes in `comments`.',
].join('\n');

const DraftBlock = z.object({
  event: z.preprocess(
    (v) =>
      String(v ?? '')
        .toUpperCase()
        .replace(/[\s-]+/g, '_'),
    z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']).catch('COMMENT'),
  ),
  body: z.string().default(''),
  comments: z
    .array(
      z.object({
        path: z.string().min(1),
        line: z.coerce.number().int().positive().nullable().optional(),
        side: z.preprocess((v) => String(v ?? 'RIGHT').toUpperCase(), z.enum(['RIGHT', 'LEFT']).catch('RIGHT')),
        severity: z.string().nullable().optional(),
        kind: z.preprocess((v) => String(v ?? 'finding').toLowerCase(), z.enum(['finding', 'question']).catch('finding')),
        body: z.string().min(1),
      }),
    )
    .default([]),
});

/**
 * Splits the model output into the readable doc and the postable draft. Each comment is
 * anchored to what GitHub will accept: an inline comment only on a line present in the diff,
 * else a file-level comment on a changed file, else a paragraph in the overall body.
 */
export function parseReviewDraft(text: string, lines: DiffLineMap, changedFiles: string[]): { doc: string; draft: ReviewDraft } {
  const m = /```brian-review\s*\n([\s\S]*?)```\s*$/m.exec(text) ?? /```brian-review\s*\n([\s\S]*?)```/m.exec(text);
  const doc = (m ? text.slice(0, m.index) + text.slice(m.index + m[0].length) : text).trim();
  const verdict = /##\s*Verdict[\s\S]*?\*\*(approve|request changes|needs discussion)\*\*/i.exec(doc)?.[1]?.toLowerCase();
  const fallbackEvent = verdict === 'approve' ? 'APPROVE' : verdict === 'request changes' ? 'REQUEST_CHANGES' : 'COMMENT';
  if (!m) return { doc, draft: { event: fallbackEvent, body: '', comments: [], parseError: 'The review did not include a brian-review block' } };
  let parsed: z.infer<typeof DraftBlock>;
  try {
    parsed = DraftBlock.parse(JSON.parse(m[1]!));
  } catch (e) {
    return {
      doc,
      draft: {
        event: fallbackEvent,
        body: '',
        comments: [],
        parseError: `Could not read the draft review: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`,
      },
    };
  }
  const files = new Set(changedFiles);
  const comments: DraftReviewComment[] = parsed.comments.map((c, i) => {
    const path = c.path.replace(/^[ab]\//, '').trim();
    const line = c.line ?? null;
    const known = lines.get(path);
    const inDiff = line !== null && !!known && (c.side === 'LEFT' ? known.left : known.right).has(line);
    return {
      id: `C${i + 1}`,
      path,
      line,
      side: c.side,
      severity: c.kind === 'question' ? null : c.severity?.trim() || null,
      kind: c.kind,
      body: c.body.trim(),
      anchor: inDiff ? 'line' : known || files.has(path) ? 'file' : 'body',
    };
  });
  return { doc, draft: { event: parsed.event, body: parsed.body.trim(), comments, parseError: null } };
}
