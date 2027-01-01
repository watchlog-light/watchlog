<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { CardSize } from '@/composables/useCardSize';
import type { Motion } from '@/composables/useMotion';
import { ICONS, type Pressed, type Seat, type Wire } from '@/lib/egressMap';

// The Egress page's map (ADR-367): who talks on the left, where on the right, and a line for each
// pair, as wide as the bytes that ran over it. The lines are only a picture: every row is a button
// that says its state in words, and the same map stands there as sentences for a screen reader.
defineProps<{
  seats: Seat[];
  wires: Wire[];
  height: number;
  sentences: string[];
  leftHead: string;
  motion: Motion;
  size: CardSize;
}>();
const emit = defineEmits<{ pick: [pick: Pressed] }>();
const LINE: Record<Wire['state'], string> = {
  known: 'known',
  new: 'new',
  open: 'bad',
  never: 'shut',
  shut: 'shut',
};
</script>

<template>
  <div class="map" :data-motion="motion" :data-size="size" data-testid="egress-map">
    <div class="heads">
      <span>{{ leftHead }}</span>
      <span class="hint">{{ $t('egress.map.head.hint') }}</span>
      <span>{{ $t('egress.map.head.places') }}</span>
    </div>
    <div class="field" :style="{ height: `${height}px` }">
      <svg
        class="wires"
        aria-hidden="true"
        :viewBox="`0 0 100 ${height}`"
        preserveAspectRatio="none"
      >
        <g v-for="w in wires" :key="w.key" :class="LINE[w.state]">
          <path
            class="line"
            :d="w.d"
            :stroke-width="w.width"
            :stroke-opacity="w.opacity"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-if="!w.stop"
            class="run"
            :class="{ dark: !w.light }"
            :d="w.d"
            stroke-width="5"
            vector-effect="non-scaling-stroke"
            :opacity="w.light"
            :style="{ animationDuration: `${w.seconds}s`, animationDelay: `${w.wait}s` }"
          />
        </g>
      </svg>
      <template v-for="w in wires" :key="w.key">
        <span
          v-if="w.stop"
          class="stop"
          aria-hidden="true"
          :style="{
            left: `calc(var(--wl) + var(--ww) * ${(w.stop.x / 100).toFixed(3)})`,
            top: `${w.stop.y.toFixed(1)}px`,
            opacity: w.stop.fade,
          }"
        >
          <svg class="ic" viewBox="0 0 24 24" width="16" height="16">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </span>
      </template>
      <button
        v-for="x in seats"
        :key="`${x.side} ${x.id}`"
        type="button"
        :class="['seat', x.side, x.tone, { focus: x.focus }]"
        :style="{ top: `${x.top}px`, opacity: x.fade }"
        :aria-pressed="x.pressed"
        :title="x.name"
        :data-testid="`egress-${x.side}`"
        :data-id="x.id"
        @click="emit('pick', { side: x.side, id: x.id })"
      >
        <span class="dot" aria-hidden="true">
          <svg class="ic" viewBox="0 0 24 24" width="18" height="18">
            <path :d="ICONS[x.icon]" />
          </svg>
        </span>
        <span class="tx">
          <b>{{ x.name }}</b>
          <small>{{ x.sub }}</small>
        </span>
      </button>
    </div>
    <div class="sr-only" data-testid="egress-sentences">
      <h3>{{ $t('egress.map.sr.list') }}</h3>
      <ul>
        <li v-for="(x, i) in sentences" :key="i">{{ x }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.map {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 6px 0;
}
.heads {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 0 8px 10px;
  color: var(--page-muted);
}
.field {
  position: relative;
}
.wires {
  position: absolute;
  top: 0;
  left: var(--wl);
  width: var(--ww);
  height: 100%;
  overflow: visible;
}
.wires path {
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  transition:
    opacity 0.3s,
    stroke-opacity 0.3s;
}
.wires .known {
  color: var(--page-green);
}
.wires .new {
  color: var(--page-amber);
}
.wires .bad {
  color: var(--page-red);
}
.wires .shut {
  color: var(--page-neutral);
}
.shut .line {
  stroke-dasharray: 5 7;
}
.wires .run {
  stroke-dasharray: 0.1 26;
  animation: run 1.3s linear infinite;
}
.wires .dark,
[data-motion='off'] .run {
  animation: none;
}
[data-motion='paused'] .run {
  animation-play-state: paused;
}
@keyframes run {
  from {
    stroke-dashoffset: 26.1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
.stop {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin: -10px;
  border-radius: 50%;
  background: var(--page-panel);
  color: var(--page-muted);
  transition: opacity 0.3s;
}
.ic {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.stop .ic {
  stroke-width: 3;
}
.seat {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 10px;
  box-sizing: border-box;
  height: 46px;
  padding: 0 8px;
  border-radius: 12px;
  transition:
    opacity 0.3s,
    background 0.2s;
}
.seat:hover,
.seat.focus {
  background: var(--page-raised);
}
.seat:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
.left {
  left: 0;
  flex-direction: row-reverse;
  width: var(--l);
  text-align: right;
}
.right {
  right: 0;
  width: var(--r);
  text-align: left;
}
.tx {
  flex: 1;
  min-width: 0;
}
.tx b,
.tx small {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tx b {
  font-size: 15px;
  line-height: 1.3;
  font-weight: 650;
}
.tx small {
  font-size: 13px;
  line-height: 1.35;
  color: var(--page-muted);
}
.dot {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--page-pill);
}
.left .dot {
  border-radius: 10px;
}
.seat.known .dot {
  background: var(--sec-green-node);
  color: var(--page-green-text);
}
.seat.new .dot {
  background: var(--page-amber-soft);
}
.seat.new .dot,
.seat.new small {
  color: var(--page-amber-text);
}
.seat.bad .dot {
  background: var(--page-red-soft);
}
.seat.bad .dot,
.seat.bad small {
  color: var(--page-red-text);
}
.seat.shut .dot {
  color: var(--page-muted);
}
.map[data-size='narrow'] .hint {
  display: none;
}
.map[data-size='narrow'] .seat {
  gap: 7px;
  padding: 0 2px;
}
.map[data-size='narrow'] .tx b {
  font-size: 13.5px;
}
.map[data-size='narrow'] .tx small {
  font-size: 12px;
}
.map[data-size='narrow'] .dot {
  width: 28px;
  height: 28px;
}
.map[data-size='narrow'] .left .dot,
.map[data-size='middle'] .left .dot {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .wires path,
  .seat,
  .stop {
    transition: none;
  }
}
</style>
