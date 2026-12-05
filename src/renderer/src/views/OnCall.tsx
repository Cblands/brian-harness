import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AUTONOMY_LABELS } from '@shared/autonomy';
import {
  ALERT_PRIORITIES,
  ONCALL_SYSTEM_NAME,
  alertRef,
  priorityRank,
  type AlertDetail,
  type AlertListItem,
  type AlertPriority,
  type AwsLogin,
  type OnCallStatus,
  type SourceHealth,
} from '@shared/oncall';
import type { BrainNote } from '@shared/types';
import { api, formatRelative, formatTime, formatUsd } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { InvestigateButton } from '../components/Investigate';
import { DiscussButton } from '../components/Discuss';
import { Markdown } from '../components/Markdown';
import { levelOf, useData } from '../stores/data';
import { HEALTH_LABEL } from './oncall/shared';
import { approveProposal } from './Autonomy';

type Scope = 'mine' | 'team' | 'all';
const VERDICT_CLASS: Record<string, string> = { noise: 'ok', known: '', needs_human: 'danger', unknown: 'warn' };

/** On-call: open alerts, their investigations, and the health of every source. */
export function OnCallView({ focusId }: { focusId?: string }) {
  const { showError } = useData('showError');
  const [scope, setScope] = useState<Scope>('mine');
  const [maxPriority, setMaxPriority] = useState<AlertPriority | ''>('');
  const [selected, setSelected] = useState<string | null>(focusId ?? null);
  // My on-call username (usually my email): "acked by you" instead of the whole address.
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    api
      .invoke('oncall:getSettings')
      .then((s) => setMe(s.username.trim().toLowerCase() || null))
      .catch(() => {});
  }, []);
  const ackedBy = (who: string | null) => (!who ? 'acked' : me && who.trim().toLowerCase() === me ? 'acked by you' : `acked by ${who}`);
  // Declared after the settings read above, so the first reads go out in that order.
  const { data: alerts, reload: reloadAlerts } = useIpcQuery('alerts:list', { on: 'oncall:changed', onError: showError });
  const {
    data: status,
    reload: reloadStatus,
    setData: setStatus,
  } = useIpcQuery('oncall:status', { on: ['oncall:changed', 'oncall:polled'], onError: showError });
  const load = useCallback(() => {
    reloadAlerts();
    reloadStatus();
  }, [reloadAlerts, reloadStatus]);
  useEffect(() => {
    if (focusId) setSelected(focusId);
  }, [focusId]);

  const inScope = (a: AlertListItem, s: Scope) => (s === 'all' ? true : a.scope === s && a.status === 'open');
  const shown = (alerts ?? []).filter((a) => inScope(a, scope) && (!maxPriority || priorityRank(a.priority) <= priorityRank(maxPriority)));
  // One row per incident (alerts that are the same thing); the drawer lists its alerts.
  const groups = [
    ...shown.reduce((m, a) => m.set(a.incident?.id ?? a.id, [...(m.get(a.incident?.id ?? a.id) ?? []), a]), new Map<string, AlertListItem[]>()).values(),
  ].map((group) => {
    const lead =
      group.find((x) => x.id === x.incident?.firstAlertId) ??
      [...group].sort((x, y) => priorityRank(x.priority) - priorityRank(y.priority) || x.createdAt - y.createdAt)[0]!;
    const top = group.reduce((p, x) => (priorityRank(x.priority) < priorityRank(p) ? x.priority : p), lead.priority);
    return { a: lead, group, top };
  });

  return (
    <div className="page" data-testid="oncall-view">
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>On-call</h1>
        <OnCallPill status={status} onChanged={load} />
        <span className="spacer" />
        <button onClick={() => api.invoke('oncall:pollNow').then(setStatus).then(load).catch(showError)} disabled={status?.opsgenie.polling}>
          {status?.opsgenie.polling ? 'Polling…' : 'Poll now'}
        </button>
      </div>
      <HealthStrip status={status} onStatus={setStatus} />
      <div className="row wrap" style={{ margin: '12px 0' }}>
        <div className="seg" role="radiogroup" aria-label="Alerts">
          {(['mine', 'team', 'all'] as const).map((s) => {
            const n = (alerts ?? []).filter((a) => inScope(a, s)).length;
            return (
              <button key={s} role="radio" aria-checked={scope === s} className={scope === s ? 'on' : ''} onClick={() => setScope(s)}>
                {s === 'mine' ? 'Mine' : s === 'team' ? 'Team' : 'All'}
                {n ? ` ${n}` : ''}
              </button>
            );
          })}
        </div>
        <label className="row small">
          Priority
          <select aria-label="Priority filter" value={maxPriority} onChange={(e) => setMaxPriority(e.target.value as AlertPriority | '')}>
            <option value="">any</option>
            {ALERT_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p === 'P1' ? 'P1 only' : `${p} or higher`}
              </option>
            ))}
          </select>
        </label>
        {scope === 'all' && <span className="muted small">All = open alerts of mine and my team, and alerts closed in the last day.</span>}
      </div>
      {alerts && shown.length === 0 && (
        <div className="empty">
          <div style={{ fontSize: 15 }}>{scope === 'mine' ? 'No open alerts of yours.' : 'Nothing here.'}</div>
          {status?.opsgenie.health === 'not_configured' && <div className="small">Set up {ONCALL_SYSTEM_NAME[status.connection]} in Settings › On-call.</div>}
        </div>
      )}
      {shown.length > 0 && (
        <div className="table-scroll">
          <table data-testid="alerts-table" className="alerts-table">
            <thead>
              <tr>
                <th style={{ width: 48 }}>Pri</th>
                <th style={{ width: 120 }}>Status</th>
                <th style={{ width: 64 }}>Age</th>
                <th>Message</th>
                <th style={{ width: 136 }}>Investigation</th>
                <th style={{ width: 196 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(({ a, group, top }) => (
                <tr
                  key={a.id}
                  data-alert={a.tinyId ?? a.id}
                  className={a.id === selected ? 'highlight' : ''}
                  onClick={() => setSelected(a.id === selected ? null : a.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <td>
                    <span className={`chip${priorityRank(top) <= 1 ? ' danger' : priorityRank(top) === 2 ? ' warn' : ''}`}>{top}</span>
                  </td>
                  <td className="small status-cell">
                    {group.length > 1 ? (
                      [
                        `${group.filter((x) => x.status === 'open' && !x.acknowledged).length} open`,
                        `${group.filter((x) => x.acknowledged).length} acked`,
                        `${group.filter((x) => x.status === 'closed').length} closed`,
                      ]
                        .filter((t) => !t.startsWith('0 '))
                        .join(' · ')
                    ) : a.status === 'closed' ? (
                      'closed'
                    ) : a.acknowledged ? (
                      <span className="ellipsis" title={a.acknowledgedBy ?? undefined}>
                        {ackedBy(a.acknowledgedBy)}
                      </span>
                    ) : (
                      'open'
                    )}
                    {group.length === 1 && a.autoAckedAt && (
                      <span className="chip ok" style={{ marginLeft: 4 }} title="Acknowledged automatically by Brian while you were on call">
                        auto {Math.max(1, Math.round((a.autoAckedAt - a.createdAt) / 1000))} s
                      </span>
                    )}
                    {a.scope === 'team' && (
                      <span className="chip" style={{ marginLeft: 4 }}>
                        team
                      </span>
                    )}
                  </td>
                  <td className="small">{formatRelative(a.createdAt)}</td>
                  <td className="message-cell">
                    <span className="muted small">{alertRef(a)} </span>
                    {a.message}
                    {group.length > 1 && (
                      <span className="chip accent" style={{ marginLeft: 6 }} title="Alerts that are the same thing: one incident, investigated once">
                        ×{group.length}
                      </span>
                    )}
                    {a.incident?.skippedReason && !a.investigation && (
                      <span className="chip warn" style={{ marginLeft: 6 }} title={a.incident.skippedReason}>
                        not investigated (storm)
                      </span>
                    )}
                    <div className="muted small" data-testid="alert-runbook">
                      runbook {a.runbook?.name ?? '—'}
                    </div>
                  </td>
                  <td className="small">
                    <VerdictChip inv={a.investigation} />
                    {a.fix && <FixChip fix={a.fix} />}
                    {group.some((x) => x.proposals.length) && (
                      <span className="chip accent" style={{ marginLeft: 4 }} title={group.flatMap((x) => x.proposals.map((p) => p.title)).join('\n')}>
                        {group.reduce((n, x) => n + x.proposals.length, 0)} waiting
                      </span>
                    )}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <div className="row nowrap" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      {a.status === 'open' && (
                        <InvestigateButton
                          alertId={a.id}
                          investigated={!!a.investigation && a.investigation.status !== 'running'}
                          running={a.investigation?.status === 'running'}
                          onStarted={load}
                        />
                      )}
                      {a.url && (
                        <a className="button" href={a.url} target="_blank" rel="noreferrer" title="Open the alert">
                          ↗
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && <AlertDrawer id={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

/** Am I on call? From the schedule (read-only here) or the manual switch. */
function OnCallPill({ status, onChanged }: { status: OnCallStatus | null; onChanged(): void }) {
  const { showError } = useData('showError');
  if (!status) return null;
  const s = status.onCall;
  const label = s.onCall ? `On call${s.until ? ` until ${formatTime(s.until)}` : ''}` : 'Not on call';
  const why =
    s.source === 'schedule'
      ? `From ${ONCALL_SYSTEM_NAME[status?.connection ?? 'opsgenie']}: ${s.schedules.map((x) => `${x.name}${x.onCall ? ' (you)' : ''}`).join(', ') || 'no schedules'}`
      : s.source === 'fallback'
        ? (s.detail ?? 'Using the manual switch')
        : 'Manual switch';
  return (
    <span className="row small" data-testid="oncall-pill" style={{ marginLeft: 12, gap: 6 }} title={why}>
      <span className={`chip${s.onCall ? ' ok' : ''}`}>{label}</span>
      {s.source !== 'schedule' ? (
        <label className="row" title="While you're on call Brian acts on your alerts: banners, auto-ack (if on), investigations">
          <input
            type="checkbox"
            aria-label="I'm on call"
            checked={s.onCall}
            onChange={(e) => api.invoke('oncall:setSettings', { manualOnCall: e.target.checked }).then(onChanged).catch(showError)}
          />
          I&apos;m on call
        </label>
      ) : (
        <span className="muted">from your schedule</span>
      )}
      {s.source === 'fallback' && <span className="chip warn">{s.detail}</span>}
    </span>
  );
}

function VerdictChip({ inv }: { inv: AlertListItem['investigation'] }) {
  if (!inv) return <span className="muted">—</span>;
  if (inv.status === 'running') return <span className="chip accent">investigating…</span>;
  if (inv.status !== 'done') return <span className="chip warn">{inv.status === 'stopped' ? 'stopped' : 'failed'}</span>;
  return (
    <>
      <span
        className={`chip ${VERDICT_CLASS[inv.verdict ?? 'unknown'] ?? ''}`}
        title={`${inv.cause ? `${inv.cause}\n\n` : ''}Click the row to read the report.`}
        data-testid="verdict"
      >
        {(inv.verdict ?? 'unknown').replace('_', ' ')}
        {inv.confidence ? ` · ${inv.confidence}` : ''}
      </span>
      {inv.needsLogin.length > 0 && (
        <span className="chip warn" style={{ marginLeft: 4 }} title={blindText(inv.needsLogin)} data-testid="verdict-login">
          AWS login expired
        </span>
      )}
    </>
  );
}

function blindText(logins: AwsLogin[]): string {
  return `It couldn't read AWS ${logins.map((l) => l.label).join(' or ')}: the SSO login had expired, so the verdict rests on less evidence. Log in, then Re-investigate.`;
}

function HealthStrip({ status, onStatus }: { status: OnCallStatus | null; onStatus(s: OnCallStatus): void }) {
  const { showError, navigate } = useData('showError', 'navigate');
  if (!status) return null;
  const chip = (label: string, h: SourceHealth, detail: string | null, extra?: ReactNode) => (
    <span className="row small" key={label} style={{ gap: 4 }} title={detail ?? undefined} data-source={label}>
      <strong>{label}</strong>
      <span className={`chip${h === 'ok' ? ' ok' : h === 'not_configured' ? '' : ' warn'}`}>{HEALTH_LABEL[h]}</span>
      {extra}
    </span>
  );
  const og = status.opsgenie;
  return (
    <div className="card row wrap" data-testid="oncall-health" style={{ gap: 16 }}>
      {chip(
        ONCALL_SYSTEM_NAME[status.connection],
        og.health,
        og.lastPollError ?? og.detail,
        og.lastPollAt ? <span className="muted">polled {formatRelative(og.lastPollAt)}</span> : null,
      )}
      {status.aws.length === 0
        ? chip('AWS', 'not_configured', null)
        : status.aws.map((e) =>
            chip(
              `AWS ${e.label}`,
              e.health,
              e.detail,
              e.health === 'needs_login' ? (
                <button className="link" onClick={() => api.invoke('oncall:awsLogin', { profile: e.profile }).catch(showError)}>
                  Run in Terminal
                </button>
              ) : null,
            ),
          )}
      {status.aws.length > 0 && (
        <span
          className="row small"
          style={{ gap: 4 }}
          title={status.awsCli.found ? 'Investigations read AWS through the AWS CLI first' : 'Install AWS CLI v2; until then investigations use the SDK tools'}
        >
          <strong>AWS CLI</strong>
          <span className={`chip${status.awsCli.found ? ' ok' : ' warn'}`}>
            {status.awsCli.found ? (status.awsCli.version ?? 'found') : 'not found (SDK fallback)'}
          </span>
        </span>
      )}
      {chip('New Relic', status.newRelic.health, status.newRelic.detail)}
      <span className="spacer" />
      <button className="link small" onClick={() => api.invoke('oncall:checkSources').then(onStatus).catch(showError)}>
        Check sources
      </button>
      <button className="link small" onClick={() => navigate({ view: 'settings', tab: 'oncall' })}>
        Settings
      </button>
    </div>
  );
}

const FIX_LABEL: Record<string, string> = {
  planning: 'planning a fix…',
  planned: 'fix ready',
  no_fix: 'no code fix',
  implementing: 'opening PRs…',
  opened: 'PR open',
  failed: 'fix failed',
  stopped: 'fix stopped',
};

function FixChip({ fix }: { fix: NonNullable<AlertListItem['fix']> }) {
  return (
    <span
      className={`chip${fix.status === 'planned' || fix.status === 'opened' ? ' accent' : fix.status === 'failed' ? ' warn' : ''}`}
      style={{ marginLeft: 4 }}
      data-testid="fix-chip"
    >
      {fix.status === 'opened' && fix.prsOpened > 1 ? `${fix.prsOpened} PRs open` : FIX_LABEL[fix.status]}
    </span>
  );
}

/**
 * The fix for a real alert: a powerful model's plan (read-only) and, per repo, Open PR (your click
 * and confirm implement it, run the tests, commit as you and open a draft PR).
 */
function FixSection({ detail, onChanged }: { detail: AlertDetail; onChanged(): void }) {
  const { showError, navigate, taskTypes } = useData('showError', 'navigate', 'taskTypes');
  const [plan, setPlan] = useState<BrainNote | null>(null);
  const fix = detail.fixes[0] ?? null;
  const inv = detail.alert.investigation;
  useEffect(() => {
    if (fix?.noteId)
      api
        .invoke('notes:get', { id: fix.noteId })
        .then(setPlan)
        .catch(() => setPlan(null));
    else setPlan(null);
  }, [fix?.noteId]);
  const canPr = levelOf(taskTypes, 'github.open_pr') !== 'observe';
  const propose = () => api.invoke('alerts:planFix', { id: detail.alert.id }).then(onChanged).catch(showError);
  const open = (repos: string[] | undefined, what: string) => {
    if (
      !confirm(
        `${what}\n\nA coding agent makes the change in a fresh checkout of the default branch, the repo's lint and tests run, and it is committed as you. The draft PR then waits here for your approval. Nothing is merged.`,
      )
    )
      return;
    api.invoke('alerts:openFixPrs', { fixId: fix!.id, repos }).then(onChanged).catch(showError);
  };
  const real = inv?.status === 'done' && (inv.verdict === 'needs_human' || inv.verdict === 'known');
  return (
    <section className="stack small" data-testid="alert-fix">
      <div className="row">
        <strong>Fix</strong>
        {fix && <span className="chip">{FIX_LABEL[fix.status]}</span>}
        <span className="spacer" />
        {inv?.status === 'done' && (!fix || ['no_fix', 'failed', 'stopped'].includes(fix.status)) && (
          <button
            className={real ? 'primary' : ''}
            onClick={() => void propose()}
            title="A powerful model reads the incident's repos and plans a fix; nothing is changed"
          >
            {fix ? 'Plan again' : 'Propose a fix'}
          </button>
        )}
      </div>
      {!fix && (
        <span className="muted">
          {inv?.status === 'done'
            ? real
              ? 'Not planned yet.'
              : 'The investigation did not find a real problem; you can still ask for a fix.'
            : 'Investigate first: fixes are planned from the investigation.'}
        </span>
      )}
      {fix?.status === 'planning' && <span className="muted">Planning with {fix.modelId ?? 'the fix model'} (read-only)…</span>}
      {fix?.errorText && <span className="error-text">{fix.errorText}</span>}
      {fix?.plan && (
        <>
          {fix.plan.summary && <span>{fix.plan.summary}</span>}
          {fix.noteId && (
            <div className="row">
              <DiscussButton
                kind="fix_plan"
                refId={fix.id}
                label="Discuss the plan"
                disabled={fix.status === 'implementing' ? 'Opening PRs; discuss once it finishes' : null}
              />
            </div>
          )}
          {fix.plan.repos.map((r) => {
            const pr = fix.prs.find((p) => p.repo === r.repo);
            return (
              <div key={r.repo} className="row wrap" data-repo={r.repo}>
                <span style={{ flex: 1 }}>
                  <code>{r.repo}</code> · {r.title} <span className={`chip${r.risk === 'high' ? ' warn' : ''}`}>risk {r.risk}</span>
                  {pr?.status === 'failed' || pr?.status === 'no_change' ? <span className="error-text"> · {pr.error}</span> : null}
                </span>
                {pr?.url ? (
                  <a className="button" href={pr.url} target="_blank" rel="noreferrer">
                    PR ↗
                  </a>
                ) : pr?.status === 'implementing' ? (
                  <button disabled>Working…</button>
                ) : pr?.status === 'committed' ? (
                  <span className="muted">committed; PR waiting for approval</span>
                ) : canPr ? (
                  <button
                    className="primary"
                    disabled={fix.status === 'implementing'}
                    onClick={() => open([r.repo], `Open a draft PR in ${r.repo}: “${r.title}”?`)}
                  >
                    Open PR
                  </button>
                ) : null}
                {pr?.noteId && (
                  <button className="link" onClick={() => navigate({ view: 'note', id: pr.noteId! })}>
                    report
                  </button>
                )}
              </div>
            );
          })}
          {canPr && fix.plan.repos.length > 1 && fix.plan.repos.some((r) => !fix.prs.find((p) => p.repo === r.repo && (p.url || p.status === 'committed'))) && (
            <div className="row">
              <button
                className="primary"
                disabled={fix.status === 'implementing'}
                onClick={() => open(undefined, `Open draft PRs in ${fix.plan!.repos.map((r) => r.repo).join(', ')}?`)}
              >
                Open all PRs
              </button>
            </div>
          )}
          {!canPr && <span className="muted">github.open_pr is at Observe; raise it in Settings › Autonomy to open PRs from here.</span>}
        </>
      )}
      {plan && (
        <details>
          <summary>The plan</summary>
          <div className="md card">
            <Markdown text={plan.body} />
          </div>
        </details>
      )}
    </section>
  );
}

/** Every alert in the drawer's incident (they share one investigation). */
function IncidentAlerts({ incidentId }: { incidentId: string }) {
  const { showError } = useData('showError');
  const [alerts, setAlerts] = useState<AlertListItem[]>([]);
  useEffect(() => {
    const load = () =>
      api
        .invoke('alerts:list')
        .then((all) => setAlerts(all.filter((x) => x.incident?.id === incidentId)))
        .catch(showError);
    void load();
    return api.on('oncall:changed', () => void load());
  }, [incidentId, showError]);
  return (
    <details className="small" data-testid="incident-alerts" open={alerts.length <= 10}>
      <summary>Incident: {alerts.length} alerts that look the same, investigated once</summary>
      {alerts.map((x) => (
        <div key={x.id} className={x.status === 'closed' ? 'muted' : ''}>
          {formatTime(x.createdAt)} · {x.priority} {alertRef(x)} {x.message}
          {x.acknowledged ? ' · acked' : ''}
          {x.status === 'closed' ? ' · closed' : ''}
        </div>
      ))}
    </details>
  );
}

type WriteKind = 'opsgenie.ack' | 'opsgenie.note' | 'opsgenie.close';

function AlertDrawer({ id, onClose }: { id: string; onClose(): void }) {
  const { showError, taskTypes, navigate } = useData('showError', 'taskTypes', 'navigate');
  const [d, setD] = useState<AlertDetail | null>(null);
  const [report, setReport] = useState<BrainNote | null>(null);
  const [note, setNote] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const loaded = !!d;
  // The drawer sits under the table: bring it into view when a row is picked.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [id, loaded]);
  const reportInv = report ? (d?.investigations.find((i) => i.noteId === report.id) ?? null) : null;
  const load = useCallback(() => {
    api
      .invoke('alerts:get', { id })
      .then((x) => {
        setD(x);
        const done = x.investigations.find((i) => i.status === 'done' && i.noteId);
        if (done?.noteId)
          api
            .invoke('notes:get', { id: done.noteId })
            .then(setReport)
            .catch(() => setReport(null));
        else setReport(null);
      })
      .catch(showError);
  }, [id, showError]);
  useEffect(() => {
    load();
    return api.on('oncall:changed', load);
  }, [load]);
  if (!d) return null;
  const a = d.alert;
  const propose = (kind: WriteKind, text?: string) => {
    const level = levelOf(taskTypes, kind);
    const what = kind === 'opsgenie.ack' ? 'Acknowledge' : kind === 'opsgenie.note' ? 'Add this note to' : 'Close';
    const runs = level === 'act_with_approval' || level === 'act_and_report';
    // At Act with approval Brian asks in its own dialog, and that answer is the approval.
    if (
      level !== 'act_with_approval' &&
      !confirm(
        `${what} ${a.priority} ${alertRef(a)} ?${runs ? '' : `\n\n${kind} is at ${AUTONOMY_LABELS[level].label}: this creates a proposal in the Inbox; it won't run from here.`}`,
      )
    )
      return;
    api
      .invoke('alerts:propose', { id: a.id, kind, note: text })
      .then(() => {
        setNote('');
        load();
      })
      .catch(showError);
  };
  const can = (kind: WriteKind) => levelOf(taskTypes, kind) !== 'observe';
  const observeAll = !can('opsgenie.ack') && !can('opsgenie.note') && !can('opsgenie.close');
  const details = Object.entries(a.details);
  return (
    <div className="card stack" style={{ marginTop: 16, scrollMarginTop: 12 }} data-testid="alert-drawer" ref={box}>
      <div className="row">
        <strong>
          {a.priority} {alertRef(a)} {a.message}
        </strong>
        <span className="spacer" />
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="small muted">
        {[
          a.status,
          a.acknowledged ? `acknowledged${a.acknowledgedBy ? ` by ${a.acknowledgedBy}` : ''}` : 'not acknowledged',
          `created ${formatTime(a.createdAt)}`,
          a.source,
          a.alias ? `alias ${a.alias}` : null,
          a.owner ? `owner ${a.owner}` : null,
          a.tags.length ? `tags ${a.tags.join(', ')}` : null,
          a.runbook ? `runbook ${a.runbook.name}` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {a.incident && a.incident.alertCount > 1 && <IncidentAlerts incidentId={a.incident.id} />}
      {a.description && (
        <pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
          {a.description}
        </pre>
      )}
      {details.length > 0 && (
        <table className="small">
          <tbody>
            {details.map(([k, v]) => (
              <tr key={k}>
                <td style={{ width: 160 }}>{k}</td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {a.status === 'open' && (
        <div className="row wrap">
          <InvestigateButton
            alertId={a.id}
            investigated={d.investigations.some((i) => i.status !== 'running')}
            running={d.investigations[0]?.status === 'running'}
            onStarted={load}
          />
          {can('opsgenie.ack') && (
            <button onClick={() => propose('opsgenie.ack')} disabled={a.acknowledged}>
              Ack
            </button>
          )}
          {can('opsgenie.note') && (
            <>
              <input
                aria-label="Note"
                placeholder="Note on the alert"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                style={{ flex: 1, minWidth: 200 }}
              />
              <button onClick={() => propose('opsgenie.note', note)} disabled={!note.trim()}>
                Add note
              </button>
            </>
          )}
          {can('opsgenie.close') && <button onClick={() => propose('opsgenie.close')}>Close alert</button>}
          {observeAll && (
            <span className="muted small">
              Ack, notes and close are at Observe.{' '}
              <button className="link" onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}>
                Settings › Autonomy
              </button>
            </span>
          )}
          {a.url && (
            <a className="button" href={a.url} target="_blank" rel="noreferrer">
              Open alert ↗
            </a>
          )}
        </div>
      )}
      {a.proposals.length > 0 && (
        <section className="stack small" data-testid="alert-proposals">
          <strong>Waiting for you</strong>
          {a.proposals.map((p) => (
            <div key={p.id} className="row wrap">
              <span style={{ flex: 1 }}>
                {p.title}{' '}
                <span className="muted">
                  · {p.actor === 'agent' ? 'from the investigation' : 'from you'} · {p.taskKind}
                </span>
              </span>
              <button className="primary" onClick={() => approveProposal(p.id, levelOf(taskTypes, p.taskKind)).then(load).catch(showError)}>
                Approve
              </button>
              <button onClick={() => api.invoke('proposals:reject', { id: p.id }).then(load).catch(showError)}>Reject</button>
            </div>
          ))}
        </section>
      )}
      <section className="stack" data-testid="alert-report">
        <strong>Investigation report</strong>
        {report ? (
          <>
            {reportInv?.via && (
              <span className="muted small" data-testid="report-via">
                From the investigation of {reportInv.via}, an earlier alert of this incident.
              </span>
            )}
            {reportInv && reportInv.needsLogin.length > 0 && (
              <div className="row wrap small" data-testid="report-login">
                <span className="chip warn">AWS login expired</span>
                <span style={{ flex: 1, minWidth: 200 }}>{blindText(reportInv.needsLogin)}</span>
                {reportInv.needsLogin.map((l) => (
                  <button
                    key={l.label}
                    onClick={() => api.invoke('oncall:awsLogin', { profile: l.profile }).catch(showError)}
                    title={`Opens Terminal with: aws sso login --profile ${l.profile}`}
                  >
                    Log in to {l.label}
                  </button>
                ))}
              </div>
            )}
            <div className="md card">
              <Markdown text={report.body} />
            </div>
            <div className="row">
              <button className="link small" onClick={() => navigate({ view: 'note', id: report.id })}>
                Open as a page
              </button>
              <span className="spacer" />
              {reportInv && <DiscussButton kind="investigation" refId={reportInv.id} label="Discuss with the investigator" />}
            </div>
          </>
        ) : (
          <span className="muted small">{d.investigations[0]?.status === 'running' ? 'Investigating…' : 'Not investigated yet.'}</span>
        )}
      </section>
      <FixSection detail={d} onChanged={load} />
      {d.investigations.length > 0 && (
        <section className="stack small" data-testid="alert-investigations">
          <strong>Investigations</strong>
          <table>
            <tbody>
              {d.investigations.map((i) => (
                <tr key={i.id}>
                  <td style={{ width: 130 }}>{formatTime(i.startedAt)}</td>
                  <td style={{ width: 70 }}>
                    {i.trigger}
                    {i.via && <div className="muted">on {i.via}</div>}
                  </td>
                  <td>
                    {i.status === 'done'
                      ? `${(i.verdict ?? 'unknown').replace('_', ' ')} (${i.confidence ?? '?'})${i.cause ? ` — ${i.cause}` : ''}`
                      : i.status === 'running'
                        ? 'running…'
                        : `${i.status}: ${i.errorText ?? ''}`}
                    {i.needsLogin.length > 0 && (
                      <span className="chip warn" style={{ marginLeft: 6 }} title={blindText(i.needsLogin)}>
                        AWS login expired
                      </span>
                    )}
                  </td>
                  <td style={{ width: 150 }} className="muted">
                    {i.toolCalls} tool call{i.toolCalls === 1 ? '' : 's'} · {formatUsd(i.costUsd)}
                  </td>
                  <td style={{ width: 110 }}>
                    {i.noteId && (
                      <button className="link" onClick={() => navigate({ view: 'note', id: i.noteId! })}>
                        report
                      </button>
                    )}
                    {i.processId && (
                      <button className="link" onClick={() => navigate({ view: 'processes', focusId: i.processId! })}>
                        log
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <section className="stack small">
        <strong>Notes</strong>
        {d.notes.length === 0 ? (
          <span className="muted">None.</span>
        ) : (
          d.notes.map((n) => (
            <div key={n.offset}>
              {formatTime(n.createdAt)} · {n.owner ?? '?'}: {n.note}
            </div>
          ))
        )}
      </section>
      <details className="small">
        <summary>Activity log ({d.logs.length})</summary>
        {d.logs.map((l) => (
          <div key={l.offset} className="muted">
            {formatTime(l.createdAt)} · {l.log}
          </div>
        ))}
      </details>
    </div>
  );
}
