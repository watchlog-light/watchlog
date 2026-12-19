// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay, the story of one problem (1.17.0, ADR-310, amends ADR-288): where a problem
// started and what it reached, as 2 to 6 steps, from facts WatchLog already stores. Pure, on
// given alerts, places, edges and routes, so every rule is tested with generated data and an
// injected clock; story-read.ts does the reads.
//
// The steps, in order:
//   - change (optional): the last change to the problem's subject before it started, from its
//     probable cause's evidence (a change step of its chain), else from Recent changes;
//   - started: the problem's first alert, with its probable cause's headline;
//   - reached: one per thing whose alert fired after it, inside its window (its start to now,
//     or to when it resolved), and is LINKED to it or to a thing reached before, each with the
//     fact that links them, in time order:
//       calls      a service-map edge, either way, from the flows of the window (or the
//                  connection alert's own labels: "demo-load.service cannot reach orders");
//       routes     an Nginx or Traefik on a server that routes a host to the other (Served by);
//       inside     a process group that runs inside the other's systemd service;
//       same_host  the same node or server;
//   - now or resolved: how many things it reached and for how long.
// Nothing is guessed: a thing with no link is not part of the story, and the story names the
// fact for each link. The dependency links (calls, routes, inside) come before a shared node or
// server when there are more things than steps; the steps stay in time order.
import type { Sentence } from '../causes/types.js';
import type { ChangeKind } from '../causes/story.js';
import { subjectKey } from './problems.js';
import type { ClusterRef, Subject } from './service.js';

/** The most steps a story has, the change and the end included. */
export const STORY_MAX_STEPS = 6;
/** A change counts as the subject's when it came at most this long before the first alert. */
export const STORY_CHANGE_MS = 30 * 60_000;
/** The flows looked at start this long before the problem: the calls it broke were made then. */
export const STORY_FLOWS_BEFORE_MS = 15 * 60_000;

export type LinkCode = 'calls' | 'routes' | 'inside' | 'same_host';
/** The dependency links first: a shared node or server only fills the room left. */
const STRENGTH: Record<LinkCode, number> = { calls: 0, routes: 1, inside: 2, same_host: 3 };
const DEPENDENCY = new Set<LinkCode>(['calls', 'routes', 'inside']);

/** One alert, as the story reads it. */
export interface StoryAlert {
  id: string;
  title: string;
  severity: 'critical' | 'warning';
  /** When it fired (ms): the moment it became a problem. */
  firedAt: number;
  /** When it resolved (ms); null while it fires. */
  resolvedAt: number | null;
  /** What it is about, as the map names it; null when it names nothing with a page. */
  subject: Subject | null;
}

/**
 * Where a thing runs and how the service map knows it (story-read.ts works it out):
 * endpoints are keys of `endpointKey`'s form; hosts are nodes (Kubernetes) or servers.
 */
export interface Whereabouts {
  hosts: string[];
  endpoints: string[];
  /** A process group: the endpoint of the systemd service it runs inside. */
  inside?: string | null;
  /** An Nginx or Traefik the organisation monitors: which routes it is, on which server. */
  proxy?: { source: 'nginx' | 'traefik'; host: string } | null;
}

/** A call on the service map in the window, between two endpoints. */
export interface StoryEdge {
  from: string;
  to: string;
  /** Calls a minute over the window; null when only an alert's labels say they talk. */
  perMin: number | null;
  /** The share of them that failed, 0–1; null when not known. */
  failed: number | null;
}

/** A host a proxy routes to something that serves it (Served by: nginx, Traefik). */
export interface StoryRoute {
  source: 'nginx' | 'traefik';
  /** The server the proxy and its target run on. */
  node: string;
  /** The host name it routes. */
  host: string;
  /** The target's endpoint. */
  target: string;
}

/** The change before the problem: from its cause's chain, or from Recent changes. */
export interface StoryChange {
  at: number;
  /** What changed, as named there. */
  name: string;
  /** Recent changes' kind; null for a cause chain's step (its sentence says what). */
  kind: ChangeKind | null;
  /** The cause chain's step sentence (`causes.step.<code>`); null for Recent changes. */
  step: Sentence | null;
  facts: Record<string, string | number | null>;
}

export interface StoryCause {
  state: 'likely' | 'possible' | 'none';
  headline: Sentence;
}

export interface StoryInput {
  nowMs: number;
  cluster: ClusterRef;
  /** The problem's first alert. */
  origin: StoryAlert;
  /** When the problem resolved (ms); null while it is open. */
  end: number | null;
  /** The cluster's other alerts that fired in the window, in any order. */
  candidates: StoryAlert[];
  whereabouts: (s: Subject) => Whereabouts;
  edges: StoryEdge[];
  routes: StoryRoute[];
  change: StoryChange | null;
  cause: StoryCause | null;
}

