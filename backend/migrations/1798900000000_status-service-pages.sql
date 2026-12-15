-- Up Migration
-- Status pages, 1.15.1 (ADR-291): each service shown on a page has a page of its own, at a
-- short public id; and a page may keep its response times to itself. Two new columns and one
-- new index, nothing else (ADR-107): rows that exist get their id from the column's default.

-- "Show response times": on unless the page's owner turns it off. Off, neither the pages nor
-- their JSON carry a millisecond.
ALTER TABLE status_pages ADD COLUMN show_response_times boolean NOT NULL DEFAULT true;

-- A service's address on the status host: <slug>/<public_id>, and /<public_id> on the root
-- page. Eight lowercase letters and digits, random: never the monitor's id, never anything
-- of its address. The API makes them (status-page.ts) and keeps a monitor's while it stays on
-- the page; this default only fills the rows that exist (and any row a 1.15.0 backend writes
-- after a rollback).
ALTER TABLE status_page_monitors ADD COLUMN public_id text NOT NULL
  DEFAULT substr(md5(random()::text || clock_timestamp()::text), 1, 8)
  CHECK (public_id ~ '^[a-z0-9]{8}$');
CREATE UNIQUE INDEX status_page_monitors_public_id_idx
  ON status_page_monitors (org_id, public_id);

-- Down Migration
DROP INDEX IF EXISTS status_page_monitors_public_id_idx;
ALTER TABLE status_page_monitors DROP COLUMN IF EXISTS public_id;
ALTER TABLE status_pages DROP COLUMN IF EXISTS show_response_times;
