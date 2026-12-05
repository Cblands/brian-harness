import type { PrListItem } from '@shared/types';
import { mergeBadge } from '@shared/mergeBadge';
import { useData } from '../../stores/data';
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

/** Review follow-up on a PR I reviewed: threads that need me, all settled (ready to approve), or followed. */
export function FollowUpChip({ prId, f }: { prId: string; f: NonNullable<PrListItem['followUp']> }) {
  const { navigate } = useData('navigate');
  const label = f.needsYou ? `💬 ${f.needsYou}` : f.ready ? '✓ ready to approve' : '💬 followed';
  const title = f.needsYou
    ? `${f.needsYou} thread${f.needsYou === 1 ? '' : 's'} from your review need you`
    : f.ready
      ? 'Every thread from your review is settled'
      : `${f.tracked} thread${f.tracked === 1 ? '' : 's'} from your review, waiting on the author`;
  return (
    <button
      className={`chip${f.needsYou ? ' warn' : f.ready ? ' ok' : ''}`}
      style={{ marginLeft: 4, cursor: 'pointer' }}
      title={title}
      data-testid="followup-chip"
      onClick={() => navigate({ view: 'prThreads', prId })}
    >
      {label}
    </button>
  );
}
