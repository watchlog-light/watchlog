<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Cpu, Send } from '@lucide/vue';
import { computed } from 'vue';
import { count, envelopeScale, type SceneView } from '@/lib/cause-scene';
import SceneEnvelope from './SceneEnvelope.vue';

// RabbitMQ's queue that lost its consumer (ADR-328): who publishes, the queue to scale, the cut
// link, and the consumer where it starts. The queue stands still; only its newest envelope
// appears, and new ones travel up to its edge. Nothing coming in: no publisher is drawn.
const props = defineProps<{ view: SceneView; upright?: boolean }>();

const COLS = computed(() => (props.upright ? 8 : 12));
const ROWS = computed(() => (props.upright ? 5 : 6));
const scale = computed(() => envelopeScale(props.view.ready ?? 0, COLS.value * ROWS.value));
/** Filled from the consumer's side, bottom up: the head of the queue is next to its consumer. */
const slots = computed(() => {
  const out: { x: number; y: number; state: 'full' | 'new' | 'empty' }[] = [];
  const { filled } = scale.value;
  const total = COLS.value * ROWS.value;
  for (let i = 0; i < total; i++) {
    const line = Math.floor(i / (props.upright ? COLS.value : ROWS.value));
    const k = i % (props.upright ? COLS.value : ROWS.value);
    out.push({
      x: props.upright ? 21.5 + k * 34 : 727.5 - line * 35,
      y: props.upright ? 210.5 - line * 27 : 154.5 - k * 27,
      state: i < filled - 1 ? 'full' : i === filled - 1 ? 'new' : 'empty',
    });
  }
  return out;
});
const DELAYS = ['0s', '-0.83s', '-1.66s'];
</script>

<template>
  <div>
    <svg
      v-if="!upright"
      viewBox="0 0 1088 192"
      class="block h-auto w-full"
      aria-hidden="true"
      focusable="false"
    >
      <g v-if="view.incoming">
        <circle class="scene-halo stroke-border-strong" cx="110" cy="96" r="38" fill="none" />
        <circle
          cx="110"
          cy="96"
          r="38"
          class="fill-surface-2 stroke-border-strong"
          stroke-width="1.5"
        />
        <Send x="95" y="81" width="30" height="30" class="text-text" :stroke-width="1.7" />
        <path d="M150 96H328" class="stroke-border-strong" stroke-width="2" />
        <g
          v-for="d in DELAYS"
          :key="d"
          class="scene-send"
          :style="{ '--scene-dx': '148px', animationDelay: d }"
        >
          <SceneEnvelope :x="152" :y="87" />
        </g>
      </g>
      <rect
        x="330"
        y="8"
        width="436"
        height="176"
        rx="12"
        class="fill-surface-1 stroke-warning"
        stroke-width="1.5"
      />
      <template v-for="s in slots" :key="`${s.x}-${s.y}`">
        <rect
          v-if="s.state === 'empty'"
          :x="s.x"
          :y="s.y"
          width="26"
          height="18"
          rx="3.5"
          class="fill-surface-2"
        />
        <g v-else :class="s.state === 'new' && view.incoming ? 'scene-new' : ''">
          <SceneEnvelope :x="s.x" :y="s.y" />
        </g>
      </template>
      <path
        d="M776 96H833M873 96H932"
        class="stroke-critical"
        stroke-width="2"
        stroke-dasharray="6 7"
      />
      <circle cx="853" cy="96" r="12" class="fill-bg stroke-critical" stroke-width="1.6" />
      <path
        d="M849 92l8 8M857 92l-8 8"
        class="stroke-critical"
        stroke-width="1.9"
        stroke-linecap="round"
      />
      <circle cx="978" cy="96" r="38" class="fill-cause-root" />
      <Cpu x="963" y="81" width="30" height="30" class="text-on-cause-root" :stroke-width="1.7" />
    </svg>

    <svg
      v-else
      :viewBox="view.incoming ? '0 0 308 364' : '0 84 308 280'"
      class="block h-auto w-full"
      aria-hidden="true"
      focusable="false"
    >
      <g v-if="view.incoming">
        <circle
          cx="154"
          cy="34"
          r="30"
          class="fill-surface-2 stroke-border-strong"
          stroke-width="1.5"
        />
        <Send x="142" y="22" width="24" height="24" class="text-text" :stroke-width="1.7" />
        <path d="M154 65V91" class="stroke-border-strong" stroke-width="2" />
      </g>
      <rect
        x="9"
        y="92"
        width="290"
        height="147"
        rx="12"
        class="fill-surface-1 stroke-warning"
        stroke-width="1.5"
      />
      <template v-for="s in slots" :key="`${s.x}-${s.y}`">
        <rect
          v-if="s.state === 'empty'"
          :x="s.x"
          :y="s.y"
          width="26"
          height="18"
          rx="3.5"
          class="fill-surface-2"
        />
        <g v-else :class="s.state === 'new' && view.incoming ? 'scene-new' : ''">
          <SceneEnvelope :x="s.x" :y="s.y" />
        </g>
      </template>
      <path
        d="M154 244V258M154 282V298"
        class="stroke-critical"
        stroke-width="2"
        stroke-dasharray="4 5"
      />
      <circle cx="154" cy="270" r="12" class="fill-bg stroke-critical" stroke-width="1.6" />
      <path
        d="M150 266l8 8M158 266l-8 8"
        class="stroke-critical"
        stroke-width="1.9"
        stroke-linecap="round"
      />
      <circle cx="154" cy="330" r="30" class="fill-cause-root" />
      <Cpu x="142" y="318" width="24" height="24" class="text-on-cause-root" :stroke-width="1.7" />
    </svg>
    <p
      v-if="view.ready !== null && view.ready > 0"
      class="mt-3 text-center text-12 text-text-muted"
      data-testid="scene-scale"
    >
      {{ $t('causes.scene.scale', { n: count(scale.each), count: scale.each }, scale.each) }}
    </p>
  </div>
</template>
