// SPDX-License-Identifier: AGPL-3.0-only
// What an hour of an edge's or a unit's series says (ADR-337): a rise in what an object is asked,
// when it got slow, and how much of what it sends is sent again. Pure.
import { runFrom } from './counts.js';
import type { EvTraffic } from './evidence.js';
import { RISEN_FACTOR, RISEN_MIN_P95_S } from './walk.js';

export type Series = [number, number | null][];

/** The payload of a full TCP segment on an ordinary network, to turn bytes into segments. */
const SEGMENT_BYTES = 1448;
/** The rate now: the mean of the newest 3 minutes. */
const NOW_S = 180;
/**
 * Under this many segments a second a share says nothing. Low, because loss itself slows a
 * connection: in the lab 15 % loss left 2 segments a second of the 25 there were.
 */
const MIN_SEGMENTS = 1;

const known = (s: Series | undefined) =>
  (s ?? []).filter((p): p is [number, number] => p[1] !== null && Number.isFinite(p[1]));

/** The lower quartile: the hour's usual value, whatever its last quarters did. */
function usualOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 4)]! : 0;
}

/** Several series added up, a missing point as 0 where another has one. */
export function added(list: (Series | undefined)[]): [number, number][] {
  const sum = new Map<number, number>();
  for (const s of list) for (const [t, v] of known(s)) sum.set(t, (sum.get(t) ?? 0) + v);
  return [...sum].sort((a, b) => a[0] - b[0]);
}

/** The largest of several series at each time (the slowest edge's p95). */
function highest(list: (Series | undefined)[]): [number, number][] {
  const max = new Map<number, number>();
  for (const s of list) for (const [t, v] of known(s)) max.set(t, Math.max(max.get(t) ?? 0, v));
  return [...max].sort((a, b) => a[0] - b[0]);
}

function now(points: [number, number][]): number {
  const last = points.at(-1)?.[0] ?? 0;
  const recent = points.filter(([t]) => t > last - NOW_S);
  return recent.length ? recent.reduce((n, [, v]) => n + v, 0) / recent.length : 0;
}

/** When the run of points at or above `bar` that still goes on began; null when none, or all hour. */
function risen(points: [number, number][], bar: number, fromS: number, step: number) {
  const at = new Map(points);
  return runFrom(
    points.map(([t]) => t),
    (t) => (at.get(t) ?? 0) >= bar,
    fromS,
    step,
  );
}

export interface LoadSeries {
  requests?: Series;
  connections?: Series;
  p95?: Series;
}

/**
 * What an object is asked, from the series of the edges that arrive at it: requests where
 * WatchLog reads them, else new connections; and when its answers got slow.
 */
export function trafficOf(
  edges: LoadSeries[],
  fromS: number,
  step: number,
  factor: number,
): EvTraffic | null {
  const requests = added(edges.map((e) => e.requests));
  const unit = requests.some(([, v]) => v > 0) ? 'requests' : 'connections';
  const points = unit === 'requests' ? requests : added(edges.map((e) => e.connections));
  if (points.length < 10) return null;
  const usual = usualOf(points.map(([, v]) => v));
  const p95 = highest(edges.map((e) => e.p95));
  const p95Usual = usualOf(p95.map(([, v]) => v));
  const bar = Math.max(RISEN_MIN_P95_S, RISEN_FACTOR * p95Usual);
  const slowSince = p95.length ? risen(p95, bar, fromS, step) : null;
  return {
    unit,
    usual,
    now: now(points),
    since: usual > 0 ? risen(points, factor * usual, fromS, step) : null,
    slowSince,
    p95Ms: slowSince === null ? null : Math.round(now(p95) * 1000),
    p95UsualMs: slowSince === null ? null : Math.round(p95Usual * 1000),
  };
}

/** The share of an edge's segments that are sent again, now and usually. */
export function lossOf(
  retransmits: Series | undefined,
  bytesSent: Series | undefined,
  fromS: number,
  step: number,
): { share: number; usual: number; since: number | null } | null {
  const bytes = new Map(known(bytesSent));
  const shares: [number, number][] = [];
  for (const [t, r] of known(retransmits)) {
    const segments = (bytes.get(t) ?? 0) / SEGMENT_BYTES + r;
    if (segments >= MIN_SEGMENTS) shares.push([t, r / segments]);
  }
  if (shares.length < 5) return null;
  const share = now(shares);
  const usual = usualOf(shares.map(([, v]) => v));
  return { share, usual, since: share > 0 ? risen(shares, share / 2, fromS, step) : null };
}
