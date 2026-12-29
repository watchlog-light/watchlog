<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Story, StoryCircle } from '@watchlog/security-words';
import { computed } from 'vue';
import type { Motion } from '@/composables/useMotion';
import { drawingOf, listOf, toneOf, WIDTH } from '@/lib/attack';
import type { Speaker } from '@/lib/security';
import { iconOf, isRound, LOOK, STROKE } from './attackLook';
import AttackRow from './AttackRow.vue';

// An attack as a drawing (ADR-357): the stranger, the server or cluster they are in with what
// they hold there, and whom it talks to. Dots move only along connections that are open now. On a
// narrow page the same circles are a list. A circle is a button: its facts come beside it.
const props = defineProps<{
  /** The attack as it is now: it gives every circle its place. */
  story: Story;
  /** The attack as it was at the moment that is shown; the same one while it is live. */
  shown: Story;
  s: Speaker;
  picked: string | null;
  motion: Motion;
  /** Too narrow for the drawing. */
  tall: boolean;
}>();
const emit = defineEmits<{ pick: [id: string | null] }>();

const drawing = computed(() => drawingOf(props.story));
const then = computed(
  () => new Map([...props.shown.circles, ...props.shown.more].map((c) => [c.id, c])),
);
const circles = computed(() =>
  props.story.circles.map((c) => ({
    ...(then.value.get(c.id) ?? c),
    id: c.id,
    side: c.side,
    here: then.value.has(c.id),
    place: drawing.value.circles.get(c.id)!,
  })),
);
const lines = computed(() =>
  drawing.value.lines.map((l) => {
    const now = props.shown.lines.find((x) => x.from === l.from && x.to === l.to);
    const line = now ?? { from: l.from, to: l.to, live: false };
    return {
      ...l,
      here: then.value.has(l.from) && then.value.has(l.to),
      live: line.live,
      ink: STROKE[toneOf(line, then.value)],
    };
  }),
);
/** Their machine is red while they are in it or can come back; before them it is only a machine. */
const held = computed(() => !['before', 'out', 'stopped'].includes(props.shown.state));
const frame = computed(() =>
  held.value
    ? 'border-page-red/40 bg-sec-red-zone'
    : props.shown.state === 'before'
      ? 'border-page-hairline bg-page-raised'
      : 'border-page-green/45 bg-sec-green-zone',
);

type Shown = StoryCircle & { here: boolean };
const groups = computed(() => {
  const byId = new Map(circles.value.map((c) => [c.id, c]));
  const rows = listOf(props.story).map((x) => ({ ...byId.get(x.id)!, tied: x.tied }));
  const of = (side: StoryCircle['side']) => rows.filter((c) => c.side === side);
  return { left: of('left'), inside: of('inside'), right: of('right') };
});
const pick = (c: Shown) => emit('pick', props.picked === c.id ? null : c.id);
const rowOf = (c: Shown & { tied: boolean }) => ({
  circle: c,
  tied: c.tied,
  s: props.s,
  picked: props.picked === c.id,
  here: c.here,
  motion: props.motion,
});
</script>

