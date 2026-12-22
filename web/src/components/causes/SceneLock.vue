<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { Clock, Lock, Package } from '@lucide/vue';
import { computed } from 'vue';
import type { SceneView } from '@/lib/cause-scene';

// PostgreSQL's row lock (ADR-328): who waits, the table with one locked row, and who holds it.
const props = defineProps<{ view: SceneView; upright?: boolean }>();
const ROW = [0, 1, 2, 3, 4];
/** The grey bars that stand for a row's columns: [x, width]. */
const BARS = computed(() =>
  props.upright
    ? [
        [32, 44],
        [98, 32],
        [156, 48],
      ]
    : [
        [366, 58],
        [458, 44],
        [550, 66],
        [642, 40],
      ],
);
</script>

<template>
  <svg
    v-if="!upright"
    viewBox="0 0 1088 176"
    class="h-auto w-full"
    aria-hidden="true"
    focusable="false"
  >
    <circle class="scene-halo stroke-warning" cx="110" cy="88" r="38" fill="none" />
    <circle
      cx="110"
      cy="88"
      r="38"
      class="fill-surface-2 stroke-border-strong"
      stroke-width="1.5"
    />
    <Clock x="95" y="73" width="30" height="30" class="text-text" :stroke-width="1.7" />
    <path d="M150 88H340" class="stroke-warning" stroke-width="2" stroke-dasharray="6 7" />
    <rect
      x="342"
      y="4"
      width="404"
      height="168"
      rx="12"
      class="fill-surface-1 stroke-border-strong"
      stroke-width="1.5"
    />
    <template v-for="r in ROW" :key="r">
      <rect
        x="354"
        :y="16 + r * 30"
        width="380"
        height="24"
        rx="5"
        :class="r === 2 ? 'fill-warning' : 'fill-surface-2'"
      />
      <rect
        v-for="[x, w] in BARS"
        :key="x"
        :x="x"
        :y="25 + r * 30"
        :width="w"
        height="6"
        rx="3"
        :class="r === 2 ? 'fill-bg' : 'fill-border-strong'"
        :fill-opacity="r === 2 ? 0.5 : 0.8"
      />
    </template>
    <path d="M768 88H940" class="stroke-cause-root" stroke-width="2" />
    <circle cx="746" cy="88" r="21" class="fill-bg stroke-warning" stroke-width="1.8" />
    <Lock x="735" y="77" width="22" height="22" class="text-warning" :stroke-width="1.7" />
    <circle cx="978" cy="88" r="38" class="fill-cause-root" />
    <Package x="963" y="73" width="30" height="30" class="text-on-cause-root" :stroke-width="1.7" />
  </svg>

  <svg v-else viewBox="0 0 308 364" class="h-auto w-full" aria-hidden="true" focusable="false">
    <circle
      cx="154"
      cy="34"
      r="30"
      class="fill-surface-2 stroke-border-strong"
      stroke-width="1.5"
    />
    <Clock x="142" y="22" width="24" height="24" class="text-text" :stroke-width="1.7" />
    <path d="M154 65V91" class="stroke-warning" stroke-width="2" stroke-dasharray="4 5" />
    <rect
      x="9"
      y="92"
      width="270"
      height="168"
      rx="12"
      class="fill-surface-1 stroke-border-strong"
      stroke-width="1.5"
    />
    <template v-for="r in ROW" :key="r">
      <rect
        x="21"
        :y="104 + r * 30"
        width="246"
        height="24"
        rx="5"
        :class="r === 2 ? 'fill-warning' : 'fill-surface-2'"
      />
      <rect
        v-for="[x, w] in BARS"
        :key="x"
        :x="x"
        :y="113 + r * 30"
        :width="w"
        height="6"
        rx="3"
        :class="r === 2 ? 'fill-bg' : 'fill-border-strong'"
        :fill-opacity="r === 2 ? 0.5 : 0.8"
      />
    </template>
    <circle cx="279" cy="176" r="19" class="fill-bg stroke-warning" stroke-width="1.8" />
    <Lock x="269" y="166" width="20" height="20" class="text-warning" :stroke-width="1.7" />
    <path d="M154 261V298" class="stroke-cause-root" stroke-width="2" />
    <circle cx="154" cy="330" r="30" class="fill-cause-root" />
    <Package
      x="142"
      y="318"
      width="24"
      height="24"
      class="text-on-cause-root"
      :stroke-width="1.7"
    />
  </svg>
</template>
