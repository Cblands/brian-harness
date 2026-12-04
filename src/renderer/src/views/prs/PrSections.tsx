import type { GitHubStatus, PrListItem } from '@shared/types';
import { PrTable } from './PrTable';
import type { WriteLevels } from './shared';

/** The Mine, Starred and Team tables, and the notes under them (PRs hidden by age, nothing matched). */
export function PrSections({
  items,
  status,
  mine,
  starredRows,
  team,
  focusId,
  star,
  write,
  hiddenByAge,
  onShowAll,
}: {
  items: PrListItem[] | null;
  status: GitHubStatus | null;
  mine: PrListItem[];
  starredRows: PrListItem[];
  team: PrListItem[];
  focusId?: string;
  star: { isStarred(login: string | null): boolean; toggle(login: string): void };
  write: WriteLevels;
  hiddenByAge: number;
  onShowAll(): void;
}) {
  return (
    <>
      <h2>Mine ({mine.length})</h2>
      <PrTable rows={mine} mine focusId={focusId} star={star} write={write} checking={!!status?.polling} />
      <h2>★ Starred ({starredRows.length})</h2>
      {starredRows.length ? (
        <PrTable rows={starredRows} mine={false} focusId={focusId} star={star} write={write} checking={!!status?.polling} />
      ) : (
        <div className="muted small">Star people (☆ next to an author) to keep their PRs up here.</div>
      )}
      <h2>Team ({team.length})</h2>
      <PrTable rows={team} mine={false} focusId={focusId} star={star} write={write} checking={!!status?.polling} />
      {hiddenByAge > 0 && (
        <p className="muted small">
          {hiddenByAge} open PR{hiddenByAge === 1 ? '' : 's'} with no activity in that window are hidden.{' '}
          <button className="link" onClick={onShowAll}>
            Show all
          </button>
        </p>
      )}
      {items && items.length === 0 && status?.lastPollAt && (
        <p className="muted small">No open PRs matched. Add teammates or team slugs in Settings › GitHub to see your team's PRs.</p>
      )}
    </>
  );
}
