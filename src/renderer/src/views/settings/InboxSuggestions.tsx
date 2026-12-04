import { useEffect, useState } from 'react';
import type { GitHubSettings, InboxLearnRow } from '@shared/types';
import { INBOX_KINDS } from '@shared/inboxTiers';
import { api } from '../../api';

/** "You rarely open 'Merged'": kinds raised ≥ 10 times in 30 days and opened < 20% of the time. */
export function InboxSuggestions({ tiers, onMove }: { tiers: GitHubSettings['inboxTiers']; onMove(kind: string, tier: 'activity' | 'off'): void }) {
  const [rows, setRows] = useState<InboxLearnRow[]>([]);
  useEffect(() => {
    api
      .invoke('inbox:learn')
      .then(setRows)
      .catch(() => {});
  }, [tiers]);
  const tips = rows.filter((r) => r.suggest && INBOX_KINDS.some((k) => k.kind === r.kind) && tiers[r.kind as keyof typeof tiers] !== 'off');
  if (!tips.length) return null;
  return (
    <div className="stack small" data-testid="inbox-suggestions">
      {tips.map((r) => {
        const k = INBOX_KINDS.find((x) => x.kind === r.kind)!;
        const tier = tiers[k.kind];
        return (
          <div key={r.kind} className="row wrap">
            <span>
              You rarely open “{k.label}” ({r.opened} of {r.raised} in 30 days).
            </span>
            {tier === 'attention' && (
              <button className="link" onClick={() => onMove(k.kind, 'activity')}>
                Move to Activity
              </button>
            )}
            <button className="link" onClick={() => onMove(k.kind, 'off')}>
              Turn off
            </button>
          </div>
        );
      })}
    </div>
  );
}
