<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { StoryCircle } from '@watchlog/security-words';
import type { Motion } from '@/composables/useMotion';
import type { Speaker } from '@/lib/security';
import { iconOf, isRound, LOOK } from './attackLook';

// One circle of an attack as a row, where the page is too narrow for the drawing.
defineProps<{
  circle: StoryCircle;
  s: Speaker;
  picked: boolean;
  /** Whether it was there at the moment that is shown. */
  here: boolean;
  /** Tied to the row above it: dots run down while they hold it. */
  tied: boolean;
  motion: Motion;
}>();
</script>

<template>
  <button
    type="button"
    :class="[
      'row relative flex min-h-[72px] w-full items-center gap-3.5 rounded-[16px] px-3.5 text-left text-page-text focus-visible:outline-3 focus-visible:-outline-offset-2 focus-visible:outline-page-text',
      picked && 'bg-page-pill',
      !here && 'invisible opacity-0',
    ]"
    :aria-pressed="picked ? 'true' : 'false'"
    :data-id="circle.id"
    :data-kind="circle.kind"
    :data-state="circle.state"
    data-testid="attack-circle"
  >
    <span
      v-if="tied && circle.state === 'bad'"
      :class="['drip absolute top-[-13px] left-[37px] h-6 w-1', LOOK.bad.ink]"
      :data-motion="motion"
      aria-hidden="true"
    />
    <span
      :class="[
        'relative flex size-[50px] flex-none items-center justify-center border-2 shadow-none!',
        isRound(circle) ? 'rounded-full' : 'rounded-[15px]',
        LOOK[circle.state].box,
      ]"
      aria-hidden="true"
    >
      <component :is="iconOf(circle)" class="size-[25px]" :stroke-width="1.9" />
    </span>
    <span class="min-w-0">
      <b class="block text-16 leading-snug font-[680] [overflow-wrap:anywhere]">{{
        s.say(circle.title)
      }}</b>
      <span :class="['text-14', LOOK[circle.state].ink]">{{ s.say(circle.sub) }}</span>
    </span>
  </button>
</template>

<style scoped>
.row {
  transition: opacity 0.4s;
}
.drip {
  background: radial-gradient(circle 2px, currentColor 98%, transparent) 0 0/4px 8px repeat-y;
  animation: drip 0.7s linear infinite;
}
@keyframes drip {
  to {
    background-position: 0 8px;
  }
}
[data-motion='paused'] {
  animation-play-state: paused;
}
[data-motion='off'] {
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  .row {
    transition: none;
  }
}
</style>
