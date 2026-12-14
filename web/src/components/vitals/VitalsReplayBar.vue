<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Pause, Play } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { PULSE_SLICES, replayPulse, type ReplayIndex } from '@/lib/vitals-replay';

// Vitals' replay bar (1.14.0): the last 24 hours as a line with the day's pulse on it (in each
// 10 minutes, a bar as tall as the number of things that had a problem: the critical ones red
// at its foot, the warning ones amber above them), Play, and a handle to drag or move with the keys (the arrows by 5
// minutes, Shift or Page Up/Down by an hour, Home to 24 hours ago, End to now). At its right end
// it is now: the live map. It shows what the alerts' history holds and says so; with nothing in
// it, it says that too.
const props = defineProps<{
  index: ReplayIndex | null;
  /** The moment shown; null: now. */
  at: number | null;
  playing: boolean;
  loading: boolean;
  error: boolean;
  /** Problems open at the moment shown. */
  open: number;
  /** "14:05", "Yesterday 14:05". */
  time: (ms: number) => string;
}>();
const emit = defineEmits<{
  seek: [ms: number | null];
  play: [];
  pause: [];
  retry: [];
}>();
const { t } = useI18n();

const MIN = 60_000;
const span = computed(() => (props.index ? props.index.to - props.index.from : 1));
const ready = computed(() => !!props.index && props.index.spans.length > 0);
const pct = (ms: number) =>
  props.index ? Math.min(100, Math.max(0, ((ms - props.index.from) / span.value) * 100)) : 100;
const pos = computed(() => (props.at === null ? 100 : pct(props.at)));

/** The pulse's bars: 28 px for the busiest 10 minutes, each thing at least 2 px. */
const PULSE_H = 28;
const pulse = computed(() => {
  const ix = props.index;
  if (!ix) return [];
  const slices = replayPulse(ix);
  const most = Math.max(1, ...slices.map((x) => x.critical + x.warning));
  const px = (n: number) => (n ? Math.max(2, Math.round((PULSE_H * n) / most)) : 0);
  return slices.flatMap((x, i) =>
    x.critical + x.warning
      ? [{ i, critical: x.critical, warning: x.warning, c: px(x.critical), w: px(x.warning) }]
      : [],
  );
});
const HOURS = [24, 18, 12, 6, 0];

