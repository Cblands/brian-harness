import type { ReviewDraft, ReviewEvent } from '@shared/types';
import type { GhReviewPayload } from './client';

export interface ReviewPostSelection {
  event: ReviewEvent;
  body: string;
  /** Comments to include (by draft id), with the user's edited text. */
  comments: { id: string; body: string }[];
}

/** The REST payload for a selection of a draft. PENDING omits `event` (unsubmitted review). */
export function buildReviewPayload(draft: ReviewDraft, sel: ReviewPostSelection, headSha: string | null): GhReviewPayload {
  const extra: string[] = [];
  const comments: GhReviewPayload['comments'] = [];
  for (const s of sel.comments) {
    const c = draft.comments.find((x) => x.id === s.id);
    const body = s.body.trim();
    if (!c || !body) continue;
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
