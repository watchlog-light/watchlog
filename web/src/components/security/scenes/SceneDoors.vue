<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed } from 'vue';
import type { CardSize, SceneShape } from '@/composables/useCardSize';
import type { Motion } from '@/composables/useMotion';
import { shortened } from '@/lib/securityReach';
import { sameDoor, STANDS_OPEN, type Door, type DoorKind } from '@/lib/securityScenes';

// Open ports (SPEC §4.20, ADR-360): one door for each port, with a look of its own for each state,
// so that an open one can never be taken for a closed one. Green stands wide open on purpose;
// amber is to close, or ajar and maybe yours; a pale grey one is open and that is all we know;
// dark ones are shut; a dashed one nobody could look at. Who walks there is a real connection of
// the last half minute. Every door is a button; the drawing is hidden from a screen reader, and
// its label says everything.
const props = defineProps<{
  doors: Door[];
  /** The pressed door. */
  open: Door | null;
  motion: Motion;
  size: CardSize;
  shape: SceneShape;
  /** All of them, not only the first six. */
  all: boolean;
}>();
const emit = defineEmits<{ pick: [door: Door]; more: [] }>();

const FIRST = 6;
const shown = computed(() => (props.all ? props.doors : props.doors.slice(0, FIRST)));

const ROOM: Record<DoorKind, string> = {
  web: 'var(--sc-ok-room)',
  fix: 'var(--sc-fix-room)',
  guess: 'var(--sc-fix-room)',
  new: 'var(--sc-fix-room)',
  open: 'var(--sc-open-room)',
  login: 'var(--sc-shut-room)',
  key: 'var(--sc-shut-room)',
  closed: 'var(--sc-shut-room)',
  done: 'var(--sc-shut-room)',
  blind: 'transparent',
};
const LEAF: Record<DoorKind, string> = {
  web: 'var(--sc-ok)',
  fix: 'var(--sc-fix)',
  guess: 'var(--sc-fix)',
  new: 'var(--sc-fix)',
  open: 'var(--sc-shut)',
  login: 'var(--sc-shut)',
  key: 'var(--sc-shut)',
  closed: 'var(--sc-shut)',
  done: 'var(--sc-done)',
  blind: 'transparent',
};
const LIGHT: Partial<Record<DoorKind, string>> = {
  web: 'var(--sc-ok-light)',
  fix: 'var(--sc-fix-light)',
  guess: 'var(--sc-fix-light)',
  new: 'var(--sc-fix-light)',
  open: 'var(--sc-open-light)',
};
/** How much of the light falls on the floor: less from a door that is only ajar. */
const spill = (d: Door) =>
  !STANDS_OPEN.has(d.kind) ? 0 : d.kind === 'web' || d.kind === 'open' || d.turn > 40 ? 1 : 0.6;
/** A few doors have room for longer names: each stands in a wider place, itself as wide as ever. */
const roomy = computed(() =>
  props.shape === 'tall' ? 1 : ([1, 2, 2, 2, 1.5, 1.2][shown.value.length] ?? 1),
);
/** The machine that tells two "SSH" apart: beside the port, or below it where that is too long. */
const letters = computed(() => (props.shape === 'mid' ? 8 : 12));
const two = computed(() =>
  shown.value.some(
    (d) => d.at && (props.shape === 'mid' || `${d.port} · ${d.at}`.length > letters.value),
  ),
);
const isOpen = (d: Door) => !!props.open && sameDoor(d, props.open) && d.kind === props.open.kind;
const ring = (d: Door) =>
  isOpen(d)
    ? '0 0 0 4px var(--page-panel), 0 0 0 6.5px var(--page-text)'
    : d.kind === 'blind'
      ? 'none'
      : '0 0 0 4px var(--sc-frame)';
