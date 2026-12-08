import { useEffect, useState } from 'react';
import { MUTE_DURATIONS } from '@shared/mutes';
import type { MuteInfo } from '@shared/types';
import { api } from '../../api';
import { useData } from '../../stores/data';

/** Mutes: muted PRs, repos and authors only ever reach Activity. A mute starts at a week; here it can be given another length. */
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
  // Muting again replaces the end of the mute that is there.
  const remute = (m: MuteInfo, key: string) => {
    const d = MUTE_DURATIONS.find((x) => x.key === key);
    if (d) void api.invoke('mutes:add', { kind: m.kind, value: m.value, days: d.days }).then(setMutes).catch(showError);
  };
  if (!mutes?.length) return null;
  return (
    <div className="card stack" data-testid="mutes">
      <strong>Muted</strong>
      <span className="muted small">
        Events from these go to Activity only (no badge, no banner). Mute from a PR&apos;s Actions menu; a mute lasts a week unless you change it here.
      </span>
      {mutes.map((m) => (
        <div key={m.id} className="row small" data-mute={`${m.kind}:${m.value}`}>
          <span className="chip">{m.kind}</span>
          <code>{m.value}</code>
          <span className="muted">{m.until ? `until ${new Date(m.until).toLocaleString()}` : 'until unmuted'}</span>
          <span className="spacer" />
          <select aria-label={`How long to mute ${m.value}`} value="" onChange={(e) => remute(m, e.target.value)}>
            <option value="" disabled>
              Mute from now…
            </option>
            {MUTE_DURATIONS.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </select>
          <button className="link" onClick={() => void api.invoke('mutes:remove', { id: m.id }).then(setMutes).catch(showError)}>
            Unmute
          </button>
        </div>
      ))}
    </div>
  );
}
