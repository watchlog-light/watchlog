-- Up Migration
-- The Egress page as places (ADR-367 to ADR-370).

-- "Shut on purpose": a mark that something should fail. An older WatchLog reads it as an
-- expected destination, which keeps it quiet there too.
ALTER TABLE egress_expected ADD COLUMN kind text NOT NULL DEFAULT 'expected'
  CONSTRAINT egress_expected_kind_check CHECK (kind IN ('expected', 'shut'));

-- One-off containers, pods and Jobs, joined by image when read. The exact source stays as it is.
ALTER TABLE egress_sources
  -- The image without its tag or digest; null: not known (yet).
  ADD COLUMN image text,
  -- Null: not decided yet (it runs, or nothing is known of it).
  ADD COLUMN one_off boolean,
  ADD COLUMN ran_from timestamptz,
  ADD COLUMN ran_to timestamptz;
CREATE INDEX egress_sources_one_off_idx ON egress_sources (cluster_id, image) WHERE one_off;

-- Down Migration
DROP INDEX egress_sources_one_off_idx;
ALTER TABLE egress_sources DROP COLUMN ran_to, DROP COLUMN ran_from, DROP COLUMN one_off,
  DROP COLUMN image;
ALTER TABLE egress_expected DROP COLUMN kind;
