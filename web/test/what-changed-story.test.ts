// SPDX-License-Identifier: AGPL-3.0-only
// What changed after the learning week (0.14.0, ADR-231), in the page's words: the story's
// sentence for each kind of change and for no clear cause; the episode label; the checks'
// order; "checked 12 s ago". The gauges, the verdict and the rows have their own tests (1.10.0).
import type { WhatChangedClause } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import { checkedAgo } from '@/lib/what-changed-live';
import {
  changeCauseText,
  episodeLabel,
  factorText,
  foundChecks,
  orderedChecks,
  sortedMoved,
  storyText,
} from '@/lib/what-changed-story';

const i18n = createAppI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? i18n.global.t(k, v ?? {}) : i18n.global.t(k, v ?? {}, n);
describe('the live read', () => {
  it('"checked 12 s ago" from the worker’s last minute', () => {
    expect(checkedAgo('2026-11-22T14:00:00Z', Date.parse('2026-11-22T14:00:12Z'))).toBe(12);
    expect(checkedAgo(null, 0)).toBeNull();
  });
});

describe('the story in words', () => {
  const after: WhatChangedClause = {
    code: 'after_change',
    facts: {
      who: 'shop/backend',
      key: 'workload.cpu.usage',
      peer: null,
      x: 14,
      dir: 'up',
      gap: 2,
      change: 'rollout',
      target: 'backend',
      host: null,
      namespace: 'shop',
    },
  };
  it('after a rollout, then along the calls, and the last at the same time', () => {
    const text = storyText(
      [
        after,
        {
          code: 'then',
          facts: {
            who: 'shop/postgres',
            key: 'workload.cpu.usage',
            peer: null,
            x: 3.4,
            dir: 'up',
            and: 0,
          },
        },
        {
          code: 'same_time',
          facts: {
            who: 'shop/api',
            key: 'workload.cpu.usage',
            peer: null,
            x: 1.5,
            dir: 'down',
            and: 1,
          },
        },
      ],
      tr,
    );
    expect(text).toMatch(
      /^shop\/backend's .+ went to 14× usual 2 minutes after the rollout of backend; shop\/postgres's .+ then went to 3\.4× usual, and at the same time shop\/api's .+ went to ÷1\.5 usual\.$/,
    );
  });

  it('every kind of change reads as a phrase, and in the cause box', () => {
    for (const change of [
      'rollout',
      'image',
      'scale',
      'compose',
      'recreate',
      'node',
      'service_start',
      'service_restart',
      'service_failed',
      'unit_changed',
      'release',
      'job_run',
    ]) {
      const c = {
        code: 'change',
        facts: {
          change,
          target: 'backup.timer',
          host: 'db-1',
          from: '2',
          to: '4',
          at: '2026-11-22T02:00:00Z',
          gap: 2,
          who: 'db-1',
        },
      };
      const box = changeCauseText(c, tr, () => '02:00');
      expect(box, change).toMatch(/^.+ at 02:00\. The first move came 2 minutes later, on db-1\.$/);
      expect(box).not.toContain('{');
      if (change === 'job_run') expect(box).toMatch(/^backup\.timer running on db-1/);
      if (change === 'rollout') expect(box).toMatch(/^The rollout of backup\.timer/);
    }
  });

  it('no clear cause: "moved first", and "and N more"', () => {
    const text = storyText(
      [
        {
          code: 'first',
          facts: { who: 'db-1', key: 'host.cpu.utilization', peer: null, x: 9, dir: 'up' },
        },
        { code: 'more', facts: { n: 4 } },
      ],
      tr,
    );
    expect(text).toMatch(/^db-1's .+ moved first, to 9× usual, and 4 more things moved\.$/);
  });

  it('the chip: × for a rise, ÷ for a drop, capped', () => {
    expect([
      factorText(14, 'up', tr),
      factorText(1.5, 'down', tr),
      factorText(999, 'up', tr),
    ]).toEqual(['14× usual', '÷1.5 usual', '999+× usual']);
    // To nothing, and a multiple under 1 (the value was back inside when it was told).
    expect([factorText(999, 'down', tr), factorText(0, 'down', tr)]).toEqual([
      'zero',
      'an unusual level',
    ]);
  });

  it('the episode’s label: today, a range or since, how many moved', () => {
    const now = new Date(2026, 10, 22, 16, 0).getTime();
    const at = (h: number, m: number) => new Date(2026, 10, 22, h, m).toISOString();
    const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
    expect(episodeLabel({ from: at(14, 31), to: at(15, 39), count: 3 }, now, tr, clock)).toBe(
      'Today 14:31 – 15:39 · 3 things moved',
    );
    expect(episodeLabel({ from: at(15, 50), to: null, count: 1 }, now, tr, clock)).toBe(
      'Today since 15:50 · 1 thing moved',
    );
    const yesterday = new Date(2026, 10, 21, 2, 0).toISOString();
    expect(episodeLabel({ from: yesterday, to: yesterday, count: 2 }, now, tr, clock)).toMatch(
      /^Yesterday /,
    );
  });

  it('the checks: found something first; "No clear cause" lists those by name', () => {
    const checks = [
      { result: 'ok', code: 'a' },
      { result: 'possible', code: 'b' },
      { result: 'not_applicable', code: 'c' },
      { result: 'explains', code: 'd' },
      { result: 'not_run', code: 'e' },
    ];
    expect(orderedChecks(checks).map((c) => c.code)).toEqual(['d', 'b', 'a', 'e']);
    expect(foundChecks(checks).map((c) => c.code)).toEqual(['b', 'd']);
  });

  it('What moved sorts by first move or furthest out', () => {
    const rows = [
      { id: 'a', since: '2026-11-22T14:33:00Z', peakScore: 9 },
      { id: 'b', since: '2026-11-22T14:31:00Z', peakScore: 4 },
    ];
    expect(sortedMoved(rows, 'first').map((r) => r.id)).toEqual(['b', 'a']);
    expect(sortedMoved(rows, 'furthest').map((r) => r.id)).toEqual(['a', 'b']);
  });
});
