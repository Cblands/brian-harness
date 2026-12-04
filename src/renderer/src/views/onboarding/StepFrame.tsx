import type { ReactNode } from 'react';

/** The frame around the current step: title, Connected chip, Finish setup, "why", the step, and the footer buttons. */
export function StepFrame({
  title,
  why,
  connected,
  first,
  last,
  onFinish,
  onBack,
  onSkip,
  onContinue,
  children,
}: {
  title: string;
  why: string;
  /** What this step has connected (the chip next to the title), if anything. */
  connected: string | null | undefined;
  /** The first step has no Back. */
  first: boolean;
  /** The last step ends with "Open the Inbox" instead of Skip and Continue. */
  last: boolean;
  onFinish(): void;
  onBack(): void;
  onSkip(): void;
  onContinue(): void;
  children: ReactNode;
}) {
  return (
    <section className="ob-main">
      <div className="row">
        <h1 style={{ margin: 0 }}>{title}</h1>
        {connected && (
          <span className="chip ok" data-testid="ob-connected">
            Connected · {connected}
          </span>
        )}
        <span className="spacer" />
        <button onClick={onFinish} data-testid="finish-setup">
          Finish setup
        </button>
      </div>
      <details className="ob-why">
        <summary className="muted small">Why this matters</summary>
        <span className="small">{why}</span>
      </details>
      <div className="ob-body stack">{children}</div>
      <div className="ob-footer row">
        <button disabled={first} onClick={onBack}>
          Back
        </button>
        <span className="spacer" />
        {last ? (
          <button className="primary" onClick={onFinish}>
            Open the Inbox
          </button>
        ) : (
          <>
            <button onClick={onSkip}>Skip for now</button>
            <button className="primary" onClick={onContinue}>
              Continue
            </button>
          </>
        )}
      </div>
    </section>
  );
}
