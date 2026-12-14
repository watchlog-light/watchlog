// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' map layout (1.14.0): cells never overlap, and no label covers a circle or another
// label or leaves the map, with 1 cell, 12 cells and 300 workloads in one cell. Step 2: a
// membrane's morph stays between what it holds and its cell's bound, and the "where it starts"
// mark and the "because" word cover nothing.
import type { AllClustersRow } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import {
  allCircles,
  allLabels,
  becauseLine,
  boxesOverlap,
  circleBoxOverlap,
  circlesOverlap,
  fitAvoiding,
  fitTransform,
  layoutVitals,
  mapHeight,
  mapHeightBeside,
  MAX_DOTS,
  MAX_NAMED,
  membraneShapes,
  MORPH,
  placeStart,
  type Box,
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

  it('fills the screen, and the card never covers a cell at 1280–1920 px', () => {
    // The page around the map: the sidebar, the page's padding and the panel's border; the
    // app's bars, the title and the panel's header above it (1.14.0, without the replay's bar).
    const mapWidth = (screen: number) => screen - 240 - 50 - 2;
    const fillOf = (screen: number) => screen - 274 - 24;
    for (const n of [1, 2, 3, 6, 12])
      for (const everything of [false, true]) {
        const clusters = Array.from({ length: n }, (_, i) =>
          cluster(
            i,
            i % 2 ? 'server' : 'kubernetes',
            everything || i < 3 ? { workloads: 3, apps: 1, jobs: 2 } : {},
          ),
        );
        const l = layoutVitals({ clusters }, TEXT);
        for (const sw of [1280, 1366, 1440, 1600, 1920])
          for (const sh of [800, 900, 1080])
            for (const card of [
              { w: 440, h: 275 },
              { w: 440, h: 330 },
            ]) {
              const w = mapWidth(sw);
              const fill = fillOf(sh);
              const h = mapHeightBeside(l, w, fill, card);
              const at = `${n} cells${everything ? ', everything' : ''} on ${sw}×${sh}`;
              expect(h, at).toBeGreaterThanOrEqual(fill);
              expect(h, at).toBeLessThanOrEqual(Math.max(980, fill));
              const cover = { x: 16, y: h - 16 - card.h, w: card.w, h: card.h };
              const t = fitAvoiding(l, w, h, cover);
              for (const c of l.cells)
                expect(
                  circleBoxOverlap(
                    {
                      x: c.center.x * t.k + t.x,
                      y: c.center.y * t.k + t.y,
                      r: (c.membrane + MORPH) * t.k,
                    },
                    cover,
                  ),
                  `${at}: ${c.name} under the card`,
                ).toBe(false);
              for (const c of allCircles(l))
                expect(
                  circleBoxOverlap({ x: c.x * t.k + t.x, y: c.y * t.k + t.y, r: c.r * t.k }, cover),
                  `${at}: a circle under the card`,
                ).toBe(false);
            }
      }
  });
});

/** A path's points (a curve's ends and handles), and a point half-way along each curve. */
function pathPoints(d: string) {
  const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const start = { x: n[0]!, y: n[1]! };
  const ends = [start];
  const mids = [];
  let at = start;
  for (let i = 2; i + 5 < n.length; i += 6) {
    const [c1x, c1y, c2x, c2y, x, y] = n.slice(i, i + 6) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    mids.push({
      x: 0.125 * at.x + 0.375 * c1x + 0.375 * c2x + 0.125 * x,
      y: 0.125 * at.y + 0.375 * c1y + 0.375 * c2y + 0.125 * y,
    });
    at = { x, y };
    ends.push(at);
  }
  return { ends, mids, commands: d.replace(/[^MCQZ]/g, '') };
}

