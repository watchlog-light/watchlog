-- Up Migration
-- Uptime's Served by on Server fleets (1.15.0, ADR-290): the hosts a server's nginx (its
-- server names) and Traefik (its containers' router rules) route, and what serves each there:
-- a service (unit), a process group (process) or a container. From the server agent's
-- inventory snapshot, replaced per server with each snapshot that has them; the add page
-- suggests them beside Kubernetes' Ingresses. A tenant table as every other (ADR-174).
CREATE TABLE served_routes (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid,
  cluster_id uuid NOT NULL,
  node text NOT NULL,
  host text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('unit', 'process', 'container')),
  name text NOT NULL,
  source text NOT NULL CHECK (source IN ('nginx', 'traefik')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cluster_id, node, host, kind, name, source),
  CONSTRAINT served_routes_cluster_org_fkey
    FOREIGN KEY (cluster_id, org_id) REFERENCES clusters (id, org_id) ON DELETE CASCADE
);
CREATE INDEX served_routes_org_host_idx ON served_routes (org_id, host);
CREATE TRIGGER served_routes_org BEFORE INSERT ON served_routes
  FOR EACH ROW WHEN (NEW.org_id IS NULL) EXECUTE FUNCTION watchlog_org_from_cluster();
ALTER TABLE served_routes ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON served_routes
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Down Migration
DROP TABLE served_routes;
