// SPDX-License-Identifier: AGPL-3.0-only
// What changed's "Right now, against usual" (1.10.0): every live metric as a gauge, a track
// with its usual range for this hour of the week (the blue stretch, or two: ADR-347) and its value now (the
// dot), grouped by thing in each platform's words (ADR-124): on Kubernetes nodes, workloads,
// connections and applications; on a Server fleet servers, services, process groups,
// containers and applications. A map edge reads as a connection on Kubernetes and as one more
// metric of its source on a server. The gauges of one metric share one scale, so two servers'
// memory compare at a glance; a value past the scale's end sits at the end ("clamped").
// Pure: the page gives the series.
import type { WhatChangedLive } from '@watchlog/api-types';
import { metricText, usualRanges, usualText, valueText } from './what-changed';

export type LiveSeries = WhatChangedLive['series'][number];
export type Platform = 'kubernetes' | 'server';
/** The worker's state, or 'learning' when the metric has no usual range yet. */
export type GaugeState = LiveSeries['state'] | 'learning';
export type ThingKind =
  | 'server'
  | 'service'
  | 'process'
  | 'container'
  | 'application'
  | 'node'
  | 'workload'
  | 'connection';

type Tr = (key: string, values?: Record<string, unknown>) => string;

/** The kinds of thing each platform has, in the order the page lists them. */
export const KIND_ORDER: Record<Platform, ThingKind[]> = {
  kubernetes: ['node', 'workload', 'connection', 'application'],
  server: ['server', 'service', 'process', 'container', 'application'],
};

/** Things shown before "Show all". */
export const THINGS_FIRST = 5;
/** Things a page once expanded: past it, "Show 60 more". */
export const THINGS_PAGE = 60;
/** The narrowest stretch drawn, in % of the track: a range of one value stays visible. */
export const MIN_STRETCH = 2;
/** Room past the highest usual value, as a share of the scale up to it. */
const HEADROOM = 0.25;

export interface GaugeScale {
  min: number;
  max: number;
}

export interface GaugePlace {
  /** The usual ranges on the track, in %: one, or two (ADR-347); none while still learning. */
  stretches: { left: number; width: number }[];
  /** The value now on the track, in % (null without a value). */
  dot: number | null;
  /** Whether the value is past the track's end, and which. */
  clamped: 'low' | 'high' | null;
}

