-- Up Migration
-- A scheduled job's failed runs in a row, counted here as each run ends (ADR-337). The agent
-- counts only the runs it still knows (30, and none after a restart) and job_runs keeps 100 (14
-- for a frequent job), so a job that fails for weeks read "50 failed runs". `failed_since` is
-- when the first of the counted runs started: both say what WatchLog counted, never an estimate.
ALTER TABLE scheduled_jobs ADD COLUMN failed_runs integer NOT NULL DEFAULT 0;
ALTER TABLE scheduled_jobs ADD COLUMN failed_since timestamptz;

-- What is known today: the stored runs since the last one that didn't fail, and for a frequent
-- job the hours before it in which every run failed.
WITH ended AS (
  SELECT cluster_id, node, job_id, started_at, result FROM job_runs WHERE result <> 'running'
), broke AS (
  SELECT cluster_id, node, job_id, max(started_at) AS at
    FROM ended WHERE result <> 'failed' GROUP BY 1, 2, 3
), runs AS (
  SELECT e.cluster_id, e.node, e.job_id, count(*)::int AS n, min(e.started_at) AS since
    FROM ended e
    LEFT JOIN broke b USING (cluster_id, node, job_id)
   WHERE b.at IS NULL OR e.started_at > b.at
   GROUP BY 1, 2, 3
), mixed AS (
  SELECT cluster_id, node, job_id, max(hour) AS at
    FROM job_run_hours WHERE failures < runs GROUP BY 1, 2, 3
), hours AS (
  SELECT h.cluster_id, h.node, h.job_id, sum(h.failures)::int AS n, min(h.hour) AS since
    FROM job_run_hours h
    LEFT JOIN mixed m USING (cluster_id, node, job_id)
   WHERE h.failures > 0 AND (m.at IS NULL OR h.hour > m.at)
   GROUP BY 1, 2, 3
)
UPDATE scheduled_jobs j
   SET failed_runs = CASE WHEN coalesce(h.n, 0) > r.n THEN h.n ELSE r.n END,
       failed_since = CASE WHEN coalesce(h.n, 0) > r.n THEN h.since ELSE r.since END
  FROM runs r
  LEFT JOIN hours h USING (cluster_id, node, job_id)
 WHERE j.cluster_id = r.cluster_id AND j.node = r.node AND j.job_id = r.job_id;
