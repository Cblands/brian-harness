import type { ReactNode } from 'react';
import type { JobInfo } from '@shared/types';
import { StopButton } from './Jobs';

/**
 * The page shell of a run on one PR (review, comment review, conflict resolution): the link back
 * to Pull requests, the title linking to the PR, the line of run facts, then the page's own cards.
 */
export function PrRunPage({
  onBack,
  bareBack,
  actions,
  pr,
  titlePrefix,
  fallbackTitle,
  meta,
  children,
}: {
  onBack(): void;
  /** The back link alone, without the row that also holds `actions` (conflict resolution). */
  bareBack?: boolean;
  /** Right of the back link (the Discuss button). */
  actions?: ReactNode;
  pr: { url: string; repo: string; number: number; title: string } | null;
  /** Before "repo#number: title" in the link, e.g. "Comments on ". */
  titlePrefix?: string;
  /** The title when the PR is no longer known. */
  fallbackTitle: string;
  /** The muted line under the title: when, account, model, and the run's own chips. */
  meta: ReactNode;
  children: ReactNode;
}) {
  const back = (
    <button className="link" onClick={onBack}>
      ← Pull requests
    </button>
  );
  return (
    <div className="page">
      {bareBack ? (
        back
      ) : (
        <div className="row">
          {back}
          <span className="spacer" />
          {actions}
        </div>
      )}
      <h1 style={{ marginTop: 8 }}>
        {pr ? (
          <a href={pr.url} target="_blank" rel="noreferrer">
            {titlePrefix}
            {pr.repo}#{pr.number}: {pr.title}
          </a>
        ) : (
          fallbackTitle
        )}
      </h1>
      <div className="row wrap small muted">{meta}</div>
      {children}
    </div>
  );
}

/** "Reviewing…" with the job's Stop button: a card of its own, or (`card` false) a row inside one. */
export function RunProgress({ text, job, stopLabel, card }: { text: string; job: JobInfo | null; stopLabel?: string; card: boolean }) {
  return (
    <div className={card ? 'card row' : 'row'} style={card ? { marginTop: 16 } : undefined}>
      <span className="muted cursor">{text}</span>
      <span className="spacer" />
      <StopButton job={job} label={stopLabel} />
    </div>
  );
}
