// SPDX-License-Identifier: AGPL-3.0-only
// Cloud's first minutes (ADR-311): GET /onboarding/start, for the welcome page, the Get started
// tab and the sidebar's "n of 3". Community has no such route and never asks. Also the install
// command last shown, so the install page needs no new key while the app stays open.
import type { CreateClusterResponse } from '@watchlog/api-types';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { cloudApi, type InstallKind, type StartState } from '@/api/cloud';

const FRESH_MS = 30_000;

export interface ShownInstall {
  id: string;
  name: string;
  kind: InstallKind;
  install: CreateClusterResponse['install'];
}

export const useStartStore = defineStore('start', () => {
  const state = ref<StartState | null>(null);
  let loadedAt = 0;
  let pending: Promise<StartState | null> | null = null;

  /** Reads it again; a failure keeps what was there. */
  function load(): Promise<StartState | null> {
    pending ??= cloudApi
      .start()
      .then((s) => {
        state.value = s;
        loadedAt = Date.now();
        return s;
      })
      .catch(() => state.value)
      .finally(() => (pending = null));
    return pending;
  }
  function ensure(): Promise<StartState | null> {
    return state.value && Date.now() - loadedAt < FRESH_MS ? Promise.resolve(state.value) : load();
  }
  /** Something changed (a monitor, a channel, an agent): the next ensure() reads again. */
  function stale(): void {
    loadedAt = 0;
  }
  /** The Get started tab: until all of its items are done. */
  const open = computed(() => !!state.value && state.value.done < state.value.total);

  const shown = ref<ShownInstall | null>(null);
  return { state, load, ensure, stale, open, shown };
});
