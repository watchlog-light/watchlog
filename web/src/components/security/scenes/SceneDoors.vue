<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import type { Motion } from '@/composables/useMotion';
import type { Door } from '@/lib/securityScenes';

// Open ports (SPEC §4.20, ADR-359): one door for each port. How far the leaf swings, and its
// colour, say how bad it is — green is open on purpose, amber to close, grey closed, and a door
// that was just closed is green. The strangers on the floor are real connections. Every door is a
// button that opens its side box; the drawing is hidden from a screen reader, the label carries it.
const props = defineProps<{
  doors: Door[];
  /** The door whose side box is open. */
  open: string | null;
  motion: Motion;
  /** Show them all, past the first six. */
  all: boolean;
}>();
const emit = defineEmits<{ pick: [id: string]; more: [] }>();

const SIX = 6;
const shown = computed(() => (props.all ? props.doors : props.doors.slice(0, SIX)));
const rest = computed(() => props.doors.length - shown.value.length);

/** The look of a door, by what it is. */
const ROOM: Record<Door['kind'], string> = {
  web: 'var(--sc-ok-room)',
  done: 'var(--sc-ok-room)',
  fix: 'var(--sc-fix-room)',
  open: 'var(--sc-shut-room)',
  shut: 'var(--sc-shut-room)',
};
const LEAF: Record<Door['kind'], string> = {
  web: 'var(--sc-ok)',
  done: 'var(--sc-done)',
  fix: 'var(--sc-fix)',
  open: 'var(--sc-shut)',
  shut: 'var(--sc-shut)',
};
const LIGHT: Record<Door['kind'], string> = {
  web: 'var(--sc-ok-light)',
  fix: 'var(--sc-fix-light)',
  done: 'none',
  open: 'none',
  shut: 'none',
};
const INK: Record<Door['kind'], string> = {
  web: 'text-page-muted',
  open: 'text-page-muted',
  shut: 'text-page-muted',
  fix: 'text-sec-amber-text',
  done: 'text-page-green-text',
};
const DOT: Record<Door['kind'], string> = {
  web: 'bg-page-green',
  done: 'bg-page-green',
  fix: 'bg-page-amber',
  open: 'bg-page-neutral',
  shut: 'bg-page-neutral',
};

/** The leaf's transform: a shut door doesn't swing. */
const turn = (d: Door) => (d.turn > 0 ? `rotateY(-${d.turn}deg)` : 'none');
const knob = (d: Door) =>
  d.kind === 'shut' || d.kind === 'open' ? 'var(--page-muted)' : 'var(--sc-knob)';
const spill = (d: Door) => (d.kind === 'web' ? 1 : d.kind === 'fix' ? (d.turn > 44 ? 1 : 0.6) : 0);
const ring = (d: Door) =>
  props.open === d.id
    ? '0 0 0 4px var(--page-panel), 0 0 0 6.5px var(--page-text)'
    : '0 0 0 4px var(--sc-frame)';
/** A few strangers on the floor when one is at the door; they walk in, or knock and leave. */
const walkers = (d: Door) =>
  !d.busy || props.motion === 'off'
    ? []
    : [0, 1, 2].map((j) => ({
        cls: d.kind === 'web' ? 'walk' : 'knock',
        left: [50, 34, 66][j]! + '%',
        t: (3.4 + j * 0.7).toFixed(1) + 's',
        wait: (-j * 1.3).toFixed(1) + 's',
      }));
</script>

