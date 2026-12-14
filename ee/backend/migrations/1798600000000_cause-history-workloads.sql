-- Up Migration
-- "Has this happened before?" names a pod by its workload (ADR-287): its key is
-- `<rule>|<workload>|<target>`, so occurrences on two pods of one workload are one cause and the
-- row has no pod hash. The rows kept so far were keyed by the pod's name: re-key the ones whose
-- alert is still there and names the pod's workload. Others keep their key until they age out
-- (30 days). Data only, no schema change (ADR-107).
UPDATE cause_history h
   SET name = a.labels ->> 'workload',
       cause_key = h.rule || '|' || (a.labels ->> 'workload') || '|'
                   || coalesce(h.headline -> 'facts' ->> 'target', '')
  FROM alert_states a
 WHERE a.id = h.alert_id
   AND a.labels ->> 'pod' = h.name
   AND coalesce(a.labels ->> 'workload', '') <> '';

-- Down Migration
-- Nothing to undo: the pod names are not kept, and a workload's key works as before.
