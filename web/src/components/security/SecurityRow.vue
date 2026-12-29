<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { SecurityAnswer } from '@watchlog/api-types';
import { computed, useId } from 'vue';
import { answersOf, type AnswerHow, type Row, type Speaker } from '@/lib/security';
import SecurityFix from './SecurityFix.vue';

// A finding: what it is, where, and what helps. The same steps for several servers come once;
// different ones each under its own place. An Owner or Admin can say that it is theirs, or on
// purpose (ADR-352): on the row when it only asks for that, else below the steps, so that nobody
// waves a sign of a break-in away without reading what it is.
const props = defineProps<{
  row: Row;
  s: Speaker;
  open: boolean;
  /** Whether this person may answer. */
  can: boolean;
  /** An answer is on its way. */
  busy: boolean;
  /** Its words stand above it in large letters: only the buttons, and what they open. */
  bare?: boolean;
}>();
const emit = defineEmits<{
  toggle: [];
  answer: [findings: Row['findings'], how: AnswerHow];
  /** Its part of the attack that is on. */
  show: [item: string];
}>();
const id = useId();
const all = computed(() => props.row.findings);
/** The findings that belong to the attack: what to do about them is told there. */
const attack = computed(() =>
  (all.value as SecurityAnswer['findings']).flatMap((f) => (f.attack ? [f.attack] : [])),
);
/** "Yes, it's ours" stands on the row itself. */
const onRow = computed(
  () =>
    props.can &&
    props.row.level === 'odd' &&
    props.row.fixes.length === 1 &&
    !attack.value.length &&
    !!answersOf(all.value),
);
const groups = computed(() =>
  props.row.fixes.map((f) => ({
    ...f,
    answers: props.can && !onRow.value ? answersOf(f.findings) : null,
  })),
);
const button = computed(() => {
  if (props.open) return 'close';
  if (props.row.level === 'break-in') return 'now';
  if (props.row.level === 'odd') return 'check';
  return props.row.code === 'login_guessing' ? 'stop' : 'open';
});
const PALE =
  'min-h-11.5 rounded-full bg-page-pill px-5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-60';
</script>

<template>
  <component
    :is="bare ? 'div' : 'li'"
    :class="bare ? 'pt-4.5' : 'border-t border-page-hairline py-4 first:border-t-0'"
    :data-row="row.id"
    :data-level="row.level"
    data-testid="security-row"
  >
    <div class="flex flex-wrap items-center gap-x-4.5 gap-y-2.5">
      <span
        v-if="!bare"
        :class="[
          'size-3 flex-none rounded-full',
          row.level === 'break-in' ? 'bg-page-red' : 'bg-page-amber',
        ]"
        aria-hidden="true"
      />
      <div v-if="!bare" class="min-w-0 flex-[1_1_320px]">
        <h3 class="text-[18px] leading-snug font-[680] tracking-[-0.015em] text-page-text">
          {{ s.say(row.title) }}
        </h3>
        <p class="text-16 leading-normal [overflow-wrap:anywhere] text-page-muted">
          {{ s.line(row.line) }}
        </p>
      </div>
      <div class="flex flex-wrap gap-2.5">
        <button
          v-if="onRow"
          type="button"
          :class="PALE"
          :disabled="busy"
          data-testid="security-ours"
          @click="emit('answer', all, 'ours')"
        >
          {{ $t('security.answers.ours', all.length) }}
        </button>
        <button
          v-if="attack.length"
          type="button"
          :class="PALE"
          data-testid="security-show"
          @click="emit('show', attack[0]!)"
        >
          {{ $t('security.attack.show') }}
        </button>
        <button
          v-if="attack.length < all.length"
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
          @click="emit('toggle')"
        >
          {{ $t(`security.fix.${button}`) }}
        </button>
      </div>
    </div>
    <div
      v-if="open"
      :id="id"
      :class="['drop max-w-[720px]', bare ? 'pt-4.5' : 'pt-2.5 pb-1.5 pl-7.5 max-md:pl-0']"
    >
      <section
        v-for="(f, i) in groups"
        :key="i"
        class="border-t border-page-hairline pt-4 pb-3 first:border-t-0 first:pt-0"
      >
        <h4
          v-if="groups.length > 1"
          class="mb-1.5 text-[15px] font-[650] [overflow-wrap:anywhere] text-page-text"
        >
          {{ s.say(f.place) }}
        </h4>
        <ol class="flex flex-col gap-4.5">
          <SecurityFix v-for="(step, n) in f.steps" :key="n" :step="step" :s="s" />
        </ol>
        <div
          v-if="f.answers"
          class="mt-4.5 rounded-[16px] bg-page-raised px-4.5 py-4"
          data-testid="security-answers"
        >
          <p class="text-[15px] leading-normal text-page-body">
            {{ $t(`security.answers.ask.${f.answers.kind}`) }}
            <template v-if="f.answers.done">{{ $t('security.answers.ask.done') }}</template>
          </p>
          <div class="mt-3 flex flex-wrap gap-2.5">
            <button
              type="button"
              :class="[PALE, 'bg-sec-code']"
              :disabled="busy"
              data-testid="security-ours"
              @click="emit('answer', f.findings, 'ours')"
            >
              {{ $t(`security.answers.${f.answers.kind}`, f.findings.length) }}
            </button>
            <button
              v-if="f.answers.done"
              type="button"
              :class="[PALE, 'bg-sec-code']"
              :disabled="busy"
              data-testid="security-done"
              @click="emit('answer', f.findings, 'done')"
            >
              {{ $t('security.answers.done') }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </component>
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
