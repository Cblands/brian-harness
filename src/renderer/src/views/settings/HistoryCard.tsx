import { useEffect, useState } from 'react';
import { HISTORY_DAYS_OPTIONS, historyLabel, type RetentionInfo } from '@shared/retention';
import { api, formatRelative } from '../../api';
import { useData } from '../../stores/data';

/** How long activity, usage and the records of finished runs are kept. A shorter period deletes data, so the main process asks first. */
export function HistoryCard() {
  const { showError } = useData('showError');
  const [info, setInfo] = useState<RetentionInfo | null>(null);
  useEffect(() => {
    api.invoke('retention:get').then(setInfo).catch(showError);
  }, [showError]);
  if (!info) return null;
  const offered: readonly number[] = HISTORY_DAYS_OPTIONS;
  const options = offered.includes(info.days) ? offered : [info.days, ...offered];
  return (
    <div className="card stack" data-testid="history">
      <strong>History</strong>
      <span className="muted small">
        Activity events (the Metrics view), usage and cost records (the Usage view, and the cost shown on a chat) and the records of finished agent and pipeline
        runs are deleted when they are older than this. Chats, notes, pull requests, alerts and the audit log are kept.
      </span>
      <div className="row wrap small">
        <label className="row">
          Keep history for
          <select
            aria-label="Keep history for"
            value={info.days}
            onChange={(e) =>
              void api
                .invoke('retention:set', { days: Number(e.target.value) })
                .then(setInfo)
                .catch(showError)
            }
          >
            {options.map((days) => (
              <option key={days} value={days}>
                {historyLabel(days)}
              </option>
            ))}
          </select>
        </label>
        {info.lastRunAt !== null && (
          <span className="muted">
            Last cleaned up {formatRelative(info.lastRunAt)}: {info.lastDeleted ?? 0} rows deleted
          </span>
        )}
      </div>
    </div>
  );
}
