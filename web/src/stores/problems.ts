// SPDX-License-Identifier: AGPL-3.0-only
import type { ClusterProblems } from '@watchlog/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';

// The selected cluster's open problems (1.12.0, ADR-278). The sidebar's count reads
// GET /problems without causes (database reads only), again after 30 s and on every page; the
// Problems page reads the list with causes, and its answer refreshes the count too.
const FRESH_MS = 30_000;

export const useProblemsStore = defineStore('problems', () => {
  const count = ref<number | null>(null);
  const countFor = ref<string | null>(null);
  let countAt = 0;

  function setCount(clusterId: string, res: ClusterProblems) {
    count.value = res.problems.items.length;
    countFor.value = clusterId;
    countAt = Date.now();
  }

  async function loadCount(clusterId: string, force = false): Promise<number> {
    if (!force && count.value !== null && countFor.value === clusterId)
      if (Date.now() - countAt < FRESH_MS) return count.value;
    const res = await api<ClusterProblems>(
      `/problems?cluster=${encodeURIComponent(clusterId)}&causes=0`,
    );
    setCount(clusterId, res);
    return res.problems.items.length;
  }

  /** The list with each problem's cause, for the Problems page. */
  async function load(clusterId: string): Promise<ClusterProblems> {
    const res = await api<ClusterProblems>(`/problems?cluster=${encodeURIComponent(clusterId)}`);
    setCount(clusterId, res);
    return res;
  }

  function reset() {
    count.value = null;
    countFor.value = null;
    countAt = 0;
  }

  return { count, countFor, loadCount, load, reset };
});
