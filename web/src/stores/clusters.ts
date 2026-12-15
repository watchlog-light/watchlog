// SPDX-License-Identifier: AGPL-3.0-only
// The selected cluster or Docker fleet: one selection for every page. It changes only
// in the cluster switcher or through `?cluster=` in a link, is kept in the URL and
// remembered per user in this browser. The Kubernetes and Docker stores read it.
// The scope (1.15.0): `everything` while the menu is in Everything (Vitals, and Uptime, Problems
// and Alerts with `?scope=all`); the selected cluster stays for when the user goes back to it.
// An organisation with no cluster or fleet is always in Everything.
import type { Cluster, ClusterList } from '@watchlog/api-types';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '@/api/client';
import { useAuthStore } from './auth';

const KEY = 'watchlog.cluster';
const SCOPE_KEY = 'watchlog.scope';

export const useClustersStore = defineStore('clusters', () => {
  const list = ref<Cluster[]>([]);
  const loaded = ref(false);
  const selectedId = ref<string | null>(null);
  const wantsEverything = ref(false);
  let pending: Promise<Cluster[]> | null = null;

  const userKey = (key: string) =>
    `${key}.${(useAuthStore().user as { id?: string } | null)?.id ?? ''}`;
  const storageKey = () => userKey(KEY);
  function remembered(key = storageKey()): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function remember(id: string, key = storageKey()) {
    try {
      localStorage.setItem(key, id);
    } catch {
      // Private windows: the selection lasts for this visit (and stays in the URL).
    }
  }

  const selected = computed<Cluster | null>(
    () => list.value.find((c) => c.id === selectedId.value) ?? null,
  );
  /** The menu is in the Everything scope: always so without a cluster or fleet. */
  const everything = computed(() => wantsEverything.value || (loaded.value && !selected.value));

  /**
   * Loads the list. A selection that still exists is kept; otherwise the remembered
   * one, else the first Kubernetes cluster, else the first fleet. Nothing else ever
   * changes it.
   */
  async function load(): Promise<Cluster[]> {
    pending ??= api<ClusterList>('/clusters')
      .then(({ clusters }) => {
        list.value = clusters;
        const has = (id: string | null) => !!id && clusters.some((c) => c.id === id);
        if (!loaded.value) wantsEverything.value = remembered(userKey(SCOPE_KEY)) === 'all';
        loaded.value = true;
        if (!has(selectedId.value)) {
          const r = remembered();
          selectedId.value = has(r)
            ? r
            : ((clusters.find((c) => c.kind === 'kubernetes') ?? clusters[0])?.id ?? null);
        }
        return clusters;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  /** The selected cluster, loading the list once. */
  async function ensure(): Promise<Cluster | null> {
    if (!loaded.value) await load();
    return selected.value;
  }

  /** Selects a cluster (the switcher, or `?cluster=` in a link); it leaves Everything. */
  function select(id: string): boolean {
    if (!list.value.some((c) => c.id === id)) return false;
    selectedId.value = id;
    remember(id);
    if (wantsEverything.value) remember('cluster', userKey(SCOPE_KEY));
    wantsEverything.value = false;
    return true;
  }

  /** Enters the Everything scope (Vitals, the switcher's first row, `?scope=all`). */
  function selectEverything() {
    if (!wantsEverything.value) remember('all', userKey(SCOPE_KEY));
    wantsEverything.value = true;
  }

  function reset() {
    list.value = [];
    loaded.value = false;
    selectedId.value = null;
    wantsEverything.value = false;
  }

  return {
    list,
    loaded,
    selectedId,
    selected,
    everything,
    load,
    ensure,
    select,
    selectEverything,
    reset,
  };
});
