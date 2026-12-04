-- Migration 24 (Phase 2.5): the level cap a proposal was made under (a pipeline stage's
-- override or a gate's merge level). Approving it later can't exceed the cap either.
ALTER TABLE action_proposals ADD COLUMN cap TEXT CHECK (cap IS NULL OR cap IN ('observe', 'propose', 'act_with_approval', 'act_and_report'));
