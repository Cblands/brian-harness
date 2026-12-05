import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { modelKey, parseModelKey, selectableModels, useData } from '../stores/data';
import { AccountPicker, ModelPicker } from '../views/Chat';
import { POP_WIDTH, popPosition } from '@shared/popPosition';

/**
 * Investigate / Re-investigate an alert: the button uses the built-in
 * agent's account and model; ▾ picks another for this run.
 */
export function InvestigateButton({
  alertId,
  investigated,
  running,
  onStarted,
}: {
  alertId: string;
  investigated: boolean;
  running: boolean;
  onStarted?(): void;
}) {
  const { showError } = useData('showError');
  // The ▾ button's position when opened: the picker is placed from it, inside the window.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const label = investigated ? 'Re-investigate' : 'Investigate';
  if (running) return <button disabled>Investigating…</button>;
  return (
    <span className="row nowrap" style={{ gap: 0, flexWrap: 'nowrap' }}>
      <button
        className={investigated ? '' : 'primary'}
        title="Run the On-call Investigator with the built-in agent's account and model"
        onClick={() =>
          api
            .invoke('alerts:investigate', { id: alertId })
            .then(() => onStarted?.())
            .catch(showError)
        }
      >
        {label}
      </button>
      <button
        aria-label={`${label} with…`}
        title="Pick the account and model"
        onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        style={{ paddingInline: 6 }}
      >
        ▾
      </button>
      {anchor && <ChoicePop title={`${label} with…`} alertId={alertId} anchor={anchor} onClose={() => setAnchor(null)} onStarted={onStarted} />}
    </span>
  );
}

function ChoicePop({ title, alertId, anchor, onClose, onStarted }: { title: string; alertId: string; anchor: DOMRect; onClose(): void; onStarted?(): void }) {
  const { accounts, models: allModels, providers, showError } = useData('accounts', 'models', 'providers', 'showError');
  const models = useMemo(() => selectableModels(allModels, providers), [allModels, providers]);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Start from the built-in agent's choice.
    api
      .invoke('agents:list')
      .then((list) => {
        const a = list.find((x) => x.seedKey === 'investigate-alerts');
        if (!a) return;
        setAccountId(a.accountId);
        if (a.providerId && a.modelId) setChoice(modelKey(a.providerId, a.modelId));
      })
      .catch(() => {});
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    // The picker is fixed to the window: moving the page or the window away from the button closes it.
    const onMove = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  const [height, setHeight] = useState(180);
  useLayoutEffect(() => {
    if (ref.current) setHeight(ref.current.offsetHeight);
  }, []);
  const pos = popPosition(anchor, { width: window.innerWidth, height: window.innerHeight }, height);
  const account = accounts.find((a) => a.id === accountId) ?? null;
  const start = () => {
    const m = parseModelKey(choice);
    api
      .invoke('alerts:investigate', { id: alertId, accountId, providerId: m?.providerId ?? null, modelId: m?.modelId ?? null })
      .then(() => {
        onStarted?.();
        onClose();
      })
      .catch(showError);
  };
  return (
    <div className="card stack fixed-pop" ref={ref} role="dialog" aria-label={title} style={{ left: pos.left, top: pos.top, width: POP_WIDTH }}>
      <strong className="small">{title}</strong>
      <AccountPicker accounts={accounts} providers={providers} modelId={parseModelKey(choice)?.modelId ?? null} value={accountId} onChange={setAccountId} />
      <ModelPicker models={models} providers={providers} account={account} value={choice} onChange={setChoice} />
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={start}>
          Start
        </button>
      </div>
    </div>
  );
}
