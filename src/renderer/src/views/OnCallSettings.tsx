import { useEffect, useState } from 'react';
import { DEFAULT_ALERT_QUERY, DEFAULT_ROOTLY_QUERY, ONCALL_SYSTEM_NAME, type OnCallSettings, type OnCallStatus } from '@shared/oncall';
import { api, formatRelative } from '../api';
import { HowTo } from '../components/HowTo';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useSettings } from '../hooks/useSettings';
import { levelOf, useData } from '../stores/data';
import { AWS_REGIONS, AtlassianFields, HEALTH_LABEL, NewRelicAccountIdsField, SecretRow, TextField, type OnCallPatch } from './oncall/shared';
import { RunbooksCard } from './Runbooks';

/** Settings › On-call: OpsGenie, log sources, investigation limits, runbooks. */
export function OnCallPanel() {
  const { showError, navigate } = useData('showError', 'navigate');
  // Optimistic: controls reflect the change immediately; the saved result replaces it.
  const {
    settings: s,
    setSettings: setS,
    save,
  } = useSettings('oncall:getSettings', 'oncall:setSettings', {
    onError: showError,
    optimistic: (cur, patch) => ({ ...cur, ...patch }) as OnCallSettings,
  });
  const { data: status, setData: setStatus } = useIpcQuery('oncall:status', { on: ['oncall:changed', 'oncall:polled'], onError: showError });
  if (!s) return null;
  const og = status?.opsgenie;

  return (
    <div className="stack" style={{ maxWidth: 820 }} data-testid="oncall-settings">
      <HowTo id="oncall">
        <p>
          Brian polls your on-call system (Rootly, Jira Service Management or OpsGenie) for alerts that are yours, puts each one in the Inbox (P1–P3 not yet
          acknowledged need you; P4–P5 and acknowledged ones go to Activity), and closes the row when the alert closes. The investigation agent then reads the
          runbook, logs and metrics and writes a report.
        </p>
        <p>
          Everything is read-only unless you raise <code>opsgenie.ack</code>, <code>opsgenie.note</code> or <code>opsgenie.close</code> in Settings › Autonomy
          (all start at Observe). Keys are encrypted with the macOS Keychain and never reach a model.
        </p>
      </HowTo>

      <div className="card stack" data-testid="oncall-opsgenie">
        <div className="row">
          <strong>{SYSTEM_NAME[s.connection]}</strong>
          <span className="spacer" />
          {og && (
            <span className={`chip${og.health === 'ok' ? '' : ' warn'}`} title={og.lastPollError ?? undefined}>
              {HEALTH_LABEL[og.health]}
            </span>
          )}
        </div>
        <span className="small">
          {og?.detail ?? ''}
          {og?.lastPollAt ? ` · last poll ${formatRelative(og.lastPollAt)}` : ''}
          {og?.lastPollError ? <span className="error-text"> · {og.lastPollError}</span> : null}
        </span>
        <label className="row small">
          <input type="checkbox" checked={s.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />
          Watch my {SYSTEM_NAME[s.connection]} alerts
        </label>
        <div className="stack small" data-testid="oncall-connection">
          <div className="row wrap">
            <span>Connect with</span>
            <select aria-label="Connection" value={s.connection} onChange={(e) => void save({ connection: e.target.value as OnCallSettings['connection'] })}>
              <option value="rootly">Rootly (my API key)</option>
              <option value="atlassian">My Atlassian account (Jira Service Management)</option>
              <option value="opsgenie">An OpsGenie API key</option>
            </select>
            <span className={`chip${s.connected ? '' : ' warn'}`}>{s.connected ? 'set up' : 'not set up'}</span>
          </div>
          {s.connection === 'rootly' ? (
            <>
              <span className="muted">
                Brian uses your personal Rootly API key: it sees the alerts and on-call shifts you can see, and anything it acknowledges, notes or resolves is
                yours. Urgencies become P1–P5 (Critical P1, High P2, Medium P3, Low P4).
              </span>
              <SecretRow
                label="Rootly API key"
                hint="Rootly › Account › Manage API Keys › Generate New API Key (a personal key acts as you)."
                has={s.hasRootlyToken}
                onSave={(v) => api.invoke('oncall:setSecret', { name: 'rootly_token', value: v }).then(setS).catch(showError)}
              />
            </>
          ) : s.connection === 'atlassian' ? (
            <>
              <span className="muted">
                Brian signs in as you to Jira Service Management Operations (where OpsGenie lives now): it sees the alerts and schedules you can see, and
                anything it acknowledges or notes is yours. No integration is needed.
              </span>
              <AtlassianFields s={s} save={save} />
              <SecretRow
                label="API token"
                hint="A classic token: id.atlassian.com › Security › Create and manage API tokens › Create API token (not “with scopes”)."
                has={s.hasAtlassianToken}
                onSave={(v) => api.invoke('oncall:setSecret', { name: 'atlassian_token', value: v }).then(setS).catch(showError)}
              />
            </>
          ) : (
            <>
              <label className="row">
                Region
                <select value={s.region} onChange={(e) => void save({ region: e.target.value as 'us' | 'eu' })}>
                  <option value="us">US (api.opsgenie.com)</option>
                  <option value="eu">EU (api.eu.opsgenie.com)</option>
                </select>
              </label>
              <SecretRow
                label="API key (read)"
                hint="An API integration key with Read access. Used for every poll and read."
                has={s.hasReadKey}
                onSave={(v) => api.invoke('oncall:setSecret', { name: 'opsgenie_read', value: v }).then(setS).catch(showError)}
              />
              <SecretRow
                label="API key (write, optional)"
                hint="A key with Create and Update access, used only when you approve an Ack, Note or Close. Without it, writes use the read key."
                has={s.hasWriteKey}
                onSave={(v) => api.invoke('oncall:setSecret', { name: 'opsgenie_write', value: v }).then(setS).catch(showError)}
              />
              <label className="stack">
                <span>
                  My OpsGenie username{' '}
                  <span className="muted">(usually your login email; OpsGenie keys are not tied to a person, so Brian can&apos;t look it up)</span>
                </span>
                <TextField value={s.username} placeholder="you@example.com" onSave={(username) => void save({ username })} />
              </label>
            </>
          )}
        </div>
        <div className="stack small" data-testid="oncall-mode">
          <div className="row wrap">
            <span>Am I on call?</span>
            <select aria-label="On-call mode" value={s.onCallMode} onChange={(e) => void save({ onCallMode: e.target.value as 'schedule' | 'manual' })}>
              <option value="schedule">{s.connection === 'rootly' ? 'From my Rootly on-call shifts' : `From my ${SYSTEM_NAME[s.connection]} schedules`}</option>
              <option value="manual">Manual switch</option>
            </select>
            <label className="row">
              <input type="checkbox" checked={s.manualOnCall} onChange={(e) => void save({ manualOnCall: e.target.checked })} />
              I&apos;m on call {s.onCallMode === 'schedule' ? '(used only when schedules can’t be read)' : ''}
            </label>
            {status && (
              <span className={`chip${status.onCall.onCall ? ' ok' : ''}`} title={status.onCall.detail ?? undefined}>
                {status.onCall.onCall ? 'on call now' : 'not on call'}
                {status.onCall.source === 'fallback' ? ' (switch)' : ''}
              </span>
            )}
          </div>
          {s.onCallMode === 'schedule' && (
            <label className="stack">
              <span>
                Schedules to check{' '}
                <span className="muted">
                  {s.connection === 'rootly'
                    ? '(names, comma separated; empty = all your Rootly on-call shifts, any schedule or escalation level)'
                    : s.connection === 'atlassian'
                      ? '(names, comma separated; empty = every schedule whose rotation lists you. Name it if you are on call through a team.)'
                      : '(names, comma separated; empty = every schedule you’re in. Reading schedules needs a key with configuration access.)'}
                </span>
              </span>
              <TextField
                value={s.schedules.join(', ')}
                placeholder="e.g. Platform Primary"
                onSave={(v) =>
                  void save({
                    schedules: v
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
          )}
          {status?.onCall.detail && <span className="muted">{status.onCall.detail}</span>}
          <span className="muted">
            Off call, Brian doesn&apos;t act on alerts (no banners, auto-ack or investigations) and only fetches them as often as you set below;
            {s.onCallMode === 'schedule'
              ? ' it still checks your schedule every minute, so a shift start is noticed in time to acknowledge.'
              : ' flipping the switch on starts polling at once.'}
          </span>
        </div>
        <AutoAckRow pollSeconds={s.pollSeconds} system={SYSTEM_NAME[s.connection]} />
        <div className="row wrap small">
          <label className="row" title="While you're off call Brian doesn't act on alerts, so it only keeps them current">
            Off call, check alerts every
            <select aria-label="Off-call alert checks" value={s.offCallPollMinutes} onChange={(e) => void save({ offCallPollMinutes: Number(e.target.value) })}>
              {[...new Set([15, 60, 240, 720, 1440, 10_080, s.offCallPollMinutes])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {m >= 1440 ? (m === 1440 ? 'day' : `${m / 1440} days`) : m >= 60 ? `${m / 60} h` : `${m} min`}
                  </option>
                ))}
            </select>
          </label>
          <label className="row">
            On call, poll every
            <select value={s.pollSeconds} onChange={(e) => void save({ pollSeconds: Number(e.target.value) })}>
              {[...new Set([0, 30, 60, 120, 300, 600, s.pollSeconds])]
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? 'never (manual only)' : n < 60 ? `${n} s` : `${n / 60} min`}
                  </option>
                ))}
            </select>
          </label>
          <button onClick={() => api.invoke('oncall:pollNow').then(setStatus).catch(showError)}>Poll now</button>
        </div>
        {s.connection === 'rootly' && (
          <span className="muted small">
            Rootly has no search syntax, so Brian filters: <code>field:value</code> terms joined by AND, OR only between values of one field. Fields: notified
            (who was paged; <code>&lt;me&gt;</code> is you), teams, services, environments, source, urgency (or P1–P5), labels, message, acknowledged.
          </span>
        )}
        <QueryField
          label="Alerts that are mine"
          value={s.query}
          placeholder={s.connection === 'rootly' ? DEFAULT_ROOTLY_QUERY : DEFAULT_ALERT_QUERY}
          onSave={(query) => void save({ query })}
          team={false}
        />
        <QueryField
          label="My team's alerts (optional; shown under Team in On-call, never in the Inbox)"
          value={s.teamQuery}
          placeholder='status:open AND teams:"Platform"'
          onSave={(teamQuery) => void save({ teamQuery })}
          team
        />
        <label className="row small">
          <input type="checkbox" checked={s.bannerBypassQuiet} onChange={(e) => void save({ bannerBypassQuiet: e.target.checked })} />
          Show banners for P1 and P2 alerts even in quiet hours
        </label>
        <div className="row small">
          <button className="link" onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}>
            Autonomy for alert writes…
          </button>
          <button className="link" onClick={() => navigate({ view: 'oncall' })}>
            Open On-call
          </button>
        </div>
      </div>
      <AwsCard s={s} save={save} status={status} onStatus={setStatus} />
      <NewRelicCard s={s} save={save} status={status} onSettings={setS} onStatus={setStatus} />
      <div className="card stack" data-testid="oncall-investigation">
        <strong>Investigations</strong>
        <span className="muted small">
          While you&apos;re on call, the built-in agent <em>Investigate my alerts</em> runs the On-call Investigator on new P1–P3 alerts of yours, once per
          incident: alerts that look the same (same source and message apart from numbers, ids and hosts) within the incident window share one investigation
          (also when they keep coming back hours apart), the investigator looks back over the related window for incidents with the same root cause, and in an
          alert storm only the first few incidents in any 5 minutes are investigated (the rest are marked, and you get a banner). Change its trigger, account or
          model in Agents. Each run is limited to:
        </span>
        <div className="row wrap small">
          <label className="row">
            Tool calls
            <input
              type="number"
              min={1}
              max={200}
              value={s.investigate.maxToolCalls}
              onChange={(e) => void save({ investigate: { ...s.investigate, maxToolCalls: Number(e.target.value) || 1 } })}
              style={{ width: 64 }}
            />
          </label>
          <label className="row">
            Minutes
            <input
              type="number"
              min={1}
              max={60}
              value={s.investigate.maxMinutes}
              onChange={(e) => void save({ investigate: { ...s.investigate, maxMinutes: Number(e.target.value) || 1 } })}
              style={{ width: 64 }}
            />
          </label>
          <label
            className="row"
            title="Lookalike alerts within this long of the last one are one incident, even if the earlier ones closed (an alert that comes back every few hours stays one incident)"
          >
            Incident window (h)
            <input
              type="number"
              min={1}
              max={168}
              value={Math.round(s.investigate.incidentWindowMinutes / 60)}
              onChange={(e) => void save({ investigate: { ...s.investigate, incidentWindowMinutes: (Number(e.target.value) || 1) * 60 } })}
              style={{ width: 56 }}
            />
          </label>
          <label className="row" title="How far back the investigator looks for other incidents that may have the same root cause">
            Related look-back (h)
            <input
              type="number"
              min={1}
              max={720}
              value={s.investigate.relatedHours}
              onChange={(e) => void save({ investigate: { ...s.investigate, relatedHours: Number(e.target.value) || 1 } })}
              style={{ width: 56 }}
            />
          </label>
          <label className="row" title="Alert storms: at most this many automatic investigations start in any 5 minutes">
            Max per 5 min
            <input
              type="number"
              min={1}
              max={50}
              value={s.investigate.stormLimit}
              onChange={(e) => void save({ investigate: { ...s.investigate, stormLimit: Number(e.target.value) || 1 } })}
              style={{ width: 56 }}
            />
          </label>
          <label
            className="row"
            title="On an API account, tools are refused once the run has cost this much. On a subscription the cost is known only when the run ends, and a run over budget is flagged in its report. 0: no limit."
          >
            Budget $
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={s.investigate.budgetUsd}
              onChange={(e) => void save({ investigate: { ...s.investigate, budgetUsd: Number(e.target.value) || 0 } })}
              style={{ width: 72 }}
            />
          </label>
          <button className="link" onClick={() => navigate({ view: 'agents' })}>
            Open Agents
          </button>
        </div>
      </div>
      <FixesCard s={s} save={save} />
      <RunbooksCard envs={s.aws} />
    </div>
  );
}

