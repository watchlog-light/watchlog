// SPDX-License-Identifier: AGPL-3.0-only
// Uptime (ADR-290): the down monitors' count for the sidebar, as the Uptime pages last read it
// (or Vitals' summary, for an org that has it). The sidebar never asks on its own.
import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useUptimeStore = defineStore('uptime', () => {
  const down = ref<number | null>(null);
  function reset() {
    down.value = null;
  }
  return { down, reset };
});
