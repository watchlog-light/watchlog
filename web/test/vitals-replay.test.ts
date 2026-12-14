// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' replay (1.14.0, step 3): the day's alerts as spans, the map at a moment (what had a
// problem then, each cell's counts, a signature that changes only when they do), one layout for
// the whole day that keeps the layout's rules and room for every moment's words, nothing made
// up (today's problems without an alert are not in the past, other clusters are dropped), and
// the selection that follows the newest problem.
import type { AllClustersReplay, ReplayEpisode } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { EXAMPLE } from '@/lib/all-clusters-example';
import {
  allCircles,
  allLabels,
  boxesOverlap,
  circleBoxOverlap,
  circlesOverlap,
  layoutVitals,
  textWidth,
  type LayoutText,
} from '@/lib/vitals-layout';
import {
  cellStatusAt,
  frameAt,
  indexReplay,
  newestOpen,
  replayData,
  replayId,
  replayPulse,
  replayTime,
} from '@/lib/vitals-replay';

const H = 3_600_000;
const TO = Date.parse('2026-12-14T12:00:00Z');
const FROM = TO - 24 * H;
const [PROD, STAGING, OFFICE] = EXAMPLE.clusters.map((c) => ({
  id: c.id,
  name: c.name,
  kind: c.kind,
}));
type Subject = ReplayEpisode['subjects'][number];
const sub = (
  cluster: typeof PROD,
  kind: Subject['kind'],
  name: string,
  namespace: string | null = null,
): Subject => ({ kind, name, namespace, id: null, type: null, cluster: cluster! });

let seq = 0;
function ep(
  subjects: Subject[],
  fromH: number,
  toH: number | null,
  severity: 'critical' | 'warning' = 'warning',
  cluster = subjects[0]?.cluster ?? PROD!,
): ReplayEpisode {
  seq += 1;
  return {
    alertId: `a${seq}`,
    cluster,
    subjects,
    severity,
    title: `alert ${seq}`,
    from: new Date(FROM + fromH * H).toISOString(),
    to: toH === null ? null : new Date(FROM + toH * H).toISOString(),
  };
}

const api = sub(PROD, 'workload', 'payments', 'shop');
const node = sub(PROD, 'node', 'node-a');
const invoices = sub(OFFICE, 'unit', 'invoices.service', 'web-01');
const db = sub(STAGING, 'application', 'shop/postgres');
/** The day, as the backend answers it: the newest first. */
const EPISODES = [
  ep([node], 22, null, 'critical'), // still open
  ep([invoices], 15, 16),
  ep([api], 10, 14),
  ep([api], 8, 9, 'critical'),
  ep([], 6, 7, 'critical', STAGING), // names nothing with a page
  ep([db], -3, 2), // began before the window
  ep([sub({ id: 'gone', name: 'gone', kind: 'kubernetes' }, 'workload', 'x', 'y')], 5, 6),
].map((e) => e);
const REPLAY: AllClustersReplay = {
  from: new Date(FROM).toISOString(),
  to: new Date(TO).toISOString(),
  episodes: EPISODES,
  truncated: false,
};
const ix = () =>
  indexReplay(
    REPLAY,
    EXAMPLE.clusters.map((c) => c.id),
  );
const at = (h: number) => FROM + h * H;

