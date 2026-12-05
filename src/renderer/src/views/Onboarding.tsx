import { useCallback, useEffect, useState } from 'react';
import { ONBOARDING_STEPS, nextStep, prevStep, type OnboardingStepId, type OnboardingView } from '@shared/onboarding';
import { api } from '../api';
import { useData } from '../stores/data';
import { Rail } from './onboarding/Rail';
import { StepFrame } from './onboarding/StepFrame';
import { AutonomyStep } from './onboarding/steps/AutonomyStep';
import { DoneStep } from './onboarding/steps/DoneStep';
import { FailoverStep } from './onboarding/steps/FailoverStep';
import { GitHubStep } from './onboarding/steps/GitHubStep';
import { LogsStep } from './onboarding/steps/LogsStep';
import { ModelStep } from './onboarding/steps/ModelStep';
import { NotifyStep } from './onboarding/steps/NotifyStep';
import { OnCallStep } from './onboarding/steps/OnCallStep';
import { Start } from './onboarding/steps/Start';
import { Welcome } from './onboarding/steps/Welcome';

/**
 * The onboarding wizard: full window, a step list on the left, one decision per
 * step. Every step can be skipped, a failed Test never blocks, and the place reached is saved so a
 * quit resumes there. Nothing here raises an autonomy level without an explicit confirm.
 */
export function OnboardingView() {
  const { navigate, showError } = useData('navigate', 'showError');
  const [view, setView] = useState<OnboardingView | null>(null);
  const reload = useCallback(() => api.invoke('onboarding:get').then(setView).catch(showError), [showError]);
  useEffect(() => {
    // Opening saves the step, so a quit on the first page still resumes the wizard.
    api
      .invoke('onboarding:get')
      .then((v) => api.invoke('onboarding:goto', { step: v.state?.step ?? 'welcome' }).then(() => reload()))
      .catch(showError);
    const offs = [
      api.on('accounts:changed', () => void reload()),
      api.on('autonomy:changed', () => void reload()),
      api.on('oncall:changed', () => void reload()),
      api.on('oncall:polled', () => void reload()),
    ];
    return () => offs.forEach((off) => off());
  }, [reload, showError]);
  if (!view?.state) return <div className="onboarding" data-testid="onboarding" />;
  const state = view.state;
  const step = state.step;
  const index = ONBOARDING_STEPS.findIndex((s) => s.id === step);
  const meta = ONBOARDING_STEPS[index]!;
  const go = (to: OnboardingStepId) => api.invoke('onboarding:goto', { step: to }).then(reload).catch(showError);
  const advance = (outcome: 'done' | 'skipped') =>
    api
      .invoke('onboarding:advance', { from: step, outcome, to: nextStep(step) })
      .then(reload)
      .catch(showError);
  const finish = () =>
    api
      .invoke('onboarding:finish')
      .then(() => navigate({ view: 'inbox' }))
      .catch(showError);

  return (
    <div className="onboarding" data-testid="onboarding" data-step={step}>
      <Rail state={state} connected={view.connected} step={step} index={index} go={go} />
      <StepFrame
        title={meta.title}
        why={meta.why}
        connected={view.connected[step]}
        first={index === 0}
        last={step === 'done'}
        onFinish={() => void finish()}
        onBack={() => void go(prevStep(step))}
        onSkip={() => void advance('skipped')}
        onContinue={() => void advance('done')}
      >
        {step === 'welcome' && <Welcome />}
        {step === 'start' && <Start onChosen={() => void advance('done')} />}
        {step === 'model' && <ModelStep />}
        {step === 'failover' && <FailoverStep />}
        {step === 'github' && <GitHubStep />}
        {step === 'oncall' && <OnCallStep />}
        {step === 'logs' && <LogsStep />}
        {step === 'autonomy' && <AutonomyStep />}
        {step === 'notify' && <NotifyStep />}
        {step === 'done' && <DoneStep view={view} />}
      </StepFrame>
    </div>
  );
}
