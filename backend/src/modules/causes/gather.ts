// SPDX-License-Identifier: AGPL-3.0-only
// Gathers an evidence snapshot (evidence.ts) through the API reader: the object, its events,
// the changes around it, the nodes or hosts under it and its place on the service map. Each
// part is optional: a part that can't be read leaves its slot empty and the checks say
// "couldn't check", never a failed answer.
import { NETWORK_EVENT_KINDS } from '../events/kinds.js';
import { ApiReadError } from '../mcp/reader.js';
import { increase, sumCounts, type Point } from './counts.js';
import { conditionTaint, HELD_BY_NODES } from './rules/common.js';
import {
  COUNT_MS,
  emptyMap,
  MAX_EVENT_CONTAINERS,
  MAX_NODES,
  MAX_POD_DETAILS,
  type EvCount,
  type EvMetrics,
  type EvAlert,
  type EvApplication,
  type EvContainer,
  type EvEdge,
  type EvEvent,
  type EvHost,
  type EvMap,
  type EvMarker,
  type EvNode,
  type EvPod,
  type EvPodContainer,
  type EvWorkload,
  type Evidence,
  type Focus,
  type Reader,
  type Via,
  type EvCertificate,
} from './evidence.js';
import type { Platform } from './types.js';

/** A reader that asks each path once per answer: resolving and gathering share reads. */
export function memoReader(inner: Reader): Reader {
  const seen = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, read: () => Promise<T>) => {
    let p = seen.get(key);
    if (!p) {
      p = read();
      seen.set(key, p);
    }
    return p as Promise<T>;
  };
  const post = inner.post?.bind(inner);
  return {
    get<T>(path: string, query: Record<string, string | number | boolean | undefined | null> = {}) {
      return once(`GET ${path}?${JSON.stringify(Object.entries(query).sort())}`, () =>
        inner.get<T>(path, query),
      );
    },
    ...(post
      ? {
          post<T>(path: string, body: object) {
            return once(`POST ${path} ${JSON.stringify(body)}`, () => post<T>(path, body));
          },
        }
      : {}),
  };
}

/** A read that may fail: its fallback instead (the part stays empty). */
export async function soft<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

export const notFound = (err: unknown) => err instanceof ApiReadError && err.status === 404;

const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export interface GatherInput {
  clusterId: string;
  platform: Platform;
  focus: Focus;
  window: { from: string; to: string };
  symptomAt: string | null;
  alert?: EvAlert | null;
  edge?: EvEdge | null;
  now?: number;
  /** The far end of an edge the walk follows: the edge, and what the caller sees. */
  via?: Via | null;
}

interface PodDetail {
  pod: EvPod;
  containers: EvPodContainer[];
  events: EvEvent[];
  /** The pod's own message (an eviction's words). */
  message?: string | null;
}

const byNewest = (a: EvEvent, b: EvEvent) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen);

/**
 * Whether the network module (ee/, ADR-233) is loaded: only then are its events read for the
 * nodes and servers under a focus. Without it there are none, and nothing more is asked.
 */
let networkEvidence = false;
export function useNetworkEvidence(on = true): void {
  networkEvidence = on;
}

/** The evidence about one focus, with the network under its nodes or servers (ADR-233). */
export async function gather(reader: Reader, input: GatherInput): Promise<Evidence> {
  const ev = await gatherFocus(reader, input);
  if (ev.changesCut) await ownChanges(reader, ev);
  if (!networkEvidence) return ev;
  const names = [
    ...new Set([
      ...ev.nodes.map((n) => n.name),
      ...ev.hosts.map((h) => h.name),
      ...ev.pods.flatMap((p) => (p.node ? [p.node] : [])),
      ...ev.containers.flatMap((c) => (c.host ? [c.host] : [])),
    ]),
  ];
  if (names.length) {
    const events = await soft(
      reader
        .get<{ events: EvEvent[] }>(`/clusters/${ev.clusterId}/events`, {
          kinds: NETWORK_EVENT_KINDS.join(','),
          hosts: names.slice(0, MAX_NODES).join(','),
          from: readFrom(ev.window),
          to: Math.max(sec(ev.window.to), readFrom(ev.window) + 1),
          limit: 50,
        })
        .then((r) => r.events),
      [] as EvEvent[],
    );
    if (events.length) ev.network = [...events].sort(byNewest);
  }
  return ev;
}