describe("Vitals' replay: the day and its moments", () => {
  it("keeps today's clusters, one thing per subject with its worst, the spans in time order", () => {
    const i = ix();
    expect(i.from).toBe(FROM);
    expect(i.to).toBe(TO);
    expect([...i.things.keys()].sort()).toEqual([api, node, invoices, db].map(replayId).sort());
    expect(i.things.get(replayId(api))).toMatchObject({ worst: 'critical' });
    expect(i.things.get(replayId(api))!.episodes.map((e) => e.title)).toHaveLength(2);
    expect(i.spans.map((s) => s.from)).toEqual(
      [...i.spans.map((s) => s.from)].sort((a, b) => a - b),
    );
    expect(i.spans.some((s) => s.cluster === 'gone')).toBe(false);
    expect(i.spans.at(-1)!.to).toBe(Infinity);
  });

  it('a moment: what had a problem then and each cell counted, nothing else', () => {
    const i = ix();
    // 01:00 into the day: only the database, from before the window.
    expect(frameAt(i, at(1))).toMatchObject({
      status: { [replayId(db)]: 'warning' },
      cells: { [STAGING!.id]: { critical: 0, warning: 1 } },
      open: 1,
    });
    // 06:30: the alert that names nothing counts in its cell, but has no circle.
    const six = frameAt(i, at(6.5));
    expect(six.status).toEqual({});
    expect(six.cells[STAGING!.id]).toEqual({ critical: 1, warning: 0 });
    expect(six.open).toBe(1);
    // 08:30 api critical; 11:00 api warning; 14:00 it resolved (the end is not in it).
    expect(frameAt(i, at(8.5)).status).toEqual({ [replayId(api)]: 'critical' });
    expect(frameAt(i, at(11)).status).toEqual({ [replayId(api)]: 'warning' });
    expect(frameAt(i, at(14)).open).toBe(0);
    // Now: the node is still open.
    expect(frameAt(i, TO)).toMatchObject({
      status: { [replayId(node)]: 'critical' },
      cells: { [PROD!.id]: { critical: 1, warning: 0 } },
    });
  });

  it('the signature changes only when what the map shows does', () => {
    const i = ix();
    expect(frameAt(i, at(10.1)).sig).toBe(frameAt(i, at(13.9)).sig);
    expect(frameAt(i, at(9.9)).sig).not.toBe(frameAt(i, at(10.1)).sig);
    expect(frameAt(i, at(3)).sig).toBe(frameAt(i, at(4.5)).sig);
  });

  it('the selection follows the newest problem open then, else none', () => {
    const i = ix();
    expect(newestOpen(i, at(11))).toBe(replayId(api));
    expect(newestOpen(i, at(23))).toBe(replayId(node));
    expect(newestOpen(i, at(4))).toBeNull();
    expect(newestOpen(i, at(6.5))).toBeNull(); // the one open names nothing
  });

  it('the pulse: in each 10 minutes, the things with a problem, red when one was critical', () => {
    const p = replayPulse(ix());
    expect(p).toHaveLength(144);
    const slice = (h: number) => p[Math.floor(h * 6)]!;
    expect(slice(1)).toEqual({ critical: 0, warning: 1 }); // the database, from before the window
    expect(slice(2)).toEqual({ critical: 0, warning: 0 }); // it resolved at 02:00 exactly
    expect(slice(6)).toEqual({ critical: 1, warning: 0 }); // the alert that names nothing
    expect(slice(8.5)).toEqual({ critical: 1, warning: 0 });
    expect(slice(11)).toEqual({ critical: 0, warning: 1 });
    expect(slice(23.9)).toEqual({ critical: 1, warning: 0 }); // the node, still open
    expect(p.filter((x) => x.critical + x.warning).length).toBe(6 * 2 + 6 + 6 + 6 * 4 + 6 + 6 * 2);
    // A thing counts once in a slice, at its worst there.
    const both = indexReplay(
      { ...REPLAY, episodes: [ep([api], 3, 3.1, 'critical'), ep([api], 3, 3.1, 'warning')] },
      [PROD!.id],
    );
    expect(replayPulse(both)[18]).toEqual({ critical: 1, warning: 0 });
  });

  it('a cell then: critical or warning by its counts, "waiting" stays, else healthy', () => {
    expect(cellStatusAt({ status: 'healthy' }, { critical: 1, warning: 2 })).toBe('critical');
    expect(cellStatusAt({ status: 'critical' }, { critical: 0, warning: 2 })).toBe('warning');
    expect(cellStatusAt({ status: 'critical' }, undefined)).toBe('healthy');
    expect(cellStatusAt({ status: 'waiting' }, undefined)).toBe('waiting');
  });

  it('times: "14:05" today, "Yesterday 14:05" the day before', () => {
    const y = (time: string) => `Yesterday ${time}`;
    const now = new Date(2026, 11, 14, 12, 0).getTime();
    expect(replayTime(new Date(2026, 11, 14, 9, 5).getTime(), now, 'en-GB', y)).toBe('09:05');
    expect(replayTime(new Date(2026, 11, 13, 14, 5).getTime(), now, 'en-GB', y)).toBe(
      'Yesterday 14:05',
    );
  });
});

