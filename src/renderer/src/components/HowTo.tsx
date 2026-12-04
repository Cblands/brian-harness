import { useEffect, useState, type ReactNode } from 'react';

const key = (id: string) => `howto-seen:${id}`;

function seen(id: string): boolean {
  try {
    return localStorage.getItem(key(id)) === '1';
  } catch {
    return false;
  }
}

/**
 * A page's "How this works" help: open the first time the page is shown, collapsed after
 * that (remembered per page in this browser's storage; losing it only reopens the help).
 */
export function HowTo({ id, title = 'How this works', children }: { id: string; title?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => !seen(id));
  useEffect(() => {
    try {
      localStorage.setItem(key(id), '1');
    } catch {
      /* storage unavailable: the help just opens again next time */
    }
  }, [id]);
  return (
    <details className="card howto" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)} data-testid={`howto-${id}`}>
      <summary>
        <strong>{title}</strong>
      </summary>
      <div className="howto-body small">{children}</div>
    </details>
  );
}