/** The most the events and changes routes take in one read (31 days), with a day to spare. */
const READ_S = 30 * 86_400;
/** Reads of READ_S back for the object's own changes: half a year. */
const MAX_READS = 6;
/** Objects whose own changes are read by themselves (a Compose service's containers). */
const MAX_OWN_TARGETS = 4;

/** Where a read of the window's events or changes begins: an alert open for months is longer. */
const readFrom = (w: { from: string; to: string }) => Math.max(sec(w.from), sec(w.to) - READ_S);

/**
 * A long window has more changes than one read returns (ADR-337): 1,000 on a busy cluster,
 * oldest first, or 31 days. The object's own are then read by themselves, so that none of
 * them is missed; `changesCut` stays when even that isn't the whole window.
 */
async function ownChanges(reader: Reader, ev: Evidence): Promise<void> {
  const own = ev.ownTargets.filter((t) => !t.startsWith('Node/'));
  if (!own.length) return;
  const from = sec(ev.window.from);
  const slices: [number, number][] = [];
  let to = Math.max(sec(ev.window.to), from + 1);
  while (to > from && slices.length < MAX_READS) {
    const start = Math.max(from, to - READ_S);
    slices.push([start, to]);
    to = start;
  }
  const targets = own.slice(0, MAX_OWN_TARGETS);
  const reads = await Promise.all(
    targets.flatMap((target) =>
      slices.map(([start, end]) =>
        soft(
          reader.get<{ markers: EvMarker[]; truncated?: boolean }>(
            `/clusters/${ev.clusterId}/change-markers`,
            { from: start, to: end, target },
          ),
          null,
        ),
      ),
    ),
  );
  const all = [...ev.changes, ...reads.flatMap((r) => r?.markers ?? [])];
  const seen = new Set<string>();
  ev.changes = all
    .filter((m) => {
      const k = `${m.ts} ${m.kind} ${m.target}`;
      return !seen.has(k) && !!seen.add(k);
    })
    .sort((x, y) => Date.parse(x.ts) - Date.parse(y.ts));
  ev.changesCut =
    to > from || targets.length < own.length || reads.some((r) => !r || r.truncated === true);
}

