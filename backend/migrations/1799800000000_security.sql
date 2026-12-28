-- Up Migration
-- Security (SPEC §4.20, ADR-348 to ADR-351): what each server's and node's agent, and a
-- cluster's, last saw; what the checks found in it, when it was first and last there, and what
-- is known as normal. Community and Cloud alike; tenant tables with org_id, the composite key to
-- their cluster and Row-Level Security, as every tenant table (ADR-174). Deleting a cluster
-- deletes its rows.

-- One row per server or node, and one (node '') for the cluster agent's own report. `visits` is
-- the newest hour a public address connected to each port, kept over agent restarts and never
-- which address. `first_at` starts the machine's own learning.
CREATE TABLE security_reports (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  node text NOT NULL CHECK (length(node) <= 253),
  report jsonb NOT NULL CHECK (jsonb_typeof(report) = 'object'),
  visits jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(visits) = 'object'),
  first_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (cluster_id, node),
  CONSTRAINT security_reports_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX security_reports_org_idx ON security_reports (org_id);
CREATE TRIGGER security_reports_org BEFORE INSERT ON security_reports
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();

-- What a check found: its code, how strong it is, what it is about (`key`, once open in a
-- cluster) and the facts its sentences are made of. Ended ones stay 30 days.
CREATE TABLE security_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  code text NOT NULL CHECK (length(code) BETWEEN 1 AND 64),
  level text NOT NULL CHECK (level IN ('break-in', 'odd', 'fix')),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 1000),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  ended_at timestamptz,
  CONSTRAINT security_findings_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX security_findings_open_key ON security_findings (cluster_id, code, key)
  WHERE ended_at IS NULL;
CREATE INDEX security_findings_ended_idx ON security_findings (org_id, ended_at)
  WHERE ended_at IS NOT NULL;
CREATE TRIGGER security_findings_org BEFORE INSERT ON security_findings
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();

-- What is known as normal: ports, places images come from, cluster admins. Learned in the first
-- 7 days, or once a new one has been there for 7 days.
CREATE TABLE security_seen (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 1000),
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  -- Known at once (learned), or new when it was first seen (NULL until it counts as known).
  known_at timestamptz,
  PRIMARY KEY (cluster_id, kind, key),
  CONSTRAINT security_seen_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX security_seen_org_idx ON security_seen (org_id, kind, last_seen);
CREATE TRIGGER security_seen_org BEFORE INSERT ON security_seen
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();

-- One row per cluster, what the page reads: when Security first looked (the learning's start;
-- none until it could), when the checks last ran, each check's state (fine, found, learning,
-- blind: couldn't look, why and where, or none), the servers or nodes and why one couldn't be
-- looked at, and the open and closed ports.
CREATE TABLE security_state (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid PRIMARY KEY,
  started_at timestamptz,
  looked_at timestamptz NOT NULL,
  checks jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(checks) = 'object'),
  machines jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(machines) = 'array'),
  lanes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lanes) = 'array'),
  CONSTRAINT security_state_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX security_state_org_idx ON security_state (org_id);
CREATE TRIGGER security_state_org BEFORE INSERT ON security_state
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();

-- The lists of holes attackers use and of when a Linux ends (ADR-351), as Cloud rebuilds them
-- every day; elsewhere the release's own files are used and this table stays empty. Public data,
-- the same for every organisation: the app may read it, only the owner's connection writes.
CREATE TABLE security_lists (
  name text PRIMARY KEY CHECK (name = 'lists'),
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  built_at timestamptz NOT NULL
);

ALTER TABLE security_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_reports
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);
ALTER TABLE security_findings ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_findings
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);
ALTER TABLE security_seen ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_seen
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);
ALTER TABLE security_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_state
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);
ALTER TABLE security_lists ENABLE ROW LEVEL SECURITY;
CREATE POLICY everyone_reads ON security_lists FOR SELECT USING (true);
