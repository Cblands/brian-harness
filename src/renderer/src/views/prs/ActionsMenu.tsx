import { useEffect, useRef, useState } from 'react';
import type { MenuItem } from './shared';

/** One "Actions ▾" button per row; unavailable actions stay listed with the reason. */
export function ActionsMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  // Drop leading, trailing and doubled separators.
  const clean = items.filter((it, i, all) => it !== 'sep' || (i > 0 && i < all.length - 1 && all[i - 1] !== 'sep'));
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="small-btn menu-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        Actions ▾
      </button>
      {open && (
        <div className="menu" role="menu">
          {clean.map((it, i) =>
            it === 'sep' ? (
              <div key={`sep${i}`} className="menu-sep" role="separator" />
            ) : (
              <button
                key={it.key}
                role="menuitem"
                className={`menu-item${it.danger ? ' danger' : ''}`}
                disabled={!!it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.run();
                }}
              >
                <span>{it.label}</span>
                {(typeof it.disabled === 'string' || it.hint) && <span className="menu-hint">{typeof it.disabled === 'string' ? it.disabled : it.hint}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
