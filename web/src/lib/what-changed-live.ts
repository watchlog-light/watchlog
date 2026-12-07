// SPDX-License-Identifier: AGPL-3.0-only
// What changed's live read (0.14.0, ADR-231): how long ago the anomaly-worker last checked, for
// the header's "checked 12 s ago". The metrics themselves are shown by what-changed-gauge.ts.
/** "checked 12 s ago" from the worker's last minute and the clock. */
export function checkedAgo(scoredAt: string | null, nowMs: number): number | null {
  if (!scoredAt) return null;
  return Math.max(0, Math.round((nowMs - Date.parse(scoredAt)) / 1000));
}
