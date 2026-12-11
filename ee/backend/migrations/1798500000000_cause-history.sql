-- Up Migration
-- "Has this happened before?" (Pro): one row per resolved alert that had a likely cause,
-- copied from alert_states by the alert-worker (ee/backend/src/cause-history), kept 30 days
-- whatever the alert retention is. cause_key says which rows are the same cause: the rule,
-- the object the headline names and its target (`<rule>|<name>|<target>`). A tenant table
-- (org_id, Row-Level Security), as the core's (ADR-174); it goes with its org and cluster.
CREATE TABLE cause_history (
  alert_id uuid PRIMARY KEY,
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid REFERENCES orgs (id) ON DELETE CASCADE,
  cluster_id uuid NOT NULL,
  rule text NOT NULL,
  code text NOT NULL,
  cause_key text NOT NULL,
  subject text NOT NULL,
  name text NOT NULL,
  headline jsonb NOT NULL,
  facts jsonb NOT NULL,
  started_at timestamptz NOT NULL,
  resolved_at timestamptz NOT NULL,
  CONSTRAINT cause_history_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX cause_history_org_cluster_resolved_idx
  ON cause_history (org_id, cluster_id, resolved_at);
CREATE INDEX cause_history_resolved_idx ON cause_history (resolved_at);
ALTER TABLE cause_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON cause_history
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Down Migration
DROP TABLE cause_history;
