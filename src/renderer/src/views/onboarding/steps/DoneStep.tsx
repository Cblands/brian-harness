import type { SettingsTab } from '@shared/types';
import { ONBOARDING_STEPS, type OnboardingStepId, type OnboardingView } from '@shared/onboarding';
import { useData } from '../../../stores/data';

/** Where a skipped step can be set up later. */
const LATER: Partial<Record<OnboardingStepId, SettingsTab>> = {
  start: 'general',
  model: 'accounts',
  failover: 'accounts',
  github: 'github',
  oncall: 'oncall',
  logs: 'oncall',
  autonomy: 'autonomy',
  notify: 'general',
};

export function DoneStep({ view }: { view: OnboardingView }) {
  const { navigate } = useData('navigate');
  const rows = ONBOARDING_STEPS.filter((s) => s.id !== 'welcome' && s.id !== 'done');
  return (
    <div className="stack" data-testid="ob-checklist">
      <span>Brian is ready. Everything you skipped can be set up later.</span>
      <table className="small">
        <tbody>
          {rows.map((s) => {
            const connected = view.connected[s.id];
            const outcome = view.state?.done[s.id];
            const later = LATER[s.id];
            return (
              <tr key={s.id} data-step={s.id}>
                <td>{connected ? '✓' : '–'}</td>
                <td>{s.title}</td>
                <td>
                  {connected ? <span className="chip ok">{connected}</span> : <span className="muted">{outcome === 'skipped' ? 'skipped' : 'not set up'}</span>}
                </td>
                <td>
                  {!connected && later && (
                    <button className="link" onClick={() => navigate({ view: 'settings', tab: later })}>
                      Set up later
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
