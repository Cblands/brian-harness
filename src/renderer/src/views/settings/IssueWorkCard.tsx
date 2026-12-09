import { useIpcQuery } from '../../hooks/useIpcQuery';
import { api } from '../../api';
import { levelOf, useData } from '../../stores/data';
import type { IssueWorkSettings } from '@shared/issues';

/** Settings › Repos: the account and model that work from an issue runs on, and whether a plan is implemented without a click. */
export function IssueWorkCard() {
  const { accounts, models, navigate, showError, taskTypes } = useData('accounts', 'models', 'navigate', 'showError', 'taskTypes');
  const { data: s, setData } = useIpcQuery('issues:getSettings', { on: 'issues:changed', onError: showError });
  if (!s) return null;
  const save = (patch: Partial<IssueWorkSettings>) => api.invoke('issues:setSettings', patch).then(setData).catch(showError);
  const agents = accounts.filter((a) => a.kind === 'cli' && a.enabled);
  const acct = agents.find((a) => a.id === s.accountId) ?? agents.find((a) => a.family === 'anthropic') ?? agents[0];
  const choices = models.filter((m) => m.enabled && (acct?.family === 'openai' ? m.provider === 'openai' : m.provider === 'anthropic'));
  const observe = levelOf(taskTypes, 'github.open_pr') === 'observe';
  return (
    <div className="card stack small" data-testid="issue-work-settings">
      <div className="row">
        <strong>Work from issues</strong>
        <span className="spacer" />
        <button className="link" onClick={() => navigate({ view: 'issues' })}>
          Issues…
        </button>
      </div>
      <span className="muted">
        In Issues, <em>Plan it</em> has a read-only agent plan the change for a GitHub issue in one of these repos. <em>Implement</em> has a coding agent make
        it in a fresh checkout, runs the repo&apos;s lint and tests (failing tests never become a commit), commits as you, and proposes a draft PR that closes
        the issue. The PR is opened only when you approve it. Needs a Claude Code or Codex subscription account.
      </span>
      <div className="row wrap">
        <label className="row">
          Account
          <select aria-label="Issue work account" value={s.accountId ?? ''} onChange={(e) => void save({ accountId: e.target.value || null })}>
            <option value="">{agents.length ? `Auto (${acct?.label ?? 'none'})` : 'No Claude Code or Codex account'}</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          Model
          <select aria-label="Issue work model" value={s.modelId ?? ''} onChange={(e) => void save({ modelId: e.target.value || null })}>
            <option value="">The account&apos;s default</option>
            {[...new Set([...(s.modelId ? [s.modelId] : []), ...choices.map((m) => m.id)])].map((id) => (
              <option key={id} value={id}>
                {models.find((m) => m.id === id)?.displayName ?? id}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="row">
        <input type="checkbox" checked={s.implementAfterPlan} onChange={(e) => void save({ implementAfterPlan: e.target.checked })} />
        Implement a plan that can be done without waiting for my click (the PR still waits for my approval)
      </label>
      {observe && (
        <span className="muted">github.open_pr is at Observe (Settings › Autonomy): plans can be made, but nothing is implemented until it is raised.</span>
      )}
    </div>
  );
}
