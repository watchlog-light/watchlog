<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { useId } from 'vue';
import type { Row, Speaker } from '@/lib/security';
import SecurityFix from './SecurityFix.vue';

// A finding: what it is, where, and how to fix it. The same steps for several servers come once;
// different ones each under its own place.
defineProps<{ row: Row; s: Speaker; open: boolean }>();
defineEmits<{ toggle: [] }>();
const id = useId();
</script>

<template>
  <li
    class="border-t border-page-hairline py-4 first:border-t-0"
    :data-row="row.id"
    data-testid="security-row"
  >
    <div class="flex flex-wrap items-center gap-x-4.5 gap-y-2.5">
      <span class="size-3 flex-none rounded-full bg-page-amber" aria-hidden="true" />
      <div class="min-w-0 flex-[1_1_320px]">
        <h3 class="text-[18px] leading-snug font-[680] tracking-[-0.015em] text-page-text">
          {{ s.say(row.title) }}
        </h3>
        <p class="text-16 leading-normal [overflow-wrap:anywhere] text-page-muted">
          {{ s.line(row.line) }}
        </p>
      </div>
      <button
        type="button"
        :class="[
          'min-h-11.5 rounded-full px-5 text-[15px] font-semibold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text',
          open
            ? 'bg-page-pill text-page-text hover:bg-page-secondary-hover'
            : 'bg-page-cta text-page-on-cta hover:opacity-90',
        ]"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-controls="id"
        data-testid="security-fix"
        @click="$emit('toggle')"
      >
        {{
          open
            ? $t('security.fix.close')
            : row.level === 'odd'
              ? $t('security.fix.check')
              : $t('security.fix.open')
        }}
      </button>
    </div>
    <div v-if="open" :id="id" class="drop max-w-[720px] pt-2.5 pb-1.5 pl-7.5 max-md:pl-0">
      <section
        v-for="(f, i) in row.fixes"
        :key="i"
        class="border-t border-page-hairline pt-4 pb-3 first:border-t-0 first:pt-0"
      >
        <h4
          v-if="row.fixes.length > 1"
          class="mb-1.5 text-[15px] font-[650] [overflow-wrap:anywhere] text-page-text"
        >
          {{ s.say(f.place) }}
        </h4>
        <ol class="flex flex-col gap-4.5">
          <SecurityFix v-for="(step, n) in f.steps" :key="n" :step="step" :s="s" />
        </ol>
      </section>
    </div>
  </li>
</template>

<style scoped>
.drop {
  animation: enter 0.25s ease-out;
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(-10px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .drop {
    animation: none;
  }
}
</style>
