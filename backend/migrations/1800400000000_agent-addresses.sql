-- Up Migration
-- Where each agent connects from, for the Cloud admin's Agents page (ADR-373): the address its
-- last data came from and the country the proxy in front names for it. The last one only, no
-- history; written by the ingest in Cloud only, and deleted 30 days after the agent was last
-- heard from, or with its cluster.
CREATE TABLE agent_addresses (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  node text NOT NULL,
  ip inet NOT NULL,
  -- Two letters (ISO 3166-1), or T1 for the Tor network; null when the proxy doesn't say.
  country text CHECK (length(country) = 2),
  seen_at timestamptz NOT NULL,
  PRIMARY KEY (cluster_id, node),
  FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX agent_addresses_org_idx ON agent_addresses (org_id);
CREATE TRIGGER agent_addresses_org BEFORE INSERT ON agent_addresses
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();
ALTER TABLE agent_addresses ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON agent_addresses
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Down Migration
DROP TABLE agent_addresses;
