import { Cron } from 'croner';
import { filterMatches, type Agent, type AgentInput, type AgentTrigger, type BrianEvent } from '@shared/agents';
import type { Repos } from '../db/repos/index';
import type { EventBus } from './events';
import type { AgentRunner } from './runner';

/** Throws a readable error for an invalid cron expression or time zone. */
export function validateTrigger(t: AgentTrigger): void {
  if (t.kind !== 'cron') return;
  if (t.tz) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: t.tz });
    } catch {
      throw new Error(`Unknown time zone "${t.tz}" (use an IANA name like Europe/London, or leave empty for local time)`);
    }
  }
  try {
    new Cron(t.expr, { paused: true, timezone: t.tz ?? undefined }).stop();
  } catch (e) {
    throw new Error(`Invalid cron expression "${t.expr}": ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/**
 * Starts agent runs: one croner job per enabled cron agent (the
 * MonitorScheduler pattern), and every bus event matched against enabled event agents.
 */
export class AgentScheduler {
  private readonly crons = new Map<string, Cron>();
  private off: (() => void) | null = null;

  constructor(
    private readonly deps: {
      repos: Repos;
      runner: Pick<AgentRunner, 'run'>;
      bus: EventBus;
      onChanged(): void;
    },
  ) {}

  start(): void {
    this.off = this.deps.bus.on((e) => this.onEvent(e));
    this.rescheduleAll();
  }

  stop(): void {
    this.off?.();
    this.off = null;
    for (const c of this.crons.values()) c.stop();
    this.crons.clear();
  }

  rescheduleAll(): void {
    for (const c of this.crons.values()) c.stop();
    this.crons.clear();
    for (const a of this.deps.repos.agents.list()) this.schedule(a);
  }

  /** (Re)schedules one agent after a create/update/delete. */
  reschedule(agentId: string): void {
    this.crons.get(agentId)?.stop();
    this.crons.delete(agentId);
    const a = this.deps.repos.agents.get(agentId);
    if (a) this.schedule(a);
  }

  private schedule(a: Agent): void {
    const { repos } = this.deps;
    if (!a.enabled || a.trigger.kind !== 'cron') {
      if (a.nextRunAt !== null) repos.agents.setTimes(a.id, { nextRunAt: null });
      return;
    }
    const t = a.trigger;
    try {
      const job = new Cron(t.expr, { timezone: t.tz ?? undefined, protect: true }, () => {
        try {
          this.deps.runner.run(a.id, { kind: 'cron', at: Date.now() }, { skipIfBusy: true });
        } finally {
          repos.agents.setTimes(a.id, { nextRunAt: job.nextRun()?.getTime() ?? null });
          this.deps.onChanged();
        }
      });
      this.crons.set(a.id, job);
      repos.agents.setTimes(a.id, { nextRunAt: job.nextRun()?.getTime() ?? null });
    } catch {
      repos.agents.setTimes(a.id, { nextRunAt: null });
    }
  }

  private onEvent(e: BrianEvent): void {
    for (const a of this.deps.repos.agents.list()) {
      if (!a.enabled || a.trigger.kind !== 'event' || a.trigger.event !== e.name) continue;
      if (!filterMatches(a.trigger.filter, e)) continue;
      this.deps.runner.run(a.id, { kind: 'event', event: e });
    }
  }
}

/** The two disabled examples, seeded once; deleting them sticks. */
export function seedAgents(repos: Repos): void {
  if (repos.settings.get('agents_seeded') === '1') return;
  const examples: (AgentInput & { seedKey: string })[] = [
    {
      seedKey: 'review-requested',
      name: 'Review PRs requested of me',
      enabled: false,
      trigger: { kind: 'event', event: 'pr.review_requested', filter: {} },
      prompt: '',
      personaId: null,
      providerId: null,
      accountId: null,
      modelId: null,
      tools: [],
      skills: [],
      trusted: false,
      action: 'pr_review',
    },
    {
      seedKey: 'morning-pr-digest',
      name: 'Morning PR digest',
      enabled: false,
      trigger: { kind: 'cron', expr: '30 8 * * 1-5', tz: null },
      prompt: [
        'Summarise the open pull requests that need me today: reviews requested of me, my PRs with changes requested,',
        'failing CI or merge conflicts, and my PRs that are approved and ready to merge. Use the prs_list tool (and pr_get',
        'for details). Group by what I need to do, most urgent first, one line per PR with its link. If nothing needs me,',
        'say so in one line. Set needs_attention to true when at least one PR needs me.',
      ].join(' '),
      personaId: null,
      providerId: null,
      accountId: null,
      modelId: null,
      tools: ['prs_list', 'pr_get'],
      skills: [],
      trusted: false,
      action: 'turn',
    },
  ];
  for (const e of examples) if (!repos.agents.bySeedKey(e.seedKey)) repos.agents.create(e);
  repos.settings.set('agents_seeded', '1');
}

/**
 * The built-in on-call agent, seeded once and enabled: it investigates my
 * alerts of P3 or higher when they open. Untrusted; its proposals follow the opsgenie.* dial
 * (all Observe by default, so it only writes reports until the user raises them).
 */
export function seedOnCallAgent(repos: Repos): void {
  if (repos.settings.get('agents_seeded_oncall') === '1') return;
  if (!repos.agents.bySeedKey('investigate-alerts')) {
    repos.agents.create({
      seedKey: 'investigate-alerts',
      name: 'Investigate my alerts',
      enabled: true,
      trigger: { kind: 'event', event: 'alert.opened', filter: { maxPriority: 'P3' } },
      prompt: '',
      personaId: null,
      providerId: null,
      accountId: null,
      modelId: null,
      tools: [],
      skills: [],
      trusted: false,
      action: 'investigate',
    });
  }
  repos.settings.set('agents_seeded_oncall', '1');
}
