-- Up Migration
-- Security: someone is inside (SPEC §4.20, ADR-355 to ADR-358). Tenant tables as in
-- 1799800000000_security.sql: org_id, the composite key to their cluster, Row-Level Security.

-- When the programs were looked at first: a cluster that has had Security for a while still has
-- to learn what runs there.
ALTER TABLE security_reports ADD COLUMN programs_at timestamptz;
ALTER TABLE security_state ADD COLUMN programs_at timestamptz;

-- A break-in: from the first thing that is known of it to the last. `items` are the findings it is
-- made of, as facts with their times, so that it can be told and drawn long after they are gone;
-- what is linked to what is worked out from them (packages/security-words/story.js), never stored
-- as a guess. `marks` are the steps an Owner or Admin says are done where WatchLog can't see it.
-- One is open at a time for a cluster or fleet; it is kept for 30 days after its end, for every
-- plan (modules/security/task.ts).
CREATE TABLE security_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  -- The first moment known of it, and when WatchLog saw it.
  began_at timestamptz NOT NULL,
  opened_at timestamptz NOT NULL,
  -- When something new was found last: what a message is sent about.
  changed_at timestamptz NOT NULL,
  -- Since when nothing of theirs was seen; null while something is.
  quiet_since timestamptz,
  ended_at timestamptz,
  -- `quiet`: nothing for a day. `moved`: the last step was marked. `ours`: it was them.
  how text CHECK (how IN ('quiet', 'moved', 'ours')),
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  marks jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(marks) = 'object'),
  CONSTRAINT security_incidents_end CHECK ((ended_at IS NULL) = (how IS NULL)),
  CONSTRAINT security_incidents_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX security_incidents_open_idx ON security_incidents (cluster_id)
  WHERE ended_at IS NULL;
CREATE INDEX security_incidents_cluster_idx ON security_incidents (cluster_id, opened_at DESC);
CREATE INDEX security_incidents_org_idx ON security_incidents (org_id, ended_at);
CREATE TRIGGER security_incidents_org BEFORE INSERT ON security_incidents
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();
ALTER TABLE security_incidents ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON security_incidents
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Which break-in a finding is part of.
ALTER TABLE security_findings
  ADD COLUMN incident_id uuid REFERENCES security_incidents (id) ON DELETE SET NULL;
CREATE INDEX security_findings_incident_idx ON security_findings (incident_id)
  WHERE incident_id IS NOT NULL;

-- The mining pools' and Tor relays' lists are rebuilt by their own.
ALTER TABLE security_lists DROP CONSTRAINT security_lists_name_check;
ALTER TABLE security_lists ADD CONSTRAINT security_lists_name_check
  CHECK (name IN ('lists', 'network'));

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
  'security_step_marked', 'security_step_unmarked', 'security_incident_closed',
  'anomaly_feedback_given', 'anomaly_feedback_undone',
  'preferences_changed',
  'license_set', 'license_removed'
) OR action ~ '^network_[a-z_]{1,48}$');
