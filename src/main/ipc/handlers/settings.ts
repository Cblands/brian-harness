import type { ThemePref } from '@shared/types';
import type { settingsRequests } from '@shared/ipc/settings';
import type { AreaHandlers, HandlerDeps } from './deps';

export function settingsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'settings:getTheme': () => (repos.settings.get('theme') as ThemePref | null) ?? 'system',
    'settings:setTheme': (r) => {
      repos.settings.set('theme', r.theme);
      d.setTheme(r.theme);
      return r.theme;
    },
  } satisfies AreaHandlers<typeof settingsRequests>;
}
