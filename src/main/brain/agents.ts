import type { AgentInput } from '@shared/agents';
import type { Repos } from '../db/repos/index';
import { BRAIN_AGENT_SEED_PREFIX } from './episodeSources';

export const CONSOLIDATION_SEED = `${BRAIN_AGENT_SEED_PREFIX}consolidation`;
export const MORNING_BRIEF_SEED = `${BRAIN_AGENT_SEED_PREFIX}morning-brief`;
export const EOD_REPORT_SEED = `${BRAIN_AGENT_SEED_PREFIX}eod-report`;

const BASE: Omit<AgentInput, 'name' | 'trigger' | 'action' | 'prompt' | 'enabled'> = {
  personaId: null,
  providerId: null,
  accountId: null,
  modelId: null,
  tools: [],
  skills: [],
  trusted: false,
  context: 'off',
};

/**
 * The brain's built-in agents, seeded once each and enabled; deleting or disabling
 * one sticks. Nightly consolidation runs at 03:30 local time on the cheap model; the morning brief
 * (08:30) and end-of-day report (17:30) on weekdays, on the account and model you pick (Auto by
 * default). `briefsEnabled: false` seeds the briefs disabled (test builds: no model turns by cron).
 */
export function seedBrainAgents(repos: Repos, opts: { briefsEnabled?: boolean } = {}): void {
  const briefs = opts.briefsEnabled ?? true;
  const seeds: (AgentInput & { seedKey: string })[] = [
    {
      ...BASE,
      seedKey: CONSOLIDATION_SEED,
      name: 'Nightly consolidation',
      enabled: true,
      trigger: { kind: 'cron', expr: '30 3 * * *', tz: null },
      prompt: '',
      action: 'consolidate',
    },
    {
      ...BASE,
      seedKey: MORNING_BRIEF_SEED,
      name: 'Morning brief',
      enabled: briefs,
      trigger: { kind: 'cron', expr: '30 8 * * 1-5', tz: null },
      prompt: '',
      action: 'brief',
    },
    {
      ...BASE,
      seedKey: EOD_REPORT_SEED,
      name: 'End-of-day report',
      enabled: briefs,
      trigger: { kind: 'cron', expr: '30 17 * * 1-5', tz: null },
      prompt: '',
      action: 'eod',
    },
  ];
  for (const s of seeds) {
    const flag = `agents_seeded_${s.seedKey}`;
    if (repos.settings.get(flag) === '1') continue;
    if (!repos.agents.bySeedKey(s.seedKey)) repos.agents.create(s);
    repos.settings.set(flag, '1');
  }
}
