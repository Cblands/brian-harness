import type { GeneralSettings, ThemePref } from '@shared/types';
import type { settingsRequests } from '@shared/ipc/settings';
import { readQuietHours } from '../../inbox/notifications';
import type { AreaHandlers, HandlerDeps } from './deps';

export function settingsHandlers(d: HandlerDeps) {
  const { repos } = d;
  const general = (): GeneralSettings => {
    const get = (k: string) => repos.settings.get(k) || null;
    return {
      modelsRefreshDays: Number(repos.settings.get('models_refresh_days') ?? 7),
      modelsLastRefreshAt: Number(get('models_last_refresh_at') ?? 0) || null,
      theme: (get('theme') as ThemePref | null) ?? 'system',
      cheapProviderId: get('cheap_provider_id'),
      cheapModelId: get('cheap_model_id'),
      cheapModelAccountId: get('cheap_model_account_id'),
      embeddingAccountId: get('embedding_account_id'),
      usageSyncMinutes: Number(get('usage_sync_minutes') ?? 1440),
      claudeUsageProbe: get('claude_usage_probe') !== '0',
      limitSkipThreshold: Number(get('limit_skip_threshold') ?? 0.95),
      dataDir: d.ctx.userDataDir,
      quietHours: readQuietHours(repos),
    };
  };

  return {
    'settings:getGeneral': () => general(),
    'settings:setGeneral': (r) => {
      const keys: Record<string, string> = {
        cheapProviderId: 'cheap_provider_id',
        cheapModelId: 'cheap_model_id',
        cheapModelAccountId: 'cheap_model_account_id',
        embeddingAccountId: 'embedding_account_id',
        usageSyncMinutes: 'usage_sync_minutes',
        limitSkipThreshold: 'limit_skip_threshold',
        modelsRefreshDays: 'models_refresh_days',
      };
      for (const [k, v] of Object.entries(r)) if (keys[k] && v !== undefined) repos.settings.set(keys[k], v === null ? '' : String(v));
      if (r.quietHours) repos.settings.set('inbox_quiet_hours', JSON.stringify(r.quietHours));
      if (r.claudeUsageProbe !== undefined) repos.settings.set('claude_usage_probe', r.claudeUsageProbe ? '1' : '0');
      if (r.usageSyncMinutes !== undefined) d.usageSync.schedule(60_000);
      return general();
    },
    'settings:getTheme': () => (repos.settings.get('theme') as ThemePref | null) ?? 'system',
    'settings:setTheme': (r) => {
      repos.settings.set('theme', r.theme);
      d.setTheme(r.theme);
      return r.theme;
    },
  } satisfies AreaHandlers<typeof settingsRequests>;
}
