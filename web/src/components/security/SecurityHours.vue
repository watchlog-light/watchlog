<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { barsOf, CHART, speaker } from '@/lib/security';

// Each of the last 24 hours, and this hour's number: the tries that were turned away at SSH, or
// the connections from outside.
const props = defineProps<{ hours: (number | null)[]; of: 'tries' | 'visits'; now: number }>();
const { t } = useI18n();
const s = computed(() => speaker((key, values, n) => t(key, values, n), props.now));
const bars = computed(() => barsOf(s.value, props.hours, props.now));
const last = computed(() => props.hours.at(-1) ?? null);
const number = computed(() =>
  last.value === null ? t('security.hours.notCounted') : last.value.toLocaleString('en'),
);
</script>

<template>
  <div
    class="flex flex-wrap items-end gap-x-7 gap-y-1.5 px-8 pt-2.5 pb-5.5 max-md:px-4.5 max-md:pt-3 max-md:pb-5"
    data-testid="security-hours"
  >
    <div class="flex-[0_0_132px] md:pb-6.5">
      <span class="text-[15px] text-page-muted">{{ $t(`security.hours.${of}`) }}</span>
      <b
        :class="[
          'block font-[740] tabular-nums',
          last === null
            ? 'text-20 text-page-muted'
            : [
                'text-[42px] leading-[1.1] tracking-[-0.04em]',
                of === 'tries' ? 'text-page-amber-text' : 'text-page-green-text',
              ],
        ]"
        data-testid="security-hour"
        >{{ number }}</b
      >
    </div>
    <div class="min-w-0 flex-[1_1_560px] max-md:flex-[1_1_100%]">
      <svg
        role="img"
        :aria-label="$t(`security.hours.${of}Chart`, { n: number })"
        :viewBox="`0 0 ${CHART.width} ${CHART.height}`"
        preserveAspectRatio="none"
        class="block h-24 w-full overflow-visible"
      >
        <path
          d="M0 95H1000M0 48H1000"
          class="stroke-page-hairline"
          stroke-width="1"
          vector-effect="non-scaling-stroke"
        />
        <rect
          v-for="b in bars"
          :key="b.x"
          :x="b.x"
          :y="b.y"
          :width="b.width"
          :height="b.height"
          :class="of === 'tries' ? 'fill-page-amber' : 'fill-page-green'"
          :fill-opacity="b.now ? 1 : 0.42"
          data-testid="security-bar"
        >
          <title>{{ b.title }}</title>
        </rect>
      </svg>
      <div class="mt-1.5 flex justify-between text-13 text-page-muted" aria-hidden="true">
        <span>{{ $t('security.hours.yesterday') }}</span>
        <span>{{ $t('security.hours.half') }}</span>
        <span>{{ $t('security.hours.now') }}</span>
      </div>
    </div>
  </div>
</template>