const TEXT: LayoutText = {
  rootTitle: 'Everything you run',
  rootSub: '6 clusters and fleets · 4 open problems',
  cellSub: (c) =>
    c.status === 'waiting'
      ? 'Waiting for data'
      : c.problems.critical || c.problems.warning
        ? [
            ...(c.problems.critical ? [`${c.problems.critical} critical`] : []),
            ...(c.problems.warning ? [`${c.problems.warning} warning`] : []),
          ].join(' · ')
        : 'Healthy',
  category: (n) => n[0]!.toUpperCase() + n.slice(1),
  more: (n) => `${n} more`,
};

describe("Vitals' replay: the day's map", () => {
  it("names every thing of the day at its worst, today's other problems left out", () => {
    const data = replayData(EXAMPLE, ix(), false);
    expect(data.problems).toEqual([]);
    expect(data.totals.problems).toBe(4);
    const prod = data.clusters.find((c) => c.id === PROD!.id)!;
    expect(prod.tiles.workloads.items.map((i) => [i.subject.name, i.status, i.problemId])).toEqual([
      ['payments', 'critical', replayId(api)],
    ]);
    expect(prod.tiles.workloads.items[0]!.problem).toBe(
      ix().things.get(replayId(api))!.episodes[0]!.title,
    );
    expect(prod.tiles.hosts.items.map((i) => i.subject.name)).toEqual(['node-a']);
    // Today's total stays (the dots), never under what the day names.
    expect(prod.tiles.workloads.total).toBe(EXAMPLE.clusters[0]!.tiles.workloads.total);
    // Today's problems with no alert of the day are not in it.
    const live = EXAMPLE.clusters[0]!.tiles.workloads.items.filter((i) => i.status !== 'healthy');
    expect(live.length).toBeGreaterThan(0);
    for (const i of live)
      expect(prod.tiles.workloads.items.some((x) => x.subject.name === i.subject.name)).toBe(false);
    // The most each severity had: the room the words under the nucleus need.
    expect(prod.problems).toEqual({ critical: 2, warning: 1 });
    expect(prod.status).toBe('critical');
    const edge = data.clusters.find((c) => c.name === 'eu-edge')!;
    expect(edge.problems).toEqual({ critical: 0, warning: 0 });
    expect(edge.status).toBe('healthy');
  });

  it('in Everything, the healthy ones today names are drawn too', () => {
    const data = replayData(EXAMPLE, ix(), true);
    const prod = data.clusters.find((c) => c.id === PROD!.id)!;
    const healthy = EXAMPLE.clusters[0]!.tiles.workloads.items.filter(
      (i) => i.status === 'healthy',
    );
    for (const h of healthy)
      expect(
        prod.tiles.workloads.items.find((i) => i.subject.name === h.subject.name)?.status,
      ).toBe('healthy');
  });

  it('one layout for the day keeps the rules, and every moment fits its words', () => {
    const data = replayData(EXAMPLE, ix(), false);
    const l = layoutVitals(data, TEXT);
    for (const [k, a] of l.cells.entries())
      for (const b of l.cells.slice(k + 1))
        expect(circlesOverlap({ ...a.center, r: a.bound }, { ...b.center, r: b.bound })).toBe(
          false,
        );
    const circles = allCircles(l);
    const labels = allLabels(l);
    for (const lb of labels)
      for (const c of circles) expect(circleBoxOverlap(c, lb.box)).toBe(false);
    for (const [k, a] of labels.entries())
      for (const b of labels.slice(k + 1)) expect(boxesOverlap(a.box, b.box)).toBe(false);
    // Every named thing of the day has its circle, sized as a problem.
    const named = l.cells.flatMap((c) => c.categories.flatMap((k) => k.things));
    expect(named.map((t) => t.problemId).sort()).toEqual([...ix().things.keys()].sort());
    // At every 5 minutes of the day, the words under each nucleus fit the room kept for them.
    const i = ix();
    for (let t = FROM; t <= TO; t += 5 * 60_000) {
      const f = frameAt(i, t);
      for (const c of l.cells) {
        const row = data.clusters.find((x) => x.id === c.id)!;
        const counts = f.cells[c.id] ?? { critical: 0, warning: 0 };
        const words = TEXT.cellSub({
          ...row,
          status: cellStatusAt(row, counts),
          problems: counts,
        })!;
        expect(textWidth(words, 'sans', 12)).toBeLessThanOrEqual(c.sub!.box.w + 1e-6);
      }
    }
  });
});
