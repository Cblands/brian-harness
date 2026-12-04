import type { PrListItem } from '@shared/types';
import { api, formatRelative } from '../../api';
import { StarButton } from '../../components/Star';
import { Badges } from './chips';
import { TeamActions } from './TeamActions';

export function PrTable({
  rows,
  mine,
  focusId,
  star,
}: {
  rows: PrListItem[];
  mine: boolean;
  focusId?: string;
  star: { isStarred(login: string | null): boolean; toggle(login: string): void };
}) {
  if (rows.length === 0) return <div className="muted small">None.</div>;
  // Fixed column widths: cells changing state (running → done → failed) never resize the table.
  return (
    <table className="prs">
      <colgroup>
        <col className="c-pr" />
        <col />
        <col className="c-age" />
        <col className="c-status" />
        {!mine && <col className="c-actions" />}
      </colgroup>
      <thead>
        <tr>
          <th>PR</th>
          <th>{mine ? 'Title' : 'Title / author'}</th>
          <th>Age</th>
          <th>Status</th>
          {!mine && <th>Actions</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id} data-pr={p.id} className={p.id === focusId ? 'highlight' : undefined}>
            <td className="small pr-id" title={p.id}>
              {p.repo.split('/').pop()}#{p.number}
              <div className="nowrap" title="Lines added / removed">
                <span style={{ color: 'var(--ok)' }}>+{p.additions ?? 0}</span> <span style={{ color: 'var(--danger)' }}>−{p.deletions ?? 0}</span>
              </div>
            </td>
            <td className="pr-title">
              <a href={p.url} target="_blank" rel="noreferrer" onClick={() => void api.invoke('prs:seen', { prId: p.id })}>
                {p.title}
              </a>
              {p.unseen > 0 && (
                <span className="dot" style={{ marginLeft: 6 }} title="New activity in the inbox; opening the PR marks it seen">
                  {p.unseen}
                </span>
              )}
              {!mine && (
                <div className="small muted nowrap pr-author">
                  {p.authorLogin && <StarButton login={p.authorLogin} on={star.isStarred(p.authorLogin)} onToggle={() => star.toggle(p.authorLogin!)} />}
                  {p.authorLogin}
                </div>
              )}
            </td>
            <td className="small muted" title="Opened / last activity">
              {formatRelative(p.createdAt)}
              {p.updatedAt - p.createdAt > 3_600_000 && <div>active {formatRelative(p.updatedAt)}</div>}
            </td>
            <td>
              <Badges p={p} />
            </td>
            {!mine && (
              <td className="actions-cell">
                <TeamActions p={p} />
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
