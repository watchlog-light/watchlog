// SPDX-License-Identifier: AGPL-3.0-only
// The service map's opening view (ADR-330): everything when names stay readable, else a readable
// size from the connections that need attention, no node cut at the frame's edge.
import { describe, expect, it } from 'vitest';
import { READ_K, computeLayout, type LayoutEdge, type LayoutNode } from '@/lib/servicemap-layout';
import { fitView, openingView, type Mark, type View } from '@/lib/servicemap-view';

const mark = (p: { x: number; y: number }): Mark => ({ ...p, half: 50, up: 30, down: 46 });
const box = (m: Mark, v: View) => ({
  x0: (m.x - m.half) * v.k + v.tx,
  x1: (m.x + m.half) * v.k + v.tx,
  y0: (m.y - m.up) * v.k + v.ty,
  y1: (m.y + m.down) * v.k + v.ty,
});
const inside = (m: Mark, v: View, f: { w: number; h: number }) => {
  const b = box(m, v);
  return b.x0 >= 0 && b.x1 <= f.w && b.y0 >= 0 && b.y1 <= f.h;
};
const outside = (m: Mark, v: View, f: { w: number; h: number }) => {
  const b = box(m, v);
  return b.x1 <= 0 || b.x0 >= f.w || b.y1 <= 0 || b.y0 >= f.h;
};

// As the live demo: a shop of 23 services, a few single ones round it, api answering nobody.
const nodes: LayoutNode[] = [
  ...Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, group: 'ns:shop' })),
  { id: 'frontend', group: 'ns:shop' },
  { id: 'api', group: 'ns:shop' },
  { id: 'loadgen', group: 'ns:shop' },
  { id: 'traefik', group: 'ns:traefik' },
  { id: 'nginx', group: 'ns:ingress' },
  { id: 'dns1', group: 'ns:kube-system' },
  { id: 'dns2', group: 'ns:kube-system' },
];
const edges: LayoutEdge[] = [
  { source: 'loadgen', target: 'traefik' },
  { source: 'traefik', target: 'api' },
  { source: 'frontend', target: 'api' },
  { source: 'nginx', target: 'frontend' },
];

describe('service map opening view', () => {
  it.each([
    ['1440', { w: 512, h: 684 }],
    ['1440 with the guide', { w: 758, h: 590 }],
    ['390', { w: 358, h: 517 }],
  ])('%s: readable, the failing service whole, no node cut', (_, frame) => {
    const layout = computeLayout(nodes, edges, frame);
    const marks = nodes.map((n) => mark(layout[n.id]!));
    const ends = (a: string, b: string) => [mark(layout[b]!), mark(layout[a]!)];
    const v = openingView(marks, [ends('frontend', 'api'), ends('traefik', 'api')], frame);
    expect(v.k).toBeGreaterThanOrEqual(READ_K);
    expect(inside(mark(layout.api!), v, frame)).toBe(true);
    expect(marks.filter((m) => !inside(m, v, frame) && !outside(m, v, frame))).toEqual([]);
    // "Fit to screen" still shows all of it.
    expect(marks.every((m) => inside(m, fitView(marks, frame), frame))).toBe(true);
  });

  it('shows all of a small map', () => {
    const marks = [mark({ x: 0, y: 0 }), mark({ x: 200, y: 0 })];
    const frame = { w: 900, h: 600 };
    expect(openingView(marks, [], frame)).toEqual(fitView(marks, frame));
  });
});
