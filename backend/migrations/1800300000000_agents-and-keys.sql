-- Up Migration
-- What the Cloud admin's Agents and Keys pages need and nothing kept so far (ADR-372).

-- One row per agent and UTC day: how much it sent, and what was refused. Written by the
-- ingest about once a minute, in Cloud only; deleted after 30 days. Never what was sent.
CREATE TABLE agent_days (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  -- The agent's own name for its machine ('cluster-agent' for a cluster's one).
  node text NOT NULL,
  day date NOT NULL,
  samples bigint NOT NULL DEFAULT 0,
  last_ok_at timestamptz,
  -- Requests answered with an error (never 429, which an agent waits out).
  refused integer NOT NULL DEFAULT 0,
  last_refused_at timestamptz,
  last_status integer,
  last_endpoint text,
  version text,
  -- The key it used last (cluster_tokens.id; no foreign key: history outlives a key).
  token_id uuid,
  PRIMARY KEY (cluster_id, node, day),
  FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX agent_days_org_idx ON agent_days (org_id);
CREATE INDEX agent_days_day_idx ON agent_days (day);
CREATE TRIGGER agent_days_org BEFORE INSERT ON agent_days
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();
ALTER TABLE agent_days ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON agent_days
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- What only the metrics know of an agent, read by the worker every few minutes for all orgs
-- together: how many services and process groups, and the system's name. Two numbers a machine.
CREATE TABLE agent_facts (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  node text NOT NULL,
  services integer,
  os text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cluster_id, node),
  FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX agent_facts_org_idx ON agent_facts (org_id);
CREATE TRIGGER agent_facts_org BEFORE INSERT ON agent_facts
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();
ALTER TABLE agent_facts ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON agent_facts
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Requests refused for their key (401), by UTC day. A revoked key or a deleted cluster's has an
-- owner; a key nobody has is one row a day with an all-zero hash, so no fingerprint of a
-- mistyped key is kept. Never an address. Staff's: RLS on with no policy, so only the owner's
-- connection reads it.
CREATE TABLE key_refusals (
  day date NOT NULL,
  token_hash bytea NOT NULL,
  node text NOT NULL DEFAULT '',
  -- agent (wl_ct_) or metrics (wl_mt_).
  kind text NOT NULL,
  owner_org uuid REFERENCES orgs (id) ON DELETE CASCADE,
  cluster_id uuid REFERENCES clusters (id) ON DELETE SET NULL,
  token_id uuid,
  prefix text,
  version text,
  requests integer NOT NULL DEFAULT 0,
  last_at timestamptz NOT NULL,
  PRIMARY KEY (day, token_hash, node, kind)
);
CREATE INDEX key_refusals_owner_idx ON key_refusals (owner_org);
CREATE INDEX key_refusals_cluster_idx ON key_refusals (cluster_id);
ALTER TABLE key_refusals ENABLE ROW LEVEL SECURITY;

-- Whose a deleted cluster's key was, while the organization is there: its first characters and
-- its hash, never the cluster's name. retired_cluster_tokens itself names no org and stays so.
CREATE TABLE retired_key_owners (
  token_hash bytea PRIMARY KEY,
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid
    REFERENCES orgs (id) ON DELETE CASCADE,
  prefix text NOT NULL,
  made_at timestamptz NOT NULL,
  retired_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX retired_key_owners_org_idx ON retired_key_owners (org_id);
ALTER TABLE retired_key_owners ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON retired_key_owners
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- When an agent key was last used. So far only its cluster knew: a cluster's one key is the
-- one its agents used.
ALTER TABLE cluster_tokens ADD COLUMN last_used_at timestamptz;
UPDATE cluster_tokens t SET last_used_at = c.last_seen_at
  FROM clusters c
 WHERE c.id = t.cluster_id AND c.last_seen_at IS NOT NULL
   AND (SELECT count(*) FROM cluster_tokens o WHERE o.cluster_id = t.cluster_id) = 1;

-- Down Migration
ALTER TABLE cluster_tokens DROP COLUMN last_used_at;
DROP TABLE retired_key_owners;
DROP TABLE key_refusals;
DROP TABLE agent_facts;
DROP TABLE agent_days;
