-- Up Migration
-- What the last log lines of a failed run said (ADR-338). When an alert about something that
-- crashed fires, the backend reads its last lines once (and at most once more while it stays
-- open) and matches them against a fixed table of patterns. `log_seen` keeps the pattern's code
-- and its facts from a short allow-list (a port, a path, a variable's name, a host, a table),
-- never a line, a value or a password; `log_reads` counts the reads and `log_read_at` is when
-- the last one ended. Kept with the alert, for as long as the alert. Additive (ADR-107).
ALTER TABLE alert_states ADD COLUMN log_seen jsonb;
ALTER TABLE alert_states ADD COLUMN log_reads smallint NOT NULL DEFAULT 0;
ALTER TABLE alert_states ADD COLUMN log_read_at timestamptz;
CREATE INDEX alert_states_log_unread ON alert_states (fired_at)
  WHERE state = 'firing' AND log_reads < 2;
