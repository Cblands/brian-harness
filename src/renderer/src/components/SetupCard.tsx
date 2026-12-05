import { useEffect, useState } from 'react';
import type { ImportSummary } from '@shared/types';
import type { OnboardingView } from '@shared/onboarding';
import { api } from '../api';
import { useData } from '../stores/data';

/** What an import changed, in one line. */
export function importSummaryText(s: ImportSummary): string {
  const parts = [`${s.providers} providers`, `${s.models} models`, `${s.personas} personas`, `${s.accounts} accounts`];
  if (s.autonomy) parts.push(`${s.autonomy} autonomy levels${s.autonomyRaised ? ` (${s.autonomyRaised} raised above what you had)` : ''}`);
  const kept = s.autonomyKept
    ? `. ${s.autonomyKept} autonomy level${s.autonomyKept === 1 ? '' : 's'} the file would raise ${s.autonomyKept === 1 ? 'was' : 'were'} kept as ${s.autonomyKept === 1 ? 'it is' : 'they are'}`
    : '';
  return `Imported ${parts.join(', ')}${kept}`;
}

/**
 * The Inbox's one-line setup reminder: shown while
 * a started setup isn't finished, or was finished with every step skipped. Continue reopens the wizard.
 */
export function SetupBanner() {
  const { navigate, accounts } = useData('navigate', 'accounts');
  const [banner, setBanner] = useState<OnboardingView['banner'] | null>(null);
  useEffect(() => {
    api
      .invoke('onboarding:get')
      .then((v) => setBanner(v.banner))
      .catch(() => {});
  }, [accounts.length]);
  if (!banner?.show) return null;
  return (
    <div className="card row" style={{ marginBottom: 16 }} data-testid="setup-banner">
      <span>
        Setup is {banner.done} of {banner.total} steps done
      </span>
      <span className="spacer" />
      <button className="primary" onClick={() => navigate({ view: 'onboarding' })}>
        Continue
      </button>
    </div>
  );
}
