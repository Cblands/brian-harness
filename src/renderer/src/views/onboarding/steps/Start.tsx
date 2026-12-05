import { useEffect, useState } from 'react';
import { api } from '../../../api';
import { importSummaryText } from '../../../components/SetupCard';
import { useData } from '../../../stores/data';

/** The one-time start choice. */
export function Start({ onChosen }: { onChosen(): void }) {
  const { showError, notify, navigate } = useData('showError', 'notify', 'navigate');
  const [pending, setPending] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .invoke('setup:firstRun')
      .then((r) => setPending(r.pending))
      .catch(showError);
  }, [showError]);
  const choose = (choice: 'observe' | 'import') =>
    api
      .invoke('setup:choose', { choice })
      .then((r) => {
        setPending(r.pending);
        if (r.imported) {
          notify(importSummaryText(r.imported.summary));
          if (r.imported.summary.autonomyRaised) navigate({ view: 'settings', tab: 'autonomy' });
        }
        if (!r.pending) onChosen();
      })
      .catch(showError);
  const importNow = () =>
    api
      .invoke('config:import')
      .then((r) => r && notify(importSummaryText(r.summary)))
      .catch(showError);
  return (
    <div className="stack" data-testid="first-run-choice">
      <span>
        Every action that writes (posting reviews, merging, acknowledging alerts…) ships at <strong>Observe</strong>: Brian reads and drafts, and does nothing
        on its own. You can raise each kind later.
      </span>
      {pending === false ? (
        <div className="row wrap">
          <span className="muted">The start choice is made.</span>
          <button onClick={() => void importNow()}>Import a teammate&apos;s settings…</button>
        </div>
      ) : (
        <div className="row wrap">
          <button className="primary" onClick={() => void choose('observe')}>
            Start with everything in Observe (recommended)
          </button>
          <button onClick={() => void choose('import')}>Import a teammate&apos;s settings…</button>
        </div>
      )}
      <span className="muted small">An import brings providers, models and prices, personas, account names and autonomy levels, never keys or logins.</span>
    </div>
  );
}
