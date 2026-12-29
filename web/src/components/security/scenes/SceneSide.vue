<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Check, LoaderCircle } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { answersOf, type AnswerHow, type Row, type Speaker } from '@/lib/security';
import type { SceneDetail } from '@/lib/securityScenes';
import SecurityFix from '../SecurityFix.vue';

// The side box, shared by every scene (SPEC §4.20, ADR-359): what the pressed door, login or
// container is, its facts, and the one thing to do about it. "How to close it" shows the tested
// command; the door closes and the colour draws back only when the agent reports the change gone,
// so there is no false tick here — only "Waiting to see it…" until the next look.
const props = defineProps<{
  detail: SceneDetail;
  s: Speaker;
  /** Whether this person may answer. */
  can: boolean;
  /** An answer is on its way. */
  busy: boolean;
  /** Reduced motion: the spinner stands still. */
  still: boolean;
}>();
const emit = defineEmits<{
  answer: [findings: Row['findings'], how: AnswerHow];
  /** A command was copied: the page watches this door until the finding is gone. */
  work: [];
  jump: [];
  pause: [];
  no: [];
}>();

/** The command is revealed on a second press, as in the drawing. */
const how = ref(false);
/** A command was copied: wait for the agent. */
const copied = ref(false);
// A new thing was pressed: fold the command away again.
watch(
  () => props.detail.head,
  () => {
    how.value = false;
    copied.value = false;
  },
);
function worked() {
  copied.value = true;
  emit('work');
}

const row = computed(() => props.detail.row ?? null);
const findings = computed(() => row.value?.findings ?? []);
/** "Yes, it's ours" stands on the item when that is all it asks. */
const onItem = computed(
  () =>
    props.can &&
    row.value?.level === 'odd' &&
    row.value.fixes.length === 1 &&
    !!answersOf(findings.value),
);
const groups = computed(() =>
  (row.value?.fixes ?? []).map((f) => ({
    ...f,
    answers: props.can && !onItem.value ? answersOf(f.findings) : null,
  })),
);
const hasSteps = computed(() => groups.value.some((g) => g.steps.length));

const PILL =
  'flex w-full items-center justify-center gap-2.5 rounded-full px-5 text-16 font-[650] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-60';
const SECOND =
  'mt-1.5 min-h-12 w-full rounded-full text-[15px] font-semibold text-page-body hover:text-page-text disabled:opacity-60';
const PALE =
  'min-h-11.5 rounded-full bg-sec-code px-5 text-[15px] font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text disabled:opacity-60';
</script>

<template>
  <aside
    class="side flex flex-[1_1_320px] flex-col rounded-[20px] bg-page-raised p-6 text-page-text max-md:p-5"
    aria-live="polite"
    data-testid="scene-side"
  >
    <span
      v-if="detail.good"
      aria-hidden="true"
      class="mb-3.5 flex size-[46px] flex-none items-center justify-center rounded-full bg-sec-green-node text-page-green-text"
    >
      <Check class="size-6" :stroke-width="2.4" />
    </span>
    <h2
      class="text-[23px] leading-tight font-[720] tracking-[-0.025em] text-balance [overflow-wrap:anywhere]"
      data-testid="scene-side-head"
    >
      {{ detail.head }}
    </h2>
    <p class="mt-2 mb-4 text-16 leading-normal text-pretty text-page-body">{{ detail.say }}</p>

    <span v-if="detail.over" class="pb-2 text-14 font-semibold text-page-muted">{{
      detail.over
    }}</span>
    <div
      v-for="(r, i) in detail.rows"
      :key="i"
      class="flex justify-between gap-4 border-t border-page-hairline py-2.5 text-[15px]"
    >
      <span class="flex-none text-page-muted">{{ r.k }}</span>
      <b class="text-right font-[620] [overflow-wrap:anywhere]">{{ r.x }}</b>
    </div>

    <!-- The command, revealed on "How to close it". -->
    <div v-if="how && hasSteps" class="drop mt-3">
      <section
        v-for="(f, i) in groups"
        :key="i"
        class="border-t border-page-hairline pt-3 first:border-t-0 first:pt-0"
      >
        <h4
          v-if="groups.length > 1"
          class="mb-1.5 text-[15px] font-[650] [overflow-wrap:anywhere] text-page-text"
        >
          {{ s.say(f.place) }}
        </h4>
        <ol class="flex flex-col gap-3.5">
          <SecurityFix v-for="(step, n) in f.steps" :key="n" :step="step" :s="s" @copied="worked" />
        </ol>
        <div v-if="f.answers" class="mt-4 flex flex-wrap gap-2.5" data-testid="security-answers">
          <button
            type="button"
            :class="PALE"
            :disabled="busy"
            data-testid="security-ours"
            @click="emit('answer', f.findings, 'ours')"
          >
            {{ $t(`security.answers.${f.answers.kind}`, f.findings.length) }}
          </button>
          <button
            v-if="f.answers.done"
            type="button"
            :class="PALE"
            :disabled="busy"
            data-testid="security-done"
            @click="emit('answer', f.findings, 'done')"
          >
            {{ $t('security.answers.done') }}
          </button>
        </div>
      </section>
      <p
        v-if="copied"
        class="mt-3 flex items-center gap-2 text-[15px] text-page-muted"
        role="status"
        data-testid="scene-waiting"
      >
        <LoaderCircle
          class="size-4 flex-none animate-spin motion-reduce:animate-none"
          :class="{ 'animate-none': still }"
          aria-hidden="true"
        />
        {{ $t('security.scene.side.wait') }}
      </p>
    </div>

    <div class="mt-auto pt-4.5">
      <!-- The one thing to do: close it, mark it, or jump to the work. -->
      <button
        v-if="detail.jump"
        type="button"
        :class="[PILL, 'min-h-[50px] bg-page-cta text-page-on-cta hover:opacity-90']"
        data-testid="scene-jump"
        @click="emit('jump')"
      >
        {{ detail.jump }}
      </button>
      <button
        v-else-if="onItem || (detail.question && can)"
        type="button"
        :class="[PILL, 'min-h-[50px] bg-page-cta text-page-on-cta hover:opacity-90']"
        :disabled="busy"
        data-testid="scene-ours"
        @click="emit('answer', findings, 'ours')"
      >
        {{ $t('security.answers.ours', findings.length) }}
      </button>
      <button
        v-else-if="detail.ask && hasSteps && !how"
        type="button"
        :class="[PILL, 'min-h-[50px] bg-page-cta text-page-on-cta hover:opacity-90']"
        data-testid="scene-how"
        @click="how = true"
      >
        {{ detail.ask }}
      </button>

      <button
        v-if="detail.pause"
        type="button"
        :class="SECOND"
        data-testid="scene-pause"
        @click="emit('pause')"
      >
        {{ still ? $t('security.visitors.play') : $t('security.visitors.pause') }}
      </button>
      <button
        v-else-if="detail.question && can"
        type="button"
        :class="SECOND"
        :disabled="busy"
        data-testid="scene-no"
        @click="emit('no')"
      >
        {{ $t('security.scene.logins.notUs') }}
      </button>
      <button
        v-else-if="how && hasSteps"
        type="button"
        :class="SECOND"
        data-testid="scene-back"
        @click="how = false"
      >
        {{ $t('security.scene.side.back') }}
      </button>
    </div>
  </aside>
</template>

<style scoped>
.side {
  min-height: 430px;
  max-width: 100%;
}
.drop {
  animation: enter 0.25s ease-out;
}
@keyframes enter {
  from {
    opacity: 0;
    transform: translateY(-8px);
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
