import { useCallback, useEffect, useMemo, useState } from 'react';
import { ALERT_PRIORITIES, type AlertPriority } from '@shared/oncall';
import { AGENT_EVENTS, triggerSummary, type Agent, type AgentEventName, type AgentInput, type AgentRun, type AgentTrigger } from '@shared/agents';
import { api, formatRelative, formatTime } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { levelOf, modelKey, parseModelKey, selectableModels, useData } from '../stores/data';
import { levelNote } from './McpServers';
import { AccountPicker, ModelPicker } from './Chat';
import { HowTo } from '../components/HowTo';

const BLANK: AgentInput = {
  name: '',
  enabled: false,
  trigger: { kind: 'manual' },
  prompt: '',
  personaId: null,
  providerId: null,
  accountId: null,
  modelId: null,
  tools: [],
  skills: [],
  trusted: false,
  action: 'turn',
  context: 'auto',
};

const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** Agents: generalised cron + event runs of a prompt with a persona, account/model, tools and skills. */
export function AgentsView({ focusId }: { focusId?: string }) {
  const { showError, notify, navigate } = useData('showError', 'notify', 'navigate');
  const { data: agents, reload: load } = useIpcQuery('agents:list', { on: 'agents:changed', onError: showError });
  const [selected, setSelected] = useState<string | null>(focusId ?? null);

  useEffect(() => {
    if (focusId) setSelected(focusId);
  }, [focusId]);

  const current = agents?.find((a) => a.id === selected) ?? null;
  const toggle = (a: Agent) =>
    api
      .invoke('agents:update', { id: a.id, patch: { enabled: !a.enabled } })
      .then(load)
      .catch(showError);
  const runNow = (a: Agent) =>
    api
      .invoke('agents:runNow', { id: a.id })
      .then(() => notify(`${a.name} started; see Processes`))
      .catch(showError);

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>Agents</h1>
        <span className="spacer" />
        <button onClick={() => setSelected('new')}>+ New agent</button>
      </div>
      <HowTo id="agents" title="How agents work">
        <p>
          An agent is a prompt Brian runs for you: on a schedule, when something happens on a PR, or when you click <b>Run now</b>. Each run is one model turn
          with the agent&apos;s persona, account, model, tools and skills, under the same account rules, budgets and failover as chat.
        </p>
        <h4>Example: the Morning PR digest (already here, off)</h4>
        <ol>
          <li>
            Click its name, pick an account and model (or leave Auto), tick <b>Enabled</b>, and <b>Save</b>.
          </li>
          <li>
            At 08:30 on weekdays it calls <code>prs_list</code> and writes a summary of the PRs that need you. The reply lands in its own conversation (
            <i>Agent: Morning PR digest</i> in Chat).
          </li>
          <li>
            If something needs you, the run says so and an Inbox item links to the reply. Progress and <b>Stop</b> are in Processes.
          </li>
        </ol>
        <h4>Triggers</h4>
        <ul>
          <li>
            <b>Schedule</b>: a cron expression (minute hour day month weekday). <code>30 8 * * 1-5</code> = 08:30 on weekdays; <code>0 * * * *</code> = every
            hour. Leave the time zone empty for your Mac&apos;s.
          </li>
          <li>
            <b>Event</b>: a PR event from the PRs tab (review requested, CI failed, new comments…), optionally only for certain repos (<code>acme/*</code>),
            authors or labels. Each event runs an agent at most once.
          </li>
          <li>
            <b>Manual only</b>: runs when you click <b>Run now</b>.
          </li>
        </ul>
        <p>
          <b>What it may change</b>: an agent can only use the tools you tick. Tools that write (e.g. saving a brain note, or an MCP tool marked as a write)
          become proposals that follow <b>Settings › Autonomy</b>; an agent never goes past a kind&apos;s level. <b>Trusted</b> only skips your approval click
          at <i>Act with approval</i>.
        </p>
      </HowTo>
      <table data-testid="agents">
        <thead>
          <tr>
            <th style={{ width: 70 }}>On</th>
            <th>Agent</th>
            <th>Trigger</th>
            <th>Last run</th>
            <th>Next run</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {(agents ?? []).map((a) => (
            <tr key={a.id} data-agent={a.name} className={a.id === selected ? 'highlight' : ''}>
              <td>
                <input type="checkbox" aria-label={`Enable ${a.name}`} checked={a.enabled} onChange={() => void toggle(a)} />
              </td>
              <td>
                <button className="link" onClick={() => setSelected(a.id)}>
                  {a.name}
                </button>
                {a.action === 'pr_review' && (
                  <span className="chip" style={{ marginLeft: 6 }}>
                    runs PR review
                  </span>
                )}
                {a.action === 'investigate' && (
                  <span className="chip" style={{ marginLeft: 6 }}>
                    investigates alerts
                  </span>
                )}
                {a.action === 'consolidate' && (
                  <span className="chip" style={{ marginLeft: 6 }}>
                    brain: consolidation
                  </span>
                )}
                {(a.action === 'brief' || a.action === 'eod') && (
                  <span className="chip" style={{ marginLeft: 6 }}>
                    brain: {a.action === 'brief' ? 'morning brief' : 'end-of-day report'}
                  </span>
                )}
                {a.trusted && (
                  <span className="chip" style={{ marginLeft: 6 }}>
                    trusted
                  </span>
                )}
              </td>
              <td className="small">{triggerSummary(a.trigger)}</td>
              <td className="small">{a.lastRunAt ? formatRelative(a.lastRunAt) : '—'}</td>
              <td className="small">{a.enabled && a.nextRunAt ? formatTime(a.nextRunAt) : '—'}</td>
              <td>
                <button onClick={() => void runNow(a)}>Run now</button>
              </td>
            </tr>
          ))}
          {agents?.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                No agents yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {(current || selected === 'new') && (
        <AgentEditor
          key={current?.id ?? 'new'}
          agent={current}
          onSaved={(a) => {
            setSelected(a.id);
            load();
          }}
          onDeleted={() => {
            setSelected(null);
            load();
          }}
          onOpen={navigate}
        />
      )}
    </div>
  );
}

function AgentEditor({
  agent,
  onSaved,
  onDeleted,
  onOpen,
}: {
  agent: Agent | null;
  onSaved(a: Agent): void;
  onDeleted(): void;
  onOpen: ReturnType<typeof useData.getState>['navigate'];
}) {
  const {
    personas,
    accounts,
    models: allModels,
    providers,
    showError,
    notify,
    tools: registry,
    skillOptions,
    taskTypes,
  } = useData('personas', 'accounts', 'models', 'providers', 'showError', 'notify', 'tools', 'skillOptions', 'taskTypes');
  const models = useMemo(() => selectableModels(allModels, providers), [allModels, providers]);
  const [f, setF] = useState<AgentInput>(agent ? { ...BLANK, ...agent } : BLANK);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const set = (patch: Partial<AgentInput>) => setF((x) => ({ ...x, ...patch }));
  const setTrigger = (t: AgentTrigger) => set({ trigger: t });
  const account = accounts.find((a) => a.id === f.accountId) ?? null;

  const loadRuns = useCallback(() => {
    if (agent)
      api
        .invoke('agents:get', { id: agent.id })
        .then((r) => setRuns(r.runs))
        .catch(showError);
  }, [agent, showError]);
  useEffect(() => {
    loadRuns();
    return api.on('agents:changed', loadRuns);
  }, [loadRuns]);

  const save = () => {
    const body = f;
    (agent ? api.invoke('agents:update', { id: agent.id, patch: body }) : api.invoke('agents:create', body))
      .then((a) => {
        notify('Saved');
        onSaved(a);
      })
      .catch(showError);
  };
  const remove = () => {
    if (!agent || !confirm(`Delete agent "${agent.name}"? Its conversation is kept.`)) return;
    api.invoke('agents:delete', { id: agent.id }).then(onDeleted).catch(showError);
  };
  const t = f.trigger;

  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 16, marginTop: 16 }}>
      <div className="card stack" style={{ flex: 3, minWidth: 0 }} data-testid="agent-editor">
        <strong>{agent ? `Edit ${agent.name}` : 'New agent'}</strong>
        <label className="stack small">
          Name
          <input value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <div className="row wrap small">
          <label>
            Trigger{' '}
            <select
              aria-label="Trigger"
              value={t.kind}
              onChange={(e) =>
                setTrigger(
                  e.target.value === 'cron'
                    ? { kind: 'cron', expr: '0 9 * * 1-5', tz: null }
                    : e.target.value === 'event'
                      ? { kind: 'event', event: 'pr.review_requested', filter: {} }
                      : { kind: 'manual' },
                )
              }
            >
              <option value="manual">Manual only</option>
              <option value="cron">Schedule (cron)</option>
              <option value="event">Event</option>
            </select>
          </label>
          {t.kind === 'cron' && (
            <>
              <input aria-label="Cron expression" style={{ width: 150 }} value={t.expr} onChange={(e) => setTrigger({ ...t, expr: e.target.value })} />
              <input
                aria-label="Time zone"
                placeholder="local time zone"
                style={{ width: 160 }}
                value={t.tz ?? ''}
                onChange={(e) => setTrigger({ ...t, tz: e.target.value.trim() || null })}
              />
              <span className="muted">minute hour day month weekday (a 6th leading field is seconds)</span>
            </>
          )}
          {t.kind === 'event' && (
            <select aria-label="Event" value={t.event} onChange={(e) => setTrigger({ ...t, event: e.target.value as AgentEventName })}>
              {AGENT_EVENTS.map((ev) => (
                <option key={ev.event} value={ev.event}>
                  {ev.label}
                </option>
              ))}
            </select>
          )}
        </div>
        {t.kind === 'event' && t.event.startsWith('alert.') && (
          <label className="row small">
            Priority
            <select
              aria-label="Alert priority"
              value={t.filter.maxPriority ?? ''}
              onChange={(e) => setTrigger({ ...t, filter: { ...t.filter, maxPriority: (e.target.value || undefined) as AlertPriority | undefined } })}
            >
              <option value="">any</option>
              {ALERT_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p === 'P1' ? 'P1 only' : `${p} or higher`}
                </option>
              ))}
            </select>
          </label>
        )}
        {t.kind === 'event' && !t.event.startsWith('alert.') && (
          <div className="row wrap small">
            <input
              placeholder="repos, e.g. acme/* (any)"
              value={(t.filter.repos ?? []).join(', ')}
              onChange={(e) => setTrigger({ ...t, filter: { ...t.filter, repos: list(e.target.value) } })}
            />
            <input
              placeholder="authors (any)"
              value={(t.filter.authors ?? []).join(', ')}
              onChange={(e) => setTrigger({ ...t, filter: { ...t.filter, authors: list(e.target.value) } })}
            />
            <input
              placeholder="labels (any)"
              value={(t.filter.labels ?? []).join(', ')}
              onChange={(e) => setTrigger({ ...t, filter: { ...t.filter, labels: list(e.target.value) } })}
            />
          </div>
        )}
        <label className="row small">
          What a run does{' '}
          <select aria-label="Action" value={f.action} onChange={(e) => set({ action: e.target.value as AgentInput['action'] })}>
            <option value="turn">Run the prompt (one model turn)</option>
            <option value="pr_review">Start a PR review of the event&apos;s PR</option>
            <option value="investigate">Investigate the event&apos;s alert (On-call Investigator, runbooks, log tools)</option>
            {f.action === 'consolidate' && <option value="consolidate">Consolidate the brain&apos;s episodic notes (built in)</option>}
            {f.action === 'brief' && <option value="brief">Write the morning brief (built in)</option>}
            {f.action === 'eod' && <option value="eod">Write the end-of-day report (built in)</option>}
          </select>
        </label>
        {(f.action === 'brief' || f.action === 'eod') && (
          <label className="stack small">
            Extra instructions (optional; the brief already covers what needs you, proposals, PRs, pipelines, alerts, budgets and digests
            {f.action === 'eod' ? ', plus what Brian did today' : ''})
            <textarea
              rows={4}
              value={f.prompt}
              onChange={(e) => set({ prompt: e.target.value })}
              placeholder="e.g. Mention anything about the payments service first."
            />
          </label>
        )}
        {f.action === 'turn' && (
          <label className="stack small">
            Prompt
            <textarea
              rows={8}
              value={f.prompt}
              onChange={(e) => set({ prompt: e.target.value })}
              placeholder="What should this agent do? The trigger (event details or time) is added below your prompt."
            />
          </label>
        )}
        <div className="row wrap small">
          <select aria-label="Persona" value={f.personaId ?? ''} onChange={(e) => set({ personaId: e.target.value || null })}>
            <option value="">No persona</option>
            {personas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <AccountPicker accounts={accounts} providers={providers} modelId={f.modelId} value={f.accountId} onChange={(accountId) => set({ accountId })} />
          <ModelPicker
            models={models}
            providers={providers}
            account={account}
            value={f.modelId && f.providerId ? modelKey(f.providerId, f.modelId) : ''}
            onChange={(k) => {
              const m = parseModelKey(k);
              set({ providerId: m?.providerId ?? null, modelId: m?.modelId ?? null });
            }}
          />
        </div>
        <div className="stack small" style={{ gap: 2 }} data-testid="agent-tools">
          <span>Tools the agent may call (writes become proposals)</span>
          <div className="row wrap">
            {registry.map((t) => (
              <label key={t.name} className="row" title={t.description}>
                <input
                  type="checkbox"
                  checked={f.tools.includes(t.name)}
                  onChange={(e) => set({ tools: e.target.checked ? [...f.tools, t.name] : f.tools.filter((n) => n !== t.name) })}
                />
                <code>{t.name}</code>
                {!t.readOnly && (
                  <span
                    className={`chip ${levelOf(taskTypes, t.taskKind ?? '') === 'observe' ? 'danger' : 'warn'}`}
                    title={`${t.taskKind} in Settings › Autonomy`}
                  >
                    write · {levelNote(levelOf(taskTypes, t.taskKind ?? ''))}
                  </span>
                )}
              </label>
            ))}
            {f.tools
              .filter((n) => !registry.some((t) => t.name === n))
              .map((n) => (
                <span key={n} className="chip warn" title="Not in the registry now (server disconnected or removed)">
                  {n} (unavailable)
                </span>
              ))}
          </div>
        </div>
        <div className="stack small" style={{ gap: 2 }} data-testid="agent-skills">
          <span>
            Skills (used when the serving account can run them)
            {levelOf(taskTypes, 'skills.use') === 'observe' && <span className="chip danger">off: skills.use is Observe (Settings › Autonomy)</span>}
          </span>
          <div className="row wrap">
            {skillOptions.map((o) => (
              <label key={o.id} className="row" title={o.description}>
                <input
                  type="checkbox"
                  checked={f.skills.includes(o.id)}
                  onChange={(e) => set({ skills: e.target.checked ? [...f.skills, o.id] : f.skills.filter((x) => x !== o.id) })}
                />
                {o.label}
              </label>
            ))}
          </div>
        </div>
        {f.action === 'turn' && (
          <label className="row small">
            <input
              type="checkbox"
              aria-label="Auto-context"
              checked={(f.context ?? 'auto') === 'auto'}
              onChange={(e) => set({ context: e.target.checked ? 'auto' : 'off' })}
            />
            Auto-context: add relevant brain notes to each run&apos;s prompt (listed under &quot;Context used&quot; in its conversation)
          </label>
        )}
        <label className="row small">
          <input type="checkbox" checked={f.trusted} onChange={(e) => set({ trusted: e.target.checked })} />
          Trusted: skips the approval click for writes at Act with approval (never raises a task kind&apos;s level)
        </label>
        <label className="row small">
          <input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Enabled
        </label>
        <div className="row">
          <button className="primary" disabled={!f.name.trim()} onClick={save}>
            {agent ? 'Save' : 'Create'}
          </button>
          {agent?.conversationId && <button onClick={() => onOpen({ view: 'chat', conversationId: agent.conversationId! })}>Open conversation</button>}
          <span className="spacer" />
          {agent && (
            <button className="danger" onClick={remove}>
              Delete
            </button>
          )}
        </div>
      </div>
      {agent && (
        <div className="card stack" style={{ flex: 2, minWidth: 0 }} data-testid="agent-runs">
          <strong>Runs</strong>
          {runs.length === 0 && <span className="muted small">No runs yet.</span>}
          {runs.map((r) => (
            <div key={r.id} className="small" data-run={r.status}>
              <span className={`chip ${r.status === 'error' ? 'danger' : r.needsAttention ? 'warn' : ''}`}>{r.status}</span> {formatTime(r.startedAt)} ·{' '}
              {r.trigger.kind === 'event' ? r.trigger.event.name : r.trigger.kind}
              {r.needsAttention && ' · needs you'}
              <div className="muted">{r.summary ?? r.errorText ?? ''}</div>
              <span className="row">
                {r.conversationId && (
                  <button
                    className="link"
                    onClick={() => onOpen({ view: 'chat', conversationId: r.conversationId!, ...(r.messageId ? { messageId: r.messageId } : {}) })}
                  >
                    conversation
                  </button>
                )}
                <button className="link" onClick={() => onOpen({ view: 'processes', focusId: r.id })}>
                  process log
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
