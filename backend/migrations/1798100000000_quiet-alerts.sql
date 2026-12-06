-- Up Migration
-- Quiet alerts: reminders by severity, quiet alerts, the weekly summary, what people did with
-- an alert, and expectations for raw addresses.

-- Reminders per rule: 'repeat' every renotify_seconds, 'once' one reminder renotify_seconds
-- after firing, 'never' none. An alert whose current severity is critical never goes quiet.
ALTER TABLE alert_rules
  ADD COLUMN reminder text NOT NULL DEFAULT 'repeat'
  CONSTRAINT alert_rules_reminder_check CHECK (reminder IN ('repeat', 'once', 'never'));
UPDATE alert_rules SET reminder = 'never' WHERE renotify_seconds = 0;
UPDATE alert_rules SET reminder = 'once', renotify_seconds = 86400
  WHERE renotify_seconds = 14400 AND severity = 'warning';

-- Quiet: firing, and its one reminder sent (or a 'never' rule's warning that fired).
ALTER TABLE alert_states
  ADD COLUMN quiet_since timestamptz,
  ADD COLUMN resolved_by uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN resolved_reason text
    CONSTRAINT alert_states_resolved_reason_check CHECK (resolved_reason IN ('expected'));
-- No burst at the upgrade: what has fired for more than a day and would not remind any more
-- goes quiet now and sends nothing.
UPDATE alert_states s SET quiet_since = now()
  FROM alert_rules r
  WHERE s.rule_id = r.id AND s.state = 'firing' AND r.reminder IN ('once', 'never')
    AND s.severity = 'warning' AND s.fired_at < now() - interval '24 hours';
CREATE INDEX alert_states_quiet_idx ON alert_states (org_id) WHERE state = 'firing'
  AND quiet_since IS NOT NULL;

-- The weekly summary goes to people's channels (email, Telegram, Slack); webhooks ignore it.
ALTER TABLE alert_channels ADD COLUMN weekly_summary boolean NOT NULL DEFAULT true;
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
  'firing', 'resolved', 'renotify', 'escalated', 'flapping', 'test', 'summary'
));

-- What people did with an alert, and who.
CREATE TABLE alert_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  alert_state_id uuid REFERENCES alert_states (id) ON DELETE CASCADE,
  rule_id uuid REFERENCES alert_rules (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'opened_from_message', 'marked_expected', 'silence_created', 'rule_changed', 'rule_disabled'
  )),
  user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  -- The message whose link was opened (opened_from_message): once per user and message.
  notification_id uuid REFERENCES notifications (id) ON DELETE SET NULL,
  at timestamptz NOT NULL DEFAULT now(),
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX alert_activity_alert_idx ON alert_activity (alert_state_id, at);
CREATE INDEX alert_activity_rule_idx ON alert_activity (rule_id, at);
CREATE INDEX alert_activity_org_at_idx ON alert_activity (org_id, kind, at);
CREATE UNIQUE INDEX alert_activity_opened_once_idx ON alert_activity (user_id, notification_id)
  WHERE kind = 'opened_from_message';
ALTER TABLE alert_activity ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON alert_activity
  USING (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid)
  WITH CHECK (org_id = nullif(current_setting('watchlog.org_id', true), '')::uuid);

-- Expectations for raw addresses: some sources ("these sources"), a scope ({"node": …} on a
-- server, {"namespace": …} on Kubernetes), and the alert they resolved.
ALTER TABLE egress_expected
  ADD COLUMN sources jsonb CHECK (sources IS NULL OR jsonb_typeof(sources) = 'array'),
  ADD COLUMN scope jsonb CHECK (scope IS NULL OR jsonb_typeof(scope) = 'object'),
  ADD COLUMN alert_state_id uuid REFERENCES alert_states (id) ON DELETE SET NULL;
DROP INDEX egress_expected_key;
CREATE UNIQUE INDEX egress_expected_key ON egress_expected (
  cluster_id, pattern, coalesce(port, 0), coalesce(source, 'null'::jsonb),
  coalesce(sources, 'null'::jsonb), coalesce(scope, 'null'::jsonb)
);

-- Raw IP egress: a rule still at the old default (no hold, above 4, no resolve level) moves to
-- the new defaults (egress/rules.ts RAW_IP_FOR_SECONDS, RAW_IP_CLEAR); edited rules keep theirs.
UPDATE alert_rules SET for_seconds = 1500,
  condition = jsonb_build_object('op', '>', 'value', 4, 'clear', 1)
  WHERE rule_key = 'egress.raw_ip' AND for_seconds = 0
    AND condition = '{"op": ">", "value": 4}'::jsonb;

-- Scheduled job failed: a job that keeps failing stays a warning (one alert, one reminder, then
-- the weekly summary). A rule still at the old default (critical at 3 in a row, which reminds
-- every 4 hours for as long as the job fails) moves to it; edited rules keep theirs.
UPDATE alert_rules SET condition = '{"op": ">", "value": 0}'::jsonb
  WHERE rule_key = 'job.failed' AND condition = '{"op": ">", "value": 0, "critical": 2}'::jsonb;

-- Down Migration
UPDATE alert_rules SET condition = '{"op": ">", "value": 0, "critical": 2}'::jsonb
  WHERE rule_key = 'job.failed' AND condition = '{"op": ">", "value": 0}'::jsonb;
UPDATE alert_rules SET for_seconds = 0, condition = '{"op": ">", "value": 4}'::jsonb
  WHERE rule_key = 'egress.raw_ip' AND for_seconds = 1500
    AND condition = '{"op": ">", "value": 4, "clear": 1}'::jsonb;
DROP INDEX egress_expected_key;
ALTER TABLE egress_expected DROP COLUMN alert_state_id, DROP COLUMN scope, DROP COLUMN sources;
CREATE UNIQUE INDEX egress_expected_key ON egress_expected
  (cluster_id, pattern, coalesce(port, 0), coalesce(source, 'null'::jsonb));
DROP TABLE alert_activity;
DELETE FROM notifications WHERE kind = 'summary';
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
  'firing', 'resolved', 'renotify', 'escalated', 'flapping', 'test'
));
ALTER TABLE alert_channels DROP COLUMN weekly_summary;
ALTER TABLE alert_states DROP COLUMN resolved_reason, DROP COLUMN resolved_by,
  DROP COLUMN quiet_since;
UPDATE alert_rules SET renotify_seconds = 14400 WHERE reminder = 'once';
UPDATE alert_rules SET renotify_seconds = 0 WHERE reminder = 'never';
ALTER TABLE alert_rules DROP COLUMN reminder;