async function gatherFocus(reader: Reader, input: GatherInput): Promise<Evidence> {
  const { clusterId, focus, window } = input;
  const base = `/clusters/${clusterId}`;
  const ev: Evidence = {
    platform: input.platform,
    clusterId,
    focus,
    now: input.now ?? Date.now(),
    window,
    symptomAt: input.symptomAt,
    pods: [],
    workload: null,
    containers: [],
    events: [],
    changes: [],
    ownTargets: [],
    nodes: [],
    hosts: [],
    map: emptyMap(),
    application: null,
    edge: input.edge ?? null,
    alert: input.alert ?? null,
    gone: false,
    metrics: null,
    via: input.via ?? null,
  };
  const inWindow = (e: EvEvent) => Date.parse(e.lastSeen) >= Date.parse(window.from);
  const markers = (namespaces?: string) =>
    soft(
      reader
        .get<{ markers: EvMarker[]; truncated?: boolean }>(`${base}/change-markers`, {
          from: readFrom(window),
          to: Math.max(sec(window.to), readFrom(window) + 1),
          namespaces,
        })
        .then((r) => {
          if (r.truncated || readFrom(window) > sec(window.from)) ev.changesCut = true;
          return r.markers;
        })
        .catch((err: unknown) => {
          ev.changesCut = true;
          throw err;
        }),
      [] as EvMarker[],
    );
  const nodes = (names: string[]) =>
    Promise.all(
      names.slice(0, MAX_NODES).map((n) =>
        soft(
          reader
            .get<{ node: EvNode; events?: EvEvent[] }>(`${base}/nodes/${encodeURIComponent(n)}`)
            .then((r) =>
              r.node
                ? ({ ...r.node, events: [...(r.events ?? [])].sort(byNewest) } as EvNode)
                : null,
            ),
          null,
        ),
      ),
    ).then((list) => list.filter((n): n is EvNode => !!n));

  switch (focus.kind) {
    case 'pod': {
      const detail = await reader
        .get<PodDetail>(
          `${base}/pods/${encodeURIComponent(focus.namespace)}/${encodeURIComponent(focus.name)}`,
        )
        .catch((err: unknown) => {
          if (notFound(err)) return null;
          throw err;
        });
      if (!detail) {
        ev.gone = true;
        ev.changes = await markers(focus.namespace);
        return ev;
      }
      const pod = { ...detail.pod, containers: detail.containers, message: detail.message ?? null };
      ev.pods = [pod];
      ev.events = detail.events.filter(inWindow).sort(byNewest);
      if (pod.workload && pod.workloadKind)
        ev.ownTargets.push(`${pod.workloadKind}/${pod.namespace}/${pod.workload}`);
      if (pod.node) ev.ownTargets.push(`Node/${pod.node}`);
      const ids =
        pod.workload && pod.workloadKind
          ? [`w:${pod.namespace}/${pod.workloadKind}/${pod.workload}`]
          : [];
      [ev.changes, ev.nodes, ev.map, ev.metrics] = await Promise.all([
        markers(focus.namespace),
        nodes(pod.node ? [pod.node] : []),
        serviceMap(reader, clusterId, ids, focus.namespace),
        kubeMetrics(reader, clusterId, window.to, { namespace: pod.namespace, pod: pod.name }, [
          pod,
        ]),
      ]);
      await heldBy(reader, ev, nodes);
      if (pod.workload && pod.workloadKind)
        await nxdomainSeries(reader, ev, {
          namespace: pod.namespace,
          workload: pod.workload,
          workloadKind: pod.workloadKind,
        });
      return ev;
    }
    case 'workload': {
      const { workloads } = await reader.get<{ workloads: EvWorkload[] }>(`${base}/workloads`, {
        namespaces: focus.namespace,
        range: 3600,
      });
      const w = workloads.find((x) => x.kind === focus.workloadKind && x.name === focus.name);
      if (!w) {
        ev.gone = true;
        ev.changes = await markers(focus.namespace);
        return ev;
      }
      ev.workload = w;
      const [{ pods }, { events }] = await Promise.all([
        reader.get<{ pods: EvPod[] }>(`${base}/pods`, {
          namespaces: focus.namespace,
          workload: w.name,
          workloadKind: w.kind,
        }),
        soft(
          reader.get<{ events: EvEvent[] }>(`${base}/events`, {
            namespaces: focus.namespace,
            q: w.name,
            from: readFrom(window),
            limit: 100,
          }),
          { events: [] as EvEvent[] },
        ),
      ]);
      // The failing pods' detail: their containers' limits, waiting messages, terminations.
      const failing = pods
        .filter((p) => p.failing || p.phase === 'Failed')
        .slice(0, MAX_POD_DETAILS);
      const details = await Promise.all(
        failing.map((p) =>
          soft(
            reader
              .get<PodDetail>(
                `${base}/pods/${encodeURIComponent(p.namespace)}/${encodeURIComponent(p.name)}`,
              )
              .then((d) => ({ containers: d.containers, message: d.message ?? null })),
            null,
          ),
        ),
      );
      ev.pods = pods.map((p) => {
        const i = failing.indexOf(p);
        return i >= 0 && details[i] ? { ...p, ...details[i] } : p;
      });
      // The workload's own events and its pods' and ReplicaSets' (named after it).
      ev.events = events
        .filter((e) => e.involvedName === w.name || e.involvedName.startsWith(`${w.name}-`))
        .filter(inWindow)
        .sort(byNewest);
      // The nodes under it, those of failing pods first.
      const under = [
        ...new Set(
          [...pods]
            .sort((a, b) => Number(!!b.failing) - Number(!!a.failing))
            .map((p) => p.node)
            .filter((n): n is string => !!n),
        ),
      ];
      ev.ownTargets.push(`${w.kind}/${w.namespace}/${w.name}`, ...under.map((n) => `Node/${n}`));
      [ev.changes, ev.nodes, ev.map, ev.metrics] = await Promise.all([
        markers(focus.namespace),
        nodes(under),
        serviceMap(reader, clusterId, [`w:${w.namespace}/${w.kind}/${w.name}`], focus.namespace),
        kubeMetrics(
          reader,
          clusterId,
          window.to,
          { namespace: w.namespace, workload: w.name, workloadKind: w.kind },
          pods,
        ),
      ]);
      await heldBy(reader, ev, nodes);
      await Promise.all([
        nxdomainSeries(reader, ev, {
          namespace: w.namespace,
          workload: w.name,
          workloadKind: w.kind,
        }),
        input.via ? farApplication(reader, ev) : null,
        input.via ? farCertificates(reader, ev) : null,
      ]);
      return ev;
    }
    case 'container':
    case 'compose_service': {
      const { containers } = await reader.get<{ containers: EvContainer[] }>(
        `${base}/docker/containers`,
      );
      const mine =
        focus.kind === 'container'
          ? containers.filter((c) => c.name === focus.name && c.host === focus.host)
          : containers.filter(
              (c) => c.composeProject === focus.project && c.composeService === focus.service,
            );
      if (!mine.length) {
        ev.gone = true;
        ev.changes = await markers();
        return ev;
      }
      ev.containers = mine;
      const withProblems = [...mine].sort((a, b) => Number(!!b.problem) - Number(!!a.problem));
      const hostNames = [...new Set(mine.map((c) => c.host))];
      const [events, hosts, changes, map, metrics] = await Promise.all([
        Promise.all(
          withProblems.slice(0, MAX_EVENT_CONTAINERS).map((c) =>
            soft(
              reader
                .get<{ events: EvEvent[] }>(`${base}/events`, {
                  hosts: c.host,
                  name: c.name,
                  from: readFrom(window),
                  limit: 50,
                })
                .then((r) => r.events),
              [] as EvEvent[],
            ),
          ),
        ),
        soft(
          reader.get<{ hosts: EvHost[] }>(`${base}/docker/hosts`).then((r) => r.hosts),
          [] as EvHost[],
        ),
        markers(),
        serviceMap(
          reader,
          clusterId,
          mine.map((c) => `c:${c.name}`),
        ),
        dockerMetrics(
          reader,
          clusterId,
          window.to,
          focus.kind === 'container'
            ? { host: focus.host, container: focus.name }
            : { composeProject: focus.project },
          mine,
        ),
      ]);
      ev.metrics = metrics;
      ev.events = events.flat().filter(inWindow).sort(byNewest);
      ev.hosts = hosts.filter((h) => hostNames.includes(h.name));
      ev.changes = changes;
      for (const c of mine) ev.ownTargets.push(`Container/${c.host}/${c.name}`);
      for (const c of mine)
        if (c.composeProject) ev.ownTargets.push(`Compose/${c.host}/${c.composeProject}`);
      ev.ownTargets = [...new Set(ev.ownTargets)];
      ev.map = map;
      const looking = mine.find((c) =>
        map.dns.some((d) => d.node === `c:${c.name}` && d.nxdomainPerSecond > 0),
      );
      await Promise.all([
        looking
          ? nxdomainSeries(reader, ev, { host: looking.host, container: looking.name })
          : null,
        input.via ? farApplication(reader, ev) : null,
        input.via ? farCertificates(reader, ev) : null,
      ]);
      return ev;
    }
    case 'node': {
      const d = await soft(
        reader.get<{ node: EvNode; events: EvEvent[] }>(
          `${base}/nodes/${encodeURIComponent(focus.name)}`,
        ),
        null,
      );
      ev.nodes = d ? [d.node] : [];
      ev.events = (d?.events ?? []).filter(inWindow).sort(byNewest);
      ev.gone = !d;
      ev.ownTargets.push(`Node/${focus.name}`);
      ev.changes = await markers();
      return ev;
    }
    case 'host': {
      const hosts = await soft(
        reader.get<{ hosts: EvHost[] }>(`${base}/docker/hosts`).then((r) => r.hosts),
        [] as EvHost[],
      );
      ev.hosts = hosts.filter((h) => h.name === focus.name);
      ev.gone = ev.hosts.length === 0;
      ev.changes = await markers();
      return ev;
    }
    case 'application': {
      const d = await reader
        .get<{
          application: Omit<EvApplication, 'reasons'>;
          reasons: EvApplication['reasons'];
        }>(`/applications/${focus.id}`)
        .catch((err: unknown) => {
          if (notFound(err)) return null;
          throw err;
        });
      // A monitored service that was removed (an old alert): nothing to check (ADR-287).
      if (!d) {
        ev.gone = true;
        ev.changes = await markers();
        return ev;
      }
      ev.application = { ...d.application, reasons: d.reasons };
      const t = d.application.target as { kind?: string; namespace?: string };
      ev.changes = await markers(t.kind === 'workload' ? t.namespace : undefined);
      return ev;
    }
    case 'none': {
      ev.changes = await markers();
      return ev;
    }
  }
}

