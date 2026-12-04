import type { ReactNode } from 'react';
import { errorHint } from '@shared/errorHints';

/** "Reviewing…" while a review runs. */
export function RunningLine({ text }: { text: string }) {
  return (
    <div className="act-line">
      <span className="act-text muted cursor" title={text}>
        {text}
      </span>
    </div>
  );
}

/** "Review failed", with the error and how to fix it on hover. */
export function FailedLine({ what, error }: { what: string; error: string | null }) {
  const hint = errorHint(error);
  return (
    <div className="act-line" title={[error, hint && `How to fix: ${hint}`].filter(Boolean).join('\n')}>
      <span className="act-text" style={{ color: 'var(--danger)' }}>
        {what} failed
      </span>
    </div>
  );
}

export function LinkLine({ children, onClick }: { children: ReactNode; onClick(): void }) {
  return (
    <div className="act-line">
      <button className="link act-text" onClick={onClick}>
        {children}
      </button>
    </div>
  );
}
