<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import type { CardSize, SceneShape } from '@/composables/useCardSize';
import type { Motion } from '@/composables/useMotion';
import { placed, type LoginMark, type Wall } from '@/lib/securityScenes';

// Logins (SPEC §4.20, ADR-360): a wall of the wrong passwords of the last 24 hours, a column for
// each hour, one dot for so many tries that the tallest hour fills it. Above it stand the logins to
// look at, each with a line down to the dots of its hour. An hour nobody counted is a dashed gap.
// Hours and marks are buttons over the drawing, which is hidden from a screen reader; the arrow
// keys walk the hours.
const props = defineProps<{
  wall: Wall;
  marks: LoginMark[];
  /** The pressed login, or the pressed hour. */
  mark: string | null;
  hour: number | null;
  /** Counts up each time more tries were seen: only then some dots fall. */
  rose: number;
  motion: Motion;
  size: CardSize;
  shape: SceneShape;
}>();
const emit = defineEmits<{ mark: [id: string]; hour: [i: number] }>();

const FOOT = 258;
const its = computed(() => placed(props.marks, props.wall));
/** Which of several is pressed; the only one waits for its answer, and goes on beating. */
const rings = computed(() => its.value.length > 1 || props.motion !== 'on');
const over = ref<number | null>(null);
const ink = (i: number) =>
  props.hour === i || over.value === i ? 'var(--sc-try-on)' : 'var(--sc-try)';
/** Every fourth hour under its own column; every third where only twelve are drawn. */
const ticks = computed(() => {
  const n = props.wall.columns.length;
  const each = props.shape === 'tall' ? 3 : 4;
  return props.wall.columns
    .filter((_, k) => k % each === 0 && k < n - 2)
    .map((c) => ({
      ...c,
      left: `${(((c.x + props.wall.box / 2) / props.wall.width) * 100).toFixed(2)}%`,
    }));
});
/** The hour the Tab key stops at: the pressed one, else the latest. */
const stop = computed(() => props.hour ?? props.wall.columns.at(-1)?.i ?? 0);
const falls = computed(() => {
  const c = props.wall.columns.at(-1);
  return props.rose && c && props.motion === 'on'
    ? [0, 1, 2].map((j) => ({
        x: c.x + props.wall.box / 2 + (j - 1) * props.wall.step,
        wait: `${j * 0.5}s`,
      }))
    : [];
});
const board = ref<HTMLElement | null>(null);
function onKey(e: KeyboardEvent, i: number) {
  const first = props.wall.columns[0]!.i;
  const last = props.wall.columns.at(-1)!.i;
  const to = {
    ArrowRight: Math.min(last, i + 1),
    ArrowLeft: Math.max(first, i - 1),
    Home: first,
    End: last,
  }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  emit('hour', to);
  void nextTick(() => board.value?.querySelector<HTMLElement>(`[data-hour="${to}"]`)?.focus());
}
const FILL: Record<LoginMark['kind'], string> = {
  ask: 'var(--page-amber)',
  no: 'var(--page-red)',
  bad: 'var(--page-red)',
};
</script>

