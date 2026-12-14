-- Up Migration
-- Uptime monitors (ADR-290), WatchLog Cloud only and the demo. New tables only: nothing to do
-- on existing installs (ADR-107); Community never registers the routes, so they stay empty.
-- Every check goes to VictoriaMetrics; PostgreSQL is written when something changes (a state,
-- an incident, a gap, a new certificate) and once an hour per monitor, never per check.

CREATE TABLE uptime_monitors (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid
    REFERENCES orgs (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('http', 'keyword', 'tcp', 'ping')),
  -- A URL (http, keyword), host:port (tcp) or a host (ping), as the person typed it, checked.
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 2048),
  -- The target's host, lower-case, without brackets: the per-target limits count by it.
  host text NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  interval_s integer NOT NULL CHECK (interval_s IN (60, 300, 900)),
  timeout_s integer NOT NULL DEFAULT 10 CHECK (timeout_s BETWEEN 1 AND 30),
  down_after integer NOT NULL DEFAULT 2 CHECK (down_after IN (2, 3, 5)),
  expect_min integer NOT NULL DEFAULT 200 CHECK (expect_min BETWEEN 100 AND 599),
  expect_max integer NOT NULL DEFAULT 399 CHECK (expect_max BETWEEN 100 AND 599),
  keyword text CHECK (keyword IS NULL OR length(keyword) BETWEEN 1 AND 100),
  -- Who checks it: WatchLog Cloud, or one cluster's integrations collector (on `checker_host`
  -- for a Server fleet or Docker host; '' for a Kubernetes cluster's one collector). A deleted
  -- cluster leaves the monitor without a checker: "not checked" until one is chosen.
  checker text NOT NULL CHECK (checker IN ('cloud', 'agent')),
  checker_cluster_id uuid,
  checker_host text NOT NULL DEFAULT '' CHECK (length(checker_host) <= 253),
  -- Served by (slice 2): the thing behind the address, for "Why".
  served_by jsonb,
  -- The alert channels for this monitor's alerts (slice 2).
  channel_ids uuid[] NOT NULL DEFAULT '{}',
  -- Paused by a person, by a plan's downgrade, or because the address's owner asked us to stop.
  paused_at timestamptz,
  pause_reason text CHECK (pause_reason IN ('person', 'plan', 'blocked')),
  -- The state, written when it changes.
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'up', 'slow', 'down')),
  state_since timestamptz NOT NULL DEFAULT now(),
  -- What the check said when the state last changed (never body content).
  state_error_kind text CHECK (length(state_error_kind) <= 30),
  state_error text CHECK (length(state_error) <= 200),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expect_min <= expect_max),
  CHECK ((kind = 'keyword') = (keyword IS NOT NULL)),
  CHECK (checker = 'agent' OR checker_cluster_id IS NULL),
  CHECK ((paused_at IS NULL) = (pause_reason IS NULL)),
  FOREIGN KEY (checker_cluster_id, org_id) REFERENCES clusters (id, org_id)
    ON DELETE SET NULL (checker_cluster_id)
);
CREATE INDEX uptime_monitors_org_idx ON uptime_monitors (org_id, created_at);
CREATE INDEX uptime_monitors_host_idx ON uptime_monitors (host);
CREATE INDEX uptime_monitors_checker_idx ON uptime_monitors (checker_cluster_id)
  WHERE checker_cluster_id IS NOT NULL;