/** One for each connection of the last half minute, four at most: this is a floor, not a count. */
const walkers = (d: Door, i: number) =>
  props.motion === 'off'
    ? []
    : Array.from({ length: Math.min(4, d.visits.public + d.visits.private) }, (_, j) => ({
        left: `${[50, 34, 66, 44][j]}%`,
        animationDuration: `${(3.4 + j * 0.7 + (i % 6) * 0.2).toFixed(1)}s`,
        animationDelay: `${(-j * 1.3 - (i % 6) * 0.6).toFixed(1)}s`,
      }));
</script>

<template>
  <div class="scene" :data-size="size" :data-shape="shape" data-testid="scene-doors">
    <h2 class="shead"><slot name="head" /></h2>
    <div
      role="group"
      :aria-label="$t('security.scene.ports.group')"
      class="doors"
      :class="{ few: shown.length < (shape === 'tall' ? 3 : 6) }"
      :style="{ '--n': shown.length, '--f': roomy }"
    >
      <button
        v-for="(d, i) in shown"
        :key="`${d.key} ${d.nodes.join()}`"
        type="button"
        class="door"
        :aria-pressed="isOpen(d) ? 'true' : 'false'"
        :aria-label="d.label"
        :data-kind="d.kind"
        :data-door="d.why"
        :data-open="STANDS_OPEN.has(d.kind) ? 'true' : 'false'"
        data-testid="scene-door"
        @click="emit('pick', d)"
      >
        <b class="dname" :title="d.name">{{ d.name }}</b>
        <span class="port" :data-two="two || undefined" :title="d.at || undefined"
          >{{ d.port
          }}<template v-if="d.at"
            ><i v-if="!two"> · </i><i class="at">{{ shortened(d.at, letters) }}</i></template
          ></span
        >
        <span
          aria-hidden="true"
          class="room"
          :style="{ background: ROOM[d.kind], boxShadow: ring(d) }"
        >
          <span
            class="leaf"
            :data-motion="motion"
            :style="{
              background: LEAF[d.kind],
              transform: d.turn ? `rotateY(-${d.turn}deg)` : 'none',
            }"
          >
            <i class="panel top"></i>
            <i class="panel bottom"></i>
            <i class="knob"></i>
            <b v-if="d.kind === 'blind'" class="ask">?</b>
          </span>
        </span>
        <span aria-hidden="true" class="floor">
          <i class="light" :style="{ background: LIGHT[d.kind] ?? 'none', opacity: spill(d) }"></i>
          <i
            v-for="(w, j) in walkers(d, i)"
            :key="j"
            :class="['walker', d.way === 'in' ? 'walk' : 'knock']"
            :data-motion="motion"
            :style="w"
          ></i>
        </span>
        <span class="came" data-testid="scene-came">{{ d.came }}</span>
      </button>
    </div>
    <button
      v-if="doors.length > FIRST"
      type="button"
      class="all"
      :aria-expanded="all ? 'true' : 'false'"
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

