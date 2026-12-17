-- Up Migration
-- A measurement's address can be changed once while it isn't marked as sent, to another
-- address on the same registrable domain (ADR-303): when it was. One new nullable column
-- (ADR-107): nothing existing changes.
ALTER TABLE measurements ADD COLUMN address_changed_at timestamptz;

-- Down Migration
ALTER TABLE measurements DROP COLUMN IF EXISTS address_changed_at;
