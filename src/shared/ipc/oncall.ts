import { z } from 'zod';
import type { AlertDetail, AlertListItem, OnCallSettings, OnCallStatus } from '../oncall';
import type { ActionProposal } from '../types';
import { id, modelId } from './common';

export const oncallRequests = {
  /** On-call: Settings › On-call, the alerts table, writes as proposals. */
  'oncall:getSettings': z.void(),
  'oncall:setSettings': z
    .object({
      enabled: z.boolean(),
      connection: z.enum(['atlassian', 'opsgenie', 'rootly']),
      atlassianSite: z.string().max(200),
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
      aws: z
        .array(
          z.object({
            label: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/, 'letters, digits, . _ - (max 40)'),
            profile: z.string().min(1).max(200),
            region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'an AWS region like us-east-1'),
          }),
        )
        .max(20),
      newRelic: z.object({ region: z.enum(['us', 'eu']), accountIds: z.array(z.number().int().positive()).max(20) }),
      fixes: z.object({ auto: z.boolean(), accountId: id.nullable(), modelId: modelId }),
      investigate: z.object({
        maxToolCalls: z.number().int().min(1).max(200),
        maxMinutes: z.number().min(1).max(60),
        budgetUsd: z.number().min(0).max(100),
        incidentWindowMinutes: z.number().int().min(1).max(10_080),
        relatedHours: z.number().int().min(1).max(720),
        stormLimit: z.number().int().min(1).max(50),
      }),
    })
    .partial(),
  /** value null = forget the key. */
  'oncall:setSecret': z.object({
    name: z.enum(['opsgenie_read', 'opsgenie_write', 'atlassian_token', 'rootly_token', 'newrelic']),
    value: z.string().min(1).max(500).nullable(),
  }),
  'oncall:testQuery': z.object({ query: z.string().min(1).max(2000), team: z.boolean().optional() }),
  'oncall:status': z.void(),
  'oncall:pollNow': z.void(),
  /** Profiles found in ~/.aws/config and ~/.aws/credentials. */
  'oncall:awsProfiles': z.void(),
  /** One cheap call per AWS environment and New Relic. */
  'oncall:checkSources': z.void(),
  /** Opens Terminal running `aws sso login --profile <profile>` (configured profiles only). */
  'oncall:awsLogin': z.object({ profile: z.string().min(1).max(200) }),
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
  'oncall:awsProfiles': string[];
  'oncall:checkSources': OnCallStatus;
  'oncall:awsLogin': void;
  'alerts:list': AlertListItem[];
  'alerts:get': AlertDetail;
  'alerts:propose': { proposal: ActionProposal; executed: boolean };
}

export interface OncallPushes {
  /** Alerts, investigations or on-call health changed. */
  'oncall:changed': void;
  /** A poll ended and found the alerts as they were: only `oncall:status` is new. */
  'oncall:polled': void;
}
