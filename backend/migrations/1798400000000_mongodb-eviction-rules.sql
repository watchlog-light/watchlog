-- Up Migration
-- MongoDB's application-thread eviction (1.11.2, ADR-275). "Above 0" fired on a healthy 8.0
-- server: 8.0 counts the time application threads spend evicting, a few microseconds a
-- second at rest, which the alert showed as "0/s". The metric is now 8.0's share of time
-- (threshold 5 %, 50 ms a second); before 8.0 MongoDB counts pages, a metric and a rule of
-- their own (above 1 a second).

-- Rules still at the old default get the new threshold; an edited rule keeps its own. Their
-- open alerts below it resolve at the next evaluation, as any alert does.
UPDATE alert_rules SET condition = '{"op": ">", "value": 0.05}'::jsonb, updated_at = now()
  WHERE default_key = 'mongodb_app_eviction' AND type = 'threshold'
    AND metric = 'mongodb.cache.app_eviction'
    AND condition = '{"op": ">", "value": 0}'::jsonb AND for_seconds = 300
    AND name = 'MongoDB application threads evicting from the cache';

-- The old rule also read the pages before 8.0, so every MongoDB that had it gets the pages
-- rule beside it, on or off as the old one was, with the same channels and reminders.
INSERT INTO alert_rules (id, org_id, cluster_id, name, type, metric, scope, condition,
    for_seconds, reminder, renotify_seconds, severity, enabled, plan_paused, channel_ids,
    default_key)
  SELECT gen_random_uuid(), r.org_id, r.cluster_id,
      'MongoDB application threads evicting pages from the cache', 'threshold',
      'mongodb.cache.app_evicted_pages', r.scope, '{"op": ">", "value": 1}'::jsonb, 300,
      r.reminder, r.renotify_seconds, r.severity, r.enabled, r.plan_paused, r.channel_ids,
      'mongodb_app_evicted_pages'
    FROM alert_rules r
    WHERE r.default_key = 'mongodb_app_eviction' AND r.type = 'threshold'
      AND NOT EXISTS (
        SELECT 1 FROM alert_rules x
          WHERE x.org_id = r.org_id AND x.default_key = 'mongodb_app_evicted_pages'
            AND x.scope->>'service' = r.scope->>'service'
      );

-- Down Migration
DELETE FROM alert_rules WHERE default_key = 'mongodb_app_evicted_pages';
UPDATE alert_rules SET condition = '{"op": ">", "value": 0}'::jsonb, updated_at = now()
  WHERE default_key = 'mongodb_app_eviction' AND type = 'threshold'
    AND metric = 'mongodb.cache.app_eviction'
    AND condition = '{"op": ">", "value": 0.05}'::jsonb AND for_seconds = 300
    AND name = 'MongoDB application threads evicting from the cache';
