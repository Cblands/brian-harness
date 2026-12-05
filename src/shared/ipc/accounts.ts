import { z } from 'zod';
import type { AccountView, LoginState } from '../types';
import { id, lineText, period, providerId } from './common';

const kind = z.enum(['api', 'cli']);

export const accountsRequests = {
  'accounts:list': z.void(),
  'accounts:create': z.object({
    provider: providerId,
    kind,
    label: lineText(80),
    apiKey: z.string().min(1).optional(),
    /** CLI only. null = CLI default dir; omitted = allocate a new isolated dir; a folder of the user's own is asked about first. */
    configDir: lineText(1000).startsWith('/', 'an absolute path').nullable().optional(),
  }),
  'accounts:update': z.object({
    id,
    patch: z.object({
      label: lineText(80).optional(),
      enabled: z.boolean().optional(),
      budgetUsd: z.number().positive().nullable().optional(),
      budgetPeriod: period.optional(),
    }),
  }),
  'accounts:setSecret': z.object({ id, apiKey: z.string().min(1) }),
  /** null removes it. */
  'accounts:setAdminKey': z.object({ id, adminKey: z.string().min(1).nullable() }),
  'accounts:delete': z.object({ id }),
  'accounts:reorder': z.object({ ids: z.array(id) }),
  'accounts:login': z.object({ id }),
  'accounts:refreshLogin': z.object({ id }),
  'accounts:setCooldown': z.object({ id, minutes: z.number().positive().max(10080).nullable() }),
} as const;

export interface AccountsResponses {
  'accounts:list': AccountView[];
  'accounts:create': AccountView;
  'accounts:update': AccountView;
  'accounts:setSecret': AccountView;
  'accounts:setAdminKey': AccountView;
  'accounts:delete': void;
  'accounts:reorder': AccountView[];
  'accounts:login': void;
  'accounts:refreshLogin': LoginState;
  'accounts:setCooldown': AccountView;
}

export interface AccountsPushes {
  'accounts:changed': void;
}
