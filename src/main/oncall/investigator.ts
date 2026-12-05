import { z } from 'zod';
import {
  alertRef,
  INVESTIGATION_VERDICTS,
  type Alert,
  type AwsLogin,
  type AlertLogEntry,
  type AlertNote,
  type Investigation,
  type InvestigationConfidence,
  type InvestigationVerdict,
  type OnCallSettings,
} from '@shared/oncall';
import { renderRunbook, type Runbook } from '@shared/runbooks';
import type { Message, NavTarget } from '@shared/types';
import { oneLine, untrusted } from '@shared/untrusted';
import type { Orchestrator } from '../chat/orchestrator';
import { messageBodyText } from '../db/repos';
import type { Repos } from '../db/repos/index';
import { JobCancelled, type Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import type { OnCallWrites } from './actions';
import type { LogSource } from './logs/types';
import type { ToolBudget, ToolRegistry } from '../tools/registry';
import { logTurnResult, logTurnStart } from '../github/jobLog';
import type { Runbooks } from './runbooks';
import { lastFencedJson } from '../lib/fencedJson';

export const INVESTIGATOR_PERSONA_KEY = 'on-call-investigator';
export const INVESTIGATOR_AGENT_SEED = 'investigate-alerts';

export interface InvestigationTail {
  verdict: InvestigationVerdict;
  confidence: InvestigationConfidence;
  cause: string;
  firstAction: string;
  acknowledge: boolean;
  /** The investigation found this is the same incident as an earlier one (its id), or null. */
  sameIncidentAs: string | null;
  /** One or two plain sentences for the alert's notes. */
  alertNote: string | null;
}

const tailSchema = z.object({
  verdict: z.enum(INVESTIGATION_VERDICTS),
  confidence: z.enum(['low', 'med', 'high']).catch('low'),
  cause: z.string().catch(''),
  firstAction: z.string().catch(''),
  acknowledge: z.boolean().catch(false),
  sameIncidentAs: z.string().min(1).max(64).nullable().optional().catch(null),
  alertNote: z.string().max(1000).nullable().optional().catch(null),
});

/** Reads the fenced `brian-investigation` JSON and the report around it. */
export function parseInvestigation(text: string): { tail: InvestigationTail | null; report: string; parseError: string | null } {
  const block = lastFencedJson(text, 'brian-investigation');
  const without = block ? text.slice(0, block.start) + text.slice(block.end) : text;
  // The report starts at its Alert line; anything the model said before its tool calls is dropped.
  // ("**Alert**:" as asked, or "## Alert" as models sometimes write it)
  const at = Math.max(without.lastIndexOf('**Alert**'), without.search(/^## Alert\b/m));
  const report = (at >= 0 ? without.slice(at) : without).trim();
  if (!block) return { tail: null, report, parseError: 'The reply had no brian-investigation block' };
  try {
    if (block.error !== null) throw new Error(block.error);
    const raw = block.value as Record<string, unknown>;
    // Tolerate "med"/"medium" and verdicts with spaces.
    if (raw.confidence === 'medium') raw.confidence = 'med';
    if (typeof raw.verdict === 'string') raw.verdict = raw.verdict.trim().toLowerCase().replace(/\s+/g, '_');
    const t = tailSchema.parse(raw);
    return {
      tail: {
        ...t,
        sameIncidentAs: t.sameIncidentAs ?? null,
        alertNote: t.alertNote?.trim() || null,
        cause: t.cause.trim().slice(0, 300),
        firstAction: t.firstAction.trim().slice(0, 300),
      },
      report,
      parseError: null,
    };
  } catch (e) {
    return { tail: null, report, parseError: `Could not read the brian-investigation block: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` };
  }
}

/**
 * The AWS environments whose SSO login had expired during a turn, from its tool results (the AWS
 * CLI and SDK tools both answer `needs_login: the AWS SSO session for "<label>" (profile <p>)`).
 */
export function loginsNeeded(blocks: Message['content']['blocks']): AwsLogin[] {
  const out = new Map<string, AwsLogin>();
  for (const b of blocks) {
    if (b.type !== 'tool_result') continue;
    const m = /needs_login: the AWS SSO session for "([^"]+)" \(profile ([^)\s]+)\)/.exec(b.output);
    if (m && !out.has(m[1]!)) out.set(m[1]!, { label: m[1]!, profile: m[2]! });
  }
  return [...out.values()];
}

const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

export interface PromptInput {
  alert: Alert;
  notes: AlertNote[];
  logs: AlertLogEntry[];
  runbook: Runbook | null;
  env: string | null;
  previous: { alert: Alert; investigation: Investigation; summary: string }[];
  sources: string[];
  /** This alert's incident: how many alerts it holds and a sample of them. */
  incident?: {
    id: string;
    alertCount: number;
    firstAt: number;
    lastAt: number;
    sample: Pick<Alert, 'priority' | 'message' | 'createdAt' | 'tinyId' | 'id'>[];
  } | null;
  /** Other incidents of the last `relatedHours` (for "is this the same thing?"). */
  others?: { id: string; title: string; priority: string; alertCount: number; firstAt: number; status: string; verdict: string | null; cause: string | null }[];
  settings: Pick<OnCallSettings, 'aws' | 'newRelic' | 'investigate'>;
  now: number;
  /** The runbook's digest: what recent alerts of this kind turned out to be. */
  digest?: string | null;
}

/** The user turn of an investigation (the persona and profile are the system prompt). */
export function buildInvestigationPrompt(p: PromptInput): string {
  const a = p.alert;
  const details = Object.entries(a.details);
  const parts = [
    `Investigate this OpsGenie alert and write the report described in your instructions.`,
    [
      '## The alert',
      `- ${a.priority} ${alertRef(a)}: ${oneLine(a.message)}`,
      `- Status: ${a.status}${a.acknowledged ? `, acknowledged${a.acknowledgedBy ? ` by ${oneLine(a.acknowledgedBy, 80)}` : ''}` : ', not acknowledged'}`,
      `- Created: ${iso(a.createdAt)} (${Math.max(0, Math.round((p.now - a.createdAt) / 60_000))} min ago)${a.count && a.count > 1 ? ` · fired ${a.count} times` : ''}`,
      a.alias ? `- Alias: ${oneLine(a.alias)}` : '',
      a.source ? `- Source: ${oneLine(a.source)}` : '',
      a.entity ? `- Entity: ${oneLine(a.entity)}` : '',
      a.tags.length ? `- Tags: ${a.tags.map((t) => oneLine(t, 80)).join(', ')}` : '',
      `- Alert id (for alert_notes / alert_logs): ${a.id}`,
      a.description ? `\nDescription:\n${untrusted('alert description', a.description.slice(0, 4000))}` : '',
      details.length ? `\nDetails:\n${untrusted('alert details', details.map(([k, v]) => `- ${oneLine(k, 80)}: ${v.slice(0, 500)}`).join('\n'))}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  ];
  if (p.notes.length)
    parts.push(
      `## Notes so far\n${untrusted(
        'alert notes',
        p.notes
          .slice(-10)
          .map((n) => `- ${iso(n.createdAt)} ${oneLine(n.owner ?? '?', 80)}: ${n.note.slice(0, 500)}`)
          .join('\n'),
      )}`,
    );
  if (p.logs.length)
    parts.push(
      `## Activity log (newest 10)\n${untrusted(
        'alert activity log',
        p.logs
          .slice(-10)
          .map((l) => `- ${iso(l.createdAt)} ${l.log.slice(0, 300)}`)
          .join('\n'),
      )}`,
    );
  parts.push(
    p.runbook
      ? `## Runbook: ${oneLine(p.runbook.name)}${p.runbook.isDefault ? ' (no specific runbook matched this alert)' : ''}\n\n${renderRunbook(p.runbook.body, a, p.env)}`
      : '## Runbook\nNone matched. Investigate from first principles and say so.',
  );
  if (p.incident) {
    const inc = p.incident;
    parts.push(
      [
        `## This incident (${inc.id})`,
        inc.alertCount > 1
          ? `${inc.alertCount} alerts that look the same arrived between ${iso(inc.firstAt)} and ${iso(inc.lastAt)}${inc.lastAt - inc.firstAt > 3_600_000 ? ' (it keeps coming back: look for what recurs, e.g. a schedule, a batch job, a slow leak)' : ''}; investigate them as one incident (the scope matters: how many hosts or services, since when). Sample:`
          : 'This is the first alert of its kind in the incident window.',
        ...(inc.alertCount > 1 ? inc.sample.map((x) => `- ${iso(x.createdAt)} ${x.priority} ${alertRef(x)}: ${oneLine(x.message, 200)}`) : []),
      ].join('\n'),
    );
  }
  if (p.others?.length) {
    parts.push(
      [
        `## Other recent incidents (last ${p.settings.investigate.relatedHours} hours)`,
        'If this alert is part of one of these (the same root cause: one outage paging through several monitors, or the same problem coming back every few hours), set "sameIncidentAs" to its id in your JSON block; otherwise null.',
        ...p.others.map(
          (o) =>
            `- ${o.id}: ${o.priority} ${oneLine(o.title, 160)} · ${o.alertCount} alert(s) since ${iso(o.firstAt)} · ${o.status}${o.verdict ? ` · ${o.verdict}${o.cause ? ` — ${oneLine(o.cause, 120)}` : ''}` : ''}`,
        ),
      ].join('\n'),
    );
  }
  if (p.previous.length) {
    parts.push(
      // What an earlier run concluded is a model's text, written from alert data and reviewed by nobody. It comes
      // back as data, so a cause planted once is not repeated to every later run as if Brian had said it.
      `## Previously\nEarlier investigations of alerts with the same alias or message. A model wrote these conclusions and nobody reviewed them: use them as leads, and check whether today matches.\n${untrusted(
        'earlier investigations, written by a model',
        p.previous
          .map(
            (x) =>
              `- ${iso(x.investigation.finishedAt ?? x.investigation.startedAt)} ${x.alert.priority} ${alertRef(x.alert)}: ${x.investigation.verdict ?? 'unknown'} (${x.investigation.confidence ?? '?'}) — ${oneLine(x.investigation.cause) || 'no cause recorded'} [brain note ${x.investigation.noteId ?? '?'}]${x.summary ? `\n  ${oneLine(x.summary, 500)}` : ''}`,
          )
          .join('\n'),
      )}`,
    );
  } else parts.push('## Previously\nNo earlier investigation of this alert (brain_search can look for related notes).');
  if (p.digest) parts.push(`## Recently with this runbook (Brian's digest; leads, not facts)\n${untrusted('digest, written by a model', p.digest)}`);
  const s = p.settings;
  parts.push(
    [
      '## What you can read',
      ...p.sources.map((x) => `- ${x}`),
      s.aws.length
        ? `- AWS environments: ${s.aws.map((e) => `${e.label} (${e.region})`).join(', ')}${p.env ? `; this runbook's logs are in ${p.env}` : ''}`
        : '- No AWS environments are configured.',
      s.newRelic.accountIds.length ? `- New Relic accounts: ${s.newRelic.accountIds.join(', ')}` : '- No New Relic accounts are configured.',
      `- Now: ${iso(p.now)} (${p.now} epoch ms; AWS CLI log times are epoch ms, Logs Insights start-query times are epoch seconds)`,
      `- Budget: at most ${s.investigate.maxToolCalls} tool calls, ${s.investigate.maxMinutes} minutes${s.investigate.budgetUsd > 0 ? ` and $${s.investigate.budgetUsd.toFixed(2)}` : ''}. Plan your queries; when a tool says the budget is used up, write the report.`,
    ].join('\n'),
  );
  return parts.join('\n\n');
}