/**
 * Slice 4 (node_or_host): a Pending pod the scheduler keeps off cordoned or tainted nodes is
 * held by those nodes, though no node is under it. Their state and events (NodeNotSchedulable
 * says when the cordon began; there is no change marker for it, slice 0 gap 4) join the
 * nodes under the focus. One more read (the nodes), only for such a pod.
 */
async function heldBy(
  reader: Reader,
  ev: Evidence,
  nodes: (names: string[]) => Promise<EvNode[]>,
): Promise<void> {
  const from = Date.parse(ev.window.from);
  const held = ev.pods.some(
    (p) =>
      p.phase === 'Pending' &&
      !p.node &&
      ev.events.some(
        (e) =>
          e.reason === 'FailedScheduling' &&
          e.involvedName === p.name &&
          Date.parse(e.lastSeen) >= from &&
          HELD_BY_NODES.test(e.message),
      ),
  );
  if (!held) return;
  const list = await soft(
    reader.get<{ nodes: EvNode[] }>(`/clusters/${ev.clusterId}/nodes`).then((r) => r.nodes),
    [] as EvNode[],
  );
  const names = list
    .filter((n) => n.unschedulable || n.taints.some(conditionTaint))
    .map((n) => n.name)
    .filter((n) => !ev.nodes.some((x) => x.name === n));
  if (!names.length) return;
  ev.nodes = [...ev.nodes, ...(await nodes(names))];
  for (const n of names) ev.ownTargets.push(`Node/${n}`);
}

