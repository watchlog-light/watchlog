// SPDX-License-Identifier: AGPL-3.0-only
// A watched own metric on What changed's "Right now, against usual" (1.0.1, ADR-238; the gauges
// since 1.10.0, ADR-273): the answer the backend gives for one (test/fixtures/
// what-changed-live-own.json, which the backend's worker test holds its real answer against) is
// a gauge of its workload or its server like every other metric there, and is named in the
// metric's own words. If the backend changes the key or the object's shape, its test fails on
// the fixture; if the fixture changes, this one says whether the page still places and names it.
import { describe, expect, it } from 'vitest';
import type { WhatChangedLive } from '@watchlog/api-types';
import { things } from '@/lib/what-changed-gauge';

type LiveSeries = WhatChangedLive['series'][number];
import { metricText } from '@/lib/what-changed';
import fixture from './fixtures/what-changed-live-own.json';

const tr = (key: string) => key;
const cell = (
  id: string,
  part: Pick<LiveSeries, 'key' | 'unit' | 'object' | 'peer'>,
  state: LiveSeries['state'] = 'outside',
): LiveSeries => ({
  id,
  ...part,
  value: 400,
  usualLow: 30,
  usualHigh: 52,
  score: 30,
  state,
  shade: 1,
  own: false,
});

describe('a watched own metric against usual, right now', () => {
  it('Kubernetes: one more gauge of its workload, next to the workload’s own metrics', () => {
    const own = cell('a1', fixture.kubernetes as never);
    const cpu = cell(
      'b2',
      {
        key: 'workload.cpu.usage',
        unit: 'cores',
        object: { kind: 'workload', name: 'worker', namespace: 'shop', workloadKind: 'Deployment' },
        peer: null,
      } as never,
      'inside',
    );
    const other = cell(
      'c3',
      {
        key: 'workload.cpu.usage',
        unit: 'cores',
        object: {
          kind: 'workload',
          name: 'postgres',
          namespace: 'shop',
          workloadKind: 'StatefulSet',
        },
        peer: null,
      } as never,
      'inside',
    );
    const view = things([cpu, other, own], 'kubernetes', true, tr);
    // Its thing is the workload, first because something in it is outside its range.
    expect(view.things.map((t) => [t.name, t.where, t.gauges.map((g) => g.id).sort()])).toEqual([
      ['worker', 'shop', ['a1', 'b2']],
      ['postgres', 'shop', ['c3']],
    ]);
    expect(view.things[0]).toMatchObject({ kind: 'workload', outside: 1 });
    // It is the user's metric, not one of WatchLog's own parts: hiding those keeps it.
    expect(view.own).toBe(0);
    expect(view.counts.total).toBe(3);
    expect(metricText(own, tr)).toBe('queue jobs waiting');
  });

  it('a Server fleet: a gauge of its server, apart from the server’s services', () => {
    const own = cell('a1', fixture.server as never);
    const service = cell(
      'b2',
      {
        key: 'workload.memory.rss',
        unit: 'bytes',
        object: { kind: 'workload', name: 'postgres', workloadKind: 'Service', host: 'db-1' },
        peer: null,
      } as never,
      'inside',
    );
    const view = things([service, own], 'server', true, tr);
    expect(view.things.map((t) => [t.kind, t.name, t.gauges.map((g) => g.id)])).toEqual([
      ['server', 'db-1', ['a1']],
      ['service', 'postgres', ['b2']],
    ]);
    expect(metricText(own, tr)).toBe('queue jobs waiting');
  });

  it('the key is the one the page’s words are read from: "own:<unit>:<name>"', () => {
    for (const part of [fixture.kubernetes, fixture.server]) {
      expect(part.key).toMatch(/^own:[a-z_]+:[a-zA-Z_:][a-zA-Z0-9_:]*$/);
      expect(part.key.split(':')[1]).toBe(part.unit);
    }
  });
});
