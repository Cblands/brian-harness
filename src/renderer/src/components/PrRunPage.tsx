import type { ReactNode } from 'react';

/**
 * The page shell of a run on one PR (a review): the link back
 * to Pull requests, the title linking to the PR, the line of run facts, then the page's own cards.
 */
export function PrRunPage({
  onBack,
  pr,
  fallbackTitle,
  meta,
  children,
}: {
  onBack(): void;
  pr: { url: string; repo: string; number: number; title: string } | null;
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
      <div className="row">
        {back}
        <span className="spacer" />
      </div>
      <h1 style={{ marginTop: 8 }}>
        {pr ? (
          <a href={pr.url} target="_blank" rel="noreferrer">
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

/** "Reviewing…", a row inside the page's card. */
export function RunProgress({ text }: { text: string }) {
  return (
    <div className="row">
      <span className="muted cursor">{text}</span>
    </div>
  );
}
