-- Up Migration
-- The second usual range (ADR-347): what a series does while an alert that comes back nearly
-- every day at that hour is on. `busy_*` are arrays like medians, mads and minutes, empty until a
-- series has such an hour. `outside_since` is when the value left the ordinary range, by the
-- 10-minute rule: a value far above both ranges alerts no later than it did with one.
ALTER TABLE anomaly_baselines ADD COLUMN busy_medians real[] NOT NULL DEFAULT '{}';
ALTER TABLE anomaly_baselines ADD COLUMN busy_mads real[] NOT NULL DEFAULT '{}';
ALTER TABLE anomaly_baselines ADD COLUMN busy_minutes smallint[] NOT NULL DEFAULT '{}';
ALTER TABLE anomaly_baselines ADD COLUMN outside_since timestamptz;
-- A period's second range, as usual_low and usual_high; null when there was one range. `far` is
-- true while the value is far above both.
ALTER TABLE anomaly_periods ADD COLUMN busy_median double precision;
ALTER TABLE anomaly_periods ADD COLUMN busy_low double precision;
ALTER TABLE anomaly_periods ADD COLUMN busy_high double precision;
ALTER TABLE anomaly_periods ADD COLUMN far boolean NOT NULL DEFAULT false;
-- Which of the two "normal for us" widened.
ALTER TABLE anomaly_feedback ADD COLUMN busy boolean NOT NULL DEFAULT false;