interface ListedApplication {
  id: string;
  target: Record<string, unknown>;
  finding: { severity: string; code: string } | null;
}

/**
 * The application monitoring the far end of an edge, when it has a finding (ADR-146: the
 * active findings of any application the subject talks to): its detail, for
 * application_finding's caller form.
 */
/**
 * 0.10 (certificate_bad): the certificates served where the edge the walk followed arrives:
 * on Kubernetes its Service's (and port), on Servers its port on the target's server.
 */
async function farCertificates(reader: Reader, ev: Evidence): Promise<void> {
  const edge = ev.via?.edge;
  if (!edge) return;
  const list = await soft(
    reader
      .get<{ certificates: EvCertificate[] }>(`/clusters/${ev.clusterId}/certificates`)
      .then((r) => r.certificates),
    [] as EvCertificate[],
  );
  const f = ev.focus;
  const hosts = new Set(ev.containers.map((c) => c.host));
  ev.certificates = list.filter((c) =>
    c.endpoints.some((e) =>
      f.kind === 'workload'
        ? e.kind === 'Service' &&
          !!edge.service &&
          e.workload === `${f.namespace}/${edge.service}` &&
          (edge.port === null || e.port === edge.port)
        : edge.port !== null && e.port === edge.port && hosts.has(c.node),
    ),
  );
}

