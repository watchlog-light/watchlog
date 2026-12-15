// SPDX-License-Identifier: AGPL-3.0-only
// Types of the status page's script (status.js), for its unit test.
export const STALE_AFTER_MS: number;
export function staleSince(generatedAt: number, now: number, staleAfterMs?: number): number | null;
export function ago(at: number, now: number): string;