function AwsCard({
  s,
  save,
  status,
  onStatus,
}: {
  s: OnCallSettings;
  save(p: OnCallPatch): Promise<void>;
  status: OnCallStatus | null;
  onStatus(st: OnCallStatus): void;
}) {
  const { showError } = useData('showError');
  const [profiles, setProfiles] = useState<string[]>([]);
  const [draft, setDraft] = useState({ label: '', profile: '', region: 'us-east-1' });
  useEffect(() => {
    api.invoke('oncall:awsProfiles').then(setProfiles).catch(showError);
  }, [showError]);
  const health = (label: string) => status?.aws.find((e) => e.label === label);
  return (
    <div className="card stack" data-testid="oncall-aws">
      <strong>AWS (CloudWatch logs and metrics)</strong>
      <span className="muted small">
        One row per environment. Profiles come from your <code>~/.aws/config</code> (SSO sessions work: Brian uses the same login as the AWS CLI). Brian only
        reads: log groups, log events, Logs Insights queries and metrics.
      </span>
      {s.aws.length > 0 && (
        <table className="small">
          <thead>
            <tr>
              <th>Label</th>
              <th>Profile</th>
              <th>Region</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {s.aws.map((e) => {
              const h = health(e.label);
              return (
                <tr key={e.label}>
                  <td>{e.label}</td>
                  <td>
                    <code>{e.profile}</code>
                    {profiles.length > 0 && !profiles.includes(e.profile) && <span className="chip warn">not in ~/.aws</span>}
                  </td>
                  <td>{e.region}</td>
                  <td title={h?.detail ?? undefined}>
                    {h ? (
                      <span className={`chip${h.health === 'ok' ? '' : ' warn'}`}>
                        {h.detail === 'not checked yet' ? 'not checked' : HEALTH_LABEL[h.health]}
                      </span>
                    ) : null}
                    {h?.health === 'needs_login' && (
                      <button className="link" onClick={() => api.invoke('oncall:awsLogin', { profile: e.profile }).catch(showError)}>
                        Run in Terminal
                      </button>
                    )}
                  </td>
                  <td>
                    <button className="link" onClick={() => void save({ aws: s.aws.filter((x) => x.label !== e.label) })}>
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="row wrap small">
        <input
          aria-label="Environment label"
          placeholder="label, e.g. prod"
          value={draft.label}
          onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          style={{ width: 120 }}
        />
        <select aria-label="AWS profile" value={draft.profile} onChange={(e) => setDraft({ ...draft, profile: e.target.value })}>
          <option value="">{profiles.length ? 'Profile…' : 'No profiles in ~/.aws/config'}</option>
          {profiles.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select aria-label="AWS region" value={draft.region} onChange={(e) => setDraft({ ...draft, region: e.target.value })}>
          {[...new Set([draft.region, ...AWS_REGIONS])].map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <button
          disabled={!draft.label.trim() || !draft.profile}
          onClick={() =>
            void save({ aws: [...s.aws, { label: draft.label.trim(), profile: draft.profile, region: draft.region }] }).then(() =>
              setDraft({ label: '', profile: '', region: draft.region }),
            )
          }
        >
          Add environment
        </button>
        <button onClick={() => api.invoke('oncall:checkSources').then(onStatus).catch(showError)} disabled={!s.aws.length}>
          Check
        </button>
      </div>
    </div>
  );
}

function NewRelicCard({
  s,
  save,
  status,
  onSettings,
  onStatus,
}: {
  s: OnCallSettings;
  save(p: OnCallPatch): Promise<void>;
  status: OnCallStatus | null;
  onSettings(x: OnCallSettings): void;
  onStatus(st: OnCallStatus): void;
}) {
  const { showError } = useData('showError');
  const nr = status?.newRelic;
  return (
    <div className="card stack" data-testid="oncall-newrelic">
      <div className="row">
        <strong>New Relic</strong>
        <span className="spacer" />
        {nr && (
          <span className={`chip${nr.health === 'ok' ? '' : ' warn'}`} title={nr.detail ?? undefined}>
            {HEALTH_LABEL[nr.health]}
          </span>
        )}
      </div>
      <span className="muted small">NRQL, entity search and recent incidents through NerdGraph, limited to the account ids below.</span>
      <SecretRow
        label="User API key"
        hint="A User key (NRAK-…) from New Relic › API keys. Its permissions are yours; Brian only runs read queries."
        has={s.newRelic.hasKey}
        onSave={(v) => api.invoke('oncall:setSecret', { name: 'newrelic', value: v }).then(onSettings).catch(showError)}
      />
      <div className="row wrap small">
        <label className="row">
          Region
          <select value={s.newRelic.region} onChange={(e) => void save({ newRelic: { ...s.newRelic, region: e.target.value as 'us' | 'eu' } })}>
            <option value="us">US (api.newrelic.com)</option>
            <option value="eu">EU (api.eu.newrelic.com)</option>
          </select>
        </label>
        <label className="row" style={{ flex: 1 }}>
          Account ids
          <NewRelicAccountIdsField s={s} save={save} />
        </label>
        <button onClick={() => api.invoke('oncall:checkSources').then(onStatus).catch(showError)} disabled={!s.newRelic.hasKey}>
          Check
        </button>
      </div>
    </div>
  );
}

/** Fixes for real alerts: the planner's account and model, and whether to plan by itself. */
function FixesCard({ s, save }: { s: OnCallSettings; save(p: OnCallPatch): Promise<void> }) {
  const { accounts, models, navigate } = useData('accounts', 'models', 'navigate');
  const agents = accounts.filter((a) => a.kind === 'cli' && a.enabled);
  const acct = agents.find((a) => a.id === s.fixes.accountId) ?? agents.find((a) => a.family === 'anthropic') ?? agents[0];
  const fixModels = models.filter((m) => m.enabled && (acct?.family === 'openai' ? m.provider === 'openai' : m.provider === 'anthropic'));
  return (
    <div className="card stack small" data-testid="oncall-fixes">
      <strong>Fixes</strong>
      <span className="muted">
        When an investigation finds a real problem (needs human, or a known cause), a powerful model reads the service&apos;s repos (the runbook&apos;s, or
        every repo in Settings › Repos) in read-only checkouts and plans a fix. In On-call, <em>Open PR</em> has a coding agent make the change in a fresh
        checkout, runs the repo&apos;s lint and tests (failing tests never become a PR), commits as you, and opens a draft PR per repo. Nothing is merged.
      </span>
      <label className="row">
        <input type="checkbox" checked={s.fixes.auto} onChange={(e) => void save({ fixes: { ...s.fixes, auto: e.target.checked } })} />
        Plan a fix by itself after an automatic investigation finds a real problem
      </label>
      <div className="row wrap">
        <label className="row">
          Account
          <select
            aria-label="Fix account"
            value={s.fixes.accountId ?? ''}
            onChange={(e) => void save({ fixes: { ...s.fixes, accountId: e.target.value || null } })}
          >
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
          <select aria-label="Fix model" value={s.fixes.modelId} onChange={(e) => void save({ fixes: { ...s.fixes, modelId: e.target.value } })}>
            {[...new Set([s.fixes.modelId, ...fixModels.map((m) => m.id)])].map((id) => (
              <option key={id} value={id}>
                {models.find((m) => m.id === id)?.displayName ?? id}
              </option>
            ))}
          </select>
        </label>
        <button className="link" onClick={() => navigate({ view: 'settings', tab: 'repos' })}>
          Settings › Repos…
        </button>
      </div>
    </div>
  );
}

/** A task kind as an on/off switch: Act and report (on) or Observe (off). */
function KindSwitch({ kind, label, children }: { kind: string; label: string; children: React.ReactNode }) {
  const { taskTypes, showError, loadTaskTypes } = useData('taskTypes', 'showError', 'loadTaskTypes');
  const level = levelOf(taskTypes, kind);
  const on = level === 'act_and_report';
  return (
    <div className="stack small" data-testid={`switch-${kind}`}>
      <label className="row">
        <input
          type="checkbox"
          aria-label={label}
          checked={on}
          onChange={(e) =>
            api
              .invoke('autonomy:set', { kind, level: e.target.checked ? 'act_and_report' : 'observe' })
              .then(() => loadTaskTypes())
              .catch(showError)
          }
        />
        <strong>{label}</strong>
      </label>
      <span className="muted">
        {children}
        {level !== 'observe' && !on ? ` ${kind} is at ${level} in Settings › Autonomy, so these wait for your approval in On-call.` : ''}
      </span>
    </div>
  );
}

const SYSTEM_NAME = ONCALL_SYSTEM_NAME;

function AutoAckRow({ pollSeconds, system }: { pollSeconds: number; system: string }) {
  return (
    <>
      <KindSwitch kind="opsgenie.auto_ack" label="Auto-acknowledge while on call">
        Acknowledge my alerts automatically while I&apos;m on call, as soon as a poll sees them (before any investigation), as me. Nothing in {system} says it
        was automatic. Escalation can follow within minutes, so while this is on Brian polls at least every 60 s
        {pollSeconds > 60 || pollSeconds === 0 ? ' (your interval is longer, so 60 s is used)' : ''}, retries a failed ack on every poll, and shows a banner
        (even in quiet hours) if an alert is still unacknowledged 3 minutes after it fired.
      </KindSwitch>
      <KindSwitch kind="opsgenie.note" label="Note the finding on the alert">
        After each investigation, add one or two plain sentences to the alert in {system} (what&apos;s wrong, the first step), as me. Off: the note waits as a
        proposal you approve in On-call (or isn&apos;t written at Observe).
      </KindSwitch>
    </>
  );
}

function QueryField({
  label,
  value,
  placeholder,
  onSave,
  team,
}: {
  label: string;
  value: string;
  placeholder: string;
  onSave(v: string): void;
  team: boolean;
}) {
  const { showError } = useData('showError');
  const [v, setV] = useState(value);
  const [result, setResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => setV(value), [value]);
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const r = await api.invoke('oncall:testQuery', { query: v || placeholder, team });
      setResult(`${r.count} open alert${r.count === 1 ? '' : 's'} match`);
    } catch (e) {
      showError(e);
    } finally {
      setTesting(false);
    }
  };
  return (
    <label className="stack small">
      <span>
        {label}{' '}
        <span className="muted">
          (<code>field:value</code> search syntax; <code>{'<me>'}</code> is you)
        </span>
      </span>
      <div className="row">
        <input
          value={v}
          placeholder={placeholder}
          onChange={(e) => setV(e.target.value)}
          onBlur={() => v !== value && (v || !team ? onSave(v || placeholder) : onSave(''))}
          style={{ flex: 1, fontFamily: 'var(--mono)' }}
        />
        <button disabled={testing || (team && !v.trim())} onClick={() => void test()}>
          {testing ? 'Testing…' : 'Test query'}
        </button>
      </div>
      {testing && <span className="muted">Querying…</span>}
      {result && (
        <span className="muted" data-testid="query-result">
          {result}
        </span>
      )}
    </label>
  );
}
