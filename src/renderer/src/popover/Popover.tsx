import { useEffect } from 'react';
import { api } from '../api';
import { InboxList } from '../components/InboxList';
import { useData } from '../stores/data';

/** Tray popover: top inbox items with quick actions and a link to the full window. */
export function Popover() {
  const { inboxCount, toast, clearToast } = useData('inboxCount', 'toast', 'clearToast');
  useEffect(() => {
    document.body.classList.add('popover-body');
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && void api.invoke('app:hidePopover');
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="popover">
      <header>
        <strong>Attention</strong>
        <span className="chip">{inboxCount}</span>
        <span className="spacer" />
        <button className="link" onClick={() => void api.invoke('app:openMain', { target: { view: 'inbox' } })}>
          Open Brian
        </button>
      </header>
      <div className="list">
        <InboxList compact limit={20} onOpen={(target) => void api.invoke('app:openMain', { target })} />
      </div>
      {toast && (
        <div className={`toast ${toast.kind}`} onClick={clearToast}>
          {toast.text}
        </div>
      )}
    </div>
  );
}
