// SPDX-License-Identifier: AGPL-3.0-only
// Uptime (ADR-290): the organisation's monitors (GET /uptime/monitors), as the Uptime page, the
// sidebar and Overview's "Seen from outside" row last read them. `ensure()` reads the list again
// when it is older than 30 s; the Uptime page sets it with every read of its own.
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { api } from '@/api/client';
import { linkedTo, type Monitor, type MonitorList } from '@/lib/uptime';

const FRESH_MS = 30_000;

export const useUptimeStore = defineStore('uptime', () => {
  const list = ref<MonitorList | null>(null);
  let readAt = 0;
  let pending: Promise<MonitorList> | null = null;

  function set(l: MonitorList) {
    list.value = l;
    readAt = Date.now();
  }

  /** The list, read again when it is older than 30 s. */
  async function ensure(): Promise<MonitorList> {
    if (list.value && Date.now() - readAt < FRESH_MS) return list.value;
    pending ??= api<MonitorList>('/uptime/monitors')
      .then((l) => {
        set(l);
        return l;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  const monitors = computed<Monitor[]>(() => list.value?.monitors ?? []);
  /** The monitors down now, or null before the first read. */
  const down = computed<number | null>(() => (list.value ? list.value.summary.downNow : null));
  /** The monitors linked to this cluster or fleet (served from it, or checked from it). */
  const linked = (clusterId: string) => monitors.value.filter((m) => linkedTo(m, clusterId));
  /** How many of them are down now. */
  const downIn = (clusterId: string) => linked(clusterId).filter((m) => m.state === 'down').length;

  function reset() {
    list.value = null;
    readAt = 0;
  }

  return { list, monitors, down, set, ensure, linked, downIn, reset };
});