<template>
  <!-- A list on a narrow page: whoever came, their machine with what is in it, what is outside. -->
  <div
    v-if="tall"
    role="group"
    :aria-label="$t('security.attack.list')"
    class="flex min-w-0 flex-col gap-0.5"
    data-testid="attack-list"
  >
    <AttackRow v-for="c in groups.left" v-bind="rowOf(c)" :key="c.id" @click="pick(c)" />
    <div
      :class="[
        'my-1 rounded-[20px] border-[1.5px] pt-3 pb-1.5 transition-colors duration-500 motion-reduce:transition-none',
        frame,
      ]"
      data-testid="attack-frame"
      :data-held="held ? 'true' : 'false'"
    >
      <span class="block px-4 pb-2 text-14 [overflow-wrap:anywhere] text-page-muted">
        <b class="text-16 font-[680] text-page-text">{{ s.say(story.frame.title) }}</b>
        {{ s.say(story.frame.sub) }}
      </span>
      <AttackRow v-for="c in groups.inside" v-bind="rowOf(c)" :key="c.id" @click="pick(c)" />
    </div>
    <AttackRow v-for="c in groups.right" v-bind="rowOf(c)" :key="c.id" @click="pick(c)" />
  </div>

  <div
    v-else
    role="group"
    :aria-label="$t('security.attack.graph')"
    class="relative min-w-0 flex-1"
    :style="{ minHeight: `${drawing.height}px` }"
    data-testid="attack-graph"
  >
    <div
      :class="[
        'absolute top-2 bottom-2 rounded-[26px] border-[1.5px] transition-colors duration-500 motion-reduce:transition-none',
        frame,
      ]"
      :style="{ left: `${drawing.frame.left}%`, width: `${drawing.frame.width}%` }"
      :data-held="held ? 'true' : 'false'"
      data-testid="attack-frame"
    >
      <b
        class="absolute top-4 left-4.5 max-w-[58%] truncate text-[17px] leading-tight font-bold text-page-text"
        :title="s.say(story.frame.title)"
        >{{ s.say(story.frame.title) }}</b
      >
      <span class="absolute top-[42px] left-4.5 text-14 text-page-muted">{{
        s.say(story.frame.sub)
      }}</span>
    </div>
    <svg
      aria-hidden="true"
      :viewBox="`0 0 ${WIDTH} ${drawing.height}`"
      preserveAspectRatio="none"
      class="absolute inset-0 size-full"
    >
      <g
        v-for="l in lines"
        :key="l.key"
        :class="[
          'transition-opacity duration-500 motion-reduce:transition-none',
          l.here ? 'opacity-100' : 'opacity-0',
        ]"
        :data-live="l.live ? 'true' : 'false'"
        data-testid="attack-line"
      >
        <path
          :d="l.d"
          fill="none"
          :class="l.ink"
          stroke-width="2.5"
          stroke-opacity="0.45"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-if="l.live"
          :d="l.d"
          fill="none"
          :class="['flow', l.ink]"
          stroke-width="6"
          vector-effect="non-scaling-stroke"
          :data-motion="motion"
        />
      </g>
    </svg>
    <button
      v-for="c in circles"
      :key="c.id"
      type="button"
      :class="[
        'node absolute -mt-[37px] flex -translate-x-1/2 flex-col items-center text-center text-page-text focus-visible:outline-3 focus-visible:outline-offset-4 focus-visible:outline-page-text',
        !c.here && 'pointer-events-none scale-40 opacity-0',
      ]"
      :style="{
        left: `${c.place.x}%`,
        top: `${(c.place.y / drawing.height) * 100}%`,
        width: `min(148px, calc(${drawing.gap}% - 6px))`,
      }"
      :aria-pressed="picked === c.id ? 'true' : 'false'"
      :aria-hidden="c.here ? undefined : 'true'"
      :tabindex="c.here ? undefined : -1"
      :data-id="c.id"
      :data-kind="c.kind"
      :data-state="c.state"
      data-testid="attack-circle"
      @click="pick(c)"
    >
      <span
        :class="[
          'disc flex size-[74px] items-center justify-center border-[2.5px]',
          isRound(c) ? 'rounded-full' : 'rounded-[22px]',
          LOOK[c.state].box,
          picked === c.id && 'outline-3 outline-offset-4 outline-page-text',
        ]"
        aria-hidden="true"
      >
        <component :is="iconOf(c)" class="size-[34px]" :stroke-width="1.9" />
      </span>
      <b
        class="mt-2 line-clamp-2 max-w-full text-[15px] leading-tight font-[680] [overflow-wrap:anywhere]"
        >{{ s.say(c.title) }}</b
      >
      <span :class="['text-14 leading-snug', LOOK[c.state].ink]">{{ s.say(c.sub) }}</span>
    </button>
  </div>
</template>

<style scoped>
.node {
  transition:
    opacity 0.45s,
    scale 0.45s cubic-bezier(0.2, 1.4, 0.4, 1);
}
.disc {
  transition:
    background-color 0.5s,
    border-color 0.5s,
    box-shadow 0.3s;
}
.node:hover .disc {
  filter: brightness(1.04);
}
/* Dots along a connection that is open now. */
.flow {
  stroke-dasharray: 0.1 22;
  stroke-linecap: round;
  animation: flow 1.1s linear infinite;
}
@keyframes flow {
  from {
    stroke-dashoffset: 22.1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
[data-motion='paused'] {
  animation-play-state: paused;
}
[data-motion='off'] {
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  .node,
  .disc {
    transition: none;
  }
}
</style>
