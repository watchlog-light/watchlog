-- Up Migration
-- Security: who got in, and what changed (SPEC §4.20, ADR-352 to ADR-354). Tenant tables as in
-- 1799800000000_security.sql: org_id, the composite key to their cluster, Row-Level Security.

-- Who was turned away at SSH, as each server's or node's agent last said it: how many tries in
-- each of the last 24 hours, and the most active addresses with the names of a fixed public list
-- they tried. Gone a day after the machine's last report (modules/security/task.ts).
CREATE TABLE security_tries (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  node text NOT NULL CHECK (length(node) BETWEEN 1 AND 253),
  report jsonb NOT NULL CHECK (jsonb_typeof(report) = 'object'),
  received_at timestamptz NOT NULL,
  PRIMARY KEY (cluster_id, node),
  CONSTRAINT security_tries_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX security_tries_org_idx ON security_tries (org_id, received_at);
CREATE TRIGGER security_tries_org BEFORE INSERT ON security_tries
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();

-- What an Owner or Admin said is theirs ("Yes, it's ours"), or on purpose: the finding as it was
-- then, so that it can be taken back, and what the answer covers from now on (`about`:
-- "login ana 203.0.0.0/16", "sshkey SHA256:…"). `done` is a login that wasn't theirs and is dealt
-- with: it covers that login only. Kept until somebody takes it back; what is about one past
-- event goes after 30 days.
CREATE TABLE security_expected (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  code text NOT NULL CHECK (length(code) BETWEEN 1 AND 64),
  level text NOT NULL CHECK (level IN ('break-in', 'odd', 'fix')),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 1000),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  first_seen timestamptz NOT NULL,
  about text[] NOT NULL CHECK (cardinality(about) BETWEEN 1 AND 8),
  how text NOT NULL CHECK (how IN ('ours', 'done')),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT security_expected_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX security_expected_cluster_idx ON security_expected (cluster_id, created_at DESC);
CREATE INDEX security_expected_org_idx ON security_expected (org_id);
CREATE TRIGGER security_expected_org BEFORE INSERT ON security_expected
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();

-- What a "Yes, it's ours" on a finding covers.
ALTER TABLE security_findings ADD COLUMN about text[] NOT NULL DEFAULT '{}';

-- When the logins, and what changes, were looked at first: a cluster that has had Security for
-- a while still has to learn who logs in.
ALTER TABLE security_reports
  ADD COLUMN logins_at timestamptz,
  ADD COLUMN changes_at timestamptz;
ALTER TABLE security_state
  ADD COLUMN logins_at timestamptz,
  ADD COLUMN changes_at timestamptz;

ALTER TABLE security_tries ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_tries
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);
ALTER TABLE security_expected ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_expected
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

ALTER TABLE audit_events DROP CONSTRAINT audit_events_action_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_action_check CHECK (action IN (
  'invite_created', 'invite_copied', 'invite_renewed', 'invite_revoked', 'invite_accepted',
  'role_changed', 'reset_link_created', 'password_reset', 'user_removed', 'ownership_transferred',
  'logs_read',
  'staff_entitlements_set', 'staff_org_suspended', 'staff_org_unsuspended',
  'support_session_started', 'support_session_ended', 'support_tokens_accessed',
  'org_exported', 'org_deletion_requested', 'org_deletion_cancelled',
  'org_inactive_warned', 'org_inactive_suspended', 'org_reactivated',
  'egress_expected_added', 'egress_expected_removed',
  'security_expected_added', 'security_expected_removed',
  'anomaly_feedback_given', 'anomaly_feedback_undone',
  'preferences_changed',
  'license_set', 'license_removed'
) OR action ~ '^network_[a-z_]{1,48}$');