// --- Dragging -----------------------------------------------------------------------------
const track = ref<HTMLDivElement | null>(null);
const dragging = ref(false);
function seekTo(clientX: number) {
  const el = track.value;
  const ix = props.index;
  if (!el || !ix) return;
  const r = el.getBoundingClientRect();
  const f = r.width ? (clientX - r.left) / r.width : 1;
  // The last half percent is now: easy to reach with a finger.
  emit('seek', f >= 0.995 ? null : ix.from + Math.max(0, f) * span.value);
}
function down(e: PointerEvent) {
  if (!ready.value || e.button > 0) return;
  if (props.playing) emit('pause');
  dragging.value = true;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  seekTo(e.clientX);
  handle.value?.focus({ preventScroll: true });
}
function move(e: PointerEvent) {
  if (dragging.value) seekTo(e.clientX);
}
function up(e: PointerEvent) {
  dragging.value = false;
  (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
}

// --- Keys -------------------------------------------------------------------------------------
const handle = ref<HTMLDivElement | null>(null);
function key(e: KeyboardEvent) {
  const ix = props.index;
  if (!ix || !ready.value) return;
  const now = props.at ?? ix.to;
  const hour = 60 * MIN;
  const small = e.shiftKey ? hour : 5 * MIN;
  const moves: Record<string, () => number | null> = {
    ArrowLeft: () => now - small,
    ArrowDown: () => now - small,
    ArrowRight: () => now + small,
    ArrowUp: () => now + small,
    PageDown: () => now - hour,
    PageUp: () => now + hour,
    Home: () => ix.from,
    End: () => null,
  };
  const next = moves[e.key];
  if (!next) return;
  e.preventDefault();
  if (props.playing) emit('pause');
  emit('seek', next());
}

const minutes = computed(() =>
  props.index ? Math.round(((props.at ?? props.index.to) - props.index.from) / MIN) : 0,
);
const valueText = computed(() =>
  props.at === null
    ? t('vitals.replay.valueNow')
    : t('vitals.replay.value', { time: props.time(props.at), n: props.open }, props.open),
);
const state = computed(() => {
  if (props.error) return t('vitals.replay.error');
  if (!props.index) return t('vitals.replay.loading');
  if (!props.index.spans.length) return t('vitals.replay.empty');
  if (props.at === null)
    return t('vitals.replay.summary', { n: props.index.spans.length }, props.index.spans.length);
  return t('vitals.replay.at', { time: props.time(props.at), n: props.open }, props.open);
});
</script>

<template>
  <div
    class="flex flex-col gap-2 border-t border-border px-5 pt-3 pb-4 max-sm:px-4"
    :data-replaying="at !== null || undefined"
    data-testid="vitals-replay"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <button
        type="button"
        class="inline-flex min-h-11 items-center gap-2 rounded-control border border-border bg-surface-1 px-3 text-13 text-text hover:bg-surface-2 disabled:opacity-50 disabled:hover:bg-surface-1"
        :disabled="!ready"
        :aria-label="playing ? $t('vitals.replay.pause') : $t('vitals.replay.play')"
        data-testid="vitals-replay-play"
        @click="playing ? emit('pause') : emit('play')"
      >
        <Pause v-if="playing" class="size-4" aria-hidden="true" />
        <Play v-else class="size-4" aria-hidden="true" />
        {{ playing ? $t('vitals.replay.pause') : $t('vitals.replay.play') }}
      </button>
      <p
        class="min-w-0 text-13"
        :class="at === null ? 'text-text-muted' : 'font-semibold text-text'"
        aria-live="polite"
        data-testid="vitals-replay-state"
      >
        {{ state }}
      </p>
      <button
        v-if="error"
        type="button"
        class="inline-flex min-h-11 items-center px-1 text-13 text-text underline underline-offset-4 hover:opacity-80"
        data-testid="vitals-replay-retry"
        @click="emit('retry')"
      >
        {{ $t('common.retry') }}
      </button>
      <button
        v-if="at !== null"
        type="button"
        class="ml-auto inline-flex min-h-11 items-center rounded-control border border-border px-3 text-13 text-text hover:bg-surface-2"
        data-testid="vitals-replay-now"
        @click="emit('seek', null)"
      >
        {{ $t('vitals.replay.now') }}
      </button>
    </div>

    <!-- The line: 24 hours ago on the left, now on the right; the pulse stands on it. During
         the replay, what comes after the moment shown is dimmed. -->
    <div
      ref="track"
      :class="['relative h-12 touch-none select-none', ready ? 'cursor-pointer' : 'opacity-60']"
      data-testid="vitals-replay-track"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
    >
      <div class="absolute inset-x-0 bottom-2.5 h-px bg-border-strong" aria-hidden="true" />
      <span
        v-for="b in pulse"
        :key="b.i"
        :class="[
          'absolute bottom-2.5 flex flex-col-reverse',
          at !== null && (b.i / PULSE_SLICES) * 100 > pos ? 'opacity-35' : 'opacity-90',
        ]"
        :style="{
          left: `${(b.i / PULSE_SLICES) * 100}%`,
          width: `max(1px, calc(100% / ${PULSE_SLICES} - 1px))`,
        }"
        :data-critical="b.critical"
        :data-warning="b.warning"
        aria-hidden="true"
        data-testid="vitals-replay-pulse"
      >
        <span v-if="b.c" class="block bg-critical" :style="{ height: `${b.c}px` }" />
        <span v-if="b.w" class="block rounded-t-[1px] bg-warning" :style="{ height: `${b.w}px` }" />
      </span>
      <!-- The handle: the moment shown. -->
      <div class="pointer-events-none absolute inset-y-0" :style="{ left: `${pos}%` }">
        <div class="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-text" />
        <div
          ref="handle"
          role="slider"
          :tabindex="ready ? 0 : -1"
          :aria-disabled="!ready || undefined"
          :aria-label="$t('vitals.replay.handle')"
          aria-valuemin="0"
          :aria-valuemax="Math.round(span / MIN)"
          :aria-valuenow="minutes"
          :aria-valuetext="valueText"
          class="pointer-events-auto absolute bottom-2.5 size-5 -translate-x-1/2 translate-y-1/2 cursor-grab rounded-full border-2 border-text bg-surface-1 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:cursor-grabbing"
          data-testid="vitals-replay-handle"
          @keydown="key"
        />
      </div>
    </div>
    <div class="relative h-4 text-12 text-text-muted" aria-hidden="true">
      <span
        v-for="h in HOURS"
        :key="h"
        class="absolute top-0 whitespace-nowrap"
        :class="[
          h === 24 ? 'left-0' : h === 0 ? 'right-0' : '-translate-x-1/2',
          h === 18 || h === 6 ? 'max-sm:hidden' : '',
        ]"
        :style="h === 24 || h === 0 ? undefined : { left: `${((24 - h) / 24) * 100}%` }"
      >
        {{ h === 0 ? $t('vitals.replay.nowShort') : $t('vitals.replay.hoursAgo', { n: h }) }}
      </span>
    </div>
    <p v-if="at !== null" class="text-12 text-text-muted" data-testid="vitals-replay-note">
      {{ $t('vitals.replay.note') }}
    </p>
    <p
      v-if="index?.truncated"
      class="text-12 text-text-muted"
      data-testid="vitals-replay-truncated"
    >
      {{ $t('vitals.replay.truncated') }}
    </p>
  </div>
</template>
