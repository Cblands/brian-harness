import { z } from 'zod';
import type { AlertDetail, AlertListItem, OnCallSettings, OnCallStatus } from '../oncall';
import type { ActionProposal } from '../types';
import { id } from './common';

export const oncallRequests = {
  /** On-call: Settings › On-call, the alerts table, writes as proposals. */
  'oncall:getSettings': z.void(),
  'oncall:setSettings': z
    .object({
      enabled: z.boolean(),
      onCallMode: z.enum(['schedule', 'manual']),
      manualOnCall: z.boolean(),
      schedules: z.array(z.string().min(1).max(200)).max(20),
      region: z.enum(['us', 'eu']),
      username: z.string().max(200),
      pollSeconds: z.number().int().min(0).max(3600),
      offCallPollMinutes: z.number().int().min(5).max(10_080),
      query: z.string().min(1).max(2000),
      teamQuery: z.string().max(2000),
      bannerBypassQuiet: z.boolean(),
    })
    .partial(),
  /** value null = forget the key. */
  'oncall:setSecret': z.object({
    name: z.enum(['opsgenie_read', 'opsgenie_write']),
    value: z.string().min(1).max(500).nullable(),
  }),
  'oncall:testQuery': z.object({ query: z.string().min(1).max(2000), team: z.boolean().optional() }),
  'oncall:status': z.void(),
  'oncall:pollNow': z.void(),
  'alerts:list': z.void(),
  'alerts:get': z.object({ id }),
  'alerts:propose': z.object({ id, kind: z.enum(['opsgenie.ack', 'opsgenie.note', 'opsgenie.close']), note: z.string().max(25_000).optional() }),
} as const;

export interface OncallResponses {
  'oncall:getSettings': OnCallSettings;
  'oncall:setSettings': OnCallSettings;
  'oncall:setSecret': OnCallSettings;
  'oncall:testQuery': { count: number; sample: string[] };
  'oncall:status': OnCallStatus;
  'oncall:pollNow': OnCallStatus;
  'alerts:list': AlertListItem[];
  'alerts:get': AlertDetail;
  'alerts:propose': { proposal: ActionProposal; executed: boolean };
}

export interface OncallPushes {
  /** Alerts or on-call health changed. */
  'oncall:changed': void;
}
