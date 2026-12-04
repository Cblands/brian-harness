import { z } from 'zod';
import { AGENT_EVENTS, type Agent, type AgentRun } from '../agents';
import { ALERT_PRIORITIES } from '../oncall';
import { id, modelId, providerId } from './common';

const agentTrigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cron'), expr: z.string().min(9).max(100), tz: z.string().min(1).max(64).nullable() }),
  z.object({
    kind: z.literal('event'),
    event: z.enum(AGENT_EVENTS.map((e) => e.event) as [(typeof AGENT_EVENTS)[number]['event'], ...(typeof AGENT_EVENTS)[number]['event'][]]),
    filter: z
      .object({
        repos: z.array(z.string().min(1).max(200)).max(50),
        authors: z.array(z.string().min(1).max(39)).max(100),
        labels: z.array(z.string().min(1).max(100)).max(50),
        maxPriority: z.enum(ALERT_PRIORITIES),
      })
      .partial(),
  }),
  z.object({ kind: z.literal('manual') }),
]);
const agentInput = z.object({
  name: z.string().min(1).max(80),
  enabled: z.boolean(),
  trigger: agentTrigger,
  prompt: z.string().max(100_000),
  personaId: id.nullable(),
  providerId: providerId.nullable(),
  accountId: id.nullable(),
  modelId: modelId.nullable(),
  tools: z.array(z.string().min(1).max(200)).max(200),
  skills: z.array(z.string().min(1).max(200)).max(50),
  trusted: z.boolean(),
  action: z.enum(['turn', 'pr_review', 'investigate', 'consolidate', 'brief', 'eod']),
  context: z.enum(['auto', 'off']).optional(),
});

export const agentsRequests = {
  'agents:list': z.void(),
  'agents:get': z.object({ id }),
  'agents:create': agentInput,
  'agents:update': z.object({ id, patch: agentInput.partial() }),
  'agents:delete': z.object({ id }),
  'agents:runNow': z.object({ id }),
  'agents:runs': z.object({ agentId: id.optional(), limit: z.number().int().min(1).max(500).optional() }).optional(),
} as const;

export interface AgentsResponses {
  'agents:list': Agent[];
  'agents:get': { agent: Agent; runs: AgentRun[] };
  'agents:create': Agent;
  'agents:update': Agent;
  'agents:delete': void;
  'agents:runNow': AgentRun;
  'agents:runs': AgentRun[];
}

export interface AgentsPushes {
  'agents:changed': void;
}
