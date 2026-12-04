-- Migration 8: remember whether a PR's author is a bot (Dependabot, Renovate, …) for the
-- "bot" chip; bot PRs are only stored when the user opts in (Settings › GitHub).
ALTER TABLE prs ADD COLUMN author_is_bot INTEGER NOT NULL DEFAULT 0;
