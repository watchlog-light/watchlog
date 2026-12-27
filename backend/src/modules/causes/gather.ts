// SPDX-License-Identifier: AGPL-3.0-only
// Gathers an evidence snapshot (evidence.ts) through the API reader: the object, its events,
// the changes around it, the nodes or hosts under it and its place on the service map. Each
// part is optional: a part that can't be read leaves its slot empty and the checks say
// "couldn't check", never a failed answer.
import { NETWORK_EVENT_KINDS } from '../events/kinds.js';
import { ApiReadError } from '../mcp/reader.js';
import { DNS_ERROR_RATIO, edgeTrouble } from './checks.js';
import { increase, runFrom, sumCounts, type Point } from './counts.js';
import { conditionTaint, diedCode, HELD_BY_NODES, VERSION_KINDS } from './rules/common.js';
import {
  type EvLog,
  type EvPortOwner,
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
  type EvDns,
  type EvUnit,
  type EvAutoscaler,
  type EvClaim,
} from './evidence.js';
import { SURGE_FACTOR } from './rules/load.js';
import type { MachineLimit } from './limits.js';
import { added, lossOf, trafficOf, type Series } from './signals.js';
import { throttled } from './throttle.js';
import type { Platform } from './types.js';
import { RISEN_MIN_P95_S, type EdgeSeries } from './walk.js';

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
  /** Its volume claims (ADR-337), from backends that have them. */
  claims?: ClaimAnswer[];
}

interface ClaimAnswer {
  name: string;
  phase: string | null;
  storageClass: string | null;
  used: number | null;
  fullSince: string | null;
  events: EvEvent[];
}

/** Each claim once: several pods may mount the same one. */
const claimsOf = (list: ClaimAnswer[]): EvClaim[] =>
  [...new Map(list.map((c) => [c.name, c])).values()].map((c) => ({
    ...c,
    fullSince: c.fullSince ? sec(c.fullSince) : null,
  }));

const autoscalerOf = (a: NonNullable<EvWorkload['autoscaler']>): EvAutoscaler => ({
  name: a.name,
  current: a.current,
  min: a.min,
  max: a.max,
  atMaxSince: a.current !== null && a.max !== null && a.current >= a.max ? a.lastScaleAt : null,
});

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
  await signals(reader, ev);
  if (ev.changesCut) await ownChanges(reader, ev);
  await lastLines(reader, ev);
  await machineLimits(reader, ev);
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

interface LogFinding extends EvLog {
  object: { kind: string; namespace?: string; host?: string; name: string };
  workload: { kind: string; name: string } | null;
  unit: string | null;
}

/** The finding is about the focus: its pod or its workload's, its container, its unit. */
function aboutFocus(ev: Evidence, l: LogFinding): boolean {
  const f = ev.focus;
  const o = l.object;
  switch (f.kind) {
    case 'pod': {
      if (o.kind !== 'pod' || o.namespace !== f.namespace) return false;
      const p = ev.pods[0];
      return (
        o.name === f.name ||
        (!!p?.workload && l.workload?.name === p.workload && l.workload.kind === p.workloadKind)
      );
    }
    case 'workload':
      return (
        o.kind === 'pod' &&
        o.namespace === f.namespace &&
        l.workload?.kind === f.workloadKind &&
        l.workload.name === f.name
      );
    case 'container':
      return o.kind === 'container' && o.host === f.host && o.name === f.name;
    case 'compose_service':
      return (
        o.kind === 'container' && ev.containers.some((c) => c.host === o.host && c.name === o.name)
      );
    case 'service':
      return (
        o.host === f.host &&
        ((o.kind === 'service' && o.name === f.name) || (o.kind === 'process' && l.unit === f.name))
      );
    case 'process':
      return o.kind === 'process' && o.host === f.host && o.name === f.name;
    default:
      return false;
  }
}

/**
 * Programs of one name (index.js) in several services are one process group to the page: the lines
 * of the alert's own service, and nobody's when the question doesn't say which.
 */