export interface StoryLink {
  code: LinkCode;
  /** The thing it links, and the earlier thing it links to (their numbers). */
  from: number;
  to: number;
  facts: Record<string, string | number | null>;
}

export interface StoryThing {
  /** Its number on the map: 1 for where it started, then in the order reached. */
  n: number;
  subject: Subject | null;
  alertId: string;
  title: string;
  severity: 'critical' | 'warning';
  since: string;
}

export interface StoryStep {
  kind: 'change' | 'started' | 'reached' | 'now' | 'resolved';
  at: string;
  /** The thing it is about (started, reached); null for the others. */
  thing: number | null;
  /** The change (kind `change`). */
  change?: {
    name: string;
    kind: ChangeKind | null;
    step: Sentence | null;
    facts: Record<string, string | number | null>;
    /** Seconds from the change to the first alert. */
    before: number;
  };
  /** The first alert's probable cause (kind `started`); null when none was worked out. */
  cause?: StoryCause | null;
  /** Why it is part of the story (kind `reached`). */
  link?: StoryLink;
  /** The end (kinds `now`, `resolved`). */
  end?: {
    /** Things affected, where it started included. */
    count: number;
    /** From the first alert to now, or to when it resolved. */
    seconds: number;
    /** Every thing reached is linked through where it started by calls, routes or inside. */
    clears: boolean;
  };
}

