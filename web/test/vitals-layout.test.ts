// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' map layout (1.14.0): cells never overlap, and no label covers a circle or another
// label or leaves the map, with 1 cell, 12 cells and 300 workloads in one cell.
import type { AllClustersRow } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import {
  allCircles,
  allLabels,
  boxesOverlap,
  circleBoxOverlap,
  circlesOverlap,
  fitAvoiding,
  fitTransform,
  layoutVitals,
  mapHeight,
  MAX_DOTS,
  MAX_NAMED,
  type Label,
  type LayoutText,
  type VitalsLayout,
} from '@/lib/vitals-layout';

type Row = AllClustersRow['tiles']['hosts'];
type Item = Row['items'][number];
type Kind = AllClustersRow['kind'];

const TEXT: LayoutText = {
  rootTitle: 'Everything you run',
  rootSub: '12 clusters and fleets · 40 open problems',
  cellSub: (c) =>
    c.problems.critical || c.problems.warning
      ? `${c.problems.critical} critical · ${c.problems.warning} warning`
      : 'Healthy',
  category: (n) => n[0]!.toUpperCase() + n.slice(1),
  more: (n) => `${n} more`,
};

let seq = 0;
function item(
  cluster: { id: string; name: string; kind: Kind },
  kind: Item['subject']['kind'],
  name: string,
  status: Item['status'],
): Item {
  seq += 1;
  return {
    subject: { kind, name, namespace: 'shop', id: null, type: null, cluster },
    status,
    problem: status === 'healthy' ? null : `${name} is failing`,
    problemId: status === 'healthy' ? null : `p${seq}`,
  };
}

/** A row: `bad` problems (critical first, then warning), then up to 6 healthy by name. */
function row(
  cluster: { id: string; name: string; kind: Kind },
  kind: Item['subject']['kind'],
  total: number,
  bad: number,
  prefix: string,
): Row {
  const items: Item[] = [];
  for (let i = 0; i < bad; i++)
    items.push(item(cluster, kind, `${prefix}-${i}`, i % 3 === 0 ? 'critical' : 'warning'));
  const healthy = Math.min(6, total - bad);
  for (let i = 0; i < healthy; i++) items.push(item(cluster, kind, `${prefix}-ok-${i}`, 'healthy'));
  return { total, items, healthyMore: total - bad - healthy };
}

function cluster(
  i: number,
  kind: Kind,
  bad: { hosts?: number; apps?: number; workloads?: number; jobs?: number; certs?: number },
  totals: { workloads?: number; wifi?: number } = {},
): AllClustersRow {
  const ref = {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    name: kind === 'server' ? `fleet-${i}` : `cluster-number-${i}`,
    kind,
  };
  const wl = totals.workloads ?? 30;
  const crit = Object.values(bad).reduce((n, v) => n + Math.ceil((v ?? 0) / 3), 0);
  const warn = Object.values(bad).reduce((n, v) => n + (v ?? 0), 0) - crit;
  return {
    ...ref,
    status: crit ? 'critical' : warn ? 'warning' : 'healthy',
    version: null,
    hosts: 3,
    reporting: { live: 3, total: 3 },
    sources: null,
    cpu: { now: null, points: [] },
    memory: null,
    problems: { critical: crit, warning: warn },
    whatChanged: null,
    alerts: 0,
    certificates: { total: 4, expiring: bad.certs ?? 0 },
    jobs: { total: 12, failing: bad.jobs ?? 0 },
    tiles: {
      hosts: row(ref, kind === 'server' ? 'server' : 'node', 3, bad.hosts ?? 0, 'node'),
      applications: row(ref, 'application', 6, bad.apps ?? 0, 'app'),
      workloads: row(
        ref,
        kind === 'server' ? 'unit' : 'workload',
        wl,
        bad.workloads ?? 0,
        'api-service',
      ),
      jobs: row(ref, 'job', 12, bad.jobs ?? 0, 'nightly-job'),
      wifi: totals.wifi ? row(ref, 'device', totals.wifi, 0, 'ap') : null,
      certificates: row(ref, 'certificate', 4, bad.certs ?? 0, 'cert'),
    },
  };
}