export function ofOneService<T extends { unit: string | null }>(found: T[], unit?: string): T[] {
  if (unit) return found.filter((l) => l.unit === unit);
  return new Set(found.map((l) => l.unit)).size > 1 ? [] : found;
}

/** Something of the object's own was replaced after that run: its last lines are old news. */
function replacedSince(ev: Evidence, at: string | null): boolean {
  if (!at) return false;
  const t = Date.parse(at);
  const released = ev.unit?.releaseAt;
  if (released && released * 1000 > t) return true;
  return ev.changes.some(
    (m) =>
      ev.ownTargets.includes(m.target) &&
      (VERSION_KINDS as readonly string[]).includes(m.kind) &&
      Date.parse(m.ts) > t,
  );
}

/** Something of the focus ended with an error: only then is there a last line to ask for. */
function endedOnce(ev: Evidence): boolean {
  const u = ev.unit;
  return (
    ev.pods.some(
      (p) => p.failing || p.phase === 'Failed' || (p.lastTermination?.exitCode ?? 0) > 0,
    ) ||
    ev.containers.some((c) => c.exitCode !== 0 || c.restarting) ||
    // Running again: Docker has forgotten how it ended, its events have not.
    ev.events.some((e) => (diedCode(e) ?? 0) > 0) ||
    (!!u && !!(u.problem || u.timer))
  );
}

/**
 * ADR-338: what the last log lines of the focus's failed run said, and the second fact that may
 * agree: who listens on the port it couldn't open (a server's own units share its ports; a
 * container has its own), the certificate it didn't accept.
 */
async function lastLines(reader: Reader, ev: Evidence): Promise<void> {
  const f = ev.focus;
  if (ev.gone || !endedOnce(ev)) return;
  const all = await soft(
    reader
      .get<{ findings: LogFinding[] }>(`/clusters/${ev.clusterId}/log-findings`)
      .then((r) => r.findings),
    [] as LogFinding[],
  );
  const about = all.filter((l) => aboutFocus(ev, l) && !replacedSince(ev, l.endedAt));
  // The surest, then the newest (the route's order).
  const mine = (f.kind === 'process' ? ofOneService(about, ev.alert?.labels.unit) : about).sort(
    (a, b) => Number(b.last) - Number(a.last),
  )[0];
  if (!mine) return;
  const { code, facts, last, endedAt, exitCode } = mine;
  ev.log = { code, facts, last, endedAt, exitCode };
  if (code === 'port_in_use' && facts.port && (f.kind === 'service' || f.kind === 'process'))
    ev.portOwner = await listenerOf(reader, ev, f, facts.port);
  if (code === 'tls_error' && facts.host)
    ev.certificates = await soft(
      reader
        .get<{ certificates: EvCertificate[] }>(`/clusters/${ev.clusterId}/certificates`)
        .then((r) => r.certificates),
      [] as EvCertificate[],
    );
}

/** Something is wrong with the focus, or with the calls to it: only then ask what its machine lacks. */
function troubled(ev: Evidence): boolean {
  const u = ev.unit;
  return (
    !!ev.via ||
    !!ev.log ||
    ev.pods.some((p) => p.failing || (!p.ready && p.phase !== 'Succeeded') || p.restarts > 0) ||
    ev.containers.some((c) => c.problem || c.health === 'unhealthy' || c.state !== 'running') ||
    !!(u && (u.problem || u.connections.some((c) => c.failed > 0))) ||
    [...ev.map.incoming, ...ev.map.outgoing].some((e) => edgeTrouble(e)) ||
    !!ev.traffic?.slowSince
  );
}

/**
 * ADR-339: what the nodes or servers under the focus have run out of or wait for (inodes, a disk
 * that is read-only or slow, the connection table, a wrong clock), and what is its own (open
 * files, connections it doesn't accept, its volumes' inodes).
 */