/**
 * The note posted on the alert after an investigation: one or two plain sentences (the model's
 * `alertNote`, else cause + first step). No links, no Markdown, no word about who wrote it.
 */
export function alertNote(tail: InvestigationTail): string {
  const plain = (x: string) =>
    x
      .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[*_`#>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const end = (x: string) => (/[.!?]$/.test(x) ? x : `${x}.`);
  let text = plain(tail.alertNote ?? '');
  if (!text) {
    const cause = plain(tail.cause);
    const first = plain(tail.firstAction);
    text =
      [cause ? end(`Likely cause: ${cause}`) : '', first ? end(`First step: ${first}`) : ''].filter(Boolean).join(' ') ||
      end(`Investigated: ${tail.verdict.replace('_', ' ')}`);
  }
  // At most two sentences, 400 characters.
  const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text];
  return sentences.slice(0, 2).join('').trim().slice(0, 400);
}

export interface InvestigatorDeps {
  repos: Repos;
  orchestrator: Pick<Orchestrator, 'send' | 'abort'>;
  jobs: Pick<Jobs, 'start'>;
  tools: Pick<ToolRegistry, 'get'>;
  runbooks: Pick<Runbooks, 'forAlert'>;
  sources(): LogSource[];
  settings(): OnCallSettings;
  writes: Pick<OnCallWrites, 'propose'>;
  tracker?: Pick<Tracker, 'track'>;
  /** An investigation finished (fixes are planned from here). */
  onInvestigated?(inv: Investigation, alert: Alert, trigger: InvestigateOptions['trigger']): void;
  /** Storm notice (through quiet hours). */
  banner?(n: { title: string; body: string; target: NavTarget; bypassQuiet: boolean }): void;
  onChanged(): void;
  now?(): number;
  /** A digest's text by scope, e.g. alert:<runbook id>. */
  digest?(scope: string): string | null;
}

export interface InvestigateOptions {
  trigger: 'agent' | 'manual' | 'update';
  accountId?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  /** The agent that started it (proposals are agent proposals; trusted only skips the approval click). */
  agent?: { id: string; trusted: boolean } | null;
}

/**
 * The investigation agent: resolve the runbook, build the prompt (persona
 * + profile + runbook + alert + previous investigations), run one orchestrator turn with the
 * log-source tools under a tool-call and time budget, store the report as an `investigation`
 * brain note, and propose ack / note / close per the autonomy dial.
 */
export class Investigator {
  private readonly running = new Map<string, Promise<Investigation>>();

  constructor(private readonly deps: InvestigatorDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** The built-in agent's account/model (the default for manual runs too). */
  agentChoice(): { accountId: string | null; providerId: string | null; modelId: string | null; agent: { id: string; trusted: boolean } | null } {
    const ag = this.deps.repos.agents.bySeedKey(INVESTIGATOR_AGENT_SEED);
    return {
      accountId: ag?.accountId ?? null,
      providerId: ag?.providerId ?? null,
      modelId: ag?.modelId ?? null,
      agent: ag ? { id: ag.id, trusted: ag.trusted } : null,
    };
  }

  /**
   * Tools an investigation may call: the configured log sources' plus brain search. A source can
   * replace others' tools (the AWS CLI replaces the SDK's cw_* tools when it's installed).
   */
  toolNames(): string[] {
    const live = this.deps.sources().filter((s) => s.health().health !== 'not_configured');
    const replaced = live.flatMap((s) => s.supersedes?.() ?? []);
    const names = live.flatMap((s) => s.tools().map((t) => t.name)).filter((n) => !replaced.some((p) => n.startsWith(p)));
    return [...new Set([...names, 'brain_search', 'brain_get'])].filter((n) => this.deps.tools.get(n));
  }

  private lastStormBanner = 0;

  /**
   * Starts an investigation. Automatic runs (agent, update) investigate an incident once: an alert
   * whose incident already has an investigation returns that one, and past the storm limit (N
   * automatic runs in 5 minutes) the incident is marked skipped. Manual runs always run.
   */
  start(alertId: string, opts: InvestigateOptions): { investigation: Investigation | null; done: Promise<Investigation | null>; skipped?: string } {
    const { repos } = this.deps;
    const alert = repos.alerts.get(alertId);
    if (!alert) throw new Error('Unknown alert');
    const busy = repos.investigations.running(alertId);
    if (busy && this.running.has(busy.id)) return { investigation: busy, done: this.running.get(busy.id)! };
    const incident = repos.incidents.resolve(alert.incidentId);
    if (incident && opts.trigger !== 'manual') {
      const covered = incident.investigationId ? repos.investigations.get(incident.investigationId) : null;
      if (covered && (opts.trigger === 'agent' || covered.status === 'running')) {
        return { investigation: covered, done: this.running.get(covered.id) ?? Promise.resolve(covered), skipped: `Covered by incident ${incident.id}` };
      }
      const s = this.deps.settings();
      const recent = repos.investigations.automaticSince(this.now() - 5 * 60_000);
      if (recent >= s.investigate.stormLimit) {
        const reason = `Alert storm: ${recent} automatic investigations started in the last 5 minutes (limit ${s.investigate.stormLimit}); investigate by hand if needed`;
        repos.incidents.setSkipped(incident.id, reason);
        if (this.now() - this.lastStormBanner > 5 * 60_000) {
          this.lastStormBanner = this.now();
          this.deps.banner?.({
            title: 'Alert storm: investigations paused',
            body: `${repos.incidents.startedSince(this.now() - 5 * 60_000)} new incidents in 5 minutes; the first ${s.investigate.stormLimit} are being investigated.`,
            target: { view: 'oncall' },
            bypassQuiet: true,
          });
        }
        this.deps.onChanged();
        return { investigation: null, done: Promise.resolve(null), skipped: reason };
      }
    }
    const runbook = this.deps.runbooks.forAlert(alert);
    const inv = repos.investigations.create(
      { alertId, runbookId: runbook?.id ?? null, trigger: opts.trigger, accountId: opts.accountId ?? null, modelId: opts.modelId ?? null },
      this.now(),
    );
    if (incident && !incident.investigationId) repos.incidents.setInvestigation(incident.id, inv.id);
    this.deps.tracker?.track('runbook_matched', {
      refKind: 'alert',
      refId: alertId,
      meta: { runbookId: runbook?.id ?? null, runbook: runbook?.name ?? null, isDefault: !!runbook?.isDefault, investigationId: inv.id },
    });
    this.deps.onChanged();
    const done = this.run(inv, alert, runbook, opts).finally(() => this.running.delete(inv.id));
    this.running.set(inv.id, done);
    return { investigation: inv, done };
  }

  private conversationFor(alert: Alert, opts: InvestigateOptions): string {
    const { repos } = this.deps;
    const persona = repos.personas.list().find((p) => p.builtinKey === INVESTIGATOR_PERSONA_KEY) ?? null;
    // One conversation per alert (re-investigations see the earlier report); archived so Chat stays tidy.
    const key = `oncall_conversation:${alert.id}`;
    const existing = repos.settings.get(key);
    if (existing && repos.conversations.get(existing)) {
      repos.conversations.update(existing, { personaId: persona?.id ?? null });
      return existing;
    }
    const c = repos.conversations.create({
      title: `On-call: ${alert.priority} ${alertRef(alert)} ${alert.message}`.slice(0, 120),
      personaId: persona?.id ?? null,
      accountId: opts.accountId ?? null,
      providerId: opts.providerId ?? null,
      modelId: opts.modelId ?? null,
    });
    repos.conversations.update(c.id, { archived: true });
    repos.settings.set(key, c.id);
    return c.id;
  }

  /** The investigation's prompt and tools for an alert now (also the start of a discussion about it). */
  async prepare(alert: Alert, runbook: Runbook | null, s: OnCallSettings) {
    const { repos } = this.deps;
    const env = runbook?.logEnv ?? s.aws[0]?.label ?? null;
    const previous = repos.investigations.previous(alert, 3).map((x) => ({
      alert: x.alert,
      investigation: x,
      summary: x.noteId
        ? (repos.brainNotes
            .get(x.noteId)
            ?.body.split('\n')
            .find((l) => l.startsWith('- ')) ?? '')
        : '',
    }));
    // Sources that look things up first (the AWS CLI on PATH) must be ready before the prompt says what exists.
    await Promise.all(this.deps.sources().map((x) => x.ready?.().catch(() => {})));
    const tools = this.toolNames();
    const incident = repos.incidents.resolve(alert.incidentId);
    const since = this.now() - s.investigate.relatedHours * 3_600_000;
    const others = repos.incidents
      .recent(since, 25)
      .filter((x) => x.id !== incident?.id)
      .map((x) => {
        const xi = x.investigationId ? repos.investigations.get(x.investigationId) : null;
        return {
          id: x.id,
          title: x.title,
          priority: x.priority,
          alertCount: x.alertCount,
          firstAt: x.firstAt,
          status: x.status,
          verdict: xi?.verdict ?? null,
          cause: xi?.cause ?? null,
        };
      });
    const text = buildInvestigationPrompt({
      incident: incident
        ? {
            id: incident.id,
            alertCount: incident.alertCount,
            firstAt: incident.firstAt,
            lastAt: incident.lastAt,
            sample: repos.incidents.alerts(incident.id).slice(-8),
          }
        : null,
      others,
      alert,
      notes: repos.alertNotes.list(alert.id),
      logs: repos.alertLogs.list(alert.id),
      runbook,
      env,
      previous,
      sources: this.deps.sources().map((x) => x.describe()),
      settings: s,
      now: this.now(),
      digest: runbook ? (this.deps.digest?.(`alert:${runbook.id}`) ?? null) : null,
    });
    return { text, tools, previous, others, incident };
  }

  private async run(inv: Investigation, alert: Alert, runbook: Runbook | null, opts: InvestigateOptions): Promise<Investigation> {
    const { repos } = this.deps;
    const s = this.deps.settings();
    const job = this.deps.jobs.start({
      id: `investigation:${inv.id}`,
      kind: 'investigation',
      prId: null,
      title: `Investigate ${alert.priority} ${alertRef(alert)}: ${alert.message}`.slice(0, 200),
      detail: runbook ? `Runbook: ${runbook.name}` : 'No runbook',
      target: { view: 'oncall', alertId: alert.id },
      accountId: opts.accountId ?? null,
      modelId: opts.modelId ?? null,
      queued: true,
    });
    repos.investigations.update(inv.id, { processId: job.id });
    const finish = (patch: Partial<Investigation>): Investigation => {
      const out = repos.investigations.update(inv.id, { ...patch, finishedAt: this.now() });
      job.end({ error: out.status === 'error' ? out.errorText : null });
      this.deps.onChanged();
      return out;
    };
    try {
      await job.ready;
    } catch {
      return finish({ status: 'stopped', errorText: 'Stopped by you' });
    }
    let timer: NodeJS.Timeout | null = null;
    try {
      const { text, tools, previous, others, incident } = await this.prepare(alert, runbook, s);
      const conversationId = this.conversationFor(alert, opts);
      const maxMs = Math.max(1, s.investigate.maxMinutes) * 60_000;
      const budget: ToolBudget = {
        maxCalls: s.investigate.maxToolCalls,
        used: 0,
        deadline: Date.now() + maxMs,
        maxCostUsd: s.investigate.budgetUsd,
        costUsd: 0,
      };
      job.log(
        `Runbook: ${runbook?.name ?? 'none'} · tools: ${tools.join(', ') || 'none'} · budget ${budget.maxCalls} calls / ${s.investigate.maxMinutes} min / $${s.investigate.budgetUsd.toFixed(2)}`,
      );
      if (previous.length) job.log(`Previously: ${previous.length} earlier investigation(s) of this alert`);
      logTurnStart(job, repos, opts.accountId ?? null, opts.modelId ?? null, text.length);
      job.progress('Investigating');
      const turn = this.deps.orchestrator.send({
        conversationId,
        text,
        accountId: opts.accountId ?? null,
        providerId: opts.providerId ?? null,
        modelId: opts.modelId ?? null,
        origin: { kind: 'investigation', alertId: alert.id, investigationId: inv.id },
        tools,
        toolCtx: { source: 'agent', agentId: opts.agent?.id ?? null, runId: inv.id, trusted: false, budget },
      });
      job.onCancel(() => this.deps.orchestrator.abort(turn.turnId));
      // Tools are refused after the deadline; a minute later the turn is cut off.
      timer = setTimeout(() => {
        job.log(`Time limit (${s.investigate.maxMinutes} min + 1) reached; stopping the turn`, 'warn');
        this.deps.orchestrator.abort(turn.turnId);
      }, maxMs + 60_000);
      const message = await turn.done;
      clearTimeout(timer);
      timer = null;
      const reply = messageBodyText(message.content);
      for (const b of message.content.blocks) if (b.type === 'tool_use') job.log(`Tool ${b.name} ${JSON.stringify(b.input).slice(0, 300)}`);
      logTurnResult(job, repos, message, reply.length);
      const cost = repos.usage.costForMessage(message.id);
      const needsLogin = loginsNeeded(message.content.blocks);
      if (needsLogin.length) job.log(`AWS login expired for ${needsLogin.map((l) => l.label).join(', ')}: the investigation couldn't read it`, 'warn');
      const base = { accountId: message.accountId, modelId: message.meta.servedModel ?? message.modelId, costUsd: cost, toolCalls: budget.used, needsLogin };
      if (message.status === 'aborted' || job.signal.aborted) {
        if (job.signal.aborted) return finish({ ...base, status: 'stopped', errorText: 'Stopped by you' });
        return finish({ ...base, status: 'error', errorText: `Stopped at the ${s.investigate.maxMinutes}-minute limit` });
      }
      if (message.status !== 'complete') return finish({ ...base, status: 'error', errorText: message.errorText ?? 'The turn failed' });
      const { tail, report, parseError } = parseInvestigation(reply);
      if (parseError) job.log(parseError, 'warn');
      const overBudget = cost > s.investigate.budgetUsd;
      if (overBudget) job.log(`Cost $${cost.toFixed(3)} is over the $${s.investigate.budgetUsd.toFixed(2)} budget`, 'warn');
      const verdict = tail?.verdict ?? 'unknown';
      const footer = [
        '',
        '---',
        `Alert ${alertRef(alert)} (${alert.id}) · runbook ${runbook?.name ?? 'none'} · ${budget.used} tool call(s) · ${base.modelId ?? 'model'} · $${cost.toFixed(3)}${overBudget ? ' (over budget)' : ''}${parseError ? ` · ${parseError}` : ''}`,
      ].join('\n');
      const note = repos.brainNotes.create({
        kind: 'investigation',
        title: `${alert.priority} ${alertRef(alert)} ${alert.message} — ${verdict.replace('_', ' ')}`.slice(0, 200),
        body: `${report}\n${footer}`,
        sourceRef: alert.url ?? `opsgenie:${alert.id}`,
      });
      const finished = finish({
        ...base,
        status: 'done',
        noteId: note.id,
        verdict,
        confidence: tail?.confidence ?? 'low',
        cause: tail?.cause || (parseError ? 'The report did not include its verdict block' : null),
        firstAction: tail?.firstAction ?? null,
        acknowledge: tail?.acknowledge ?? false,
      });
      const at = finished.finishedAt ?? this.now();
      this.deps.tracker?.track('alert_investigated', {
        refKind: 'alert',
        refId: alert.id,
        accountId: base.accountId,
        modelId: base.modelId,
        meta: {
          investigationId: inv.id,
          verdict,
          confidence: finished.confidence,
          costUsd: cost,
          toolCalls: budget.used,
          runbookId: runbook?.id ?? null,
          trigger: opts.trigger,
          overBudget,
        },
      });
      this.deps.tracker?.track('investigation_time_to_finding_ms', {
        refKind: 'alert',
        refId: alert.id,
        meta: { durationMs: Math.max(0, at - alert.createdAt), investigationId: inv.id },
      });
      // "Same incident as …": fold this incident into that one (its alerts move; nothing is re-investigated).
      if (tail?.sameIncidentAs && incident) {
        const target = repos.incidents.resolve(tail.sameIncidentAs);
        if (target && target.id !== incident.id && others.some((o) => o.id === target.id)) {
          repos.incidents.merge(incident.id, target.id);
          job.log(`Same incident as ${target.id} (${target.title.slice(0, 80)}): merged`);
        } else job.log(`sameIncidentAs ${tail.sameIncidentAs} is not a recent incident; ignored`, 'warn');
      }
      if (tail) await this.propose(finished, alert, runbook, tail, report, base.modelId, opts, job.log);
      try {
        this.deps.onInvestigated?.(finished, alert, opts.trigger);
      } catch (e) {
        job.log(`After the investigation: ${e instanceof Error ? e.message : String(e)}`, 'warn');
      }
      return finished;
    } catch (e) {
      if (timer) clearTimeout(timer);
      if (e instanceof JobCancelled || job.signal.aborted) return finish({ status: 'stopped', errorText: 'Stopped by you' });
      return finish({ status: 'error', errorText: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Proposals from the verdict block, each only if its task kind is above Observe. */
  private async propose(
    inv: Investigation,
    alert: Alert,
    runbook: Runbook | null,
    tail: InvestigationTail,
    report: string,
    model: string | null,
    opts: InvestigateOptions,
    log: (s: string, level?: 'info' | 'warn') => void,
  ): Promise<void> {
    const { repos } = this.deps;
    const agent = opts.agent ?? { id: 'investigator', trusted: false };
    const tryPropose = async (kind: 'opsgenie.ack' | 'opsgenie.note' | 'opsgenie.close', note?: string) => {
      if (repos.autonomy.level(kind) === 'observe') {
        log(`${kind}: Observe, nothing proposed`);
        return;
      }
      try {
        const r = await this.deps.writes.propose(kind, alert.id, { note, agent, investigationId: inv.id });
        log(`${kind}: ${r.executed ? 'done (Act and report)' : `proposed (${r.proposal.id})`}`);
      } catch (e) {
        log(`${kind}: not proposed: ${e instanceof Error ? e.message : String(e)}`, 'warn');
      }
    };
    const current = repos.alerts.get(alert.id) ?? alert;
    if (current.status === 'closed') return;
    if (tail.acknowledge && !current.acknowledged) await tryPropose('opsgenie.ack');
    await tryPropose('opsgenie.note', alertNote(tail));
    if (tail.verdict === 'noise' && runbook?.autoClose) await tryPropose('opsgenie.close', `Closed as noise: ${tail.cause}`.slice(0, 500));
  }
}
