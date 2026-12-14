// SPDX-License-Identifier: AGPL-3.0-only
// Features that are built but not shipped: off unless the build turns them on. Read when a page
// is set up (not when this module loads), so a test can turn one on.

/**
 * Vitals' replay of the last 24 hours (built in 1.14.0, not shipped: ADR-288). Off: the page
 * draws no replay bar and never asks for GET /overview/all/replay. On with
 * VITE_VITALS_REPLAY=1 at build time.
 */
export const vitalsReplay = (): boolean => import.meta.env.VITE_VITALS_REPLAY === '1';