/** The layout rules every map must keep. */
function expectReadable(l: VitalsLayout) {
  // Cells never overlap: their whole discs, labels included, are apart.
  for (const [i, a] of l.cells.entries())
    for (const b of l.cells.slice(i + 1))
      expect(
        circlesOverlap({ ...a.center, r: a.bound }, { ...b.center, r: b.bound }),
        `${a.name} overlaps ${b.name}`,
      ).toBe(false);

  const circles = allCircles(l);
  const labels = allLabels(l);
  const where = (lb: Label) => `"${lb.text}" at ${Math.round(lb.box.x)},${Math.round(lb.box.y)}`;
  for (const lb of labels) {
    // No label covers a circle.
    for (const c of circles)
      expect(circleBoxOverlap(c, lb.box), `${where(lb)} covers a circle`).toBe(false);
    // Nor leaves the map.
    const e = 1e-6;
    expect(lb.box.x).toBeGreaterThanOrEqual(l.bounds.x - e);
    expect(lb.box.y).toBeGreaterThanOrEqual(l.bounds.y - e);
    expect(lb.box.x + lb.box.w).toBeLessThanOrEqual(l.bounds.x + l.bounds.w + e);
    expect(lb.box.y + lb.box.h).toBeLessThanOrEqual(l.bounds.y + l.bounds.h + e);
  }
  // No label covers another.
  for (const [i, a] of labels.entries())
    for (const b of labels.slice(i + 1))
      expect(boxesOverlap(a.box, b.box), `${where(a)} covers ${where(b)}`).toBe(false);
  // No two circles of a cell overlap, but a badge on its category.
  for (const c of l.cells) {
    const own = [
      c.nucleus,
      ...c.categories.flatMap((k) => [k.circle, ...k.dots, ...k.things.map((t) => t.circle)]),
    ];
    for (const [i, a] of own.entries())
      for (const b of own.slice(i + 1)) expect(circlesOverlap(a, b)).toBe(false);
  }
  // Fitted, the whole map is in view at any page width.
  for (const w of [900, 1150, 1600]) {
    const h = mapHeight(l.bounds, w);
    const t = fitTransform(l.bounds, w, h);
    expect(l.bounds.x * t.k + t.x).toBeGreaterThanOrEqual(0);
    expect(l.bounds.y * t.k + t.y).toBeGreaterThanOrEqual(0);
    expect((l.bounds.x + l.bounds.w) * t.k + t.x).toBeLessThanOrEqual(w + 0.5);
    expect((l.bounds.y + l.bounds.h) * t.k + t.y).toBeLessThanOrEqual(h + 0.5);
  }
}

