// SPDX-License-Identifier: AGPL-3.0-only
// The status page's script (ADR-290, slice 3): when a snapshot is stale, so a copy a cache
// serves while our server is down never claims all is well; and its "Updated … ago".
import { describe, expect, it } from 'vitest';
import { STALE_AFTER_MS, ago, staleSince } from '../assets/status/status.js';

describe('the status page script', () => {
  const at = Date.UTC(2026, 11, 15, 14, 2);
  it('calls a snapshot stale only after five minutes', () => {
    expect(STALE_AFTER_MS).toBe(5 * 60_000);
    expect(staleSince(at, at)).toBeNull();
    expect(staleSince(at, at + 60_000)).toBeNull();
    expect(staleSince(at, at + STALE_AFTER_MS)).toBeNull();
    expect(staleSince(at, at + STALE_AFTER_MS + 1)).toBe(at);
    expect(staleSince(at, at + 86_400_000)).toBe(at);
    // A visitor's clock behind ours: not stale.
    expect(staleSince(at, at - 3_600_000)).toBeNull();
    // Another threshold, and nonsense in: never stale.
    expect(staleSince(at, at + 61_000, 60_000)).toBe(at);
    expect(staleSince(Number.NaN, at)).toBeNull();
  });

  it('says how long ago', () => {
    expect(ago(at, at + 20_000)).toBe('20 seconds ago');
    expect(ago(at, at + 1_000)).toBe('1 second ago');
    expect(ago(at, at + 4 * 60_000)).toBe('4 minutes ago');
    expect(ago(at, at + 2 * 3_600_000)).toBe('2 hours ago');
    expect(ago(at, at + 3 * 86_400_000)).toBe('3 days ago');
    expect(ago(at, at - 5_000)).toBe('0 seconds ago');
  });
});