async function machineLimits(reader: Reader, ev: Evidence): Promise<void> {
  const f = ev.focus;
  const kinds = ['pod', 'workload', 'container', 'compose_service', 'service', 'process'];
  if (ev.gone || !kinds.includes(f.kind) || !troubled(ev)) return;
  const all = await soft(
    reader
      .get<{ limits: MachineLimit[] }>(`/clusters/${ev.clusterId}/machine-limits`, {
        to: sec(ev.window.to) < Math.floor(ev.now / 1000) ? sec(ev.window.to) : undefined,
      })
      .then((r) => r.limits),
    [] as MachineLimit[],
  );
  const machines = new Set([
    ...ev.pods.map((p) => p.node),
    ...ev.containers.map((c) => c.host),
    ...('host' in f ? [f.host] : []),
  ]);
  const own = (o: NonNullable<MachineLimit['object']>, l: MachineLimit) => {
    switch (o.kind) {
      case 'pod':
        return ev.pods.some((p) => p.namespace === o.namespace && p.name === o.name);
      case 'container':
        return ev.containers.some((c) => c.host === l.machine && c.name === o.name);
      case 'claim':
        return (
          ev.pods.some((p) => p.namespace === o.namespace) &&
          (ev.claims ?? []).some((c) => c.name === o.name)
        );
      case 'service':
        return f.kind === 'service' && f.name === o.name;
      case 'process':
        return f.kind === 'process'
          ? f.name === o.name
          : f.kind === 'service' &&
              (l.unit ? l.unit === f.name : !!ev.unit?.groups?.includes(o.name));
    }
  };
  const mine = all.filter(
    (l) => (l.machine === null || machines.has(l.machine)) && (!l.object || own(l.object, l)),
  );
  if (mine.length) ev.limits = mine;
}

interface Listening {
  source: EvPortOwner['kind'];
  name: string;
  unit: string | null;
  ports: number[];
}

/** Who listens on a port of the focus's server, other than itself: its service before its group. */
export function holderOf(
  workloads: readonly Listening[],
  f: { host: string; name: string },
  port: number,
): EvPortOwner | null {
  const holds = workloads.filter((w) => w.ports.includes(port));
  // It listens there itself now (an older copy of it): nobody else took the port.
  if (holds.some((w) => w.name === f.name)) return null;
  const rank = { service: 0, container: 1, process: 2 };
  const top = holds.sort((a, b) => rank[a.source] - rank[b.source])[0];
  if (!top) return null;
  // A service's only program goes by the service's name; one of several (pm2's) by its own.
  const alone =
    top.source === 'process' &&
    !!top.unit?.endsWith('.service') &&
    workloads.filter((w) => w.source === 'process' && w.unit === top.unit).length === 1;
  return alone
    ? { kind: 'service', host: f.host, name: top.unit!, port }
    : { kind: top.source, host: f.host, name: top.name, port };
}

async function listenerOf(
  reader: Reader,
  ev: Evidence,
  f: { host: string; name: string },
  port: number,
): Promise<EvPortOwner | null> {
  const { workloads } = await soft(
    reader.get<{ workloads: Listening[] }>(
      `/clusters/${ev.clusterId}/servers/${encodeURIComponent(f.host)}/workloads`,
    ),
    { workloads: [] },
  );
  return holderOf(workloads, f, port);
}

/** Edges that arrive at the focus whose hour is read for its traffic: the busiest. */
const MAX_LOAD_EDGES = 3;

const rateOf = (e: EvEdge) => e.http?.requestsPerSecond ?? e.connectionsPerSecond;

/**
 * ADR-337: what is read only when the map or the CPU shows a reason to: the hour of the busiest
 * edges that arrive (it answers slowly, is held at its CPU limit, or its autoscaler is at its
 * most), of a troubled edge whose segments are sent again, and who else gets no DNS answers.
 */
