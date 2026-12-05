import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useData } from '../stores/data';

const norm = (s: string) => s.toLowerCase();

/** Starred GitHub logins (Settings › GitHub), kept in sync across views. */
export function useStarred(): { starred: string[]; isStarred(login: string | null): boolean; toggle(login: string): void } {
  const { showError } = useData('showError');
  const [starred, setStarred] = useState<string[]>([]);
  useEffect(() => {
    const load = () =>
      api
        .invoke('github:getSettings')
        .then((g) => setStarred(g.starred))
        .catch(showError);
    void load();
    return api.on('prs:changed', () => void load());
  }, [showError]);
  const isStarred = useCallback((login: string | null) => !!login && starred.some((s) => norm(s) === norm(login)), [starred]);
  const toggle = useCallback(
    (login: string) => {
      const next = isStarred(login) ? starred.filter((s) => norm(s) !== norm(login)) : [...starred, login];
      setStarred(next); // optimistic
      api
        .invoke('github:setSettings', { starred: next })
        .then((g) => setStarred(g.starred))
        .catch(showError);
    },
    [isStarred, starred, showError],
  );
  return { starred, isStarred, toggle };
}

export function StarButton({ on, onToggle, login }: { on: boolean; onToggle(): void; login: string }) {
  return (
    <button
      className={`star${on ? ' on' : ''}`}
      aria-pressed={on}
      aria-label={on ? `Unstar ${login}` : `Star ${login}`}
      title={on ? `Unstar ${login}` : `Star ${login}: their PRs get their own section`}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {on ? '★' : '☆'}
    </button>
  );
}
