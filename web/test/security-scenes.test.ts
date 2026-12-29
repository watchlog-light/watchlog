// SPDX-License-Identifier: AGPL-3.0-only
// The four scenes' pure functions (securityScenes.ts, SPEC §4.20, ADR-359). Nothing here is
// invented: a door comes from a lane, a login mark only from a flagged login with a time, an
// hour's dots are scaled so the wall never grows past the drawing, and a container's reach is only
// the power the stored findings prove — never a clean count a cluster's answer can't back.
import type { SecurityAnswer } from '@watchlog/api-types';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import { rowsFor, speaker } from '@/lib/security';
import {
  doorDetail,
  doorsOf,
  marksOf,
  orbScene,
  reachDetail,
  reachOf,
  wallOf,
} from '@/lib/securityScenes';
import kubernetes from './fixtures/security/kubernetes.json';
import servers from './fixtures/security/servers.json';

const FLEET = servers as unknown as SecurityAnswer;
const KUBE = kubernetes as unknown as SecurityAnswer;
const NOW = Date.parse(FLEET.lookedAt!) + 20_000;
const t = createAppI18n().global.t as (k: string, v?: object, n?: number) => string;
const s = speaker(t, NOW);

describe('the doors', () => {
  it('a door for each lane, the worst first, and one just closed is green not grey', () => {
    const doors = doorsOf(s, FLEET, null, {}, new Set());
    expect(doors).toHaveLength(FLEET.lanes.length);
    const order = ['fix', 'web', 'open', 'shut'];
    const ranks = doors.map((d) => order.indexOf(d.kind)).filter((i) => i >= 0);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    const fix = doors.find((d) => d.kind === 'fix')!;
    const done = doorsOf(s, FLEET, null, {}, new Set([fix.id]));
    expect(done.find((d) => d.id === fix.id)!.kind).toBe('done');
  });

  it('the side box asks to close a door, and names the finding behind it', () => {
    const doors = doorsOf(s, FLEET, null, {}, new Set());
    const fix = doors.find((d) => d.kind === 'fix' && d.why)!;
    const detail = doorDetail(s, fix, rowsFor(FLEET));
    expect(detail.ask).toBe('How to close it');
    expect(detail.row).toBeTruthy();
  });
});

describe('the sphere', () => {
  it('lights a hole only where a real connection came, never otherwise', () => {
    const doors = doorsOf(s, FLEET, null, {}, new Set());
    expect(orbScene(s, FLEET, doors, {}).anyLight).toBe(false);
    const d0 = doors[0]!;
    const lit = orbScene(s, FLEET, doors, { [d0.id]: { public: 3, private: 0 } });
    expect(lit.anyLight).toBe(true);
    expect(lit.holes.find((h) => h.laneId === d0.id)!.lit).toBe(3);
    expect(lit.machines).toBeLessThanOrEqual(5);
  });
});

describe('the login wall', () => {
  it('one dot stands for more as the tries grow, so the wall never passes the drawing', () => {
    const hours = new Array<number | null>(24).fill(2);
    hours[5] = 100_000;
    hours[6] = null;
    const wall = wallOf(s, hours, NOW);
    const dots = (i: number) => (wall.columns[i]!.d.match(/M/g) ?? []).length;
    expect(Math.max(...wall.columns.map((_, i) => dots(i)))).toBeLessThanOrEqual(60);
    expect(wall.perDot).toBe(5000);
    expect(wall.columns[6]!.gap).toBe(true);
    expect(dots(6)).toBe(0);
    expect(wall.total).toBe(100_000 + 22 * 2); // one 2 became 100000, one became a gap
  });

  it('a mark only for a flagged login with a time, never for an ordinary one', () => {
    const marks = marksOf(s, FLEET, NOW);
    expect(marks.every((m) => m.kind === 'ask')).toBe(true);
    const codes = marks.map((m) => m.finding?.code);
    expect(codes).toContain('login_new_network'); // odd, has a time
    expect(codes).not.toContain('ssh_key_new'); // odd, but no time: not a mark
  });
});

describe('the containers', () => {
  it('on a fleet: a hexagon per risky machine, worst first, the rest counted clean', () => {
    const r = reachOf(s, FLEET);
    expect(r.side).toBe('servers');
    // Both container findings sit on web-1, so they are one hexagon and the worst reach wins.
    expect(r.cells.map((c) => c.id)).toEqual(['web-1']);
    expect(r.cells[0]!.reach).toBe('machine');
    expect(r.clear).toBe(FLEET.machines.filter((m) => !m.blind && m.node !== 'web-1').length);
    expect(reachDetail(s, r.cells[0]!, rowsFor(FLEET)).ask).toBe('How to take it away');
  });

  it('in a cluster: a new cluster-admin reaches everything, and no clean count is claimed', () => {
    const r = reachOf(s, KUBE);
    expect(r.side).toBe('kubernetes');
    expect(r.clear).toBe(0);
    expect(r.cells.some((c) => c.reach === 'cluster')).toBe(true);
    expect(r.cells.find((c) => c.finding.code === 'container_privileged')?.reach).toBe('machine');
  });

  it('a big fleet: at most seven hexagons, the rest behind a "+N" chip', () => {
    const big = {
      side: 'servers' as const,
      machines: Array.from({ length: 300 }, (_, i) => ({ node: `n${i}` })),
      findings: Array.from({ length: 12 }, (_, i) => ({
        code: 'container_privileged',
        level: 'fix',
        facts: { node: `n${i}`, name: 'x' },
      })),
      checks: [{ code: 'container_privileged', area: 'containers', state: 'found' }],
    } as unknown as SecurityAnswer;
    const r = reachOf(s, big);
    expect(r.cells).toHaveLength(7);
    expect(r.overflow).toHaveLength(5);
    expect(r.clear).toBe(288);
  });
});