async function signals(reader: Reader, ev: Evidence): Promise<void> {
  if (ev.gone || ev.unit || ev.map.mode !== 'flows' || !ev.map.ids.length) return;
  const range = COUNT_MS / 1000;
  const from = Math.floor(ev.now / 1000) - range;
  const hour = (e: EvEdge) =>
    soft(
      reader.get<EdgeSeries & { retransmits?: [number, number | null][] }>(
        `/clusters/${ev.clusterId}/service-map/edge`,
        { source: e.source, target: e.target, port: e.port ?? undefined, range },
      ),
      null,
    );
  const atMax = (ev.autoscalers ?? []).some((a) => a.atMaxSince);
  const slow = ev.map.incoming.some((e) => (e.http?.p95Seconds ?? 0) >= RISEN_MIN_P95_S);
  const busiest =
    slow || atMax || throttled(ev)
      ? [...ev.map.incoming].sort((a, b) => rateOf(b) - rateOf(a)).slice(0, MAX_LOAD_EDGES)
      : [];
  const lossy = ev.map.outgoing
    .filter(
      (e) =>
        (e.retransmitsPerSecond ?? 0) > 0 &&
        (edgeTrouble(e) || (e.http?.p95Seconds ?? 0) >= RISEN_MIN_P95_S),
    )
    .sort((a, b) => (b.retransmitsPerSecond ?? 0) - (a.retransmitsPerSecond ?? 0))[0];
  const [load, loss] = await Promise.all([
    Promise.all(busiest.map(hour)),
    lossy ? hour(lossy) : null,
    dnsOthers(reader, ev),
  ]);
  const read = load.filter((s) => s !== null);
  if (read.length)
    ev.traffic = trafficOf(
      read.map((s) => ({
        requests: s.httpRequests,
        connections: s.connections,
        p95: s.httpP95,
      })),
      from,
      read[0]!.step,
      SURGE_FACTOR,
    );
  const l = loss ? lossOf(loss.retransmits, loss.bytesSent, from, loss.step) : null;
  if (l) ev.loss = { edge: lossy!, ...l };
}

const unanswered = (d: EvDns) =>
  d.servfailPerSecond + d.timeoutPerSecond > 0 &&
  (d.servfailPerSecond + d.timeoutPerSecond) /
    Math.max(d.requestsPerSecond, d.servfailPerSecond + d.timeoutPerSecond) >=
    DNS_ERROR_RATIO;

