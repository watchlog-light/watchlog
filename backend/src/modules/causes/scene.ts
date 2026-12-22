// SPDX-License-Identifier: AGPL-3.0-only
// What the alert page draws and words commands from, for the two causes with a scene (ADR-328):
// a RabbitMQ queue whose consumer was OOM-killed, and a PostgreSQL session blocked by a row
// lock. Names and places only, each from the finding or the object it names; what isn't known
// is null. The commands themselves are the web's (lib/remedy.ts): WatchLog never runs one.
import type { EvApplication, Evidence } from './evidence.js';
import type { Facts, ObjectRef, Place, Scene } from './types.js';

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);

/** Where a monitored application runs; null when only its address is known. */
export function applicationPlace(target: EvApplication['target']): Place | null {
  const t = target as Record<string, unknown>;
  const host = str(t.host);
  if (t.kind === 'workload' && str(t.namespace) && str(t.workload_kind) && str(t.workload))
    return {
      runtime: 'kubernetes',
      namespace: str(t.namespace)!,
      kind: str(t.workload_kind)!,
      name: str(t.workload)!,
      container: null,
    };
  if (t.kind === 'compose' && host && str(t.compose_project) && str(t.compose_service))
    return {
      runtime: 'docker',
      host,
      container: null,
      project: str(t.compose_project),
      service: str(t.compose_service),
    };
  if (t.kind === 'container' && host && str(t.container))
    return { runtime: 'docker', host, container: str(t.container), project: null, service: null };
  if (t.kind === 'native' && host)
    return { runtime: 'host', host, unit: t.source === 'service' ? str(t.workload) : null };
  return null;
}

/** Where the object a cause starts at runs: its workload with the container named, or its container. */
export function rootPlace(far: Evidence, container: string | null): Place | null {
  const f = far.focus;
  if (f.kind === 'workload')
    return {
      runtime: 'kubernetes',
      namespace: f.namespace,
      kind: f.workloadKind,
      name: f.name,
      container,
    };
  if (f.kind === 'container') {
    const c = far.containers.find((x) => x.name === f.name);
    return {
      runtime: 'docker',
      host: f.host,
      container: f.name,
      project: c?.composeProject ?? null,
      service: c?.composeService ?? null,
    };
  }
  return null;
}

/** RabbitMQ's: `kill` holds the OOM kill's own facts (the container it names). */
export function queueScene(ev: Evidence, facts: Facts, far: Evidence, kill: Facts): Scene {
  const kind = facts.publisherKind;
  const ref = str(facts.publisherRef);
  const name = str(facts.publisher);
  const publisher: ObjectRef | null =
    (kind === 'workload' || kind === 'container') && ref && name
      ? { kind, ref, name, platform: ev.platform }
      : null;
  return {
    kind: 'queue_consumer_oom',
    app: applicationPlace(ev.application!.target),
    root: rootPlace(far, str(kill.container)),
    publisher,
    vhost: str(facts.vhost),
    waiter: null,
    pid: null,
    idle: null,
  };
}

/** PostgreSQL's: the holder's session and whether it sits idle in its transaction. */
export function lockScene(ev: Evidence, facts: Facts, far: Evidence): Scene {
  return {
    kind: 'row_lock',
    app: applicationPlace(ev.application!.target),
    root: rootPlace(far, null),
    publisher: null,
    vhost: null,
    waiter: str(facts.waiter),
    pid: typeof facts.pid === 'number' && facts.pid > 0 ? facts.pid : null,
    idle: facts.idle === 1 ? true : facts.idle === 0 ? false : null,
  };
}
