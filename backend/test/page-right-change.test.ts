// SPDX-License-Identifier: AGPL-3.0-only
// Which change a problem began after, and what a long range keeps (1.26.3): pure functions
// with made-up times, no clock. The same release often happens two or three times (out, back,
// out again): the one named is always the last before the problem began, never an older copy
// and never one after it. A long chart's step keeps its worst moment, and a stack still adds up.
import { describe, expect, it } from 'vitest';
import type { QuerySeries } from '../src/lib/victoria.js';
import {
  chartMarkers,
  goingSince,
  lastBefore,
  runStart,
  type Marker,
} from '../src/modules/integrations/pages/changes.js';
import {
  changeBefore as dbChange,
  foldRepeats,
} from '../src/modules/integrations/pages/db-page.js';
import type { Failure } from '../src/modules/integrations/pages/nginx-failures.js';
import { rolloutBefore, type UpRow } from '../src/modules/integrations/pages/nginx-logs.js';
import { changeBefore as nginxChange } from '../src/modules/integrations/pages/nginx-page.js';
import { changeBefore as fpmChange } from '../src/modules/integrations/pages/php-fpm-page.js';
import {
  changeOf as redisChange,
  type RedisData,
} from '../src/modules/integrations/pages/redis-page.js';
import { worstMoments } from '../src/modules/integrations/pages/query.js';
import { changeBefore as traefikChange } from '../src/modules/integrations/pages/traefik-page.js';
import { versionChanges } from '../src/modules/causes/rules/common.js';
import type { Evidence } from '../src/modules/causes/evidence.js';

const MIN = 60;
/** The problem began here (unix seconds); every change below is dated from it. */
const T = 1_800_000_000;
const change = (
  min: number,
  title = 'auth-api 1.8.0 rolled out',
  kind: Marker['kind'] = 'rollout',
): Marker => ({
  at: T + min * MIN,
  kind,
  text: { key: 'x.marker.event', values: { title, at: T + min * MIN } },
  severity: 'critical',
});
const failure = { upstream: 'auth', server: '10.0.0.7:8080', backend: 'auth-api', since: T };

// Two and three times the same change, and the fix that came between.
const twice = [change(-20), change(-2), change(3)];
const thrice = [change(-28), change(-15), change(-1), change(1), change(10)];

describe('the change a problem began after', () => {
  const pickers: [string, (ms: Marker[], since: number | null) => Marker | undefined][] = [
    ['the shared picker', (ms, since) => lastBefore(ms, since)],
    ['PostgreSQL, MySQL and MongoDB', (ms, since) => dbChange(ms, since)],
    ['a database’s client at fault', (ms, since) => dbChange(ms, since, 'shop/auth-api')],
    [
      'Redis',
      (ms, since) =>
        redisChange(
          {
            evictingSince: since,
            fullSince: null,
            evicted: [],
            used: [],
            max: [],
            hit: [],
            commands: [],
          } as unknown as RedisData,
          ms.map((m) => ({ ...m, kind: 'event' as const })),
        ),
    ],
    ['Nginx', (ms, since) => nginxChange({ ...failure, since } as Failure, ms)],
    ['Traefik', (ms, since) => traefikChange(since, ms)],
    ['PHP-FPM', (ms, since) => fpmChange(since, ms)],
  ];
  it.each(pickers)('%s: the last of two and of three, never one after', (_, pick) => {
    expect(pick(twice, T)?.at).toBe(T - 2 * MIN);
    expect(pick(thrice, T)?.at).toBe(T - 1 * MIN);
    // In any order they are read.
    expect(pick([...thrice].reverse(), T)?.at).toBe(T - 1 * MIN);
    // Only later ones: none, not the nearest.
    expect(pick([change(1), change(10)], T)).toBeUndefined();
    // At the very second it began: before it.
    expect(pick([change(-9), change(0)], T)?.at).toBe(T);
  });
  it.each(pickers.filter(([n]) => n !== 'Nginx'))(
    '%s: none when nobody knows when it began',
    (_, pick) => {
      expect(pick(twice, null)).toBeUndefined();
    },
  );

  it('an upstream’s rollout, of every one it had', () => {
    const up = { name: 'auth', rollouts: thrice.map((m) => m.at) } as UpRow;
    expect(rolloutBefore(up, T)).toBe(T - 1 * MIN);
    expect(rolloutBefore({ ...up, rollouts: [T + 60] }, T)).toBeNull();
    expect(rolloutBefore(up, null)).toBeNull();
  });

  it('Probable cause: the last version change before the symptom comes first', () => {
    const iso = (min: number) => new Date((T + min * MIN) * 1000).toISOString();
    const ev = (...mins: number[]) =>
      ({
        platform: 'kubernetes',
        symptomAt: iso(0),
        window: { from: iso(-120), to: iso(30) },
        ownTargets: ['Deployment/shop/auth-api'],
        changes: mins.map((m) => ({
          target: 'Deployment/shop/auth-api',
          kind: 'image',
          ts: iso(m),
          details: {},
        })),
      }) as unknown as Evidence;
    const at = (e: Evidence, began?: string) => versionChanges(e, began).map((m) => m.ts);
    expect(at(ev(-32, -2, 0.5))).toEqual([iso(-2), iso(-32)]);
    expect(at(ev(-62, -32, -2, 5))).toEqual([iso(-2), iso(-32), iso(-62)]);
    // A rule that knows it began earlier; one that thinks it began later is held to the symptom.
    expect(at(ev(-32, -2), iso(-10))).toEqual([iso(-32)]);
    expect(at(ev(-32, 3), iso(10))).toEqual([iso(-32)]);
  });
});

