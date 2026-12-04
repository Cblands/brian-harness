import { ONBOARDING_STEPS, type OnboardingStepId, type OnboardingView } from '@shared/onboarding';

/** The wizard's left rail: progress, and every step with its outcome and what is connected. */
export function Rail({
  state,
  connected: connectedByStep,
  step,
  index,
  go,
}: {
  state: NonNullable<OnboardingView['state']>;
  connected: OnboardingView['connected'];
  step: OnboardingStepId;
  index: number;
  go(to: OnboardingStepId): unknown;
}) {
  return (
    <aside className="ob-rail">
      <strong>Set up Brian</strong>
      <span className="muted small" data-testid="ob-progress">
        Step {index + 1} of {ONBOARDING_STEPS.length}
      </span>
      <div className="ob-progress">
        <div style={{ width: `${((index + 1) / ONBOARDING_STEPS.length) * 100}%` }} />
      </div>
      <ol>
        {ONBOARDING_STEPS.map((s) => {
          const outcome = state.done[s.id];
          const connected = connectedByStep[s.id];
          return (
            <li key={s.id} className={s.id === step ? 'current' : ''}>
              <button className="link" onClick={() => void go(s.id)}>
                <span className="ob-mark">{s.id === step ? '●' : outcome === 'done' ? '✓' : outcome === 'skipped' ? '–' : '○'}</span>
                {s.title}
              </button>
              {connected && s.id !== step && <span className="chip ok small">{connected}</span>}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
