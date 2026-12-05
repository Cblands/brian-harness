import { useEffect, useState, type ReactNode } from 'react';
import { CLEAR_WORD, RESET_DELAY_MS, RESET_WORD, type ClearKind } from '@shared/reset';
import { api } from '../api';
import { useData } from '../stores/data';

const CLEARS: { what: ClearKind; label: string; removes: string; keeps: string }[] = [
  {
    what: 'credentials',
    label: 'Forget all credentials',
    removes:
      'Every stored API key and admin key, MCP sign-ins and secret values, on-call and New Relic keys, and the subscription logins Brian made (isolated logins).',
    keeps:
      'Accounts stay (they show as needing credentials or a login). A login of your own that an account uses (the CLI’s existing login, or a folder you named) is not touched.',
  },
  {
    what: 'brain',
    label: 'Clear the brain',
    removes: 'Every brain note (including the documents of reviews, investigations and reports), their embeddings, digests and profile suggestions.',
    keeps: 'The profile text, reviews and alerts themselves (without their documents), settings.',
  },
  {
    what: 'chats',
    label: 'Clear chat history',
    removes: 'Every conversation and message, including agent, discussion and on-call chats.',
    keeps: 'Usage and costs (their links to messages go empty), reviews and alerts (their chat links go empty).',
  },
  {
    what: 'metrics',
    label: 'Clear metrics and audit log',
    removes: 'The Metrics activity log and every audit log row.',
    keeps: 'Everything else; the clear itself writes one new audit row.',
  },
];

function Modal({ children, onClose, testId }: { children: ReactNode; onClose(): void; testId: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card stack" role="dialog" aria-modal="true" data-testid={testId} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

/**
 * Settings › General › Danger zone. Only here: never in the tray popover, agents
 * or tools, and the main process refuses these calls from anywhere but the main window.
 */
export function DangerZone() {
  const [resetOpen, setResetOpen] = useState(false);
  const [clearing, setClearing] = useState<ClearKind | null>(null);
  return (
    <div className="card stack danger-zone" data-testid="danger-zone">
      <strong>Danger zone</strong>
      {CLEARS.map((c) => (
        <div key={c.what} className="row wrap small">
          <span style={{ flex: 1, minWidth: 240 }}>
            <strong>{c.label}</strong> <span className="muted">{c.removes}</span>
          </span>
          <button className="danger" onClick={() => setClearing(c.what)}>
            {c.label}…
          </button>
        </div>
      ))}
      <div className="row wrap small">
        <span style={{ flex: 1, minWidth: 240 }}>
          <strong>Reset Brian completely</strong> <span className="muted">Deletes everything Brian stores on this Mac and restarts into setup.</span>
        </span>
        <button className="danger" onClick={() => setResetOpen(true)}>
          Reset Brian completely…
        </button>
      </div>
      {clearing && <ClearDialog what={clearing} onClose={() => setClearing(null)} />}
      {resetOpen && <ResetDialog onClose={() => setResetOpen(false)} />}
    </div>
  );
}

function ClearDialog({ what, onClose }: { what: ClearKind; onClose(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const c = CLEARS.find((x) => x.what === what)!;
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    api
      .invoke('data:clear', { what, confirm: CLEAR_WORD })
      .then((r) => {
        const n = Object.values(r.counts).reduce((a, b) => a + b, 0);
        notify(`${c.label}: ${n} row${n === 1 ? '' : 's'} removed`);
        onClose();
      })
      .catch(showError)
      .finally(() => setBusy(false));
  };
  return (
    <Modal onClose={onClose} testId={`clear-${what}`}>
      <strong>{c.label}?</strong>
      <span>
        <strong>Removed:</strong> {c.removes}
      </span>
      <span>
        <strong>Kept:</strong> {c.keeps}
      </span>
      <span className="muted small">This can&apos;t be undone. A config export carries none of this, so there is nothing to export first.</span>
      <label className="stack small">
        <span>
          Type <code>{CLEAR_WORD}</code> to confirm
        </span>
        <input aria-label="Type CLEAR to confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
      </label>
      <div className="row">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="danger" disabled={typed !== CLEAR_WORD || busy} onClick={run}>
          {c.label}
        </button>
      </div>
    </Modal>
  );
}

function ResetDialog({ onClose }: { onClose(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const [step, setStep] = useState<1 | 2>(1);
  const [typed, setTyped] = useState('');
  const [openedAt, setOpenedAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (step !== 2) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [step]);
  const left = Math.max(0, Math.ceil((openedAt + RESET_DELAY_MS - now) / 1000));
  const exportFirst = () =>
    api
      .invoke('config:export')
      .then((r) => r && notify(`Exported to ${r.path}`))
      .catch(showError);
  const reset = () => {
    setBusy(true);
    api.invoke('app:reset', { confirm: RESET_WORD }).catch((e: unknown) => {
      setBusy(false);
      showError(e);
    });
  };
  if (step === 1) {
    return (
      <Modal onClose={onClose} testId="reset-step-1">
        <strong>This deletes everything Brian stores on this Mac</strong>
        <div className="stack small" data-testid="reset-deleted">
          <strong>Deleted</strong>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li>The database: chats, PRs, alerts, the brain, metrics and the audit log</li>
            <li>Stored API keys and tokens</li>
            <li>Claude Code and Codex logins Brian created (their isolated config folders)</li>
            <li>Attachments, worktrees and clones in Brian&apos;s data folder</li>
            <li>All settings</li>
          </ul>
        </div>
        <div className="stack small" data-testid="reset-kept">
          <strong>Not touched</strong>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li>Anything on GitHub, Rootly, OpsGenie or Jira</li>
            <li>
              Your own <code>~/.claude</code> and <code>~/.codex</code> logins
            </li>
            <li>Repos outside Brian&apos;s data folder</li>
          </ul>
        </div>
        <div className="row">
          <button onClick={() => void exportFirst()}>Export config first</button>
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button
            className="danger"
            onClick={() => {
              setOpenedAt(Date.now());
              setNow(Date.now());
              setStep(2);
            }}
          >
            Continue
          </button>
        </div>
      </Modal>
    );
  }
  const ready = typed === RESET_WORD && left === 0;
  return (
    <Modal onClose={onClose} testId="reset-step-2">
      <strong>Reset Brian completely</strong>
      <span>Brian quits, empties its data folder, and opens setup again.</span>
      <label className="stack small">
        <span>
          Type <code>{RESET_WORD}</code> to confirm
        </span>
        <input aria-label="Type RESET to confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
      </label>
      <div className="row">
        <span className="muted small" data-testid="reset-countdown">
          {left > 0 ? `Available in ${left} s` : ''}
        </span>
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="danger" disabled={!ready || busy} onClick={reset}>
          {busy ? 'Restarting…' : 'Reset and restart'}
        </button>
      </div>
    </Modal>
  );
}
