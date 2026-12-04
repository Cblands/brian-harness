-- Migration 15 (Phase 2.1): the autonomy dial. One row per write-capable task kind; the
-- startup seed adds known kinds at their default (observe). The old GitHub write switch
-- maps onto the GitHub kinds: on → act_with_approval, off → propose; fresh installs (no
-- setting yet) start at observe like every other kind.
CREATE TABLE task_types (
  kind       TEXT PRIMARY KEY,
  autonomy   TEXT NOT NULL DEFAULT 'observe' CHECK (autonomy IN ('observe', 'propose', 'act_with_approval', 'act_and_report')),
  updated_at INTEGER NOT NULL
);

INSERT INTO task_types (kind, autonomy, updated_at)
SELECT k.kind, CASE s.value WHEN '1' THEN 'act_with_approval' ELSE 'propose' END, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM (SELECT 'github.pr_review_post' AS kind UNION ALL SELECT 'github.comment_actions' UNION ALL SELECT 'github.merge'
      UNION ALL SELECT 'github.close' UNION ALL SELECT 'github.push') k
JOIN settings s ON s.key = 'github_write_enabled';

DELETE FROM settings WHERE key = 'github_write_enabled';
