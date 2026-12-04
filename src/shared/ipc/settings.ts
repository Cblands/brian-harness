import { z } from 'zod';
import type { ThemePref } from '../types';

export const settingsRequests = {
  'settings:getTheme': z.void(),
  'settings:setTheme': z.object({ theme: z.enum(['system', 'light', 'dark']) }),
} as const;

export interface SettingsResponses {
  'settings:getTheme': ThemePref;
  'settings:setTheme': ThemePref;
}

export interface SettingsPushes {
  'theme:changed': ThemePref;
}
