import { z } from 'zod';
import type { DraftReviewComment, PrRow, ReviewDraft } from '@shared/types';
import type { GhPrDetails } from './client';
import { fileTier, numberDiff, splitDiff, type DiffLineMap } from './diff';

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
  lines.push('Each diff line starts with its line number in the new file (`L<n>` for removed lines, numbered in the old file). Cite those numbers.', '');
  lines.push('```diff', included.map((c) => numberDiff(c.text.trimEnd())).join('\n'), '```');
  lines.push('', REVIEW_DRAFT_INSTRUCTIONS);
  return { prompt: lines.join('\n'), truncated, notReviewed };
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
