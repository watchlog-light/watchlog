-- Up Migration
-- Alert defaults from the data (ADR-270). Only rules still at the old default move; a rule a
-- person edited (its threshold, duration, severity, reminders or name) keeps its own values.

-- Seven application rules go from critical to warning: they fire on ordinary work (a backup,
-- a migration, a nightly report, a consumer that runs on a schedule, a queue drained later).
-- A warning gets its first message, one reminder after a day and the weekly summary.
-- Nothing is sent at the upgrade: their open alerts become warnings in the same statement, so
-- the engine sees no change of severity; one that has fired for more than a day is quiet at
-- once (it would remind no more), the others get their one reminder a day after their last
-- message.
WITH old (default_key, name, condition, for_seconds) AS (VALUES
  ('mysql_long_query', 'MySQL query running over 5 minutes', '{"op": ">", "value": 300}'::jsonb, 0),
  ('postgres_long_query', 'PostgreSQL query running over 5 minutes', '{"op": ">", "value": 300}'::jsonb, 0),
  ('mysql_blocking', 'MySQL session blocked over 1 minute', '{"op": ">", "value": 60}'::jsonb, 0),
  ('postgres_blocking', 'PostgreSQL session blocked over 1 minute', '{"op": ">", "value": 60}'::jsonb, 0),
  ('kafka_group_lost', 'Kafka consumer group lost its members', '{"op": ">", "value": 0}'::jsonb, 300),
  ('rabbitmq_queue_unconsumed', 'RabbitMQ queue growing with no consumers', '{"op": ">", "value": 0}'::jsonb, 300),
  ('redis_stream_orphaned', 'Redis stream group with lag and no consumer', '{"op": ">", "value": 0}'::jsonb, 120)
), moved AS (
  UPDATE alert_rules r SET severity = 'warning', reminder = 'once', renotify_seconds = 86400
    FROM old
    WHERE r.default_key = old.default_key AND r.name = old.name AND r.condition = old.condition
      AND r.for_seconds = old.for_seconds AND r.severity = 'critical' AND r.reminder = 'repeat'
      AND r.renotify_seconds = 14400
    RETURNING r.id
)
UPDATE alert_states SET severity = 'warning',
  quiet_since = CASE WHEN state = 'firing' AND fired_at < now() - interval '24 hours'
    THEN now() ELSE quiet_since END
  WHERE rule_id IN (SELECT id FROM moved) AND state <> 'resolved' AND severity = 'critical';

-- CPU throttling (containers on Kubernetes, Docker containers and services on a server):
-- a resolve level of 12 %, so throttling that hovers around the 25 % threshold is one alert
-- while it stays busy.
UPDATE alert_rules SET condition = '{"op": ">", "value": 0.25, "clear": 0.12}'::jsonb
  WHERE rule_key IN ('k8s.container.throttling', 'docker.container.throttling',
      'server.unit.throttling')
    AND condition = '{"op": ">", "value": 0.25}'::jsonb AND for_seconds = 900
    AND severity = 'warning';

-- Down Migration
UPDATE alert_rules SET condition = '{"op": ">", "value": 0.25}'::jsonb
  WHERE rule_key IN ('k8s.container.throttling', 'docker.container.throttling',
      'server.unit.throttling')
    AND condition = '{"op": ">", "value": 0.25, "clear": 0.12}'::jsonb AND for_seconds = 900
    AND severity = 'warning';
WITH old (default_key, name, condition, for_seconds) AS (VALUES
  ('mysql_long_query', 'MySQL query running over 5 minutes', '{"op": ">", "value": 300}'::jsonb, 0),
  ('postgres_long_query', 'PostgreSQL query running over 5 minutes', '{"op": ">", "value": 300}'::jsonb, 0),
  ('mysql_blocking', 'MySQL session blocked over 1 minute', '{"op": ">", "value": 60}'::jsonb, 0),
  ('postgres_blocking', 'PostgreSQL session blocked over 1 minute', '{"op": ">", "value": 60}'::jsonb, 0),
  ('kafka_group_lost', 'Kafka consumer group lost its members', '{"op": ">", "value": 0}'::jsonb, 300),
  ('rabbitmq_queue_unconsumed', 'RabbitMQ queue growing with no consumers', '{"op": ">", "value": 0}'::jsonb, 300),
  ('redis_stream_orphaned', 'Redis stream group with lag and no consumer', '{"op": ">", "value": 0}'::jsonb, 120)
)
UPDATE alert_rules r SET severity = 'critical', reminder = 'repeat', renotify_seconds = 14400
  FROM old
  WHERE r.default_key = old.default_key AND r.name = old.name AND r.condition = old.condition
    AND r.for_seconds = old.for_seconds AND r.severity = 'warning' AND r.reminder = 'once'
    AND r.renotify_seconds = 86400;
