<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { useLaneDots } from '@/composables/useLaneDots';
import type { Motion } from '@/composables/useMotion';
import { WINDOW_S, type Dot, type LaneView } from '@/lib/security';
import { LANE_ICON } from './securityIcons';

// The ways in (SPEC §4.20): each lane is a port, what stands there and whom it leads to. A dot is
// one connection that really came in the last half minute: solid from outside, pale from the
// machine's own network. It goes through an open door, and as far as a lock: what happened there
// it doesn't say. With reduced motion they stand still.
const props = defineProps<{
  lanes: LaneView[];
  dots: Record<string, Dot[]>;
  motion: Motion;
}>();
/** This many are enough to see what matters; the rest are one press away. */
const FIRST = 6;
const all = ref(false);
/** A button that hides a single lane would take that lane's own place. */
const many = computed(() => props.lanes.length > FIRST + 1);
const shown = computed(() =>
  all.value || !many.value ? props.lanes : props.lanes.slice(0, FIRST),
);

const INK: Record<LaneView['mood'], string> = {
  warn: 'text-page-amber-text',
  ok: 'text-page-green-text',
  calm: 'text-page-muted',
};
const BOX: Record<LaneView['mood'], string> = {
  warn: 'border-page-amber bg-sec-amber-node text-page-amber-text',
  ok: 'border-page-green bg-sec-green-node text-page-green-text',
  calm: 'border-page-neutral bg-page-raised text-page-muted',
};
const DOT: Record<LaneView['mood'], string> = {
  warn: 'bg-page-amber',
  ok: 'bg-page-green',
  calm: 'bg-page-muted',
};
const { moving, arrived } = useLaneDots(toRef(props, 'dots'), toRef(props, 'motion'));
/** Standing dots: a few, spread over the track. */
const still = (dots: Dot[]) => {
  const every = Math.ceil(dots.length / 5) || 1;
  return dots.filter((_, i) => i % every === 0);
};
</script>

<template>
  <div class="min-w-0 pt-1 pb-3.5 md:pl-3" data-testid="security-lanes">
    <p v-if="!lanes.length" class="py-6 text-16 text-page-muted">{{ $t('security.lanes.none') }}</p>
    <ul v-else class="flex flex-col gap-2.5" :aria-label="$t('security.lanes.label')">
      <li
        v-for="l in shown"
        :key="l.id"
        class="flex min-h-19 items-center gap-3.5"
        :data-mood="l.mood"
        data-testid="security-lane"
      >
        <span class="min-w-0 flex-[0_0_158px] max-md:flex-[0_0_132px]">
          <b
            class="line-clamp-2 text-16 leading-snug font-[680] [overflow-wrap:anywhere] text-page-text"
            :title="l.name"
            >{{ l.name }}</b
          >
          <span :class="['block text-14 leading-snug', INK[l.mood]]">{{ l.say }}</span>
          <!-- On a phone the lane has no room for whom it leads to. -->
          <span
            class="line-clamp-2 text-14 leading-snug [overflow-wrap:anywhere] text-page-muted md:hidden"
            >{{ l.to }}</span
          >
        </span>
        <span
          class="relative h-8.5 min-w-10 flex-[1_1_60px] overflow-hidden rounded-full bg-page-pill"
          aria-hidden="true"
        >
          <template v-if="motion === 'off'">
            <i
              v-for="d in still(dots[l.id] ?? [])"
              :key="d.key"
              :class="['absolute top-3 size-2.5 rounded-full', DOT[l.mood], !d.outside && 'pale']"
              :style="{ left: `${6 + (d.delay / WINDOW_S) * 84}%` }"
            />
          </template>
          <template v-else>
            <i
              v-for="d in moving[l.id] ?? []"
              :key="d.key"
              :class="['dot', l.icon === 'lock' && 'stops']"
              :data-paused="motion === 'paused' ? '' : undefined"
              data-testid="security-dot"
              @animationend="arrived(l.id, d.key)"
              ><i :class="['block size-2.5 rounded-full', DOT[l.mood], !d.outside && 'pale']"
            /></i>
          </template>
        </span>
        <span
          :class="[
            'flex size-14.5 flex-none items-center justify-center rounded-[18px] border-[2.5px]',
            BOX[l.mood],
          ]"
          aria-hidden="true"
        >
          <component :is="LANE_ICON[l.icon]" class="size-7" :stroke-width="1.9" />
        </span>
        <span class="min-w-0 flex-[0_0_156px] max-md:hidden">
          <b
            class="line-clamp-2 text-16 leading-snug font-[680] [overflow-wrap:anywhere] text-page-text"
            :title="l.names || undefined"
            >{{ l.to }}</b
          >
          <span class="block text-14 leading-snug text-page-muted">{{ l.toSay }}</span>
        </span>
      </li>
    </ul>
    <button
      v-if="many"
      type="button"
      class="mt-3 inline-flex min-h-11 items-center rounded-full bg-page-pill px-4.5 text-14 font-semibold text-page-text hover:bg-page-secondary-hover focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-page-text"
      :aria-expanded="all ? 'true' : 'false'"
      data-testid="security-lanes-all"
      @click="all = !all"
    >
      {{ all ? $t('security.lanes.less') : $t('security.lanes.all', { n: lanes.length }) }}
    </button>
  </div>
</template>

<style scoped>
.dot {
  position: absolute;
  top: 12px;
  left: 0;
  width: 100%;
  height: 10px;
  animation: pass 3.4s linear both;
}
.stops {
  animation-name: stop;
}
.dot[data-paused] {
  animation-play-state: paused;
}
.pale {
  opacity: 0.45;
}
@keyframes pass {
  from {
    transform: translateX(-14px);
  }
  to {
    transform: translateX(100%);
  }
}
/* Up to the lock, a little back, and gone. */
@keyframes stop {
  0% {
    opacity: 1;
    transform: translateX(-14px);
  }
  72% {
    opacity: 1;
    transform: translateX(calc(100% - 16px));
  }
  82% {
    opacity: 1;
    transform: translateX(calc(100% - 34px));
  }
  100% {
    opacity: 0;
    transform: translateX(calc(100% - 44px));
  }
}
</style>