interface Point {
  value: number | null;
  low: number | null;
  high: number | null;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * One scale for every gauge of one metric: from 0 when nothing is negative (CPU, bytes, rates),
 * up to the highest usual value with a quarter of room above it, so a value just past its
 * range still shows as past it. Without any usual range yet, the values set the scale. `cap`
 * bounds the top (a ratio never passes 1).
 */
export function gaugeScale(values: Point[], cap?: number): GaugeScale {
  let lo = Infinity;
  let hi = -Infinity;
  let negative = false;
  for (const v of values) {
    for (const n of [v.value, v.low, v.high]) if (finite(n) && n < 0) negative = true;
    if (finite(v.low) && finite(v.high)) {
      lo = Math.min(lo, v.low, v.high);
      hi = Math.max(hi, v.low, v.high);
    }
  }
  if (hi === -Infinity) {
    // Nothing has learned its range: the values span the track.
    for (const v of values) {
      if (!finite(v.value)) continue;
      lo = Math.min(lo, v.value);
      hi = Math.max(hi, v.value);
    }
  }
  if (hi === -Infinity) return { min: 0, max: 1 };
  const room = (hi - (negative ? lo : 0)) * HEADROOM;
  const min = negative ? lo - room : 0;
  let max = hi + room;
  if (finite(cap) && hi <= cap) max = Math.min(max, cap);
  if (!(max > min)) max = min + (Math.abs(min) || 1);
  return { min, max };
}

/** A value and its usual ranges on the track: the stretches, the dot, whether it is clamped. */
export function place(
  scale: GaugeScale,
  value: number | null,
  ranges: { low: number; high: number }[],
): GaugePlace {
  const span = scale.max - scale.min;
  const pct = (x: number) => ((x - scale.min) / span) * 100;
  const inTrack = (p: number) => Math.min(100, Math.max(0, p));
  const stretches = ranges.map(({ low, high }) => {
    const a = inTrack(pct(Math.min(low, high)));
    const b = inTrack(pct(Math.max(low, high)));
    const width = Math.max(b - a, MIN_STRETCH);
    return { left: round1(Math.min(a, 100 - width)), width: round1(width) };
  });
  if (!finite(value)) return { stretches, dot: null, clamped: null };
  const p = pct(value);
  return {
    stretches,
    dot: round1(inTrack(p)),
    clamped: p < 0 ? 'low' : p > 100 ? 'high' : null,
  };
}

export interface Gauge {
  /** The live series id: what `open` gives. */
  id: string;
  key: string;
  unit: string;
  /** The metric in words: "CPU", "Connections to postgres". */
  label: string;
  value: number | null;
  low: number | null;
  high: number | null;
  state: GaugeState;
  /** The value now in its unit ("0.21 cores"), or null without one. */
  now: string | null;
  /** The usual range in its unit ("0.1–0.4 cores"), or null while still learning. */
  usual: string | null;
  place: GaugePlace;
}

export interface Thing {
  key: string;
  kind: ThingKind;
  name: string;
  /** Where it lives, as data: the server, the namespace, "project / service"; null for none. */
  where: string | null;
  gauges: Gauge[];
  inside: number;
  near: number;
  outside: number;
  learning: number;
}

export interface Counts {
  inside: number;
  near: number;
  outside: number;
  /** Metrics without a usual range yet. */
  learning: number;
  /** Metrics with a usual range: inside + near + outside. */
  total: number;
}

export interface KindCount {
  kind: ThingKind;
  things: number;
  metrics: number;
  near: number;
  outside: number;
}

export interface ThingsView {
  things: Thing[];
  counts: Counts;
  /** Every metric shown, still learning ones included. */
  metrics: number;
  byKind: KindCount[];
  /** WatchLog's own metrics (the toggle's count), whether shown or not. */
  own: number;
}

const isEdge = (key: string) => key.startsWith('edge.');

/** The metric's words, first letter up ("Memory"); "p95 …" keeps its case. */
function labelOf(s: LiveSeries, tr: Tr): string {
  const text = metricText({ key: s.key, peer: s.peer }, tr);
  return /^p\d/.test(text) ? text : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** Which thing a series is about, in the platform's words; null: a server's edge, folded later. */
function thingOf(
  s: LiveSeries,
  platform: Platform,
): Pick<Thing, 'key' | 'kind' | 'name' | 'where'> | null {
  const o = s.object;
  if (platform === 'kubernetes') {
    if (isEdge(s.key) && s.peer) {
      const from = o.kind === 'container' ? (o.composeService ?? o.name) : o.name;
      return {
        key: `connection:${o.namespace ?? ''}/${from}>${s.peer}`,
        kind: 'connection',
        name: `${from} → ${s.peer}`,
        where: o.namespace ?? null,
      };
    }
    if (o.kind === 'node' || o.kind === 'host') {
      return { key: `node:${o.name}`, kind: 'node', name: o.name, where: null };
    }
    if (o.kind === 'service') {
      return {
        key: `application:${o.id ?? o.name}`,
        kind: 'application',
        name: o.name,
        where: null,
      };
    }
    const name = o.kind === 'container' ? (o.composeService ?? o.name) : o.name;
    return {
      key: `workload:${o.namespace ?? ''}/${name}`,
      kind: 'workload',
      name,
      where: o.namespace ?? null,
    };
  }
  switch (o.kind) {
    case 'host':
    case 'node':
      return { key: `server:${o.name}`, kind: 'server', name: o.name, where: null };
    case 'container':
      return {
        key: `container:${o.host ?? ''}/${o.name}`,
        kind: 'container',
        name: o.name,
        where:
          o.composeProject && o.composeService
            ? `${o.composeProject} / ${o.composeService}`
            : (o.host ?? null),
      };
    case 'service':
      return {
        key: `application:${o.id ?? o.name}`,
        kind: 'application',
        name: o.name,
        where: null,
      };
    default:
      if (o.workloadKind === 'Service') {
        return {
          key: `service:${o.host ?? ''}/${o.name}`,
          kind: 'service',
          name: o.name,
          where: o.host ?? null,
        };
      }
      if (o.workloadKind === 'ProcessGroup') {
        return {
          key: `process:${o.host ?? ''}/${o.name}`,
          kind: 'process',
          name: o.name,
          where: o.host ?? null,
        };
      }
      // A map edge from a service or process group whose kind the edge doesn't say.
      return null;
  }
}

/** CPU, memory, network, disk, then traffic: the same order on every thing. */
function metricRank(key: string): number {
  const ranks: [RegExp, number][] = [
    [/cpu/, 0],
    [/memory/, 1],
    [/network/, 2],
    [/disk/, 3],
    [/requests/, 4],
    [/errors/, 5],
    [/latency/, 6],
    [/connections/, 7],
  ];
  return ranks.find(([re]) => re.test(key))?.[1] ?? 8;
}

const TIER = (t: Thing) => (t.outside ? 0 : t.near ? 1 : 2);

/** Things with something outside first, then near the edge, then the rest; then by name. */
function byTrouble(a: Thing, b: Thing): number {
  return (
    TIER(a) - TIER(b) ||
    b.outside - a.outside ||
    b.near - a.near ||
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
    a.key.localeCompare(b.key)
  );
}

/** The things of each kind, in the platform's order: how many, and how many are out. */
export function kindCounts(
  things: Thing[],
  platform: Platform,
  exclude: ReadonlySet<string> = new Set(),
): KindCount[] {
  const out = new Map<ThingKind, KindCount>(
    KIND_ORDER[platform].map((kind) => [
      kind,
      { kind, things: 0, metrics: 0, near: 0, outside: 0 },
    ]),
  );
  for (const t of things) {
    const c = out.get(t.kind);
    if (!c) continue;
    c.things++;
    c.metrics += t.gauges.length;
    for (const g of t.gauges) {
      if (exclude.has(g.id)) continue;
      if (g.state === 'outside') c.outside++;
      if (g.state === 'near') c.near++;
    }
  }
  return [...out.values()].filter((c) => c.things > 0);
}

/** The live series as things with their gauges, ordered by trouble, with the counts. */
export function things(
  series: LiveSeries[],
  platform: Platform,
  hideOwn: boolean,
  tr: Tr,
): ThingsView {
  const own = series.filter((s) => s.own).length;
  const shown = hideOwn ? series.filter((s) => !s.own) : series;

  // One scale per metric, over every gauge of it.
  const scales = new Map<string, GaugeScale>();
  const byKey = new Map<string, LiveSeries[]>();
  for (const s of shown) {
    const list = byKey.get(s.key);
    if (list) list.push(s);
    else byKey.set(s.key, [s]);
  }
  for (const [key, list] of byKey) {
    const ratio = list.every((s) => s.unit === 'ratio');
    scales.set(
      key,
      gaugeScale(
        list.map((s) => {
          const at = usualRanges(s);
          return { value: s.value, low: at[0]!.low, high: Math.max(...at.map((r) => r.high)) };
        }),
        ratio ? 1 : undefined,
      ),
    );
  }

  const map = new Map<string, Thing>();
  const add = (head: Pick<Thing, 'key' | 'kind' | 'name' | 'where'>, s: LiveSeries) => {
    let t = map.get(head.key);
    if (!t) {
      t = { ...head, gauges: [], inside: 0, near: 0, outside: 0, learning: 0 };
      map.set(head.key, t);
    }
    const low = finite(s.usualLow) ? s.usualLow : null;
    const high = finite(s.usualHigh) ? s.usualHigh : null;
    const learning = low === null || high === null;
    const state: GaugeState = learning ? 'learning' : s.state;
    t.gauges.push({
      id: s.id,
      key: s.key,
      unit: s.unit,
      label: labelOf(s, tr),
      value: s.value,
      low,
      high,
      state,
      now: finite(s.value) ? valueText(s.value, s.unit) : null,
      usual: learning ? null : usualText(s, s.unit, tr),
      place: place(scales.get(s.key)!, s.value, learning ? [] : usualRanges(s)),
    });
    t[state]++;
  };

  // A server's edges go to their source once every service and process group is known.
  const later: LiveSeries[] = [];
  // A container's edges carry no host: they join the container of that name on its server.
  const hostless: { head: Pick<Thing, 'key' | 'kind' | 'name' | 'where'>; s: LiveSeries }[] = [];
  for (const s of shown) {
    const head = thingOf(s, platform);
    if (head && head.kind === 'container' && !s.object.host) hostless.push({ head, s });
    else if (head) add(head, s);
    else later.push(s);
  }
  for (const { head, s } of hostless) {
    const same = [...map.values()].filter((t) => t.kind === 'container' && t.name === head.name);
    add(same.length === 1 ? same[0]! : head, s);
  }
  for (const s of later) {
    const o = s.object;
    const at = `${o.host ?? ''}/${o.name}`;
    const found = map.get(`service:${at}`) ?? map.get(`process:${at}`);
    add(found ?? { key: `process:${at}`, kind: 'process', name: o.name, where: o.host ?? null }, s);
  }

  const list = [...map.values()];
  for (const t of list) {
    t.gauges.sort(
      (a, b) =>
        metricRank(a.key) - metricRank(b.key) ||
        a.key.localeCompare(b.key) ||
        a.label.localeCompare(b.label) ||
        a.id.localeCompare(b.id),
    );
  }
  list.sort(byTrouble);

  const counts: Counts = { inside: 0, near: 0, outside: 0, learning: 0, total: 0 };
  for (const t of list) {
    counts.inside += t.inside;
    counts.near += t.near;
    counts.outside += t.outside;
    counts.learning += t.learning;
  }
  counts.total = counts.inside + counts.near + counts.outside;
  return {
    things: list,
    counts,
    metrics: shown.length,
    byKind: kindCounts(list, platform),
    own,
  };
}

/** The card's pill: "41 of 41 inside", or "38 inside · 1 near the edge · 2 outside". */
export function pillText(c: Counts, tr: Tr): string {
  if (!c.near && !c.outside) {
    return tr('whatChanged.now.pill.all', {
      inside: c.inside.toLocaleString('en'),
      total: c.total.toLocaleString('en'),
    });
  }
  return (['inside', 'near', 'outside'] as const)
    .filter((k) => c[k] > 0)
    .map((k) => tr(`whatChanged.now.pill.${k}`, { n: c[k].toLocaleString('en') }))
    .join(' · ');
}

/** How many things the card lists: the first 5, or 60 a page once expanded. */
export function shownThings(total: number, expanded: boolean, pages = 1): number {
  if (!expanded) return Math.min(total, THINGS_FIRST);
  return Math.min(total, THINGS_PAGE * Math.max(1, pages));
}

/** "Tuesday" and "01:00": the hour of the week the usual ranges are for, in local time. */
export function usualHour(
  nowMs: number,
  locale = 'en',
  timeZone?: string,
): { weekday: string; hour: string } {
  const d = new Date(nowMs);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone }).format(d);
  const hh = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(d);
  return { weekday, hour: `${hh.padStart(2, '0')}:00` };
}
