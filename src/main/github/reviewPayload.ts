import type { ReviewDraft, ReviewEvent } from '@shared/types';
import type { GhReviewPayload } from './client';
import type { PostedComment } from './reviewThreads';

export interface ReviewPostSelection {
  event: ReviewEvent;
  body: string;
  /**
   * Comments to include (by draft id), with the user's edited text. `replyTo` (a tracked thread
   * id): it repeats an open thread from an earlier review, so it is posted as a reply there.
   */
  comments: { id: string; body: string; replyTo?: string }[];
}

/** What becomes a GitHub thread when the review is posted (line and file comments, not replies). */
export function postedComments(draft: ReviewDraft, sel: ReviewPostSelection): PostedComment[] {
  const out: PostedComment[] = [];
  for (const s of sel.comments) {
    const c = draft.comments.find((x) => x.id === s.id);
    const body = s.body.trim();
    if (!c || !body || s.replyTo) continue;
    if (c.anchor === 'line' && c.line !== null)
      out.push({ draftCommentId: c.id, path: c.path, line: c.line, body, severity: c.severity, kind: c.kind ?? 'finding' });
    else if (c.anchor === 'file')
      out.push({
        draftCommentId: c.id,
        path: c.path,
        line: c.line,
        body: c.line ? `**Line ${c.line}:** ${body}` : body,
        severity: c.severity,
        kind: c.kind ?? 'finding',
      });
  }
  return out;
}

/** The REST payload for a selection of a draft. PENDING omits `event` (unsubmitted review). */
export function buildReviewPayload(draft: ReviewDraft, sel: ReviewPostSelection, headSha: string | null): GhReviewPayload {
  const extra: string[] = [];
  const comments: GhReviewPayload['comments'] = [];
  for (const s of sel.comments) {
    const c = draft.comments.find((x) => x.id === s.id);
    const body = s.body.trim();
    if (!c || !body || s.replyTo) continue;
    if (c.anchor === 'line' && c.line !== null) comments.push({ path: c.path, line: c.line, side: c.side, body });
    else if (c.anchor === 'file') comments.push({ path: c.path, subject_type: 'file', body: c.line ? `**Line ${c.line}:** ${body}` : body });
    else extra.push(`**${c.path}${c.line ? `:${c.line}` : ''}:** ${body}`);
  }
  const body = [sel.body.trim(), ...extra].filter(Boolean).join('\n\n');
  return {
    ...(headSha ? { commit_id: headSha } : {}),
    body,
    ...(sel.event === 'PENDING' ? {} : { event: sel.event }),
    comments,
  };
}
