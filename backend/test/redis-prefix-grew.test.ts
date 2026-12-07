// SPDX-License-Identifier: AGPL-3.0-only
// The Redis prefix cause says "grew" only when the prefix grew: a prefix that holds all of the
// memory now and two hours ago, with keys without a TTL, read "grew from 100% to 100%".
import { describe, expect, it } from 'vitest';
import { causesOf, type RedisData } from '../src/modules/integrations/pages/redis-page.js';

const T = 1_800_000_000;
function data(share: number, share2h: number | null): RedisData {
  return {
    used: [[T, 99]],
    max: [[T, 100]],
    hit: [],
    evicted: [
      [T - 60, 0],
      [T, 5],
    ],
    commands: [],
    stats: [],
    connected: [],
    blocked: [],
    prefixSeries: [],
    prefixes: [{ prefix: 'cache:', share, share2h, ttl: 0.1, keys: 1000, bytes: 1000 }],
    groups: [],
    clients: [],
    listed: [],
    maxclients: null,
    policy: 'allkeys-lru',
    mainThread: null,
    lastSave: null,
    saveOk: null,
    aof: null,
    aofOk: null,
    primary: true,
    replicasOnline: null,
    replicasKnown: null,
    replicaLag: null,
    linkUp: null,
    bufferRatio: null,
    fit: null,
    slow: [],
    reasons: [],
    now: T * 1000,
  } as unknown as RedisData;
}

describe('Redis prefix cause (1.9.0)', () => {
  it('a prefix at 100% then and now holds the memory: no "two hours ago"', () => {
    const c = causesOf(data(1, 1)).find((x) => x.id === 'prefix')!;
    expect(c.text.key).toMatch(/\.causes\.prefix\.textNow$/);
    expect(c.text.values?.from).toBeNull();
  });
  it('a prefix that grew 5 points or more says from what', () => {
    const c = causesOf(data(0.6, 0.4)).find((x) => x.id === 'prefix')!;
    expect(c.text.key).toMatch(/\.causes\.prefix\.text$/);
    expect(c.text.values?.from).toBe(40);
  });
});
