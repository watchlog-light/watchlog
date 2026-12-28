<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { agoWords, speaker, type Visit } from '@/lib/security';

// What happened at the doors just now, beside the lanes: who was turned away at SSH (addresses
// the agent sends and WatchLog keeps for a day, ADR-353), or else how many came by each port
// (numbers, never an address, ADR-349). The page says which, in `title` and `foot`.
const props = defineProps<{
  title: string;
  rows: Visit[];
  /** What it says when there is nothing to list. */
  empty: string;
  foot: string;
  /** Whether something can be listed at all; then movement can be stopped. */
  live: boolean;
  paused: boolean;
  now: number;
}>();
defineEmits<{ toggle: [] }>();
const { t } = useI18n();
const s = computed(() => speaker((key, values, n) => t(key, values, n), props.now));
</script>

<template>
  <aside
    class="max-w-full min-w-0 flex-[1_1_340px] rounded-[20px] bg-page-raised p-5.5 text-page-text max-md:p-4.5"
    :aria-label="title"
    data-testid="security-feed"
  >
    <div class="flex items-center justify-between gap-3">
      <h3 class="text-[21px] leading-tight font-[720] tracking-[-0.025em]">{{ title }}</h3>
      <button
        v-if="live"
        type="button"
        class="min-h-11 rounded-full bg-sec-code px-4 text-14 font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
        :aria-pressed="paused ? 'true' : 'false'"
        data-testid="security-pause"
        @click="$emit('toggle')"
      >
        {{ paused ? $t('security.visitors.play') : $t('security.visitors.pause') }}
      </button>
    </div>
    <p v-if="!rows.length" class="mt-3 text-[15px] leading-normal text-page-muted">{{ empty }}</p>
    <TransitionGroup v-else tag="ul" name="visit" class="mt-2.5">
      <li v-for="v in rows" :key="v.id" class="border-t border-page-hairline py-2.5">
        <span class="flex justify-between gap-3">
          <b class="min-w-0 truncate text-[15px] font-[640]" :title="v.name">{{ v.name }}</b>
          <span class="flex-none text-14 text-page-muted tabular-nums">{{
            agoWords(s, v.at, now)
          }}</span>
        </span>
        <span class="block text-[15px] [overflow-wrap:anywhere] text-page-muted">{{ v.say }}</span>
      </li>
    </TransitionGroup>
    <p
      v-if="live"
      class="mt-3 border-t border-page-hairline pt-3 text-13 leading-normal text-page-muted"
    >
      {{ foot }}
    </p>
  </aside>
</template>

<style scoped>
.visit-enter-active {
  transition:
    opacity 0.5s ease-out,
    transform 0.5s ease-out;
}
.visit-enter-from {
  opacity: 0;
  transform: translateY(-10px);
}
@media (prefers-reduced-motion: reduce) {
  .visit-enter-active {
    transition: none;
  }
}
</style>
