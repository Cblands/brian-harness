import type { PrListItem } from '@shared/types';
import { ReviewChip } from './ReviewChip';

export function Badges({ p }: { p: PrListItem }) {
  return (
    <span className="row wrap" style={{ gap: 4 }}>
      {p.reviewDecision && <ReviewChip p={p} />}
      {p.myReviewRequested && <span className="chip accent">requested</span>}
      {p.isDraft && <span className="chip">draft</span>}
      {p.ciState && <span className={`chip ${p.ciState === 'pass' ? 'ok' : p.ciState === 'fail' ? 'danger' : 'warn'}`}>CI {p.ciState}</span>}
    </span>
  );
}
