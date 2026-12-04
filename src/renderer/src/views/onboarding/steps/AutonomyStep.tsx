import { AUTONOMY_LABELS } from '@shared/autonomy';
import { FIRST_RAISES } from '@shared/onboarding';
import { api } from '../../../api';
import { levelOf, useData } from '../../../stores/data';

export function AutonomyStep() {
  const { taskTypes, showError, loadTaskTypes, navigate } = useData();
  const raise = (kind: string, level: 'act_with_approval' | 'act_and_report', label: string) => {
    if (!confirm(`Raise “${label}” (${kind}) to ${AUTONOMY_LABELS[level].label}? You can lower it any time in Settings › Autonomy.`)) return;
    api
      .invoke('autonomy:set', { kind, level })
      .then(() => loadTaskTypes())
      .catch(showError);
  };
  return (
    <div className="stack">
      <span>Every kind of write has a dial. Everything starts at Observe and stays there unless you raise it.</span>
      <div className="card stack small">
        <strong>Example: posting a PR review (github.pr_review_post)</strong>
        <ol style={{ margin: 0, paddingLeft: 18 }}>
          <li>
            <strong>Observe</strong>: Brian drafts the review locally; Post is hidden.
          </li>
          <li>
            <strong>Propose</strong>: Post creates a proposal in the Inbox; nothing is sent.
          </li>
          <li>
            <strong>Act with approval</strong>: Post sends it after your confirm.
          </li>
          <li>
            <strong>Act and report</strong>: an agent may post it by itself, and the Inbox tells you afterwards.
          </li>
        </ol>
      </div>
      <div className="card stack small" data-testid="ob-first-raises">
        <strong>Kinds people raise first</strong>
        {FIRST_RAISES.map((r) => {
          const level = levelOf(taskTypes, r.kind);
          return (
            <div key={r.kind} className="row wrap">
              <span style={{ minWidth: 260 }}>{r.label}</span>
              <span className="chip">{AUTONOMY_LABELS[level].label}</span>
              {level === r.level ? (
                <span className="muted">raised</span>
              ) : (
                <button onClick={() => raise(r.kind, r.level, r.label)}>Raise to {AUTONOMY_LABELS[r.level].label}…</button>
              )}
              <span className="muted">{r.why}</span>
            </div>
          );
        })}
      </div>
      <button className="link small" style={{ alignSelf: 'flex-start' }} onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}>
        Every kind: Settings › Autonomy
      </button>
    </div>
  );
}
