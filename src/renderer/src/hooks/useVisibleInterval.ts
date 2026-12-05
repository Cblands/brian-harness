import { useEffect } from 'react';

/**
 * Calls `fn` every `ms` while the page can be seen, and once when it is seen again after being
 * hidden (the window was closed to the menu bar or minimised). A hidden page has nobody to keep a
 * countdown fresh for. Pass a stable `fn`.
 */
export function useVisibleInterval(fn: () => void, ms: number, on = true): void {
  useEffect(() => {
    if (!on) return;
    const whenSeen = () => {
      if (!document.hidden) fn();
    };
    const timer = setInterval(whenSeen, ms);
    document.addEventListener('visibilitychange', whenSeen);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', whenSeen);
    };
  }, [fn, ms, on]);
}
