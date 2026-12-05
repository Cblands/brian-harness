import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { modelKey, parseModelKey, selectableModels, useData } from '../../stores/data';
import { AccountPicker, ModelPicker } from '../Chat';
import { isClaudeSubscription, type Choice } from './shared';

/** Account and model picker for a review ('review', any model) or the Claude Code agent ('agent'). */
export function ChoicePopover({
  kind,
  title,
  onStart,
  onClose,
}: {
  kind: 'review' | 'agent';
  title: string;
  onStart(choice: Choice): Promise<unknown>;
  onClose(): void;
}) {
  const { accounts: all, models: allModels, providers, showError } = useData('accounts', 'models', 'providers', 'showError');
  const accounts = kind === 'agent' ? all.filter(isClaudeSubscription) : all;
  const models = useMemo(
    () => selectableModels(allModels, providers).filter((m) => kind === 'review' || m.provider === 'anthropic'),
    [allModels, providers, kind],
  );
  const [accountId, setAccountId] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (kind !== 'review') return;
    api
      .invoke('prs:reviewDefaults')
      .then((d) => {
        setAccountId(d.accountId);
        setChoice(d.modelId && d.providerId ? modelKey(d.providerId, d.modelId) : '');
      })
      .catch(() => {});
  }, [kind]);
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
      {kind === 'agent' && (
        <span className="muted small">Runs Claude Code in a separate worktree with file tools and read-only git. Nothing is pushed until you review.</span>
      )}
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
