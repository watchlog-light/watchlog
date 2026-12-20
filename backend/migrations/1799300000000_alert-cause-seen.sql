-- Up Migration
-- The cause an alert had while it was firing (ADR-313): GET /causes's whole answer for
-- `alert:<id>`, worked out by the alert-worker while the alert fires. `cause_seen` keeps the
-- latest answer that is at least as sure as the one kept before (likely over possible over
-- none), `cause_seen_at` when it was worked out, and `cause_asked_at` when the worker last
-- asked. A resolved alert's page answers from it and never works its cause out again from
-- today's data. Kept with the alert, for as long as the alert. Additive (ADR-107).
ALTER TABLE alert_states ADD COLUMN cause_seen jsonb;
ALTER TABLE alert_states ADD COLUMN cause_seen_at timestamptz;
ALTER TABLE alert_states ADD COLUMN cause_asked_at timestamptz;