CREATE TRIGGER uptime_monitors_set_updated_at BEFORE UPDATE ON uptime_monitors
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE uptime_monitors ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON uptime_monitors
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- A down or slow period, from the first failure of the confirmed run to the next success.
-- Kept for the plan's history days (90 on Free, 13 months on Pro).
CREATE TABLE uptime_incidents (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  monitor_id uuid NOT NULL REFERENCES uptime_monitors (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('down', 'slow')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  error_kind text CHECK (length(error_kind) <= 30),
  error text CHECK (length(error) <= 200),
  -- The likely cause when it began, for "Why" (slice 2): its short form, never re-derived.
  why jsonb,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX uptime_incidents_monitor_idx ON uptime_incidents (monitor_id, started_at DESC);
CREATE INDEX uptime_incidents_org_idx ON uptime_incidents (org_id, started_at);
CREATE UNIQUE INDEX uptime_incidents_open_idx ON uptime_incidents (monitor_id, kind)
  WHERE ended_at IS NULL;
ALTER TABLE uptime_incidents ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON uptime_incidents
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Time a monitor wasn't checked: paused, or its agent's collector not reporting. It counts
-- neither as up nor as down.
CREATE TABLE uptime_gaps (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  monitor_id uuid NOT NULL REFERENCES uptime_monitors (id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('paused', 'not_checked')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX uptime_gaps_monitor_idx ON uptime_gaps (monitor_id, started_at DESC);
CREATE UNIQUE INDEX uptime_gaps_open_idx ON uptime_gaps (monitor_id) WHERE ended_at IS NULL;
ALTER TABLE uptime_gaps ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON uptime_gaps
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Time the Cloud prober couldn't be trusted: its own reference checks failed, or it sent
-- nothing. Installation-wide (no org's data): read and written on the owner's connection
-- only (RLS on, no policy), like cloud_settings. Every Cloud monitor's time in it is unchecked.
CREATE TABLE uptime_prober_gaps (
  id uuid PRIMARY KEY,
  reason text NOT NULL CHECK (reason IN ('network', 'silent')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX uptime_prober_gaps_started_idx ON uptime_prober_gaps (started_at DESC);
CREATE UNIQUE INDEX uptime_prober_gaps_open_idx ON uptime_prober_gaps ((true))
  WHERE ended_at IS NULL;
ALTER TABLE uptime_prober_gaps ENABLE ROW LEVEL SECURITY;

-- One row per monitor and hour: its checks, failures and response percentiles (successful
-- checks), from VictoriaMetrics when the hour ends. 14 days on every plan: the usual range
-- needs 7 days, longer than Free's 3-day tier.
CREATE TABLE uptime_hours (
  monitor_id uuid NOT NULL REFERENCES uptime_monitors (id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  hour timestamptz NOT NULL,
  checks integer NOT NULL CHECK (checks >= 0),
  failures integer NOT NULL CHECK (failures >= 0),
  p25_ms real,
  p50_ms real,
  p75_ms real,
  p90_ms real,
  PRIMARY KEY (monitor_id, hour)
);
CREATE INDEX uptime_hours_hour_idx ON uptime_hours (hour);
ALTER TABLE uptime_hours ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON uptime_hours
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- The certificates an HTTPS monitor's checks were shown (ADR-222's facts), one row per
-- fingerprint: a new fingerprint for the same monitor is a renewal. Never key material.
CREATE TABLE uptime_certificates (
  monitor_id uuid NOT NULL REFERENCES uptime_monitors (id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  names text[] NOT NULL CHECK (cardinality(names) <= 20),
  subject text NOT NULL DEFAULT '' CHECK (length(subject) <= 300),
  issuer text NOT NULL DEFAULT '' CHECK (length(issuer) <= 300),
  issuer_org text NOT NULL DEFAULT '' CHECK (length(issuer_org) <= 300),
  not_before timestamptz NOT NULL,
  not_after timestamptz NOT NULL,
  chain text NOT NULL CHECK (length(chain) <= 20),
  name_mismatch boolean NOT NULL DEFAULT false,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  current boolean NOT NULL DEFAULT true,
  PRIMARY KEY (monitor_id, fingerprint)
);
CREATE UNIQUE INDEX uptime_certificates_current_idx ON uptime_certificates (monitor_id)
  WHERE current;
ALTER TABLE uptime_certificates ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON uptime_certificates
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Hosts whose owners asked WatchLog not to check them (abuse@watchlog.io), set by staff.
-- Installation-wide: the owner's connection only (RLS on, no policy).
CREATE TABLE uptime_blocked_hosts (
  host text PRIMARY KEY CHECK (length(host) BETWEEN 1 AND 253 AND host = lower(host)),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  created_by text NOT NULL CHECK (length(created_by) <= 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE uptime_blocked_hosts ENABLE ROW LEVEL SECURITY;

-- A downgrade's pauses (ADR-177's 14 days): which monitors pause on which day, and when the
-- Owners were told. One row per org while a downgrade is pending.
CREATE TABLE uptime_downgrades (
  org_id uuid PRIMARY KEY REFERENCES orgs (id) ON DELETE CASCADE,
  due_at timestamptz NOT NULL,
  monitors uuid[] NOT NULL,
  notified_at timestamptz,
  applied_at timestamptz
);
ALTER TABLE uptime_downgrades ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON uptime_downgrades
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Down Migration
DROP TABLE IF EXISTS uptime_downgrades;
DROP TABLE IF EXISTS uptime_blocked_hosts;
DROP TABLE IF EXISTS uptime_certificates;
DROP TABLE IF EXISTS uptime_hours;
DROP TABLE IF EXISTS uptime_prober_gaps;
DROP TABLE IF EXISTS uptime_gaps;
DROP TABLE IF EXISTS uptime_incidents;
DROP TABLE IF EXISTS uptime_monitors;
