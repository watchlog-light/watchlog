<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';

// The three short explanations at the foot of What changed (1.10.0, ADR-273): what "usual" is,
// what "outside its usual range" means, and that it is statistics only. The day and hour are
// now's, in the browser's time, as the baselines compare them.
const props = withDefaults(defineProps<{ nowMs?: number }>(), { nowMs: () => Date.now() });
const at = computed(() => {
  const d = new Date(props.nowMs);
  const day = d.toLocaleDateString('en', { weekday: 'long' });
  return { day, days: `${day}s`, hour: `${String(d.getHours()).padStart(2, '0')}:00` };
});
</script>

<template>
  <section
    class="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-x-7 gap-y-3.5 px-1 pt-1 text-[12.5px] leading-relaxed text-page-muted"
    :aria-label="$t('whatChanged.foot.label')"
    data-testid="wc-foot"
  >
    <p>
      <b class="font-semibold text-page-body">{{ $t('whatChanged.foot.usual') }}</b>
      {{ $t('whatChanged.foot.usualText', at) }}
    </p>
    <p>
      <b class="font-semibold text-page-body">{{ $t('whatChanged.foot.outside') }}</b>
      {{ $t('whatChanged.foot.outsideText') }}
    </p>
    <p>
      <b class="font-semibold text-page-body">{{ $t('whatChanged.foot.stats') }}</b>
      {{ $t('whatChanged.foot.statsText') }}
    </p>
  </section>
</template>
