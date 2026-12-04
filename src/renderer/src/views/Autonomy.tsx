import { AUTONOMY_LABELS, AUTONOMY_LEVELS, type AutonomyLevel, type TaskTypeInfo } from '@shared/autonomy';
import { HowTo } from '../components/HowTo';
import type { ActionProposal } from '@shared/types';
import { api, formatRelative } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';

const INTEGRATION_LABELS: Record<string, string> = {
  github: 'GitHub',
  brain: 'Brain (local)',
  slack: 'Slack',
  gmail: 'Gmail',
  opsgenie: 'OpsGenie',
  jira: 'Jira',
  mcp: 'MCP servers (tools marked as writes)',
};

/** Settings › Autonomy: one 4-position control per task kind, grouped by integration. */
export function AutonomyPanel() {
  const { taskTypes, showError, notify } = useData();
  const set = (kind: string, level: AutonomyLevel) => api.invoke('autonomy:set', { kind, level }).catch(showError);
  const groups = new Map<string, TaskTypeInfo[]>();
  for (const t of taskTypes) groups.set(t.integration, [...(groups.get(t.integration) ?? []), t]);
  const raised = taskTypes.filter((t) => t.autonomy !== 'observe').length;

  return (
    <div className="stack">
      <HowTo id="autonomy" title="How autonomy works">
        <p>
          Every action that changes something outside a conversation (posting a review, merging, saving a brain note, an MCP tool you marked as a write) has a
          kind below, and the kind&apos;s level decides what Brian may do:
        </p>
        <ul data-testid="autonomy-levels">
          {AUTONOMY_LEVELS.map((l) => (
            <li key={l}>
              <b>{AUTONOMY_LABELS[l].label}</b>: {AUTONOMY_LABELS[l].explain}
            </li>
          ))}
        </ul>
        <h4>Example: merging your PR (github.merge)</h4>
        <ul>
          <li>Observe: the Merge action is hidden.</li>
          <li>Propose: Merge adds a proposal to the Inbox; nothing is merged, and Approve there offers to raise the level first.</li>
          <li>Act with approval: your confirm on Merge, or Approve on its Inbox row, merges it.</li>
          <li>Act and report: Merge merges at once, and an Inbox item says it happened.</li>
        </ul>
        <h4>How this fits with tools and agents</h4>
        <ul>
          <li>
            MCP tools you turn on (Settings › Tools &amp; skills) appear here as <code>mcp.&lt;server&gt;.&lt;tool&gt;</code>, starting at Observe. Every tool
            counts as a <b>write</b> until you untick that; unticked tools are read-only and don&apos;t pass through here.
          </li>
          <li>
            Agents can never go past a kind&apos;s level. An agent marked <b>trusted</b> only skips your approval click at Act with approval.
          </li>
          <li>
            <code>skills.use</code> is the one switch for skills in chats and agents.
          </li>
          <li>Every write is recorded in the audit log.</li>
        </ul>
      </HowTo>
      <OnItsOwn taskTypes={taskTypes} />
      {[...groups].map(([integration, kinds]) => (
        <div key={integration} className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>{INTEGRATION_LABELS[integration] ?? integration}</th>
                <th style={{ width: 420 }}>Autonomy</th>
              </tr>
            </thead>
            <tbody>
              {kinds.map((t) => (
                <tr key={t.kind} data-kind={t.kind}>
                  <td>
                    {t.label}
                    <div className="muted small">
                      <code>{t.kind}</code>
                      {t.placeholder ? ' · not available yet' : ''} · changed {formatRelative(t.updatedAt)}
                    </div>
                  </td>
                  <td>
                    <div className="seg" role="radiogroup" aria-label={`Autonomy for ${t.kind}`}>
                      {AUTONOMY_LEVELS.map((l) => (
                        <button
                          key={l}
                          role="radio"
                          aria-checked={t.autonomy === l}
                          className={t.autonomy === l ? 'on' : ''}
                          title={AUTONOMY_LABELS[l].explain}
                          onClick={() => void set(t.kind, l)}
                        >
                          {AUTONOMY_LABELS[l].label}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <div className="card row">
        <div className="stack" style={{ gap: 2 }}>
          <strong>Everything to observe</strong>
          <span className="muted small">
            Stops Brian from writing anywhere at once. Pending proposals stay in the Inbox but can&apos;t run until you raise their kind again.
          </span>
        </div>
        <span className="spacer" />
        <button
          className="danger"
          disabled={raised === 0}
          onClick={() =>
            void api
              .invoke('autonomy:panic')
              .then((n) => notify(n ? `${n} task kind${n === 1 ? '' : 's'} set to Observe` : 'Everything was already Observe'))
              .catch(showError)
          }
        >
          Set everything to Observe
        </button>
      </div>
    </div>
  );
}

/** Inline hint under a write button whose task kind can't run from here yet. */
export function AutonomyHint({ kind, level }: { kind: string; level: AutonomyLevel }) {
  const { navigate } = useData();
  if (level === 'act_with_approval' || level === 'act_and_report') return null;
  return (
    <span className="muted small" data-testid="autonomy-hint">
      {' '}
      <code>{kind}</code> is set to <strong>{AUTONOMY_LABELS[level].label}</strong>
      {level === 'observe' ? ', so Brian does not offer this action.' : ': Brian may only draft it.'}{' '}
      <button className="link" onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}>
        Settings › Autonomy
      </button>
    </span>
  );
}

export const canAct = (level: AutonomyLevel) => level === 'act_with_approval' || level === 'act_and_report';

/**
 * Asks before a write button runs, per its kind's level: Act with approval confirms (that
 * confirm is the approval), Act and report runs without asking, Propose only drafts a
 * proposal (nothing is written, so no confirm), Observe never runs.
 */
export function confirmWrite(level: AutonomyLevel, question: string): boolean {
  if (level === 'observe') return false;
  if (level === 'act_with_approval') return confirm(question);
  return true;
}

/** Button label prefix for a write at this level ("Propose …" when it only drafts). */
export function writeLabel(level: AutonomyLevel, label: string): string {
  return level === 'propose' ? `Propose: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label;
}

/** A waiting proposal for this page's action, with Approve / Reject. */
export function PendingProposal({ proposal, onDone }: { proposal: ActionProposal | null; onDone(): void }) {
  const { taskTypes, showError, notify } = useData();
  if (!proposal) return null;
  const level = taskTypes.find((t) => t.kind === proposal.taskKind)?.autonomy ?? 'observe';
  return (
    <div className="card row wrap small" style={{ marginTop: 16 }} data-testid="pending-proposal">
      <span>
        Proposed {formatRelative(proposal.createdAt)}: <strong>{proposal.title}</strong>. It waits in the Inbox until approved.
      </span>
      <span className="spacer" />
      <button
        onClick={() =>
          void approveProposal(proposal.id, proposal.taskKind, level)
            .then((ok) => ok && (notify('Approved'), onDone()))
            .catch(showError)
        }
      >
        Approve
      </button>
      <button onClick={() => void api.invoke('proposals:reject', { id: proposal.id }).then(onDone).catch(showError)}>Reject</button>
    </div>
  );
}

/** Approves a proposal; below Act with approval, asks to raise the kind first. Resolves false if declined. */
export async function approveProposal(id: string, taskKind: string, level: AutonomyLevel): Promise<boolean> {
  if (level === 'observe' || level === 'propose') {
    if (
      !confirm(
        `${taskKind} is set to ${AUTONOMY_LABELS[level].label}, so this proposal can't run.\n\nRaise it to Act with approval and run it now? You can lower it again in Settings › Autonomy.`,
      )
    )
      return false;
    await api.invoke('proposals:approve', { id, raise: true });
    return true;
  }
  await api.invoke('proposals:approve', { id });
  return true;
}

/**
 * "What can Brian do on its own?": the task levels, MCP writes, read-only MCP tools and
 * trusted agents, summed up in plain sentences.
 */
function OnItsOwn({ taskTypes }: { taskTypes: TaskTypeInfo[] }) {
  const { tools } = useData();
  const { data: agents } = useIpcQuery('agents:list', { on: 'agents:changed', initial: [] });
  const at = (l: AutonomyLevel) => taskTypes.filter((t) => t.autonomy === l && !t.placeholder);
  const name = (t: TaskTypeInfo) => t.label.replace(/\s*\(.*\)\s*$/, '');
  const list = (ts: TaskTypeInfo[]) => ts.map(name).join('; ');
  const now = at('act_and_report');
  const approval = at('act_with_approval');
  const drafts = at('propose');
  const trusted = agents.filter((a) => a.trusted && a.enabled);
  const readOnlyMcp = tools.filter((t) => t.source.startsWith('mcp:') && t.readOnly);
  const servers = [...new Set(readOnlyMcp.map((t) => t.source.slice(4)))];
  const skills = taskTypes.find((t) => t.kind === 'skills.use')?.autonomy ?? 'observe';
  return (
    <div className="card stack small" data-testid="on-its-own">
      <strong>What can Brian do on its own?</strong>
      <div>
        <b>Without asking</b> (then tells you in the Inbox): {now.length ? list(now) : 'nothing'}.
      </div>
      <div>
        <b>After you approve</b> (a confirm on the button, or Approve in the Inbox): {approval.length ? list(approval) : 'nothing'}.
        {approval.length > 0 && trusted.length > 0 && ` Trusted agents skip that approval: ${trusted.map((a) => a.name).join(', ')}.`}
      </div>
      <div>
        <b>Drafts proposals only</b>: {drafts.length ? list(drafts) : 'nothing'}.
      </div>
      <div className="muted">Everything else below is set to Observe: Brian doesn&apos;t do it at all.</div>
      <div>
        <b>Read-only tools</b> run whenever a chat or agent you set up calls them: Brian&apos;s own (PRs, brain, web pages)
        {servers.length
          ? `, and ${readOnlyMcp.length} from MCP servers (${servers.join(', ')}); if any of those change things, tick them as writes in Settings › Tools & skills`
          : ''}
        .
      </div>
      <div>
        <b>Skills</b>: {skills === 'observe' ? 'off' : 'on for chats and agents that pick them'}.
      </div>
    </div>
  );
}
