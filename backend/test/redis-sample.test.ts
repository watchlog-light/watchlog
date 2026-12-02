// SPDX-License-Identifier: AGPL-3.0-only
// WatchLog's key sample among Redis's commands: its MEMORY USAGE, TYPE, PTTL and SCAN calls
// are one row of their own, taken out of the commands, so the application's read as its own.
import { describe, expect, it } from 'vitest';
import { SAMPLE, timeShares } from '../src/modules/integrations/pages/redis-page.js';

const stat = (command: string, calls: number, mean: number) => ({
  command,
  calls,
  mean,
  p50: null,
  p99: null,
  p999: null,
  failed: 0,
});

describe('Redis key sample', () => {
  // As the demo recorded: 27/s names sampled, the application's TYPE calls on top.
  const stats = [
    stat('memory|usage', 27, 40e-6),
    stat('type', 30, 2e-6),
    stat('pttl', 27, 2e-6),
    stat('scan', 0.3, 5e-3),
    stat('set', 130, 29e-6),
    stat('get', 167, 12e-6),
  ];

  it('is one row with its calls and time, taken out of the commands it sends', () => {
    const s = timeShares(stats);
    const own = s.find((x) => x.command === SAMPLE)!;
    expect(own.calls).toBeCloseTo(27 + 27 + 27 + 0.27, 6);
    expect(own.time).toBeCloseTo(27 * 40e-6 + 27 * 2e-6 + 27 * 2e-6 + 0.27 * 5e-3, 9);
    expect(s.find((x) => x.command === 'memory|usage')).toBeUndefined();
    expect(s.find((x) => x.command === 'pttl')).toBeUndefined();
    // The application's own TYPE and SCAN calls stay theirs.
    expect(s.find((x) => x.command === 'type')!.calls).toBeCloseTo(3, 6);
    expect(s.find((x) => x.command === 'scan')!.calls).toBeCloseTo(0.03, 6);
    // Shares still add up to all of Redis's command time.
    expect(s.reduce((a, x) => a + x.share, 0)).toBeCloseTo(1, 9);
  });

  it('is absent where nothing was sampled', () => {
    const s = timeShares([stat('type', 5, 2e-6), stat('get', 10, 1e-5)]);
    expect(s.map((x) => x.command)).toEqual(['get', 'type']);
  });
});