describe('when a problem began', () => {
  const points = (...ys: (number | null)[]) => ys.map((y, i) => [T + i * MIN, y]);
  it('is the start of the last run, a short quiet stretch not ending it', () => {
    expect(runStart(points(0, 4, 4, 0, 0, 0, 0, 2, 0, 3))).toBe(T + 7 * MIN);
    expect(runStart(points(0, 0))).toBeNull();
    // Already going at the first point: nobody knows when.
    expect(runStart(points(2, 2, 2))).toBeNull();
  });
  it('is nothing once the run is over', () => {
    expect(goingSince(points(0, 4, 4, 0, 0, 0))).toBeNull();
    expect(goingSince(points(0, 4, 4, 0, 0))).toBe(T + MIN);
    expect(goingSince(points(0, 4, 4, 0, 0, 0), 3, 5)).toBe(T + MIN);
  });
});

describe('the pills on the chart', () => {
  const w = { start: T - 60 * MIN, end: T + 30 * MIN, step: 60 };
  it('only the change that is named is red, at its own time', () => {
    const named = thrice[2]!;
    const out = chartMarkers(thrice, w, named);
    expect(out.filter((m) => m.severity === 'critical').map((m) => m.at)).toEqual([named.at]);
    expect(out.map((m) => m.at)).toContain(T - 28 * MIN);
  });
  it('a long range thins copies, never the named one', () => {
    const six = { start: T - 330 * MIN, end: T + 30 * MIN, step: 600 };
    const named = thrice[2]!;
    expect(chartMarkers(thrice, six, named)).toContainEqual(named);
  });
  it('a database’s chart folds repeats up to the named one; a later copy is calm', () => {
    const e = { type: 'postgres' } as Parameters<typeof foldRepeats>[0];
    const all = thrice.map((m) => ({
      ...m,
      kind: 'event' as const,
      target: 'Deployment/shop/auth-api',
    }));
    const out = foldRepeats(e, all, w, all[2]);
    expect(out.filter((m) => m.severity === 'critical').map((m) => m.at)).toEqual([T - MIN]);
    expect(out.at(-1)!.severity).toBe('info');
  });
});

describe('a long range keeps each step’s worst moment', () => {
  // 6 hours: a point every 10 minutes, read every 30 seconds. Three workers; for four minutes
  // in the middle of a step all are busy, and the points on the steps see none.
  const w = { start: T, end: T + 20 * MIN, step: 600 };
  const fine = Array.from({ length: 41 }, (_, i) => T + i * 30);
  const full = (t: number) => t > T + 3 * MIN && t <= T + 7 * MIN;
  const states: QuerySeries[] = [
    { labels: { state: 'active' }, points: fine.map((t) => [t, full(t) ? 3 : 0]) },
    { labels: { state: 'idle' }, points: fine.map((t) => [t, full(t) ? 0 : 3]) },
  ];
  it('the busy workers’ peak is there, with the idle ones of that same moment', () => {
    const [active, idle] = worstMoments(states, w, (at) => at({ state: 'active' }));
    expect(active!.points.map((p) => p[1])).toEqual([0, 3, 0]);
    expect(idle!.points.map((p) => p[1])).toEqual([3, 0, 3]);
    // The stack adds up: never more workers than there are.
    active!.points.forEach(([, y], i) => expect(y! + idle!.points[i]![1]!).toBe(3));
    // On the chart's own times.
    expect(active!.points.map((p) => p[0])).toEqual([T, T + 600, T + 1200]);
  });
});
