import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { OnboardingDetect } from '@shared/onboarding';
import { api } from '../../api';
import { useSettings } from '../../hooks/useSettings';
import { useData } from '../../stores/data';

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useCopy() {
  const { notify, showError } = useData('notify', 'showError');
  return (cmd: string) =>
    navigator.clipboard
      .writeText(cmd)
      .then(() => notify(`Copied: ${cmd}`))
      .catch(showError);
}

export function TestResult({ result }: { result: { ok: boolean; text: ReactNode } | null }) {
  if (!result) return null;
  return (
    <div className={`ob-test ${result.ok ? 'ok' : 'failed'} small`} data-testid="ob-test-result">
      {result.text}
    </div>
  );
}

export function useDetect() {
  const { showError, loadBackends } = useData('showError', 'loadBackends');
  const [detect, setDetect] = useState<OnboardingDetect | null>(null);
  const run = useCallback(() => {
    void loadBackends();
    return api.invoke('onboarding:detect').then(setDetect).catch(showError);
  }, [showError, loadBackends]);
  useEffect(() => {
    void run();
  }, [run]);
  return { detect, redetect: run };
}

/** On-call settings for a wizard step: saved without the optimistic merge Settings › On-call does. */
export function useOnCall() {
  const { showError } = useData('showError');
  const { settings: s, setSettings: setS, save } = useSettings('oncall:getSettings', 'oncall:setSettings', { onError: showError });
  const setSecret = (name: InvokeRequest<'oncall:setSecret'>['name'], value: string | null) =>
    api.invoke('oncall:setSecret', { name, value }).then(setS).catch(showError);
  return { s, save, setSecret };
}