export interface Story {
  cluster: ClusterRef;
  /** The first step's time: the change, or the first alert. */
  from: string;
  /** When the problem resolved; null while it is open (the story runs to now). */
  to: string | null;
  now: string;
  things: StoryThing[];
  steps: StoryStep[];
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A thing's key on the map: its subject's, or its alert's when it names nothing. */
const thingKey = (a: StoryAlert) => (a.subject ? subjectKey(a.subject) : `alert:${a.id}`);

interface Linked {
  code: LinkCode;
  facts: Record<string, string | number | null>;
}

const nameOf = (a: StoryAlert) => a.subject?.name ?? a.title;
const share = (r: number | null) => (r === null ? null : Math.round(r * 1000) / 10);

/**
 * The strongest fact linking two things, `a` the later one: calls between them (the busiest
 * edge), a route, one inside the other, or the same node or server. Null for none.
 */
export function linkBetween(
  a: StoryAlert,
  b: StoryAlert,
  where: (s: Subject) => Whereabouts,
  edges: StoryEdge[],
  routes: StoryRoute[],
): Linked | null {
  if (!a.subject || !b.subject) return null;
  const wa = where(a.subject);
  const wb = where(b.subject);
  const ea = new Set(wa.endpoints);
  const eb = new Set(wb.endpoints);
  // Calls, either way; the busiest edge says it (a known rate before an alert's own labels).
  const calls = edges
    .filter((e) => (ea.has(e.from) && eb.has(e.to)) || (eb.has(e.from) && ea.has(e.to)))
    .sort((x, y) => (y.perMin ?? -1) - (x.perMin ?? -1) || (y.failed ?? -1) - (x.failed ?? -1))[0];
  if (calls) {
    const aCalls = ea.has(calls.from);
    return {
      code: 'calls',
      facts: {
        caller: aCalls ? nameOf(a) : nameOf(b),
        callee: aCalls ? nameOf(b) : nameOf(a),
        perMin: calls.perMin === null ? null : Math.round(calls.perMin * 10) / 10,
        failedPct: share(calls.failed),
      },
    };
  }
  // A proxy routes a host to the other.
  const routed = (p: Whereabouts, targets: Set<string>) =>
    p.proxy
      ? routes.find(
          (r) => r.source === p.proxy!.source && r.node === p.proxy!.host && targets.has(r.target),
        )
      : undefined;
  const ra = routed(wa, eb);
  const rb = ra ? undefined : routed(wb, ea);
  const route = ra ?? rb;
  if (route) {
    return {
      code: 'routes',
      facts: {
        proxy: ra ? nameOf(a) : nameOf(b),
        host: route.host,
        target: ra ? nameOf(b) : nameOf(a),
      },
    };
  }
  // A process group inside the other's systemd service.
  if ((wa.inside && eb.has(wa.inside)) || (wb.inside && ea.has(wb.inside))) {
    const aIn = !!wa.inside && eb.has(wa.inside);
    return {
      code: 'inside',
      facts: { group: aIn ? nameOf(a) : nameOf(b), unit: aIn ? nameOf(b) : nameOf(a) },
    };
  }
  // The same node or server.
  const shared = wa.hosts.find((h) => wb.hosts.includes(h));
  if (shared) {
    return {
      code: 'same_host',
      facts: {
        host: shared,
        // "runs on" when one of them is the node or server itself, "both run on" otherwise.
        thing:
          a.subject.kind === 'node' || a.subject.kind === 'server'
            ? nameOf(b)
            : b.subject.kind === 'node' || b.subject.kind === 'server'
              ? nameOf(a)
              : null,
      },
    };
  }
  return null;
}

/** The story of one problem. */
export function buildStory(input: StoryInput): Story {
  const { nowMs, origin, end } = input;
  const until = end ?? nowMs;
  const originKey = thingKey(origin);
  // The change counts only before the first alert, within the window the cause looks at.
  const change =
    input.change &&
    input.change.at <= origin.firedAt &&
    input.change.at >= origin.firedAt - STORY_CHANGE_MS
      ? input.change
      : null;

  // One candidate per thing: its first alert in the window, never where it started.
  const first = new Map<string, StoryAlert>();
  for (const c of input.candidates) {
    if (c.id === origin.id || !c.subject) continue;
    if (c.firedAt <= origin.firedAt || c.firedAt > until) continue;
    const k = thingKey(c);
    if (k === originKey) continue;
    const had = first.get(k);
    if (!had || c.firedAt < had.firedAt || (c.firedAt === had.firedAt && c.id < had.id))
      first.set(k, c);
  }
  const ordered = [...first.values()].sort(
    (a, b) => a.firedAt - b.firedAt || (a.id < b.id ? -1 : 1),
  );

  const room = STORY_MAX_STEPS - 2 - (change ? 1 : 0);
  const accepted: { alert: StoryAlert; to: StoryAlert; link: Linked }[] = [];
  /** The best link from `c` to where it started or a thing reached before it. */
  const bestLink = (c: StoryAlert, allow: (l: Linked) => boolean) => {
    let best: { to: StoryAlert; link: Linked } | null = null;
    for (const to of [origin, ...accepted.map((x) => x.alert)]) {
      if (to.firedAt >= c.firedAt && to !== origin) continue;
      const l = linkBetween(c, to, input.whereabouts, input.edges, input.routes);
      if (!l || !allow(l)) continue;
      if (!best || STRENGTH[l.code] < STRENGTH[best.link.code]) best = { to, link: l };
    }
    return best;
  };
  // Dependencies first (calls, routes, inside), spreading in time order; then a shared node or
  // server fills the room left.
  for (const pass of [(l: Linked) => DEPENDENCY.has(l.code), () => true]) {
    for (const c of ordered) {
      if (accepted.length >= room) break;
      if (accepted.some((x) => x.alert === c)) continue;
      const b = bestLink(c, pass);
      if (b) accepted.push({ alert: c, ...b });
    }
  }
  accepted.sort((a, b) => a.alert.firedAt - b.alert.firedAt || (a.alert.id < b.alert.id ? -1 : 1));

  const numberOf = new Map<string, number>([[origin.id, 1]]);
  accepted.forEach((x, i) => numberOf.set(x.alert.id, i + 2));
  const thingOf = (a: StoryAlert, n: number): StoryThing => ({
    n,
    subject: a.subject,
    alertId: a.id,
    title: a.title,
    severity: a.severity,
    since: iso(a.firedAt),
  });
  const things = [thingOf(origin, 1), ...accepted.map((x, i) => thingOf(x.alert, i + 2))];

  const steps: StoryStep[] = [];
  if (change) {
    steps.push({
      kind: 'change',
      at: iso(change.at),
      thing: null,
      change: {
        name: change.name,
        kind: change.kind,
        step: change.step,
        facts: change.facts,
        before: Math.max(0, Math.round((origin.firedAt - change.at) / 1000)),
      },
    });
  }
  steps.push({ kind: 'started', at: iso(origin.firedAt), thing: 1, cause: input.cause });
  for (const x of accepted) {
    const n = numberOf.get(x.alert.id)!;
    steps.push({
      kind: 'reached',
      at: iso(x.alert.firedAt),
      thing: n,
      link: { code: x.link.code, from: n, to: numberOf.get(x.to.id)!, facts: x.link.facts },
    });
  }
  // "Fixing <origin> should clear the others": every thing reached hangs on where it started
  // through calls, routes or inside, each link to it or to a thing that does.
  const through = new Set<number>([1]);
  for (const x of accepted) {
    const n = numberOf.get(x.alert.id)!;
    if (DEPENDENCY.has(x.link.code) && through.has(numberOf.get(x.to.id)!)) through.add(n);
  }
  steps.push({
    kind: end === null ? 'now' : 'resolved',
    at: iso(until),
    thing: null,
    end: {
      count: things.length,
      seconds: Math.max(0, Math.round((until - origin.firedAt) / 1000)),
      clears: accepted.length > 0 && through.size === things.length,
    },
  });
  return {
    cluster: input.cluster,
    from: steps[0]!.at,
    to: end === null ? null : iso(end),
    now: iso(nowMs),
    things,
    steps,
  };
}
