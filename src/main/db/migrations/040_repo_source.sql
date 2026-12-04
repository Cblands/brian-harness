-- Migration 40: where a Settings › Repos row came from. 'manual' (added by hand), or added by
-- Brian: 'prs' (a PR of it showed up in the PRs list), 'team' (one of my selected teams' repos),
-- 'clone' (found among the clones under the home folder). Removed repos are remembered in
-- settings.repos_dismissed so they aren't added back.
ALTER TABLE repos ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
