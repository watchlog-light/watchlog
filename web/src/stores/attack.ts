// SPDX-License-Identifier: AGPL-3.0-only
import type { SecurityCount } from '@watchlog/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '@/api/client';

// Whether somebody is inside the selected cluster or fleet, for the menu (ADR-357): the number
// beside Security is the attacks that are on, or whose way back in is still open. It is gone once
// they are locked out. The Security page's own answer sets it too.
const FRESH_MS = 30_000;

export const useAttackStore = defineStore('attack', () => {
  const count = ref(0);
  const countFor = ref<string | null>(null);
  let countAt = 0;
  let round = 0;

  function set(clusterId: string, attacks: number) {
    round++;
    count.value = attacks;
    countFor.value = clusterId;
    countAt = Date.now();
  }
  async function load(clusterId: string): Promise<void> {
    if (countFor.value === clusterId && Date.now() - countAt < FRESH_MS) return;
    const mine = ++round;
    const { attacks } = await api<SecurityCount>(
      `/security/count?cluster=${encodeURIComponent(clusterId)}`,
    );
    // Another cluster was asked for since, or the page said it first: this answer is late.
    if (mine === round) set(clusterId, attacks);
  }
  const of = (clusterId: string | null) => (countFor.value === clusterId ? count.value : 0);

  return { set, load, of };
});
