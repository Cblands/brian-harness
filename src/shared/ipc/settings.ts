import { z } from 'zod';
import type { GeneralSettings, ThemePref } from '../types';
import { id, modelId, providerId } from './common';

export const settingsRequests = {
  'settings:getGeneral': z.void(),
  'settings:setGeneral': z
    .object({
      cheapProviderId: providerId.nullable(),
      cheapModelId: modelId.nullable(),
      cheapModelAccountId: id.nullable(),
      embeddingAccountId: id.nullable(),
      usageSyncMinutes: z.number().int().min(0).max(10_080),
      claudeUsageProbe: z.boolean(),
      limitSkipThreshold: z.number().min(0.5).max(1),
      modelsRefreshDays: z.number().int().min(0).max(90),
      quietHours: z.object({
        enabled: z.boolean(),
        start: z.string().regex(/^\d{1,2}:\d{2}$/),
        end: z.string().regex(/^\d{1,2}:\d{2}$/),
        weekends: z.boolean(),
      }),
    })
    .partial(),
  'settings:getTheme': z.void(),
  'settings:setTheme': z.object({ theme: z.enum(['system', 'light', 'dark']) }),
} as const;

export interface SettingsResponses {
  'settings:getGeneral': GeneralSettings;
  'settings:setGeneral': GeneralSettings;
  'settings:getTheme': ThemePref;
  'settings:setTheme': ThemePref;
}

export interface SettingsPushes {
  'theme:changed': ThemePref;
}
