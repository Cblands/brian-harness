import { useEffect, useState } from 'react';
import type { MuteInfo } from '@shared/types';
import { api } from '../../api';
import { useData } from '../../stores/data';

/** Mutes: muted PRs, repos and authors only ever reach Activity. */
export function MutesCard() {
  const { showError } = useData('showError');
  const [mutes, setMutes] = useState<MuteInfo[] | null>(null);
  useEffect(() => {
    api.invoke('mutes:list').then(setMutes).catch(showError);
    return api.on(
      'inbox:changed',
      () =>
        void api
          .invoke('mutes:list')
          .then(setMutes)
          .catch(() => {}),
    );
  }, [showError]);
  if (!mutes?.length) return null;
  return (
    <div className="card stack" data-testid="mutes">
      <strong>Muted</strong>
      <span className="muted small">Events from these go to Activity only (no badge, no banner). Mute from a PR&apos;s Actions menu.</span>
      {mutes.map((m) => (
        <div key={m.id} className="row small">
          <span className="chip">{m.kind}</span>
          <code>{m.value}</code>
          <span className="muted">{m.until ? `until ${new Date(m.until).toLocaleString()}` : 'until unmuted'}</span>
          <span className="spacer" />
          <button className="link" onClick={() => void api.invoke('mutes:remove', { id: m.id }).then(setMutes).catch(showError)}>
            Unmute
          </button>
        </div>
      ))}
    </div>
  );
}
