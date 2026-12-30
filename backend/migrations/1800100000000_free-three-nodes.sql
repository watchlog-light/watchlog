-- Up Migration
-- Cloud Free has 3 nodes for a new organization, and everybody who was here before keeps 5
-- (1.37.0, ADR-362). `free_nodes` is what Free means for one org when it isn't the plan's
-- default: 5 for every org made before this release, whatever its plan is today, so that one on
-- Pro comes back to its 5 if it ever returns to Free. It never limits Pro. NULL for new orgs.
-- `nodes`, the limit in force, isn't touched: a Free row already says 5, Pro's stays unlimited.
-- Additive (ADR-107): 1.36.0 runs on this schema unchanged.
ALTER TABLE entitlements
  ADD COLUMN free_nodes integer CHECK (free_nodes IS NULL OR free_nodes >= 0);
UPDATE entitlements SET free_nodes = 5;
-- An org without a row reads as Free with today's defaults, which are 3 from now on. Where plans
-- exist at all (WatchLog Cloud), it gets the row it has been read as, with its 5. A self-hosted
-- install has no rows in this table and gets none.
INSERT INTO entitlements (org_id, plan, source, clusters, nodes, users, retention_days, pro_features, free_nodes)
SELECT o.id, 'free', 'signup', 1, 5, 1, 3, false, 5
  FROM orgs o
 WHERE EXISTS (SELECT 1 FROM entitlements)
   AND NOT EXISTS (SELECT 1 FROM entitlements e WHERE e.org_id = o.id);
