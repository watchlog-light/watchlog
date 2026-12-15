-- Up Migration
-- The public status page (ADR-290, slice 3): one per organisation, WatchLog Cloud only. New
-- tables and one new index only: nothing to do on existing installs (ADR-107); Community
-- never registers the routes, so they stay empty.

-- (id, org_id) is unique already (id is the key); this index lets a status page's monitors
-- name their monitor and org together, so a page can only ever list its own org's monitors.
CREATE UNIQUE INDEX uptime_monitors_id_org_idx ON uptime_monitors (id, org_id);

CREATE TABLE status_pages (
  org_id uuid PRIMARY KEY DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid
    REFERENCES orgs (id) ON DELETE CASCADE,
  -- status host/<slug>: 3-40 lowercase letters, digits and hyphens, not at either end.
  -- Reserved words are refused by the API (a deny-list in the code).
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  -- Plain text, shown as the page's title.
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  enabled boolean NOT NULL DEFAULT false,
  -- "Keep out of search engines": X-Robots-Tag and the meta tag.
  noindex boolean NOT NULL DEFAULT false,
  -- "Status page by WatchLog · Get your own, free": always on Free (the API keeps it on).
  watchlog_line boolean NOT NULL DEFAULT true,
  -- The logo as the server re-encoded it (PNG, a fixed box); the upload is never kept.
  logo bytea CHECK (logo IS NULL OR octet_length(logo) <= 262144),
  logo_updated_at timestamptz,
  -- Staff took the page down (an abuse report): it answers 404 until staff restore it. The
  -- org's own settings never change these columns.
  taken_down_at timestamptz,
  taken_down_by text CHECK (length(taken_down_by) <= 200),
  taken_down_reason text CHECK (length(taken_down_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((logo IS NULL) = (logo_updated_at IS NULL))
);
-- One page per slug across every org.
CREATE UNIQUE INDEX status_pages_slug_idx ON status_pages (slug);
CREATE TRIGGER status_pages_set_updated_at BEFORE UPDATE ON status_pages
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE status_pages ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON status_pages
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- The monitors a page shows, under their public names, in order. A deleted monitor leaves
-- its page; another org's monitor can't be named (the foreign key carries the org).
CREATE TABLE status_page_monitors (
  org_id uuid NOT NULL DEFAULT nullif(current_setting('watchlog.org_id', true), '')::uuid
    REFERENCES status_pages (org_id) ON DELETE CASCADE,
  monitor_id uuid NOT NULL,
  public_name text NOT NULL CHECK (length(public_name) BETWEEN 1 AND 60),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 999),
  PRIMARY KEY (org_id, monitor_id),
  FOREIGN KEY (monitor_id, org_id) REFERENCES uptime_monitors (id, org_id) ON DELETE CASCADE
);
CREATE INDEX status_page_monitors_monitor_idx ON status_page_monitors (monitor_id);
ALTER TABLE status_page_monitors ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON status_page_monitors
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Down Migration
DROP TABLE IF EXISTS status_page_monitors;
DROP TABLE IF EXISTS status_pages;
DROP INDEX IF EXISTS uptime_monitors_id_org_idx;