<style scoped src="./scene.css"></style>
<style scoped>
.doors {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 26px 20px;
  margin-top: 26px;
}
/* Fewer than a row: as wide as in a full one, and in the middle. */
.doors.few {
  grid-template-columns: repeat(var(--n), calc((100% - 5 * var(--gap, 20px)) / 6 * var(--f)));
  justify-content: center;
}
.door {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  color: var(--page-text);
  text-align: center;
  --came: var(--page-muted);
  --dot: var(--page-neutral);
}
.door:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 6px;
  border-radius: 13px;
}
/* Its ring lies over the frames of its neighbours, however close they stand. */
.door[aria-pressed='true'] {
  z-index: 1;
}
.door[data-kind='web'] {
  --dot: var(--page-green);
}
.door[data-kind='fix'],
.door[data-kind='guess'],
.door[data-kind='new'] {
  --came: var(--page-amber-text);
  --dot: var(--page-amber);
}
.door[data-kind='done'] {
  --came: var(--page-green-text);
}
.dname {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 16px;
  line-height: 1.3;
  font-weight: 680;
}
/* A door nobody could look at has no port: its line stays as high. */
.port::after {
  content: '\200b';
}
.port {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  line-height: 1.5;
  color: var(--page-muted);
  font-variant-numeric: tabular-nums;
}
.port i {
  font-style: normal;
}
.port[data-two] {
  min-height: 3em;
}
.port[data-two]::after {
  content: none;
}
.port[data-two] .at {
  display: block;
}
.room {
  position: relative;
  width: calc(100% / var(--f, 1));
  max-width: 122px;
  height: 206px;
  margin-top: 30px;
  border-radius: 13px 13px 0 0;
  perspective: 1000px;
  transition:
    background 0.5s,
    box-shadow 0.2s;
}
.leaf {
  position: absolute;
  inset: 0;
  box-sizing: border-box;
  border: 1.5px solid var(--sc-leaf-edge);
  border-radius: 13px 13px 0 0;
  transform-origin: left;
  transition:
    transform 0.8s cubic-bezier(0.3, 1.25, 0.5, 1),
    background 0.5s;
}
.door[data-kind='blind'] .leaf {
  border: 2px dashed var(--page-neutral);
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
  top: 47%;
  right: 9px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--page-muted);
}
.door[data-open='true'] .knob,
.door[data-kind='done'] .knob {
  background: var(--sc-knob);
}
.door[data-kind='blind'] .knob {
  background: transparent;
}
.ask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 40px;
  font-weight: 600;
  color: var(--page-muted);
}
.floor {
  position: relative;
  width: calc(128% / var(--f, 1));
  height: 84px;
  overflow: hidden;
}
.light {
  position: absolute;
  inset: 0;
  clip-path: polygon(14% 0, 86% 0, 100% 100%, 0 100%);
  transition: opacity 0.6s;
}
.walker {
  position: absolute;
  top: 0;
  width: 11px;
  height: 11px;
  margin-left: -5px;
  border-radius: 50%;
  background: var(--dot);
}
.came {
  margin-top: 4px;
  font-size: 14px;
  line-height: 1.35;
  font-weight: 560;
  color: var(--came);
  font-variant-numeric: tabular-nums;
}
.all {
  min-height: 44px;
  margin-top: 14px;
  border-radius: 99px;
  font-size: 15px;
  font-weight: 600;
  color: var(--page-body);
}
.all:hover {
  color: var(--page-text);
  text-decoration: underline;
}
.all:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
.scene:not([data-size='wide']) .doors {
  --gap: 11px;
  gap: 26px 11px;
}
.scene[data-size='middle'] .dname,
.scene[data-size='narrow'][data-shape='wide'] .dname {
  font-size: 14px;
}
.scene:not([data-size='wide']) .room {
  height: 158px;
}
.scene:not([data-size='wide']) .floor {
  height: 64px;
}
.scene[data-shape='tall'] .doors {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 30px 14px;
}
.scene[data-shape='tall'] .doors.few {
  grid-template-columns: repeat(var(--n), calc((100% - 28px) / 3));
}
.scene[data-shape='tall'] .room {
  height: 158px;
  margin-top: 22px;
}
.scene[data-shape='tall'] .floor {
  height: 58px;
}
/* A short row beside the side box: six narrow doors, as in a full one. */
.scene[data-shape='mid'] .doors {
  --gap: 8px;
  gap: 26px 8px;
}
.scene[data-shape='mid'] .dname {
  font-size: 13px;
  letter-spacing: -0.015em;
}
.scene[data-shape='mid'] .port,
.scene[data-shape='mid'] .came {
  font-size: 13px;
}
.walk {
  animation: walk 4s linear infinite both;
}
.knock {
  animation: knock 3s ease-out infinite both;
}
.walker[data-motion='paused'] {
  animation-play-state: paused;
}
@keyframes walk {
  0% {
    transform: translateY(80px) scale(1.25);
    opacity: 0;
  }
  15%,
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
  .walker {
    display: none;
  }
  .leaf {
    transition: none;
  }
}
</style>
