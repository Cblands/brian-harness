import { useData } from '../../stores/data';
import type { ActiveWithin } from './shared';

/** The filter row above the PR sections: activity window, repository, author, requested-only, drafts. */
export function PrFilters({
  activeWithin,
  setActiveWithin,
  repo,
  setRepo,
  repos,
  author,
  setAuthor,
  authors,
  isStarred,
  onlyRequested,
  setOnlyRequested,
  hideDrafts,
  setHideDrafts,
}: {
  activeWithin: ActiveWithin;
  setActiveWithin(v: ActiveWithin): void;
  repo: string;
  setRepo(v: string): void;
  repos: string[];
  author: string;
  setAuthor(v: string): void;
  authors: string[];
  isStarred(login: string | null): boolean;
  onlyRequested: boolean;
  setOnlyRequested(v: boolean): void;
  hideDrafts: boolean;
  setHideDrafts(v: boolean): void;
}) {
  const { navigate } = useData('navigate');
  return (
    <div className="row wrap small" style={{ margin: '12px 0' }}>
      <select
        value={String(activeWithin)}
        aria-label="Active within"
        onChange={(e) => setActiveWithin(e.target.value === 'any' ? 'any' : (Number(e.target.value) as ActiveWithin))}
      >
        <option value="7">Active in the last 7 days</option>
        <option value="30">Active in the last 30 days</option>
        <option value="90">Active in the last 90 days</option>
        <option value="any">Any time</option>
      </select>
      <select value={repo} aria-label="Repository" onChange={(e) => setRepo(e.target.value)}>
        <option value="">All repositories</option>
        {repos.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      <select value={author} aria-label="Author" onChange={(e) => setAuthor(e.target.value)}>
        <option value="">All people</option>
        {authors.map((a) => (
          <option key={a} value={a}>
            {isStarred(a) ? `★ ${a}` : a}
          </option>
        ))}
      </select>
      <label className="row">
        <input type="checkbox" checked={onlyRequested} onChange={(e) => setOnlyRequested(e.target.checked)} /> Only requested of me
      </label>
      <label className="row">
        <input type="checkbox" checked={hideDrafts} onChange={(e) => setHideDrafts(e.target.checked)} /> Hide drafts
      </label>
      <span className="spacer" />
      <button className="link" onClick={() => navigate({ view: 'settings', tab: 'github' })}>
        Teammates and teams…
      </button>
    </div>
  );
}
