// SPDX-License-Identifier: AGPL-3.0-only
// Where to look when no cause is proven (ADR-338): what broke in the same minutes and the last
// change before it, on a cluster and on a server. Leads only: nothing here may become a cause.
import { describe, expect, it } from 'vitest';
import { aroundOf } from '../src/modules/causes/around.js';
import type { EvAlert, Evidence, Reader } from '../src/modules/causes/evidence.js';
import { ApiReadError } from '../src/modules/mcp/reader.js';
import { evidence } from './support/causes.js';

const AT = Date.parse('2026-12-27T10:00:00Z');
const at = (minutes: number) => new Date(AT + minutes * 60_000).toISOString();
const alert = (id: string, minutes: number, labels: Record<string, string>, over = {}) => ({
  id,
  title: `${Object.values(labels).at(-1)} broke`,
  state: 'firing',
  severity: 'critical',
  rule: { id: 'r', key: 'k', name: 'Keeps restarting' },
  labels,
  startedAt: at(minutes),
  firedAt: at(minutes),
  resolvedAt: null,
  ...over,
});
const own = alert('own', 0, { namespace: 'shop', pod: 'orders-1' }) as EvAlert;

function reader(o: { firing?: object[]; history?: object[]; markers?: object[]; down?: string }) {
  const asked: [string, object][] = [];
  const r: Reader = {
    get<T>(path: string, query: Record<string, unknown> = {}) {
      asked.push([path, query]);
      if (o.down && path.includes(o.down))
        return Promise.reject(new ApiReadError(502, 'metrics down'));
      return Promise.resolve(
        (path === '/alerts'
          ? { alerts: (query.view === 'history' ? o.history : o.firing) ?? [] }
          : { markers: o.markers ?? [] }) as T,
      );
    },
  };
  return { r, asked };
}
const ev = (patch?: (e: Evidence) => void) =>
  evidence('kube-workload-crash', (e) => {
    e.symptomAt = at(0);
    e.ownTargets = ['Deployment/shop/orders'];
    patch?.(e);
  });
const change = (minutes: number, kind = 'image') => ({
  kind,
  target: 'Deployment/shop/orders',
  namespace: 'shop',
  details: { from: 'orders:1', to: 'orders:2' },
  ts: at(minutes),
});

describe('what broke at the same time', () => {
  it('names other things from 10 minutes before to 2 after, beside it first, three at most', async () => {
    const { r } = reader({
      firing: [
        own,
        alert('late', 3, { namespace: 'shop', pod: 'late' }),
        alert('early', -11, { namespace: 'shop', pod: 'early' }),
        alert('far', -1, { namespace: 'other', pod: 'far' }),
        alert('redis', -2, { namespace: 'shop', pod: 'redis-0' }),
        // The same thing again, under another rule.
        alert('redis2', -1.5, { namespace: 'shop', pod: 'redis-0' }),
        alert('mine', -1, { namespace: 'shop', pod: 'orders-1' }),
        // Held under this one: it follows from it.
        alert('held', 1, { namespace: 'shop', pod: 'web' }, { heldBy: 'own' }),
      ],
      history: [
        alert('over', -5, { namespace: 'shop', pod: 'cache' }, { state: 'resolved' }),
        alert('far2', -4, { namespace: 'other', pod: 'far2' }, { state: 'resolved' }),
      ],
    });
    const a = await aroundOf(r, ev(), own);
    expect(a!.broke!.map((b) => b.alertId)).toEqual(['redis2', 'over', 'far']);
    expect(a!.broke![0]).toEqual({
      alertId: 'redis2',
      title: 'redis-0 broke',
      name: 'shop/redis-0',
      rule: 'Keeps restarting',
      at: at(-1.5),
    });
  });
  it('says none only when it could look', async () => {
    expect((await aroundOf(reader({}).r, ev(), own))!.broke).toEqual([]);
    expect((await aroundOf(reader({ down: '/alerts' }).r, ev(), own))!.broke).toBeNull();
  });
});

describe('the last change before it', () => {
  it('is the newest one before it, in the last six hours', async () => {
    const { r, asked } = reader({ markers: [change(-200), change(-90, 'rollout'), change(5)] });
    const a = await aroundOf(r, ev(), own);
    expect(a!.change).toMatchObject({ code: 'rolled_out', at: at(-90) });
    expect(a!.hours).toBe(6);
    expect(asked.find(([p]) => p.includes('change-markers'))![1]).toEqual({
      from: (AT - 6 * 3600_000) / 1000,
      to: AT / 1000,
      target: 'Deployment/shop/orders',
    });
  });
  it('is null when none was seen, a scale up is none, and left out when it is not known', async () => {
    expect((await aroundOf(reader({ markers: [change(-9, 'scale')] }).r, ev(), own))!.change).toBe(
      null,
    );
    expect(await aroundOf(reader({ down: 'change-markers' }).r, ev(), own)).not.toHaveProperty(
      'change',
    );
    expect(
      await aroundOf(
        reader({}).r,
        ev((e) => (e.ownTargets = [])),
        own,
      ),
    ).not.toHaveProperty('change');
  });
  it("on a server it is the service's new release", async () => {
    const unit = (releaseAt: number | null) =>
      ev((e) => {
        e.unit = {
          source: 'service',
          name: 'orders.service',
          host: 'app-1',
          releaseAt: releaseAt === null ? null : AT / 1000 + releaseAt * 60,
        } as Evidence['unit'];
      });
    expect((await aroundOf(reader({}).r, unit(-30), own))!.change).toMatchObject({
      object: { ref: 'app-1', name: 'orders.service' },
      code: 'executable_changed',
      at: at(-30),
    });
    expect((await aroundOf(reader({}).r, unit(null), own))!.change).toBeNull();
    expect((await aroundOf(reader({}).r, unit(-7 * 60), own))!.change).toBeNull();
    // Replaced again since: what came before isn't known.
    expect(await aroundOf(reader({}).r, unit(10), own)).not.toHaveProperty('change');
  });
});
