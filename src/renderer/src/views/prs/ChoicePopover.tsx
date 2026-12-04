import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { modelKey, parseModelKey, selectableModels, useData } from '../../stores/data';
import { AccountPicker, ModelPicker } from '../Chat';
import type { Choice } from './shared';

/** Account and model picker for a review. */
export function ChoicePopover({ title, onStart, onClose }: { title: string; onStart(choice: Choice): Promise<unknown>; onClose(): void }) {
  const { accounts, models: allModels, providers, showError } = useData();
  const models = useMemo(() => selectableModels(allModels, providers), [allModels, providers]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api
      .invoke('prs:reviewDefaults')
      .then((d) => {
        setAccountId(d.accountId);
        setChoice(d.modelId && d.providerId ? modelKey(d.providerId, d.modelId) : '');
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const start = () => {
    const m = parseModelKey(choice);
    setBusy(true);
    onStart({ accountId, providerId: m?.providerId ?? null, modelId: m?.modelId ?? null })
      .then(onClose)
      .catch(showError)
      .finally(() => setBusy(false));
  };
  const account = accounts.find((a) => a.id === accountId) ?? null;
  return (
    <div className="card review-pop stack" ref={ref} role="dialog" aria-label={title}>
      <strong className="small">{title}</strong>
      <AccountPicker accounts={accounts} providers={providers} modelId={parseModelKey(choice)?.modelId ?? null} value={accountId} onChange={setAccountId} />
      <ModelPicker models={models} providers={providers} account={account} value={choice} onChange={setChoice} />
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy} onClick={start}>
          Start
        </button>
      </div>
    </div>
  );
}
