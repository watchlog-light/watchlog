<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowLeft, ArrowRight, Pause, Play } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { spaceMarks, stepWords, timeline, type VitalsStory } from '@/lib/vitals-story';

// The replay's step box (1.17.0, ADR-310; the design's ReplayStory): Play, ← and →, "Step N of
// M · time", the step's kind, its title and why, and the timeline from a little before the
// story to now, each mark at its step's real time, the line filled up to the step shown. Its
// height is fixed (176 px): no step makes it, or anything round it, change size.
const props = defineProps<{
  story: VitalsStory;
  step: number;
  playing: boolean;
  /** "14:05", or "12 Dec 14:05" before today. */
  clock: (ms: number) => string;
}>();
const emit = defineEmits<{ toggle: []; prev: []; next: []; go: [step: number] }>();
const { t } = useI18n();

const line = computed(() => timeline(props.story));
/** The timeline's width: marks closer than 24 px of it move apart, so each can be pressed. */
const track = ref<HTMLDivElement | null>(null);
const trackW = ref(0);
let watcher: ResizeObserver | null = null;
onMounted(() => {
  trackW.value = track.value?.clientWidth ?? 0;
  if (typeof ResizeObserver === 'undefined' || !track.value) return;
  watcher = new ResizeObserver(() => (trackW.value = track.value?.clientWidth ?? 0));
  watcher.observe(track.value);
});
onBeforeUnmount(() => watcher?.disconnect());
const marks = computed(() =>
  spaceMarks(line.value.pct, trackW.value ? (24 / trackW.value) * 100 : 0),
);
const words = computed(() =>
  props.story.steps.map((s) => stepWords(t, props.story, s, props.clock)),
);
const cur = computed(() => words.value[props.step]!);
const curStep = computed(() => props.story.steps[props.step]!);
const last = computed(() => props.step >= props.story.steps.length - 1);
const timeOf = (i: number) => {
  const s = props.story.steps[i]!;
  return s.kind === 'now' ? t('vitals.story.box.now') : props.clock(Date.parse(s.at));
};
</script>

<template>
  <section
    class="flex h-[176px] min-w-0 flex-col gap-2 overflow-hidden rounded-[10px] border border-border bg-surface-1 px-4 py-3.5"
    :aria-label="$t('vitals.story.box.label')"
    :data-step="step + 1"
    :data-kind="curStep.kind"
    data-testid="vitals-story-box"
  >
    <div class="flex min-w-0 items-center gap-2.5">
      <button
        type="button"
        class="grid size-10 shrink-0 place-items-center rounded-full border border-border-strong bg-text text-bg hover:opacity-90 max-lg:size-11"
        :aria-label="playing ? $t('vitals.story.box.pause') : $t('vitals.story.box.play')"
        :aria-pressed="playing"
        data-testid="vitals-story-play"
        @click="emit('toggle')"
      >
        <component :is="playing ? Pause : Play" class="size-4 fill-current" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-9 shrink-0 place-items-center rounded-[8px] border border-border bg-surface-2 text-text hover:border-text-subtle disabled:opacity-40 max-lg:size-11"
        :aria-label="$t('vitals.story.box.prev')"
        :disabled="step === 0"
        data-testid="vitals-story-prev"
        @click="emit('prev')"
      >
        <ArrowLeft class="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="grid size-9 shrink-0 place-items-center rounded-[8px] border border-border bg-surface-2 text-text hover:border-text-subtle disabled:opacity-40 max-lg:size-11"
        :aria-label="$t('vitals.story.box.next')"
        :disabled="last"
        data-testid="vitals-story-next"
        @click="emit('next')"
      >
        <ArrowRight class="size-4" aria-hidden="true" />
      </button>
      <span
        class="min-w-0 truncate font-mono text-12 text-text-muted max-[420px]:line-clamp-2 max-[420px]:whitespace-normal"
        data-testid="vitals-story-count"
      >
        {{
          $t('vitals.story.box.step', { n: step + 1, m: story.steps.length, time: timeOf(step) })
        }}
      </span>
      <span
        class="ml-auto shrink-0 text-12 text-text-muted max-[420px]:hidden"
        data-testid="vitals-story-kind"
        >{{ cur.kind }}</span
      >
    </div>
    <div class="min-w-0" aria-live="polite">
      <p
        class="truncate text-16 leading-snug font-semibold text-text"
        :title="cur.title"
        data-testid="vitals-story-title"
      >
        {{ cur.title }}
      </p>
      <p
        class="mt-0.5 line-clamp-2 text-13 leading-[18px] text-text-muted"
        :title="cur.why"
        data-testid="vitals-story-why"
      >
        {{ cur.why }}
      </p>
    </div>
    <!-- The timeline: each mark at its step's time. The marks are also reached with ← and →. -->
    <div
      ref="track"
      class="relative mt-auto h-[22px] shrink-0"
      data-layout-exempt="touch-target"
      data-testid="vitals-story-timeline"
    >
      <div class="absolute inset-x-0 top-[10px] h-0.5 rounded-full bg-border" />
      <div
        class="vt-fill absolute top-[10px] left-0 h-0.5 rounded-full bg-text"
        :style="{ width: `${marks[step]}%` }"
        data-testid="vitals-story-fill"
      />
      <button
        v-for="(p, i) in marks"
        :key="i"
        type="button"
        class="group absolute top-0 -ml-[11px] grid size-[22px] place-items-center rounded-full outline-none before:absolute before:-inset-x-[1px] before:-inset-y-[11px] focus-visible:ring-2 focus-visible:ring-primary"
        :style="{ left: `${p}%` }"
        :aria-label="$t('vitals.story.box.mark', { time: timeOf(i), title: words[i]!.title })"
        :aria-current="i === step ? 'step' : undefined"
        data-testid="vitals-story-mark-button"
        @click="emit('go', i)"
      >
        <span
          :class="[
            'size-2.5 rounded-full border-2 border-bg group-hover:bg-text',
            i <= step ? 'bg-text' : 'bg-border',
            i === step ? 'ring-1 ring-text' : 'ring-1 ring-border-strong',
          ]"
        />
      </button>
      <span
        class="absolute top-[24px] left-0 font-mono text-12 leading-none text-text-subtle"
        data-testid="vitals-story-start"
        >{{ clock(line.start) }}</span
      >
      <span
        class="absolute top-[24px] right-0 font-mono text-12 leading-none text-text-subtle"
        data-testid="vitals-story-end"
        >{{ story.to ? clock(line.end) : $t('vitals.story.box.now') }}</span
      >
    </div>
  </section>
</template>

<style scoped>
.vt-fill {
  transition: width 0.6s ease;
}
@media (prefers-reduced-motion: reduce) {
  .vt-fill {
    transition: none;
  }
}
</style>
