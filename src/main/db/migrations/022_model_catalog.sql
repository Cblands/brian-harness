-- Migration 22 (Phase 2.9): model catalog upkeep. `source` stays the row's origin (seed, api,
-- user); price_source says where its prices came from ('bundle' = prices.json, 'user' =
-- edited, NULL = unpriced), so enabling or renaming a model no longer freezes its prices.
ALTER TABLE models ADD COLUMN price_source TEXT CHECK (price_source IN ('bundle', 'user'));
ALTER TABLE models ADD COLUMN price_as_of TEXT;
ALTER TABLE models ADD COLUMN added_at INTEGER;
ALTER TABLE models ADD COLUMN deprecated_at INTEGER;
UPDATE models SET price_source = CASE
  WHEN source = 'user' AND in_price IS NOT NULL THEN 'user'
  WHEN source = 'seed' AND in_price IS NOT NULL THEN 'bundle'
  ELSE NULL END;
