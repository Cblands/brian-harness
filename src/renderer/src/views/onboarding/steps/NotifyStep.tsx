import { useEffect, useState } from 'react';
import type { GeneralSettings } from '@shared/types';
import { api } from '../../../api';
import { useData } from '../../../stores/data';

export function NotifyStep() {
  const { showError } = useData('showError');
  const [g, setG] = useState<GeneralSettings | null>(null);
  useEffect(() => {
    api.invoke('settings:getGeneral').then(setG).catch(showError);
  }, [showError]);
  if (!g) return null;
  const q = g.quietHours;
  const save = (quietHours: GeneralSettings['quietHours']) => api.invoke('settings:setGeneral', { quietHours }).then(setG).catch(showError);
  return (
    <div className="stack">
      <div className="card stack small">
        <strong>Quiet hours</strong>
        <div className="row wrap">
          <label className="row">
            <input type="checkbox" checked={q.enabled} onChange={(e) => void save({ ...q, enabled: e.target.checked })} />
            Quiet from
          </label>
          <input aria-label="Quiet hours start" type="time" value={q.start} onChange={(e) => e.target.value && void save({ ...q, start: e.target.value })} />
          to
          <input aria-label="Quiet hours end" type="time" value={q.end} onChange={(e) => e.target.value && void save({ ...q, end: e.target.value })} />
          <label className="row">
            <input type="checkbox" checked={q.weekends} onChange={(e) => void save({ ...q, weekends: e.target.checked })} />
            and all weekend
          </label>
        </div>
        <span className="muted">Items still arrive in quiet hours; only banners wait. P1/P2 alerts can break through (Settings › On-call).</span>
      </div>
      <div className="card stack small">
        <strong>Banners and the menu bar</strong>
        <span>Banners show only for Attention items (things that need you); Activity collects quietly in the Inbox.</span>
        <span>The menu-bar icon shows how many Attention items are open; click it for a quick list with Approve and Ack.</span>
        <span className="muted">macOS may ask once whether Brian can show notifications; allow it to get banners.</span>
      </div>
    </div>
  );
}