describe('the Vitals map in motion', () => {
  const demo = layoutVitals(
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
  );
  const twelve = layoutVitals(
    {
      clusters: Array.from({ length: 12 }, (_, i) =>
        cluster(i, i % 2 ? 'server' : 'kubernetes', i < 4 ? { workloads: i + 1, apps: i % 2 } : {}),
      ),
    },
    TEXT,
  );
  const big = layoutVitals(
    { clusters: [cluster(1, 'kubernetes', { workloads: 40 }, { workloads: 300 })] },
    TEXT,
  );

  it('a membrane morphs between two shapes that stay off what it holds and inside its cell', () => {
    for (const l of [demo, twelve, big])
      for (const c of l.cells) {
        const [a, b] = membraneShapes(c);
        expect(a).not.toBe(b);
        const pa = pathPoints(a);
        const pb = pathPoints(b);
        // The same commands, so the browser can move one into the other.
        expect(pa.commands).toBe(pb.commands);
        expect(pa.commands).toBe(`M${'C'.repeat(8)}Z`);
        // Everything it holds is 22 px in; the cell's bound 12 px out.
        const inner = c.membrane - 22;
        for (const p of [...pa.ends, ...pa.mids, ...pb.ends, ...pb.mids]) {
          const d = Math.hypot(p.x - c.center.x, p.y - c.center.y);
          expect(d).toBeGreaterThan(inner + 4);
          expect(d).toBeLessThan(c.bound);
          expect(Math.abs(d - c.membrane)).toBeLessThanOrEqual(MORPH + 1);
        }
      }
    // Each cell its own shape.
    expect(membraneShapes(twelve.cells[0]!)[0]).not.toBe(
      membraneShapes({ ...twelve.cells[0]!, id: 'another' })[0],
    );
  });

  it('"where it starts" goes in its category\'s cell and covers nothing, nor the card', () => {
    const name = 'stock-sync-with-a-longer-name';
    let placed = 0;
    for (const l of [demo, twelve, big]) {
      const circles = allCircles(l);
      const labels = allLabels(l);
      for (const c of l.cells.filter((x) => x.categories.some((k) => k.things.length)))
        for (const k of c.categories) {
          const card: Box = { x: c.center.x - c.bound, y: c.center.y, w: c.bound, h: c.bound };
          for (const avoid of [[], [card]]) {
            const m = placeStart(l, c, k, name, 'where it starts', avoid);
            if (!m) continue;
            placed++;
            expect(
              Math.hypot(m.circle.x - c.center.x, m.circle.y - c.center.y) + m.circle.r,
            ).toBeLessThanOrEqual(c.membrane);
            for (const lb of [m.name, m.caption]) {
              for (const [x, y] of [
                [lb.box.x, lb.box.y],
                [lb.box.x + lb.box.w, lb.box.y + lb.box.h],
                [lb.box.x, lb.box.y + lb.box.h],
                [lb.box.x + lb.box.w, lb.box.y],
              ])
                expect(Math.hypot(x! - c.center.x, y! - c.center.y)).toBeLessThanOrEqual(
                  c.bound + 1e-6,
                );
              for (const o of circles) expect(circleBoxOverlap(o, lb.box)).toBe(false);
              for (const o of labels) expect(boxesOverlap(o.box, lb.box)).toBe(false);
              for (const b of avoid) expect(boxesOverlap(b, lb.box)).toBe(false);
            }
            expect(boxesOverlap(m.name.box, m.caption.box)).toBe(false);
            for (const o of circles) expect(circlesOverlap(o, m.circle)).toBe(false);
            for (const o of labels) expect(circleBoxOverlap(m.circle, o.box)).toBe(false);
            for (const b of avoid) expect(circleBoxOverlap(m.circle, b)).toBe(false);
          }
        }
    }
    expect(placed).toBeGreaterThan(30);
  });

  it('the "because" line runs edge to edge, its word where it covers nothing', () => {
    let lines = 0;
    for (const l of [demo, twelve, big]) {
      const circles = allCircles(l);
      const labels = allLabels(l);
      for (const c of l.cells) {
        const things = c.categories.flatMap((k) => k.things);
        for (const from of things)
          for (const k of c.categories) {
            const m = placeStart(l, c, k, 'stock-sync', 'where it starts');
            if (!m) continue;
            const line = becauseLine(l, c, from.circle, m.circle, 'because', m)!;
            lines++;
            const n = (line.d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
            expect(line.d).toMatch(/^M[^Q]+Q[^Q]+$/);
            expect(Math.hypot(n[0]! - from.circle.x, n[1]! - from.circle.y)).toBeCloseTo(
              from.circle.r + 3,
              1,
            );
            expect(Math.hypot(n[4]! - m.circle.x, n[5]! - m.circle.y)).toBeCloseTo(
              m.circle.r + 3,
              1,
            );
            expect(line.label.text).toBe('BECAUSE');
            const box = line.label.box;
            const clear =
              circles.every((o) => !circleBoxOverlap(o, box)) &&
              labels.every((o) => !boxesOverlap(o.box, box)) &&
              !circleBoxOverlap(m.circle, box) &&
              !boxesOverlap(m.name.box, box) &&
              !boxesOverlap(m.caption.box, box);
            // Its middle when no spot is clear; that stays rare.
            if (!clear) lines += 1000;
          }
        // A problem and itself: no line.
        if (things[0])
          expect(becauseLine(l, c, things[0].circle, things[0].circle, 'because')).toBeNull();
      }
    }
    expect(lines % 1000).toBeGreaterThan(50);
    // At most one in twenty lines has its word over something.
    expect(Math.floor(lines / 1000)).toBeLessThanOrEqual((lines % 1000) / 20);
  });
});
