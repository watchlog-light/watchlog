// SPDX-License-Identifier: AGPL-3.0-only
import type { EgressNew } from '@watchlog/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';

// The navigation's "N new" beside Egress (ADR-188, ADR-367): new places of the last 24 hours
// that wait for an answer, per cluster, the same number as the Egress page's heading. The page
// sets it on every load of the day's map; the sidebar reads it once per selected cluster. A
// failed read leaves no count (the page says what failed).
export const useEgressStore = defineStore('egress', () => {
  const newCount = ref<Record<string, number>>({});
  const asked = new Set<string>();

  function set(clusterId: string, n: number) {
    newCount.value = { ...newCount.value, [clusterId]: n };
  }

  async function load(clusterId: string) {
    if (asked.has(clusterId)) return;
    asked.add(clusterId);
    try {
      const res = await api<EgressNew>(`/egress/new?cluster=${encodeURIComponent(clusterId)}`);
      set(clusterId, res.new);
    } catch {
      asked.delete(clusterId);
    }
  }

  function reset() {
    newCount.value = {};
    asked.clear();
  }

  return { newCount, set, load, reset };
});