<template>
  <div class="scene">
    <h2 class="shead text-[21px] leading-tight font-[720] tracking-[-0.025em] text-page-text">
      <slot name="head" />
    </h2>
    <div
      role="group"
      :aria-label="$t('security.lanes.label')"
      class="doors mt-6 grid grid-cols-6 gap-x-5 gap-y-[26px] max-md:grid-cols-3 max-md:gap-y-8"
    >
      <button
        v-for="d in shown"
        :key="d.id"
        type="button"
        class="door relative flex flex-col items-center border-0 bg-transparent p-0 text-center text-page-text"
        :aria-pressed="open === d.id ? 'true' : 'false'"
        :aria-label="d.label"
        :data-door="d.lane.why ?? d.id"
        :data-kind="d.kind"
        data-testid="scene-door"
        @click="emit('pick', d.id)"
      >
        <b class="text-16 leading-tight font-[680] whitespace-nowrap">{{ d.name }}</b>
        <span class="text-14 text-page-muted tabular-nums">{{ d.port }}</span>
        <span
          aria-hidden="true"
          class="room relative mt-[30px] h-[206px] w-full max-w-[122px] max-md:h-[158px]"
          :style="{ background: ROOM[d.kind], boxShadow: ring(d) }"
        >
          <span
            class="leaf absolute inset-0 box-border border-[1.5px]"
            :data-motion="motion"
            :style="{ background: LEAF[d.kind], transform: turn(d) }"
          >
            <i class="panel top"></i>
            <i class="panel bottom"></i>
            <i class="knob" :style="{ background: knob(d) }"></i>
          </span>
        </span>
        <span aria-hidden="true" class="floor relative h-[84px] w-[128%] overflow-hidden">
          <i
            class="absolute inset-0"
            :style="{
              background: LIGHT[d.kind],
              opacity: spill(d),
              clipPath: 'polygon(14% 0, 86% 0, 100% 100%, 0 100%)',
            }"
          ></i>
          <i
            v-for="(w, j) in walkers(d)"
            :key="j"
            :class="['walker', w.cls, { paused: motion === 'paused' }, DOT[d.kind]]"
            :style="{ left: w.left, animationDuration: w.t, animationDelay: w.wait }"
          ></i>
        </span>
        <span :class="['mt-1 text-14 leading-snug font-[560] tabular-nums', INK[d.kind]]">{{
          d.came
        }}</span>
      </button>
    </div>
    <button
      v-if="rest > 0 || all"
      type="button"
      class="mt-6 inline-flex min-h-11 items-center rounded-full px-1 text-[15px] font-semibold text-page-body hover:text-page-text hover:underline focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-page-text"
      data-testid="scene-doors-all"
      @click="emit('more')"
    >
      {{
        all
          ? $t('security.scene.ports.fewer')
          : $t('security.scene.ports.showAll', { n: doors.length })
      }}
    </button>
  </div>
</template>

<style scoped>
.scene {
  flex: 999 1 600px;
  min-width: 0;
  padding: 10px 12px 0;
}
.room {
  border-radius: 13px 13px 0 0;
  perspective: 1000px;
  transition:
    background 0.5s,
    box-shadow 0.2s;
}
.leaf {
  border-radius: 13px 13px 0 0;
  border-color: var(--sc-leaf-edge);
  transform-origin: left;
  transition:
    transform 0.8s cubic-bezier(0.3, 1.25, 0.5, 1),
    background 0.5s;
}
.leaf[data-motion='off'] {
  transition: none;
}
.door:hover .leaf {
  filter: brightness(1.07);
}
.panel {
  position: absolute;
  left: 17%;
  right: 17%;
  border-radius: 6px;
  box-shadow: inset 0 0 0 1.5px var(--sc-line);
}
.panel.top {
  top: 9%;
  height: 30%;
}
.panel.bottom {
  bottom: 9%;
  height: 38%;
}
.knob {
  position: absolute;
  right: 9px;
  top: 47%;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.walker {
  position: absolute;
  top: 0;
  width: 11px;
  height: 11px;
  margin-left: -5px;
  border-radius: 50%;
}
.walk {
  animation: walk 4s linear infinite both;
}
.knock {
  animation: knock 3s ease-out infinite both;
}
.walker.paused {
  animation-play-state: paused;
}
@keyframes walk {
  0% {
    transform: translateY(80px) scale(1.25);
    opacity: 0;
  }
  15% {
    opacity: 1;
  }
  85% {
    opacity: 1;
  }
  100% {
    transform: translateY(-6px) scale(0.55);
    opacity: 0;
  }
}
@keyframes knock {
  0% {
    transform: translateY(80px) scale(1.25);
    opacity: 0;
  }
  18% {
    opacity: 1;
  }
  55% {
    transform: translateY(5px) scale(0.8);
    opacity: 1;
  }
  72% {
    transform: translateY(16px) scale(0.8);
    opacity: 1;
  }
  100% {
    transform: translateY(34px) scale(0.8);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .walk,
  .knock {
    animation: none;
    opacity: 0;
  }
  .leaf {
    transition: none;
  }
}
</style>