async function farApplication(reader: Reader, ev: Evidence): Promise<void> {
  const list = await soft(
    reader
      .get<{ applications: ListedApplication[] }>('/applications', { cluster: ev.clusterId })
      .then((r) => r.applications),
    [] as ListedApplication[],
  );
  const f = ev.focus;
  const mine = list.find((a) => {
    const t = a.target as Record<string, string | number | undefined>;
    if (f.kind === 'workload')
      return (
        t.kind === 'workload' &&
        t.namespace === f.namespace &&
        t.workload === f.name &&
        (!t.workload_kind || t.workload_kind === f.workloadKind)
      );
    return ev.containers.some(
      (c) =>
        (t.kind === 'container' && t.container === c.name) ||
        (t.kind === 'compose' &&
          t.compose_project === c.composeProject &&
          t.compose_service === c.composeService &&
          (!t.host || t.host === c.host)),
    );
  });
  if (!mine?.finding) return;
  const d = await soft(
    reader.get<{
      application: Omit<EvApplication, 'reasons'>;
      reasons: EvApplication['reasons'];
    }>(`/applications/${mine.id}`),
    null,
  );
  if (d) ev.application = { ...d.application, reasons: d.reasons };
}

/**
 * NXDOMAIN answers a second to the focus's lookups over the counted hour, when the map shows
 * some: when they began (dns_nxdomain's since).
 */
async function nxdomainSeries(
  reader: Reader,
  ev: Evidence,
  scope: Record<string, string>,
): Promise<void> {
  if (!ev.metrics || !ev.map.dns.some((d) => d.nxdomainPerSecond > 0)) return;
  const a = await range(
    reader,
    ev.clusterId,
    'dns.nxdomain.rate',
    scope,
    countedHour(ev.window.to),
  );
  if (!a) return;
  const f = ev.focus;
  const sum = new Map<number, number>();
  for (const s of a.series) {
    if (f.kind === 'compose_service' && s.labels.compose_service !== f.service) continue;
    for (const [t, v] of s.points)
      if (v !== null && Number.isFinite(v)) sum.set(t, (sum.get(t) ?? 0) + v);
  }
  const points = [...sum].sort((x, y) => x[0] - y[0]) as [number, number][];
  // Only beside the other metrics: an empty count would read as "no restarts".
  if (ev.metrics) ev.metrics = { ...ev.metrics, nxdomain: points };
}

interface RangeAnswer {
  step: number;
  series: { labels: Record<string, string>; points: Point[] }[];
}

/** The counted hour: the last 60 minutes of the window (evidence.ts, COUNT_MS). */
function countedHour(windowTo: string) {
  const to = sec(windowTo);
  return { from: to - COUNT_MS / 1000, to };
}

/** One curated metric over the counted hour, or null when it can't be read. */
async function range(
  reader: Reader,
  clusterId: string,
  metric: string,
  scope: Record<string, string>,
  hour: { from: number; to: number },
): Promise<RangeAnswer | null> {
  if (!reader.post) return null;
  return soft(
    reader.post<RangeAnswer>('/query/range', {
      clusterId,
      metric,
      scope,
      from: hour.from,
      to: hour.to,
      step: 15,
    }),
    null,
  );
}

const bytesPoints = (points: Point[]) =>
  points.filter((p): p is [number, number] => p[1] !== null && Number.isFinite(p[1]));

/** Restarts and memory of a pod or a workload's pods over the counted hour. */
async function kubeMetrics(
  reader: Reader,
  clusterId: string,
  windowTo: string,
  scope: Record<string, string>,
  pods: EvPod[],
): Promise<EvMetrics | null> {
  const hour = countedHour(windowTo);
  const limited = pods.some((p) => (p.cpuLimitCores ?? 0) > 0);
  const [restarts, memory, throttled] = await Promise.all([
    range(reader, clusterId, 'pod.restarts', scope, hour),
    range(reader, clusterId, 'pod.container.memory.working_set', scope, hour),
    limited ? range(reader, clusterId, 'pod.container.cpu.throttled', scope, hour) : null,
  ]);
  if (!restarts && !memory) return null;
  const born = new Map(
    pods.map((p) => [`${p.namespace}/${p.name}`, p.createdAt ? sec(p.createdAt) : null]),
  );
  const counts = new Map<string, EvCount[]>();
  for (const s of restarts?.series ?? []) {
    const key = `${s.labels.namespace}/${s.labels.pod}`;
    const c = increase(s.points, born.get(key) ?? null, restarts!.step);
    counts.set(key, [...(counts.get(key) ?? []), c]);
  }
  return {
    from: new Date(hour.from * 1000).toISOString(),
    to: new Date(hour.to * 1000).toISOString(),
    step: restarts?.step ?? memory?.step ?? 15,
    restarts: Object.fromEntries([...counts].map(([k, c]) => [k, sumCounts(c)])),
    oomKills: {},
    memory: Object.fromEntries(
      (memory?.series ?? []).map((s) => [
        `${s.labels.namespace}/${s.labels.pod}/${s.labels.container}`,
        bytesPoints(s.points),
      ]),
    ),
    ...(throttled
      ? {
          cpuThrottled: Object.fromEntries(
            throttled.series.map((s) => [
              `${s.labels.namespace}/${s.labels.pod}/${s.labels.container}`,
              bytesPoints(s.points),
            ]),
          ),
        }
      : {}),
  };
}

