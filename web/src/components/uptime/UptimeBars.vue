<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { BAR_CLASS, type Bar } from '@/lib/uptime';

// A strip of a monitor's recent history (ADR-290): one bar per period, oldest first, green up,
// amber slow, red down, grey unchecked. Read by screen readers as one sentence.
const props = defineProps<{ bars: Bar[]; label: string; tall?: boolean }>();
const { t } = useI18n();
const counts = computed(() => {
  const n = { up: 0, slow: 0, down: 0 };
  for (const b of props.bars) if (b in n) n[b as keyof typeof n]++;
  return n;
});
</script>

<template>
  <div
    role="img"
    :aria-label="`${label}: ${t('uptime.state.up')} ${counts.up}, ${t('uptime.state.slow')} ${counts.slow}, ${t('uptime.state.down', { d: '' }).trim()} ${counts.down}`"
    :class="['flex w-full items-stretch gap-px', tall ? 'h-7' : 'h-6']"
    data-testid="uptime-bars"
  >
    <span
      v-for="(b, i) in bars"
      :key="i"
      :class="['min-w-0 flex-1 rounded-[1px]', BAR_CLASS[b]]"
      :data-bar="b"
    />
  </div>
</template>
