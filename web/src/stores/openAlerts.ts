// SPDX-License-Identifier: AGPL-3.0-only
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';
import type { AlertsSummary } from '@/lib/quiet-alerts';

// The Everything scope's Alerts count (1.15.0): the alerts firing now in the whole
// organisation, Uptime's included, as the Alerts page's "Open now" tile says it. It reads
// GET /alerts/summary (counts only, no list), again after 30 s.
const FRESH_MS = 30_000;

export const useOpenAlertsStore = defineStore('openAlerts', () => {
  const count = ref<number | null>(null);
  let readAt = 0;
  let pending: Promise<number> | null = null;

  /** The firing alerts across the organisation, read again when older than 30 s. */
  function ensure(): Promise<number> {
    if (count.value !== null && Date.now() - readAt < FRESH_MS) return Promise.resolve(count.value);
    pending ??= api<Pick<AlertsSummary, 'openNow'>>('/alerts/summary')
      .then((s) => {
        count.value = s.openNow;
        readAt = Date.now();
        return s.openNow;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  function reset() {
    count.value = null;
    readAt = 0;
  }

  return { count, ensure, reset };
});
