// SPDX-License-Identifier: AGPL-3.0-only
import type { ClusterProblems, OrgProblems } from '@watchlog/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';

// The selected cluster's open problems (1.12.0, ADR-278). The sidebar's count reads
// GET /problems without causes (database reads only), again after 30 s and on every page; the
// Problems page reads the list with causes, and its answer refreshes the count too.
// `ALL` (1.15.0) is the Everything scope: every cluster's and fleet's problems and every down
// monitor's (GET /problems/all).
const FRESH_MS = 30_000;
export const ALL = 'all';

export const useProblemsStore = defineStore('problems', () => {
  const count = ref<number | null>(null);
  const countFor = ref<string | null>(null);
  let countAt = 0;

  function setCount(scope: string, res: Pick<ClusterProblems, 'problems'>) {
    // Rows, not items: an alert and its object, or two alerts of one cause, are one (ADR-334).
    count.value = res.problems.rows;
    countFor.value = scope;
    countAt = Date.now();
  }

  /** How many problems are open in this cluster or fleet, or in Everything (`ALL`). */
  async function loadCount(scope: string, force = false): Promise<number> {
    if (!force && count.value !== null && countFor.value === scope)
      if (Date.now() - countAt < FRESH_MS) return count.value;
    const res = await api<Pick<ClusterProblems, 'problems'>>(
      scope === ALL
        ? '/problems/all?causes=0'
        : `/problems?cluster=${encodeURIComponent(scope)}&causes=0`,
    );
    setCount(scope, res);
    return res.problems.rows;
  }

  /** The list with each problem's cause, for the Problems page. */
  async function load(clusterId: string): Promise<ClusterProblems> {
    const res = await api<ClusterProblems>(`/problems?cluster=${encodeURIComponent(clusterId)}`);
    setCount(clusterId, res);
    return res;
  }

  /** The Everything scope's list, with causes. */
  async function loadAll(): Promise<OrgProblems> {
    const res = await api<OrgProblems>('/problems/all');
    setCount(ALL, res);
    return res;
  }

  function reset() {
    count.value = null;
    countFor.value = null;
    countAt = 0;
  }

  return { count, countFor, loadCount, load, loadAll, reset };
});
