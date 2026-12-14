-- Up Migration
-- Uptime's alerts (ADR-290): a monitor belongs to the organisation, not to a cluster, so the
-- alerts of the uptime rules have no cluster. alert_states.cluster_id may be NULL for them
-- (notifications.cluster_id already may), and the open alert's unique index treats NULL as one
-- value, so a monitor still has one open alert per rule.
ALTER TABLE alert_states ALTER COLUMN cluster_id DROP NOT NULL;
DROP INDEX alert_states_open_idx;
CREATE UNIQUE INDEX alert_states_open_idx ON alert_states (rule_id, cluster_id, fingerprint)
  NULLS NOT DISTINCT WHERE state <> 'resolved';

-- Down Migration
DELETE FROM alert_states WHERE cluster_id IS NULL;
DROP INDEX alert_states_open_idx;
CREATE UNIQUE INDEX alert_states_open_idx ON alert_states (rule_id, cluster_id, fingerprint)
  WHERE state <> 'resolved';
ALTER TABLE alert_states ALTER COLUMN cluster_id SET NOT NULL;