<template>
  <div class="scene" :data-size="size" :data-shape="shape" data-testid="scene-logins">
    <div class="top">
      <h2 class="shead"><slot name="head" /></h2>
      <span class="note">{{
        $t('security.scene.logins.perDot', { n: wall.perDot.toLocaleString('en') }, wall.perDot)
      }}</span>
    </div>
    <div class="over">
      <template v-for="m in its" :key="m.mark.id">
        <button
          type="button"
          class="mark"
          :style="{ left: `${(m.at * 100).toFixed(2)}%` }"
          :aria-pressed="mark === m.mark.id ? 'true' : 'false'"
          :aria-label="m.mark.label"
          :data-mark="m.mark.kind"
          data-testid="scene-mark"
          @click="emit('mark', m.mark.id)"
        >
          <span
            aria-hidden="true"
            class="face"
            :class="{
              beat: m.mark.kind === 'ask' && motion === 'on',
              ring: rings || m.mark.kind !== 'ask',
            }"
          >
            <svg viewBox="0 0 24 24" width="22" height="22">
              <path
                :d="
                  m.mark.kind === 'ask'
                    ? 'M9 9a3 3 0 115 2c-1.2.9-2 1.5-2 3M12 18h.01'
                    : 'M7 7l10 10M17 7L7 17'
                "
              />
            </svg>
          </span>
        </button>
        <b
          v-if="m.name && shape !== 'tall'"
          aria-hidden="true"
          class="who"
          :style="
            m.name === 'left'
              ? { right: `calc(100% - ${(m.at * 100).toFixed(2)}% + 32px)` }
              : { left: `calc(${(m.at * 100).toFixed(2)}% + 32px)` }
          "
          >{{ m.mark.name }}</b
        >
      </template>
    </div>
    <div ref="board" class="wall">
      <svg :viewBox="`0 0 ${wall.width} 264`" aria-hidden="true" data-testid="scene-wall">
        <template v-for="c in wall.columns" :key="c.i">
          <path
            v-if="!c.gap"
            :d="c.d"
            :stroke="ink(c.i)"
            :stroke-width="(wall.step * 0.696).toFixed(2)"
            stroke-linecap="round"
            fill="none"
          />
          <line
            v-else
            :x1="c.x + 6"
            :x2="c.x + wall.box - 6"
            :y1="FOOT"
            :y2="FOOT"
            stroke="var(--page-neutral)"
            stroke-width="2"
            stroke-dasharray="4 4"
          />
        </template>
        <path
          v-for="m in its"
          :key="m.mark.id"
          :d="m.stem"
          :stroke="FILL[m.mark.kind]"
          stroke-width="2.5"
          stroke-linecap="round"
          fill="none"
        />
        <g :key="rose">
          <circle
            v-for="f in falls"
            :key="f.x"
            class="fall"
            :cx="f.x"
            cy="180"
            r="3.2"
            fill="var(--sc-try-on)"
            :style="{ animationDelay: f.wait }"
          />
        </g>
      </svg>
      <div role="group" :aria-label="$t('security.scene.logins.hours')" class="hours">
        <button
          v-for="c in wall.columns"
          :key="c.i"
          type="button"
          class="hour"
          :aria-pressed="hour === c.i ? 'true' : 'false'"
          :aria-label="c.label"
          :tabindex="stop === c.i ? 0 : -1"
          :data-hour="c.i"
          data-layout-exempt="touch-target"
          data-testid="scene-hour"
          @click="emit('hour', c.i)"
          @keydown="onKey($event, c.i)"
          @mouseenter="over = c.i"
          @mouseleave="over = null"
        />
      </div>
    </div>
    <div aria-hidden="true" class="ticks">
      <span v-for="k in ticks" :key="k.i" class="tick" :style="{ left: k.left }">{{ k.hour }}</span>
      <span v-if="shape !== 'tall'" class="now">{{ $t('security.hours.now') }}</span>
    </div>
  </div>
</template>

<style scoped src="./scene.css"></style>
<style scoped>
.shead {
  font-variant-numeric: tabular-nums;
}
.over {
  position: relative;
  height: 64px;
  margin-top: 22px;
}
.mark {
  position: absolute;
  z-index: 2;
  top: 0;
  width: 56px;
  height: 64px;
  margin-left: -28px;
}
.mark:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
  border-radius: 14px;
}
.face {
  position: absolute;
  top: 9px;
  left: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  margin-left: -23px;
  border-radius: 50%;
  background: var(--page-amber);
  color: var(--sc-on-amber);
}
.face svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.mark:not([data-mark='ask']) .face {
  background: var(--page-red);
  color: var(--sec-on-red);
}
.mark[aria-pressed='true'] .face.ring {
  box-shadow:
    0 0 0 3px var(--page-panel),
    0 0 0 5.5px var(--page-text);
}

.mark .face.beat:not(.ring),
.mark[aria-pressed='false'] .face.beat {
  animation: beat 1.8s ease-out infinite;
}
.who {
  position: absolute;
  z-index: 1;
  top: 20px;
  font-size: 15px;
  font-weight: 660;
  white-space: nowrap;
}
.wall {
  position: relative;
}
.wall svg {
  display: block;
  width: 100%;
  height: auto;
  overflow: visible;
}
.hours {
  position: absolute;
  inset: 0;
  display: flex;
}
.hour {
  flex: 1 1 0;
  min-width: 0;
  border-radius: 6px;
}
.hour:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 1px;
}
.ticks {
  position: relative;
  height: 24px;
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--page-muted);
  font-variant-numeric: tabular-nums;
}
.tick {
  position: absolute;
  transform: translateX(-50%);
}
.now {
  position: absolute;
  right: 0;
}
.fall {
  animation: fall 0.9s cubic-bezier(0.4, 0, 0.7, 1) both;
}
.scene:not([data-shape='wide']) .over {
  margin-top: 18px;
}
.scene:not([data-shape='wide']) .mark {
  width: 48px;
  margin-left: -24px;
}
@keyframes beat {
  0% {
    box-shadow: 0 0 0 0 var(--page-amber);
  }
  70%,
  100% {
    box-shadow: 0 0 0 14px transparent;
  }
}
@keyframes fall {
  0% {
    opacity: 0;
    transform: translateY(-150px);
  }
  25% {
    opacity: 1;
  }
  85% {
    opacity: 1;
    transform: none;
  }
  100% {
    opacity: 0;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .fall {
    display: none;
  }
  .mark .face.beat {
    animation: none !important;
  }
}
</style>
