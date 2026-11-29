// SPDX-License-Identifier: AGPL-3.0-only
// Redis's command latency histogram shows its last 12 buckets; the first of them holds every
// call up to its edge, so the shares still add up to the whole (1.4.4).
import { describe, expect, it } from 'vitest';
import { lastTwelve } from '../src/modules/integrations/pages/redis-deep.js';

describe('the last twelve buckets', () => {
  it('folds the buckets below them into the first', () => {
    // 15 edges, cumulative: most calls under the first three edges.
    const cum = [500, 700, 750, 800, 820, 830, 840, 850, 860, 870, 880, 890, 900, 950, 1000];
    const sorted = cum.map((n) => ({ n }));
    const total = 1000;
    const hist = cum.map((n, i) => {
      const d = n - (cum[i - 1] ?? 0);
      return { label: `e${i}`, count: d, share: d / total };
    });
    const kept = lastTwelve(hist, sorted, total);
    expect(kept).toHaveLength(12);
    expect(kept[0]).toMatchObject({ label: 'e3', count: 800, share: 0.8 });
    expect(kept.reduce((a, b) => a + b.share, 0)).toBeCloseTo(1, 10);
    expect(kept.reduce((a, b) => a + b.count, 0)).toBe(1000);
  });
  it('keeps twelve or fewer as they are', () => {
    const hist = [{ label: 'a', count: 1, share: 1 }];
    expect(lastTwelve(hist, [{ n: 1 }], 1)).toBe(hist);
  });
});
