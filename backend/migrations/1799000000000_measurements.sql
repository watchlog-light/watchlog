-- Up Migration
-- Measurements (ADR-296), WatchLog Cloud only: staff measure one company's public address for
-- a few weeks from the Cloud prober, the company gets a private report, and one person there
-- may claim it as their own status page after proving the domain is theirs. New tables only
-- (ADR-107): nothing existing changes. They are staff's, across orgs: Row-Level Security on
-- with no policy, so only the owner's connection reads or writes them (as uptime_blocked_hosts).

-- The system organisation that owns every measurement's monitor, made with the first
-- measurement. One row.
CREATE TABLE measurement_system (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- The system org itself (no tenant's row: hence not "org_id", ADR-174's tenant column).
  system_org_id uuid NOT NULL UNIQUE REFERENCES orgs (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE measurement_system ENABLE ROW LEVEL SECURITY;

-- Every registrable domain ever measured, kept after its measurement and its data are gone:
-- one measurement per domain, ever. `measuring` while one runs; `done` once it was claimed or
-- ended by itself 45 days after it was sent; `never` once either side asked to stop.
CREATE TABLE measurement_domains (
  domain text PRIMARY KEY CHECK (length(domain) BETWEEN 3 AND 253 AND domain = lower(domain)),
  list text NOT NULL CHECK (list IN ('measuring', 'done', 'never')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE measurement_domains ENABLE ROW LEVEL SECURITY;

CREATE TABLE measurements (
  id uuid PRIMARY KEY,
  -- The company as staff typed it; `company_key` (lower case, spaces collapsed) keeps one
  -- address per company.
  company text NOT NULL CHECK (length(company) BETWEEN 1 AND 100),
  company_key text NOT NULL UNIQUE CHECK (length(company_key) BETWEEN 1 AND 100),
  domain text NOT NULL UNIQUE REFERENCES measurement_domains (domain),
  -- The address checked (an http or https URL) and its host.
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 2048),
  host text NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  -- The uptime the company promises, in percent, and the page where it says so. Both
  -- optional: without a promise the report shows what was measured and compares nothing.
  promised numeric(7, 4) CHECK (promised >= 90 AND promised < 100),
  promise_url text CHECK (length(promise_url) BETWEEN 1 AND 2048),
  -- The one person staff write to, optional: shown only to staff, never on the report;
  -- deleted when the measurement is claimed or ends.
  contact_name text CHECK (length(contact_name) BETWEEN 1 AND 100),
  contact_role text CHECK (length(contact_role) BETWEEN 1 AND 100),
  contact_email text CHECK (length(contact_email) BETWEEN 3 AND 254),
  -- The system organisation's monitor; cleared when it moves to the claimer or is deleted.
  monitor_id uuid REFERENCES uptime_monitors (id) ON DELETE SET NULL,
  -- The report's link: its token's SHA-256 to find it, and the token sealed with the secret
  -- key for staff's "Copy link". Both gone once the measurement is over.
  token_hash bytea UNIQUE CHECK (token_hash IS NULL OR octet_length(token_hash) = 32),
  token_sealed text CHECK (length(token_sealed) <= 500),
  -- The value of the TXT record at _watchlog.<domain> that proves the domain.
  txt_value text NOT NULL CHECK (txt_value ~ '^watchlog-claim=[a-z0-9-]{10,60}$'),
  state text NOT NULL CHECK (state IN ('measuring', 'sent', 'claimed', 'stopped', 'ended')),
  -- Why it ended: 'unclaimed' (45 days after it was sent) or 'staff' (staff stopped it).
  -- A company that asked us to stop is state 'stopped'.
  end_reason text CHECK (end_reason IN ('unclaimed', 'staff')),
  started_at timestamptz NOT NULL,
  sent_at timestamptz,
  ended_at timestamptz,
  -- How many days it ran, kept for staff's table after the data is gone.
  final_days integer CHECK (final_days >= 0),
  -- A claimed one's checks and the share answered when it was claimed: its data moved to the
  -- claimer, these two numbers stay in staff's table. Null for any other end.
  final_checks integer CHECK (final_checks >= 0),
  final_measured numeric(7,4) CHECK (final_measured BETWEEN 0 AND 100),
  claimed_org_id uuid REFERENCES orgs (id) ON DELETE SET NULL,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'measuring') = (sent_at IS NULL) OR state IN ('claimed', 'stopped', 'ended')),
  CHECK ((state IN ('claimed', 'stopped', 'ended')) = (ended_at IS NOT NULL)),
  CHECK ((state = 'ended') = (end_reason IS NOT NULL)),
  CHECK (
    state IN ('measuring', 'sent')
    OR (token_hash IS NULL AND token_sealed IS NULL AND contact_name IS NULL
        AND contact_role IS NULL AND contact_email IS NULL)
  )
);
CREATE INDEX measurements_state_idx ON measurements (state, sent_at);
CREATE TRIGGER measurements_set_updated_at BEFORE UPDATE ON measurements
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE measurements ENABLE ROW LEVEL SECURITY;

-- The claim's steps: each DNS check and each email link asked for (counted for the limits),
-- and the proof a found record or an opened link gives, which completes the claim once. Only
-- hashes of codes and addresses. Deleted when the measurement is over.
CREATE TABLE measurement_claim_steps (
  id uuid PRIMARY KEY,
  measurement_id uuid NOT NULL REFERENCES measurements (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('dns', 'email', 'proof')),
  -- A DNS check: whether the record was there. A proof: how it was proved.
  found boolean,
  method text CHECK (method IN ('dns', 'email')),
  -- The address an email link went to, hashed (the limits per address).
  email_hash bytea CHECK (email_hash IS NULL OR octet_length(email_hash) = 32),
  -- An email link's or a proof's code, hashed; when it stops working; when it was used.
  code_hash bytea UNIQUE CHECK (code_hash IS NULL OR octet_length(code_hash) = 32),
  expires_at timestamptz,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'dns' OR found IS NOT NULL),
  CHECK (kind = 'dns' OR (code_hash IS NOT NULL AND expires_at IS NOT NULL)),
  CHECK (kind <> 'proof' OR method IS NOT NULL)
);
CREATE INDEX measurement_claim_steps_idx ON measurement_claim_steps (measurement_id, kind, created_at);
ALTER TABLE measurement_claim_steps ENABLE ROW LEVEL SECURITY;

-- What happened to each measurement and who did it (staff by their email, the company, the
-- claimer's org, the system), for staff. Never the contact's details.
CREATE TABLE measurement_events (
  id uuid PRIMARY KEY,
  measurement_id uuid NOT NULL REFERENCES measurements (id) ON DELETE CASCADE,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
  detail text CHECK (length(detail) <= 500),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX measurement_events_idx ON measurement_events (measurement_id, at);
ALTER TABLE measurement_events ENABLE ROW LEVEL SECURITY;

-- Down Migration
DROP TABLE IF EXISTS measurement_events;
DROP TABLE IF EXISTS measurement_claim_steps;
DROP TABLE IF EXISTS measurements;
DROP TABLE IF EXISTS measurement_domains;
DROP TABLE IF EXISTS measurement_system;