describe('the Vitals map layout', () => {
  it('one cell: the nucleus, its categories with counts, problems by name, healthy as dots', () => {
    const l = layoutVitals(
      { clusters: [cluster(1, 'kubernetes', { workloads: 3, apps: 1 }, { wifi: 3 })] },
      TEXT,
    );
    expectReadable(l);
    const [c] = l.cells;
    expect(c!.categories.map((k) => k.name)).toEqual([
      'nodes',
      'applications',
      'workloads',
      'jobs',
      'wifi',
      'certificates',
    ]);
    const wl = c!.categories.find((k) => k.key === 'workloads')!;
    expect(wl.total).toBe(30);
    expect(wl.things.map((t) => t.label.text)).toEqual([
      'api-service-0',
      'api-service-1',
      'api-service-2',
    ]);
    expect(wl.things[0]!.status).toBe('critical');
    expect(wl.dots).toHaveLength(MAX_DOTS);
    // The root sits above everything drawn.
    const tops = [
      ...allCircles(l)
        .filter((x) => x !== l.root.circle)
        .map((x) => x.y - x.r),
      ...allLabels(l)
        .filter((x) => x !== l.root.title && x !== l.root.sub)
        .map((x) => x.box.y),
    ];
    expect(l.root.circle.y + l.root.circle.r).toBeLessThan(Math.min(...tops));
  });

  it('two places, a fleet and a cluster, as on the demo', () => {
    expectReadable(
      layoutVitals(
        {
          clusters: [
            cluster(1, 'server', { workloads: 3, apps: 1, jobs: 1, certs: 1 }, { workloads: 37 }),
            cluster(
              2,
              'kubernetes',
              { hosts: 1, apps: 4, workloads: 3, jobs: 1 },
              { workloads: 46, wifi: 3 },
            ),
          ],
        },
        TEXT,
      ),
    );
  });

  it('twelve cells, most healthy: none overlaps, every label clear', () => {
    const clusters = Array.from({ length: 12 }, (_, i) =>
      cluster(i, i % 2 ? 'server' : 'kubernetes', i < 4 ? { workloads: i + 1, apps: i % 2 } : {}),
    );
    const l = layoutVitals({ clusters }, TEXT);
    expectReadable(l);
    expect(l.cells).toHaveLength(12);
    // The worst first.
    expect(l.cells[0]!.status).toBe('critical');
  });

  it('300 workloads in one cell, 40 failing: at most MAX_NAMED circles, the rest "N more"', () => {
    const l = layoutVitals(
      { clusters: [cluster(1, 'kubernetes', { workloads: 40 }, { workloads: 300 })] },
      TEXT,
    );
    expectReadable(l);
    const wl = l.cells[0]!.categories.find((k) => k.key === 'workloads')!;
    expect(wl.total).toBe(300);
    expect(wl.things).toHaveLength(MAX_NAMED);
    const more = wl.things.at(-1)!;
    expect(more.more).toBe(40 - (MAX_NAMED - 1));
    expect(more.label.text).toBe(`${40 - (MAX_NAMED - 1)} more`);
    expect(wl.dots.length).toBeLessThanOrEqual(MAX_DOTS);
  });

  it('Everything names the healthy ones the backend names too', () => {
    const l = layoutVitals({ clusters: [cluster(1, 'server', { workloads: 2 })] }, TEXT, {
      everything: true,
    });
    expectReadable(l);
    const wl = l.cells[0]!.categories.find((k) => k.key === 'workloads')!;
    expect(wl.things.filter((t) => t.status === 'healthy')).toHaveLength(6);
  });

  it('long names never cover anything', () => {
    const c = cluster(1, 'kubernetes', { workloads: 5, apps: 2 });
    for (const it of c.tiles.workloads.items)
      it.subject.name = `${it.subject.name}-with-a-very-long-deployment-name-indeed`;
    c.name = 'production-europe-west-cluster-with-a-long-name';
    expectReadable(layoutVitals({ clusters: [c, cluster(2, 'server', { jobs: 2 })] }, TEXT));
  });

  it('lays out the same data the same way every time', () => {
    const clusters = [
      cluster(1, 'server', { workloads: 3 }),
      cluster(2, 'kubernetes', { apps: 2 }),
    ];
    expect(layoutVitals({ clusters }, TEXT)).toEqual(layoutVitals({ clusters }, TEXT));
  });

  it('fitted around the card, no circle and no label is under it, and the map stays in view', () => {
    for (const n of [1, 2, 6, 12]) {
      const clusters = Array.from({ length: n }, (_, i) =>
        cluster(i, i % 2 ? 'server' : 'kubernetes', i < 3 ? { workloads: 3, apps: 1 } : {}),
      );
      const l = layoutVitals({ clusters }, TEXT);
      for (const w of [900, 1150, 1600]) {
        const h = mapHeight(l.bounds, w) + 80;
        const cover = { x: 16, y: h - 16 - 240, w: 440, h: 240 };
        const t = fitAvoiding(l, w, h, cover);
        const at = (b: { x: number; y: number; w: number; h: number }) => ({
          x: b.x * t.k + t.x,
          y: b.y * t.k + t.y,
          w: b.w * t.k,
          h: b.h * t.k,
        });
        for (const c of allCircles(l))
          expect(
            circleBoxOverlap({ x: c.x * t.k + t.x, y: c.y * t.k + t.y, r: c.r * t.k }, cover),
            `${n} cells at ${w}: a circle under the card`,
          ).toBe(false);
        for (const lb of allLabels(l))
          expect(
            boxesOverlap(at(lb.box), cover),
            `${n} cells at ${w}: "${lb.text}" under the card`,
          ).toBe(false);
        const b = at(l.bounds);
        expect(b.x).toBeGreaterThanOrEqual(-0.5);
        expect(b.y).toBeGreaterThanOrEqual(-0.5);
        expect(b.x + b.w).toBeLessThanOrEqual(w + 0.5);
        expect(b.y + b.h).toBeLessThanOrEqual(h + 0.5);
      }
    }
  });
});