/** Restarts, OOM kills and memory of a container or a Compose service's containers. */
async function dockerMetrics(
  reader: Reader,
  clusterId: string,
  windowTo: string,
  scope: Record<string, string>,
  containers: EvContainer[],
): Promise<EvMetrics | null> {
  const hour = countedHour(windowTo);
  const limited = containers.some((c) => (c.cpuLimitCores ?? 0) > 0);
  const [restarts, kills, memory, throttled] = await Promise.all([
    range(reader, clusterId, 'container.restarts', scope, hour),
    range(reader, clusterId, 'container.oom_kills', scope, hour),
    range(reader, clusterId, 'container.memory.working_set', scope, hour),
    limited ? range(reader, clusterId, 'container.cpu.throttled', scope, hour) : null,
  ]);
  if (!restarts && !kills && !memory) return null;
  const mine = new Map(containers.map((c) => [`${c.host}/${c.name}`, c]));
  const counted = (a: RangeAnswer | null) => {
    const out: Record<string, EvCount> = {};
    for (const s of a?.series ?? []) {
      const key = `${s.labels.host}/${s.labels.container}`;
      const c = mine.get(key);
      if (c) out[key] = increase(s.points, c.createdAt ?? null, a!.step);
    }
    return out;
  };
  return {
    from: new Date(hour.from * 1000).toISOString(),
    to: new Date(hour.to * 1000).toISOString(),
    step: restarts?.step ?? memory?.step ?? 15,
    restarts: counted(restarts),
    oomKills: counted(kills),
    memory: Object.fromEntries(
      (memory?.series ?? [])
        .map((s) => [`${s.labels.host}/${s.labels.container}`, bytesPoints(s.points)] as const)
        .filter(([k]) => mine.has(k)),
    ),
    ...(throttled
      ? {
          cpuThrottled: Object.fromEntries(
            throttled.series
              .map(
                (s) => [`${s.labels.host}/${s.labels.container}`, bytesPoints(s.points)] as const,
              )
              .filter(([k]) => mine.has(k)),
          ),
        }
      : {}),
  };
}

interface ApiMap {
  mode: 'flows' | 'topology';
  agents: EvMap['agents'];
  nodes: EvMap['nodes'];
  edges: EvEdge[];
  dns: EvMap['dns'];
}

/** The focus's place on the service map, and which agents see network flows. */
export async function serviceMap(
  reader: Reader,
  clusterId: string,
  ids: string[],
  namespace?: string,
): Promise<EvMap> {
  let m: ApiMap;
  try {
    m = await reader.get<ApiMap>(`/clusters/${clusterId}/service-map`, {
      namespaces: namespace,
      range: 3600,
    });
  } catch {
    return emptyMap('unavailable');
  }
  const own = new Set(ids);
  return {
    mode: m.mode,
    agents: m.agents.map((a) => ({
      node: a.node,
      ebpf: a.ebpf,
      reason: a.reason ?? null,
      cause: a.cause ?? null,
    })),
    ids,
    nodes: m.nodes.filter(
      (n) => own.has(n.id) || m.edges.some((e) => own.has(e.source) && e.target === n.id),
    ),
    outgoing: m.edges.filter((e) => own.has(e.source)),
    incoming: m.edges.filter((e) => own.has(e.target)),
    dns: m.dns.filter((d) => own.has(d.node)),
  };
}
