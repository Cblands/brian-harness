import type { GeneralSettings, ThemePref } from '@shared/types';
import type { settingsRequests } from '@shared/ipc/settings';
import type { AreaHandlers, HandlerDeps } from './deps';

export function settingsHandlers(d: HandlerDeps) {
  const { repos } = d;
  const general = (): GeneralSettings => {
    const get = (k: string) => repos.settings.get(k) || null;
    return {
      theme: (get('theme') as ThemePref | null) ?? 'system',
      cheapProviderId: get('cheap_provider_id'),
      cheapModelId: get('cheap_model_id'),
      cheapModelAccountId: get('cheap_model_account_id'),
      embeddingAccountId: get('embedding_account_id'),
      dataDir: d.ctx.userDataDir,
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
      };
      for (const [k, v] of Object.entries(r)) if (keys[k] && v !== undefined) repos.settings.set(keys[k], v === null ? '' : String(v));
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
