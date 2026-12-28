// SPDX-License-Identifier: AGPL-3.0-only
// The verdict's words (what-changed-verdict.ts): the headline by metric kind, above and below
// the band, now and ended, with the change it came right after, on both platforms; the second
// sentence with the calls between things; the change's title and line; the chart's geometry.
import type { WhatChangedChange, WhatChangedRow } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  aroundChanges,
  axisTicks,
  changeLine,
  changeTitle,
  fractionText,
  headline,
  isLinked,
  metricKind,
  movedSpan,
  multipleText,
  partsText,
  rowChart,
  secondSentence,
} from '@/lib/what-changed-verdict';

const i18n = createAppI18n();
const tr = (k: string, v?: Record<string, unknown>, n?: number) =>
  n === undefined ? i18n.global.t(k, v ?? {}) : i18n.global.t(k, v ?? {}, n);

const T0 = Date.parse('2026-12-08T14:31:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

type Obj = WhatChangedRow['object'];
const BACKEND: Obj = {
  kind: 'workload',
  name: 'backend',
  namespace: 'shop',
  workloadKind: 'Deployment',
};
const NGINX: Obj = {
  kind: 'workload',
  name: 'nginx.service',
  host: 'web-1',
  workloadKind: 'Service',
};
const DB: Obj = {
  kind: 'container',
  name: 'shop-db-1',
  host: 'docker-01',
  composeProject: 'shop',
  composeService: 'db',
};
const WEB1: Obj = { kind: 'host', name: 'web-1' };

const row = (over: Partial<WhatChangedRow>): WhatChangedRow =>
  ({
    id: 'r1',
    since: at(0),
    until: null,
    key: 'workload.cpu.usage',
    unit: 'cores',
    subject: {},
    object: BACKEND,
    peer: null,
    usualLow: 0.1,
    usualHigh: 0.2,
    value: 2.8,
    peakScore: 10,
    peakAt: at(5),
    ...over,
  }) as WhatChangedRow;

const change = (over: Partial<WhatChangedChange>): WhatChangedChange => ({
  at: at(-2),
  kind: 'rollout',
  name: 'backend',
  namespace: 'shop',
  facts: { from: '2.14.0', to: '2.15.0' },
  ...over,
});

// Each platform's things, with the key for their CPU, memory and (where it has one) p95.
const PLATFORMS = [
  {
    label: 'Kubernetes workload',
    object: BACKEND,
    name: 'backend',
    cpu: 'workload.cpu.usage',
    mem: 'workload.memory.working_set',
  },
  {
    label: 'server service',
    object: NGINX,
    name: 'nginx.service',
    cpu: 'unit.cpu.usage',
    mem: 'unit.memory.working_set',
  },
  {
    label: 'container',
    object: DB,
    name: 'db',
    cpu: 'container.cpu.usage',
    mem: 'container.memory.working_set',
  },
  {
    label: 'server',
    object: WEB1,
    name: 'web-1',
    cpu: 'host.cpu.utilization',
    mem: 'host.memory.utilization',
  },
] as const;

describe('metricKind', () => {
  it('reads the catalog keys of both platforms', () => {
    expect(metricKind('workload.cpu.usage')).toBe('cpu');
    expect(metricKind('host.cpu.utilization')).toBe('cpu');
    expect(metricKind('process.memory.rss')).toBe('memory');
    expect(metricKind('workload.http.latency.p95')).toBe('latency');
    expect(metricKind('nginx.latency.p95')).toBe('latency');
    expect(metricKind('traefik.requests.rate')).toBe('requests');
    expect(metricKind('workload.http.errors.ratio')).toBe('errors');
    expect(metricKind('nginx.5xx.ratio')).toBe('errors');
    expect(metricKind('edge.http.latency.p95')).toBe('edgeLatency');
    expect(metricKind('postgres.connections')).toBe('other');
    expect(metricKind('own:per_second:orders_created_total')).toBe('other');
  });
});

describe('headline', () => {
  for (const p of PLATFORMS) {
    it(`${p.label}: CPU and memory, above and below, now and ended`, () => {
      const up = row({ object: p.object, key: p.cpu, value: 2.8, usualLow: 0.1, usualHigh: 0.2 });
      expect(headline(up, null, false, tr)).toBe(`${p.name} started using 14× its usual CPU.`);
      expect(headline(up, null, true, tr)).toBe(`${p.name} started using 14× its usual CPU.`);
      const mem = row({
        object: p.object,
        key: p.mem,
        unit: 'bytes',
        value: 300,
        usualLow: 50,
        usualHigh: 100,
      });
      expect(headline(mem, null, false, tr)).toBe(`${p.name} started using 3× its usual memory.`);
      const down = row({ object: p.object, key: p.cpu, value: 0.1, usualLow: 0.3, usualHigh: 0.5 });
      expect(headline(down, null, false, tr)).toBe(`${p.name} is using a third of its usual CPU.`);
      expect(headline(down, null, true, tr)).toBe(`${p.name} was using a third of its usual CPU.`);
    });

    it(`${p.label}: p95, requests, errors and anything else`, () => {
      const base = { object: p.object, value: 1.4, usualLow: 0.05, usualHigh: 0.1 };
      const p95 = row({ ...base, key: 'workload.http.latency.p95', unit: 'seconds' });
      expect(headline(p95, null, false, tr)).toBe(
        `${p.name} is answering 14× slower than it usually does at this hour.`,
      );
      expect(headline(p95, null, true, tr)).toBe(
        `${p.name} was answering 14× slower than it usually does at that hour.`,
      );
      const req = row({ ...base, key: 'nginx.requests.rate', unit: 'per_second' });
      expect(headline(req, null, false, tr)).toBe(`${p.name} is getting 14× its usual requests.`);
      expect(headline(req, null, true, tr)).toBe(`${p.name} was getting 14× its usual requests.`);
      const err = row({ ...base, key: 'workload.http.errors.ratio', unit: 'ratio' });
      expect(headline(err, null, false, tr)).toBe(
        `${p.name} is failing 14× more requests than usual.`,
      );
      expect(headline(err, null, true, tr)).toBe(
        `${p.name} was failing 14× more requests than usual.`,
      );
      const other = row({ ...base, key: 'node.disk.io', unit: 'bytes_per_second' });
      expect(headline(other, null, false, tr)).toBe(
        `${p.name}’s disk I/O rose to 14× the usual level.`,
      );
      const fewer = row({
        ...base,
        key: 'nginx.requests.rate',
        unit: 'per_second',
        value: 0.05,
        usualLow: 0.1,
        usualHigh: 0.2,
      });
      expect(headline(fewer, null, false, tr)).toBe(
        `${p.name} is getting half its usual requests.`,
      );
    });
  }

  it('the ÷ rule in words: half, a third, a quarter, 1/N, a share', () => {
    expect(fractionText(2, tr)).toBe('half');
    expect(fractionText(3, tr)).toBe('a third of');
    expect(fractionText(4, tr)).toBe('a quarter of');
    expect(fractionText(6, tr)).toBe('1/6 of');
    expect(fractionText(2.5, tr)).toBe('40% of');
    const quarter = row({ value: 0.1, usualLow: 0.4, usualHigh: 0.6 });
    expect(headline(quarter, null, false, tr)).toBe('backend is using a quarter of its usual CPU.');
  });

  it('a change on the thing itself, by kind (Kubernetes)', () => {
    const r = row({});
    expect(headline(r, change({}), false, tr)).toBe(
      'backend started using 14× its usual CPU, right after it was rolled out.',
    );
    expect(headline(r, change({ kind: 'image' }), false, tr)).toMatch(
      /right after it was rolled out\.$/,
    );
    expect(headline(r, change({ kind: 'scale', facts: { from: 2, to: 3 } }), false, tr)).toMatch(
      /right after it was scaled\.$/,
    );
    expect(headline(r, change({ kind: 'recreate' }), false, tr)).toMatch(
      /right after it restarted\.$/,
    );
    expect(
      headline(r, change({ kind: 'external', facts: { title: 'storefront #418' } }), false, tr),
    ).toMatch(/, right after a deploy your CI reported\.$/);
    // A rollout of something else names it.
    expect(headline(r, change({ name: 'api' }), false, tr)).toMatch(
      /, right after api was rolled out\.$/,
    );
  });

  it('a change on the thing itself, by kind (Server fleets)', () => {
    const svc = row({ object: NGINX, key: 'unit.cpu.usage' });
    const on = { name: 'nginx.service', host: 'web-1', namespace: undefined };
    expect(headline(svc, change({ ...on, kind: 'service_restart', facts: {} }), false, tr)).toBe(
      'nginx.service started using 14× its usual CPU, right after it restarted.',
    );
    expect(headline(svc, change({ ...on, kind: 'service_start', facts: {} }), true, tr)).toMatch(
      /right after it restarted\.$/,
    );
    expect(
      headline(
        svc,
        change({ name: 'backup.timer', host: 'web-1', kind: 'job_run', facts: {} }),
        false,
        tr,
      ),
    ).toMatch(/, right after backup\.timer ran\.$/);
    const db = row({
      object: DB,
      key: 'container.memory.working_set',
      unit: 'bytes',
      value: 300,
      usualLow: 50,
      usualHigh: 100,
    });
    expect(headline(db, change({ name: 'shop', kind: 'compose', facts: {} }), false, tr)).toBe(
      'db started using 3× its usual memory, right after the Compose change.',
    );
    expect(
      headline(
        db,
        change({ name: 'shop-db-1', host: 'docker-01', kind: 'recreate', facts: {} }),
        false,
        tr,
      ),
    ).toMatch(/right after it restarted\.$/);
    const host = row({ object: WEB1, key: 'host.cpu.utilization', unit: 'ratio' });
    expect(
      headline(
        host,
        change({ name: 'deploy.sh', host: 'web-1', kind: 'release', facts: {} }),
        false,
        tr,
      ),
    ).toMatch(/, right after a new deploy\.sh started\.$/);
  });

  it('every change kind has its phrase', () => {
    const kinds: WhatChangedChange['kind'][] = [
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
      'external',
      'port_down',
      'port_up',
      'port_speed',
      'port_errors',
      'uplink_errors',
      'device_reboot',
    ];
    for (const kind of kinds) {
      for (const name of ['backend', 'other']) {
        const s = headline(row({}), change({ kind, name }), false, tr);
        expect(s, `${kind} ${name}`).toMatch(/, right after .+\.$/);
        expect(s).not.toContain('whatChanged.');
        expect(s).not.toContain('{');
      }
      expect(tr(`whatChanged.ep.kind.${kind}`)).not.toContain('whatChanged.');
    }
  });
});

describe('secondSentence', () => {
  const rows = [
    row({ id: 'b', object: BACKEND }),
    row({
      id: 'p',
      since: at(8),
      object: { kind: 'workload', name: 'postgres', namespace: 'shop' },
    }),
    row({ id: 'a', since: at(8), object: { kind: 'workload', name: 'api', namespace: 'shop' } }),
  ];

  it('names the others with the minutes after the first, and the calls between them', () => {
    const parts = secondSentence(
      rows,
      [
        { from: 'b', to: 'p' },
        { from: 'a', to: 'b' },
      ],
      tr,
    );
    expect(partsText(parts)).toBe(
      'postgres and api followed 8 minutes later: backend calls postgres, and api calls backend.',
    );
    expect(parts.filter((p) => p.bold).map((p) => p.text)).toEqual(['postgres', 'api']);
  });

  it('only where calls join them; without calls, no colon', () => {
    expect(partsText(secondSentence(rows, [{ from: 'b', to: 'p' }], tr))).toBe(
      'postgres and api followed 8 minutes later: backend calls postgres.',
    );
    expect(partsText(secondSentence(rows, [], tr))).toBe(
      'postgres and api followed 8 minutes later.',
    );
    // A call to something outside the story says nothing.
    expect(partsText(secondSentence(rows, [{ from: 'b', to: 'zz' }], tr))).toBe(
      'postgres and api followed 8 minutes later.',
    );
  });

  it('different minutes, then; the same minute', () => {
    const r = [rows[0]!, { ...rows[1]!, since: at(3) }, rows[2]!];
    expect(partsText(secondSentence(r, [], tr))).toBe(
      'postgres followed 3 minutes later, then api 8 minutes later.',
    );
    const same = [rows[0]!, { ...rows[1]!, since: at(0) }];
    expect(partsText(secondSentence(same, [], tr))).toBe('postgres moved in the same minute.');
  });

  it('many: three names and how many more', () => {
    const many = [
      rows[0]!,
      ...['a', 'b', 'c', 'd', 'e'].map((n, i) =>
        row({
          id: n + 'x',
          since: at(i + 1),
          object: { kind: 'workload', name: n, namespace: 'shop' },
        }),
      ),
    ];
    expect(partsText(secondSentence(many, [], tr))).toBe(
      'a, b, c and 2 more followed within 5 minutes.',
    );
  });

  it('alone: its value against usual, and nothing else moved (Server fleets)', () => {
    const lone = [
      row({
        object: NGINX,
        key: 'workload.http.latency.p95',
        unit: 'seconds',
        value: 1.75,
        usualLow: 0.05,
        usualHigh: 0.124,
      }),
    ];
    const parts = secondSentence(lone, [], tr);
    const text = partsText(parts);
    expect(text).toMatch(
      /^Its p95 response time is 1\.75 s; at this hour it is usually .+\. Nothing else moved with it\.$/,
    );
    expect(parts.find((p) => p.bold)?.text).toBe('1.75 s');
    expect(partsText(secondSentence(lone, [], tr, true))).toMatch(
      /^Its p95 response time reached 1\.75 s; at that hour/,
    );
  });

  it('a second metric of the same thing does not count as another thing', () => {
    const r = [rows[0]!, row({ id: 'm', since: at(2), key: 'workload.memory.working_set' })];
    expect(partsText(secondSentence(r, [], tr))).toMatch(/Nothing else moved with it\.$/);
  });
});

describe('changes', () => {
  it('the cause title and the list line', () => {
    expect(changeTitle(change({}), tr)).toBe('The rollout of backend, 2.14.0 → 2.15.0');
    expect(changeLine(change({}), tr)).toBe('Rollout · backend 2.14.0 → 2.15.0');
    expect(
      changeLine(change({ kind: 'scale', name: 'search-client', facts: { from: 2, to: 3 } }), tr),
    ).toBe('Scaled · search-client 2 → 3');
    expect(
      changeLine(
        change({ kind: 'external', name: 'storefront', facts: { title: 'storefront #418' } }),
        tr,
      ),
    ).toBe('Deploy reported by CI · storefront #418');
    expect(
      changeTitle(
        change({ kind: 'service_restart', name: 'nginx.service', host: 'web-1', facts: {} }),
        tr,
      ),
    ).toBe('nginx.service restarting on web-1');
  });

  it('linked: the same moment, kind and name', () => {
    const c = change({});
    expect(isLinked({ ...c }, c)).toBe(true);
    expect(isLinked({ ...c, at: at(-3) }, c)).toBe(false);
    expect(isLinked(c, null)).toBe(false);
  });

  it('the multiple', () => {
    expect(multipleText(row({}), tr)).toBe('14×');
    expect(multipleText(row({ value: 0.1, usualLow: 0.3, usualHigh: 0.5 }), tr)).toBe('÷3');
    // A drop to nothing has no multiple; a value back inside its band (the row lasts until it
    // has been inside 10 minutes) has none either.
    expect(multipleText(row({ value: 0, usualLow: 6.5, usualHigh: 8.5 }), tr)).toBe('to 0');
    expect(multipleText(row({ value: 0.036, usualLow: 0, usualHigh: 0.124 }), tr)).toBe(
      'back in range',
    );
  });

  it('the headline at zero, and back in range: no "÷999+", no "0%"', () => {
    const gone = row({
      key: 'mysql.connections',
      unit: 'count',
      value: 0,
      usualLow: 22,
      usualHigh: 30,
    });
    expect(headline(gone, null, false, tr)).toBe('backend’s MySQL connections fell to zero.');
    const back = row({
      key: 'mysql.connections',
      unit: 'count',
      value: 25,
      usualLow: 22,
      usualHigh: 30,
    });
    expect(headline(back, null, false, tr)).toBe(
      'backend’s MySQL connections left its usual range.',
    );
    const fewer = row({
      key: 'mysql.connections',
      unit: 'count',
      value: 1,
      usualLow: 22,
      usualHigh: 30,
    });
    expect(headline(fewer, null, false, tr)).toBe(
      'backend’s MySQL connections fell to 1/22 of the usual level.',
    );
  });

  it('changed around then: 30 minutes before the first move to 5 after, and the linked one', () => {
    const rows = [{ since: at(0) }, { since: at(40) }];
    const linked = change({ at: at(60) });
    const all = [
      change({ at: at(-31), name: 'early' }),
      change({ at: at(-30), name: 'edge' }),
      change({ at: at(5), name: 'after' }),
      change({ at: at(6), name: 'late' }),
      linked,
    ];
    expect(aroundChanges(all, rows, linked).map((c) => c.name)).toEqual([
      'edge',
      'after',
      linked.name,
    ]);
  });
});

describe('the chart', () => {
  it('spans 30 minutes before the first move to now, or 5 after the end', () => {
    const now = T0 + 68 * 60_000;
    expect(movedSpan([{ since: at(0) }], null, now)).toEqual({
      from: T0 - 30 * 60_000,
      to: now,
      live: true,
    });
    const end = movedSpan([{ since: at(0) }], at(20), now);
    expect(end.to).toBe(T0 + 25 * 60_000);
    expect(end.live).toBe(false);
    const ticks = axisTicks(
      { from: Date.parse('2026-12-08T14:01:00Z'), to: Date.parse('2026-12-08T15:39:00Z') },
      (iso) => iso.slice(11, 16),
    );
    expect(ticks.map((t) => t.label)).toEqual(['14:20', '14:40', '15:00', '15:20']);
    // A long episode: whole hours, never more than five labels.
    const long = axisTicks(
      { from: Date.parse('2026-12-08T22:26:00Z'), to: Date.parse('2026-12-09T02:41:00Z') },
      (iso) => iso.slice(11, 16),
    );
    expect(long.map((t) => t.label)).toEqual(['23:00', '00:00', '01:00', '02:00']);
    const day = axisTicks({ from: 0, to: 24 * 3_600_000 }, (iso) => iso.slice(11, 16));
    expect(day.length).toBeLessThanOrEqual(5);
  });

  it('blue while inside, amber from the minute it left until it came back', () => {
    const span = { from: T0 - 10 * 60_000, to: T0 + 10 * 60_000 };
    const values = Array.from({ length: 21 }, (_, i) => (i < 10 || i > 15 ? 0.15 : 2.8));
    const c = rowChart({ from: at(-10), step: 60, values }, row({ until: at(6) }), span)!;
    expect(c.inside.length).toBe(2);
    expect(c.outside.length).toBe(1);
    expect(c.exitX).toBe(300);
    expect(c.bands[0]!.h).toBeGreaterThan(0);
    expect(rowChart({ from: at(-10), step: 60, values: [1] }, row({}), span)).toBeNull();
  });
});
