import { useEffect, useState } from 'react';
import type { ThemePref } from '@shared/types';
import { api } from '../api';
import { useData } from '../stores/data';

/** System / Light / Dark. Main sets nativeTheme, which flips prefers-color-scheme everywhere. */
export function ThemeSwitch() {
  const { showError } = useData('showError');
  const [theme, setTheme] = useState<ThemePref>('system');
  useEffect(() => {
    api.invoke('settings:getTheme').then(setTheme).catch(showError);
    return api.on('theme:changed', setTheme);
  }, [showError]);
  const choose = (t: ThemePref) => {
    setTheme(t);
    api.invoke('settings:setTheme', { theme: t }).catch(showError);
  };
  return (
    <div className="tabs theme-switch" role="radiogroup" aria-label="Appearance">
      {(['system', 'light', 'dark'] as const).map((t) => (
        <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? 'active' : ''} onClick={() => choose(t)}>
          {t === 'system' ? 'Auto' : t === 'light' ? 'Light' : 'Dark'}
        </button>
      ))}
    </div>
  );
}
