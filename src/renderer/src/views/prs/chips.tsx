import type { PrListItem } from '@shared/types';
import { mergeBadge } from '@shared/mergeBadge';
import { startConflicts } from './actions';
import { ReviewChip } from './ReviewChip';

export function Badges({ p, mine }: { p: PrListItem; mine: boolean }) {
  const merge = mergeBadge(p);
  const resolving = p.latestConflictResolution?.status === 'running';
  return (
    <span className="row wrap" style={{ gap: 4 }}>
      {p.reviewDecision && <ReviewChip p={p} />}
      {p.myReviewRequested && <span className="chip accent">requested</span>}
      {p.isDraft && <span className="chip">draft</span>}
      {p.ciState && <span className={`chip ${p.ciState === 'pass' ? 'ok' : p.ciState === 'fail' ? 'danger' : 'warn'}`}>CI {p.ciState}</span>}
      {merge &&
        (merge.conflicts && mine && !resolving ? (
          <button
            className="chip danger"
            title="Merge conflicts: click to have Claude resolve them locally (nothing is pushed until you review)"
            onClick={() => startConflicts(p)}
          >
            conflicts
          </button>
        ) : (
          <span className={`chip ${merge.tone === 'ok' ? 'ok' : merge.tone === 'bad' ? 'danger' : merge.tone === 'warn' ? 'warn' : ''}`} title={merge.title}>
            {resolving ? 'conflicts · resolving' : merge.label}
          </span>
        ))}
    </span>
  );
}
