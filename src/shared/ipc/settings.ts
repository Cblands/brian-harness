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