/** Of the whole cluster's objects that look names up, those that get no answer (dns_failing). */
async function dnsOthers(reader: Reader, ev: Evidence): Promise<void> {
  if (!ev.map.dns.some(unanswered)) return;
  const all = await soft(
    reader.get<ApiMap>(`/clusters/${ev.clusterId}/service-map`, { range: COUNT_MS / 1000 }),
    null,
  );
  const others = (all?.dns ?? []).filter((d) => !ev.map.ids.includes(d.node));
  ev.map.dnsOthers = { lookingUp: others.length, failing: others.filter(unanswered).length };
  const f = ev.focus;
  const scope: Record<string, string> | null =
    f.kind === 'workload'
      ? { namespace: f.namespace, workload: f.name, workloadKind: f.workloadKind }
      : f.kind === 'container'
        ? { host: f.host, container: f.name }
        : null;
  if (!scope) return;
  const hour = countedHour(ev.window.to);
  const a = await range(reader, ev.clusterId, 'dns.unanswered.rate', scope, hour);
  const points = added((a?.series ?? []).map((s) => s.points as [number, number | null][]));
  const at = new Map(points);
  const since = runFrom(
    points.map(([t]) => t),
    (t) => (at.get(t) ?? 0) > 0,
    hour.from,
    a?.step ?? 15,
  );
  ev.map.dnsFailingSince = since === null ? null : new Date(since * 1000).toISOString();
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
      ev.claims = claimsOf(detail.claims ?? []);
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
      // The failing pods' detail: their containers' limits, waiting messages, terminations. One
      // that isn't ready comes after them (ADR-337: its volumes, what it waits for).
      const failing = pods
        .filter((p) => p.failing || p.phase === 'Failed' || (!p.ready && p.phase !== 'Succeeded'))
        .sort((a, b) => Number(!!b.failing) - Number(!!a.failing))
        .slice(0, MAX_POD_DETAILS);
      const details = await Promise.all(
        failing.map((p) =>
          soft(
            reader
              .get<PodDetail>(
                `${base}/pods/${encodeURIComponent(p.namespace)}/${encodeURIComponent(p.name)}`,
              )
              .then((d) => ({
                containers: d.containers,
                message: d.message ?? null,
                claims: d.claims ?? [],
              })),
            null,
          ),
        ),
      );
      ev.claims = claimsOf(details.flatMap((d) => d?.claims ?? []));
      ev.autoscalers = w.autoscaler ? [autoscalerOf(w.autoscaler)] : [];
      ev.pods = pods.map((p) => {
        const i = failing.indexOf(p);
        const d = i >= 0 ? details[i] : null;
        return d ? { ...p, containers: d.containers, message: d.message } : p;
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
    case 'service':
    case 'process': {
      const id = `${focus.kind}:${focus.name}`;
      const d = await reader
        .get<UnitAnswer>(
          `${base}/servers/${encodeURIComponent(focus.host)}/workloads/${encodeURIComponent(id)}`,
          { evidence: true },
        )
        .catch((err: unknown) => {
          if (notFound(err)) return null;
          throw err;
        });
      if (!d) {
        ev.gone = true;
        return ev;
      }
      const [timer, hosts] = await Promise.all([
        focus.kind === 'service' ? failedTimerOf(reader, clusterId, focus.host, focus.name) : null,
        soft(
          reader.get<{ hosts: EvHost[] }>(`${base}/docker/hosts`).then((r) => r.hosts),
          [] as EvHost[],
        ),
      ]);
      ev.unit = unitOf(d, focus, timer, window);
      ev.hosts = hosts.filter((h) => h.name === focus.host);
      ev.events = d.events
        .map((e) => unitEvent(e, focus))
        .filter(inWindow)
        .sort(byNewest);
      ev.map = unitMap(ev.unit);
      if (d.evidence) unitSignals(ev, d.evidence);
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

/** What GET …/servers/:server/workloads/:workload answers, as far as the rules read it. */
interface UnitAnswer {
  workload: {
    lastExitCode: number | null;
    memoryBytes: number | null;
    memoryLimitBytes: number | null;
    problem: EvUnit['problem'];
  };
  timeline: { points: number[][]; releases: number[] };
  crashLoopSince: number | null;
  connections: EvUnit['connections'];
  events: {
    reason: string;
    type: string;
    message: string;
    count: number;
    firstSeen: number;
    lastSeen: number;
  }[];
  releaseAt?: number | null;
  throttledShare?: number | null;
  usage?: { cpuLimitCores?: number | null };
  failure?: EvUnit['failure'];
  /** Only with ?evidence=true. */
  evidence?: {
    step: number;
    requests: Series;
    connections: Series;
    p95: Series;
    retransmits: Series;
    bytesSent: Series;
    dns: Omit<EvDns, 'node' | 'searchMissPerSecond' | 'errorRatio'>;
    dnsOthers: { lookingUp: number; failing: number };
    /** From backends since 1.29. */
    failedBeforeRelease?: boolean;
    /** From backends since 1.30. */
    groups?: string[];
  } | null;
}
type UnitFocus = Extract<Focus, { kind: 'service' | 'process' }>;

function unitOf(
  d: UnitAnswer,
  focus: UnitFocus,
  timer: EvUnit['timer'],
  window: { from: string; to: string },
): EvUnit {
  const end = sec(window.to) + 60;
  return {
    source: focus.kind,
    name: focus.name,
    host: focus.host,
    problem: d.workload.problem,
    lastExitCode: d.workload.lastExitCode,
    memoryBytes: d.workload.memoryBytes,
    memoryLimitBytes: d.workload.memoryLimitBytes,
    // The route's hour ends now: for a resolved alert, only what happened before its end counts.
    points: d.timeline.points.filter((p) => p[0]! <= end),
    crashLoopSince: d.crashLoopSince !== null && d.crashLoopSince <= end ? d.crashLoopSince : null,
    releaseAt: d.releaseAt ?? d.timeline.releases.at(-1) ?? null,
    throttledShare: d.throttledShare ?? null,
    cpuLimitCores: d.usage?.cpuLimitCores ?? null,
    connections: d.connections,
    failure: d.failure ?? null,
    timer,
  };
}

function unitEvent(e: UnitAnswer['events'][number], focus: UnitFocus): EvEvent {
  return {
    type: e.type,
    reason: e.reason,
    message: e.message,
    count: e.count,
    firstSeen: new Date(e.firstSeen * 1000).toISOString(),
    lastSeen: new Date(e.lastSeen * 1000).toISOString(),
    involvedKind: focus.kind === 'service' ? 'Service' : 'Process',
    involvedName: focus.name,
    namespace: null,
    host: focus.host,
  };
}

/** The map node a unit's connection arrives at: a container, or a unit of the same server. */
function unitTarget(host: string, c: EvUnit['connections'][number]): string | null {
  if (c.toKind === 'container') return `c:${c.to}`;
  if (c.toKind === 'workload') return `u:${host}/${c.to}`;
  return null;
}

/**
 * A unit is no node of the service map; its own connections, as the workload page reads them,
 * stand for its edges (ADR-337), so that the walk follows a failing one to what is behind it.
 */
function unitMap(u: EvUnit): EvMap {
  const id = `u:${u.host}/${u.name}`;
  return {
    ...emptyMap('flows'),
    ids: [id],
    outgoing: u.connections.flatMap((c) => {
      const target = unitTarget(u.host, c);
      if (!target || target === id) return [];
      return [
        {
          id: `${id}>${target}:${c.port ?? ''}`,
          source: id,
          target,
          port: c.port,
          service: null,
          connectionsPerSecond: c.rate,
          failedPerSecond: c.failed,
          failedRatio: c.rate > 0 ? Math.min(1, c.failed / c.rate) : null,
          latencyP95Seconds: null,
          http: null,
          health: c.failed > 0 ? 'warning' : 'ok',
        },
      ];
    }),
  };
}

/** What the route's extra series say of a unit: its traffic, its lost segments, its lookups. */
function unitSignals(ev: Evidence, x: NonNullable<UnitAnswer['evidence']>): void {
  const from = Math.floor(ev.now / 1000) - COUNT_MS / 1000;
  ev.traffic = trafficOf([x], from, x.step, SURGE_FACTOR);
  const loss = lossOf(x.retransmits, x.bytesSent, from, x.step);
  if (loss) ev.loss = { edge: null, ...loss };
  if (x.dns.requestsPerSecond > 0)
    ev.map.dns = [{ ...x.dns, node: ev.map.ids[0]!, searchMissPerSecond: 0, errorRatio: 0 }];
  ev.map.dnsOthers = x.dnsOthers;
  if (ev.unit && x.failedBeforeRelease) ev.unit.failedBeforeRelease = true;
  if (ev.unit && x.groups) ev.unit.groups = x.groups;
}

interface JobsAnswer {
  jobs: {
    kind: string;
    name: string;
    unit: string;
    state: string;
    failedStreak: number;
    lastRun: { startedAt: number; code: number | null; result: string } | null;
  }[];
}

/** The systemd timer that starts this service, when its last run failed (ADR-225). */
async function failedTimerOf(
  reader: Reader,
  clusterId: string,
  node: string,
  unit: string,
): Promise<EvUnit['timer']> {
  const d = await soft(
    reader.get<JobsAnswer>(`/clusters/${clusterId}/scheduled-jobs`, { node }),
    null,
  );
  const j = d?.jobs.find((x) => x.kind === 'timer' && x.unit === unit && x.state === 'failed');
  if (!j) return null;
  const at = j.lastRun?.startedAt;
  return {
    name: j.name,
    exitCode: j.lastRun?.result === 'failed' ? j.lastRun.code : null,
    streak: Math.max(1, j.failedStreak),
    at: at ? new Date(at * 1000).toISOString() : null,
  };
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
