<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { agoWords, speaker, type Visit } from '@/lib/security';

// Who came by the lanes in the last answers: ports and numbers, never an address (ADR-349).
const props = defineProps<{
  visits: Visit[];
  /** Whether any of the machines can count its connections. */
  counts: boolean;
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
    :aria-label="$t('security.visitors.title')"
    data-testid="security-visitors"
  >
    <div class="flex items-center justify-between gap-3">
      <h3 class="text-[21px] leading-tight font-[720] tracking-[-0.025em]">
        {{ $t('security.visitors.title') }}
      </h3>
      <button
        v-if="counts"
        type="button"
        class="min-h-11 rounded-full bg-sec-code px-4 text-14 font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
        :aria-pressed="paused ? 'true' : 'false'"
        data-testid="security-pause"
        @click="$emit('toggle')"
      >
        {{ paused ? $t('security.visitors.play') : $t('security.visitors.pause') }}
      </button>
    </div>
    <p v-if="!counts" class="mt-3 text-[15px] leading-normal text-page-muted">
      {{ $t('security.visitors.blind') }}
    </p>
    <template v-else>
      <p v-if="!visits.length" class="mt-3 text-[15px] leading-normal text-page-muted">
        {{ $t('security.visitors.quiet') }}
      </p>
      <TransitionGroup v-else tag="ul" name="visit" class="mt-2.5">
        <li v-for="v in visits" :key="v.id" class="border-t border-page-hairline py-2.5">
          <span class="flex justify-between gap-3">
            <b class="min-w-0 truncate text-[15px] font-[640]" :title="v.name">{{ v.name }}</b>
            <span class="flex-none text-14 text-page-muted tabular-nums">{{
              agoWords(s, v.at, now)
            }}</span>
          </span>
          <span class="text-[15px] text-page-muted">{{ v.say }}</span>
        </li>
      </TransitionGroup>
      <p class="mt-3 border-t border-page-hairline pt-3 text-13 leading-normal text-page-muted">
        {{ $t('security.visitors.foot') }}
      </p>
    </template>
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
