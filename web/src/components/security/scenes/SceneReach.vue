<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { SecurityContainers } from '@watchlog/api-types';
import { computed, ref, watch } from 'vue';
import type { CardSize, SceneShape } from '@/composables/useCardSize';
import type { Motion } from '@/composables/useMotion';
import type { Speaker } from '@/lib/security';
import {
  hexagon,
  lookOf,
  pictureOf,
  reachHead,
  restSay,
  type Cell,
  type PlacedCell,
  type PlacedHome,
  type ReachScene,
} from '@/lib/securityReach';

// Containers (SPEC §4.20, ADR-360): each machine a large hexagon with its name, each pod or
// container a small one inside. The colour spreads from the pressed one as far as somebody in it
// would get, and the heading says it. Amber, because nobody is in there: red is a break-in. A small
// one is green only where the checks saw everything it may do, and grey otherwise. A dotted line is
// a connection the service map really saw. Everything can be reached with the keyboard: the
// chips below hold the risky ones, the hexagons are walked with the arrow keys.
const props = defineProps<{
  scene: ReachScene;
  looked: SecurityContainers;
  s: Speaker;
  open: Cell;
  motion: Motion;
  size: CardSize;
  shape: SceneShape;
}>();
const emit = defineEmits<{ pick: [id: string] }>();

const picture = computed(() => pictureOf(props.scene, props.shape));
const placed = computed(() => picture.value.homes.flatMap((h) => h.cells));
/** The pressed one, where it is drawn; one behind a "+12" has no hexagon of its own. */
const me = computed(() => {
  const p = placed.value.find((c) => c.cell.id === props.open.id);
  if (p) return p;
  const more = picture.value.homes.find((h) => h.home.name === props.open.home)?.more;
  return more ? { x: more.x, y: more.y } : null;
});
/** A power over a machine shows on the machine. */
const wide = computed(() => props.open.reach === 'machine' || props.open.reach === 'cluster');
const hit = (home: string) =>
  props.open.reach === 'cluster' || (props.open.reach === 'machine' && home === props.open.home);
const calm = computed(() => lookOf(props.scene, props.open) === 'ok');
const amber = computed(
  () =>
    wide.value || ['network', 'root'].includes(props.open.reach) || !!props.open.findings.length,
);

/** The colour gets there later the farther it is. */
const wait = (x: number, y: number) =>
  props.motion === 'off' || !me.value
    ? '0ms'
    : `${Math.round(Math.hypot(x - me.value.x, y - me.value.y) * (props.shape === 'tall' ? 2.2 : 1.7))}ms`;

const FILL = {
  ok: 'var(--sc-cell)',
  risk: 'var(--page-amber)',
  theirs: 'var(--page-red)',
  unknown: 'var(--sc-cell-unknown)',
};
const isMe = (c: Cell) => c.id === props.open.id;
const fill = (h: PlacedHome, p: PlacedCell) => {
  const look = lookOf(props.scene, p.cell);
  if (isMe(p.cell)) return 'var(--page-text)';
  if (look === 'theirs') return FILL.theirs;
  return hit(h.home.name) ? 'var(--sc-cell-hit)' : FILL[look];
};
/** A pod is grey because nobody reads its service account's rights; a row can't say that. */
const grey = computed(
  () =>
    props.scene.side === 'kubernetes' &&
    placed.value.some((p) => lookOf(props.scene, p.cell) === 'unknown'),
);
const dotted = (c: Cell) => ['risk', 'theirs'].includes(lookOf(props.scene, c));

/** To whom it really talks, each drawn once; with everything in reach a line adds nothing. */
const lines = computed(() => {
  const at = me.value;
  if (!at || props.open.reach === 'cluster') return [];
  const its = props.scene.talks.get(props.open.key);
  if (!its) return [];
  const near = [...its].flatMap((key) => {
    const all = placed.value
      .filter((p) => p.cell.key === key && !isMe(p.cell))
      .sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y));
    return all.length ? [all[0]!] : [];
  });
  return near.slice(0, 6).map((q) => ({
    id: q.cell.id,
    d: `M${at.x.toFixed(1)} ${at.y.toFixed(1)}Q${((at.x + q.x) / 2).toFixed(1)} ${(Math.min(at.y, q.y) - 34).toFixed(1)} ${q.x.toFixed(1)} ${q.y.toFixed(1)}`,
  }));
});

// ---- the chips ----

const FIRST = 6;
const all = ref(false);
watch(
  () => props.scene.side,
  () => (all.value = false),
);
const chips = computed(() => (all.value ? props.scene.risky : props.scene.risky.slice(0, FIRST)));
const pressed = (c: Cell) => props.open.key === c.key;
const ordinary = computed(() => props.scene.ordinary);
const rest = computed(() => restSay(props.s, props.scene, picture.value.rest, props.looked));

// ---- the keyboard ----

const svg = ref<SVGSVGElement | null>(null);
const stop = computed(() =>
  placed.value.some((p) => isMe(p.cell)) ? props.open.id : placed.value[0]?.cell.id,
);
const ARROW: Record<string, [number, number]> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};
/** The next one in the arrow's direction, on whichever machine it stands. */
function onKey(e: KeyboardEvent, from: PlacedCell) {
  const to = ARROW[e.key];
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    emit('pick', from.cell.id);
    return;
  }
  if (!to) return;
  e.preventDefault();
  let best: PlacedCell | null = null;
  let least = Infinity;
  for (const p of placed.value) {
    const [x, y] = [p.x - from.x, p.y - from.y];
    const along = x * to[0] + y * to[1];
    const off = Math.abs(x * to[1]) + Math.abs(y * to[0]);
    const cost = along + off * 2;
    if (along > 1 && cost < least) [best, least] = [p, cost];
  }
  if (!best) return;
  const id = best.cell.id;
  emit('pick', id);
  requestAnimationFrame(() =>
    svg.value?.querySelector<SVGElement>(`[data-cell="${CSS.escape(id)}"]`)?.focus(),
  );
}
const label = (c: Cell) =>
  `${props.s.page('scene.containers.cell', { name: c.pod, home: c.home })}: ${reachHead(props.s, props.scene, c)}`;
</script>

<template>
  <div class="scene" :data-size="size" :data-shape="shape" data-testid="scene-reach">
    <div class="top">
      <span class="lead">{{ $t('security.scene.containers.over') }}</span>
      <span v-if="grey" class="note" data-testid="scene-grey">{{
        $t('security.scene.containers.grey')
      }}</span>
    </div>
    <h2
      class="shead far"
      :data-ink="open.reach === 'theirs' ? 'red' : amber ? 'amber' : calm ? 'green' : undefined"
      data-testid="scene-reach-head"
    >
      {{ reachHead(s, scene, open) }}
    </h2>
    <svg
      ref="svg"
      :viewBox="`${picture.left} 0 ${picture.width} ${picture.height}`"
      role="group"
      :aria-label="s.say({ key: 'area.containers' })"
      data-testid="scene-homes"
      :data-motion="motion"
    >
      <g v-for="h in picture.homes" :key="h.home.name" data-testid="scene-home">
        <title v-if="h.name !== h.home.name">{{ h.home.name }}</title>
        <polygon
          class="home"
          :points="h.ring"
          stroke-width="2.5"
          stroke-linejoin="round"
          :style="{
            fill: hit(h.home.name) ? 'var(--sc-home-hit)' : 'var(--sc-home)',
            stroke: hit(h.home.name) ? 'var(--page-amber)' : 'var(--page-hairline)',
            transitionDelay: wait(h.x, h.y),
          }"
        />
        <text
          class="home"
          :x="h.x"
          :y="h.label"
          text-anchor="middle"
          :font-size="shape === 'tall' ? 13 : 13.5"
          font-weight="620"
          :style="{
            fill: hit(h.home.name) ? 'var(--page-amber-text)' : 'var(--page-muted)',
            transitionDelay: wait(h.x, h.y),
          }"
        >
          {{ h.name }}
        </text>
        <g v-for="p in h.cells" :key="p.cell.id">
          <polygon
            class="cell"
            role="button"
            :points="hexagon(p.x, p.y, p.r * (isMe(p.cell) ? 1.14 : 1))"
            :style="{
              fill: fill(h, p),
              transitionDelay: isMe(p.cell) ? '0ms' : wait(p.x, p.y),
            }"
            :aria-label="label(p.cell)"
            :aria-pressed="isMe(p.cell) ? 'true' : 'false'"
            :tabindex="stop === p.cell.id ? 0 : -1"
            :data-cell="p.cell.id"
            :data-look="lookOf(scene, p.cell)"
            :data-hit="hit(h.home.name) ? 'true' : undefined"
            data-testid="scene-cell"
            data-layout-exempt="touch-target"
            @click="emit('pick', p.cell.id)"
            @keydown="onKey($event, p)"
          >
            <title>{{ p.cell.pod }}</title>
          </polygon>
          <circle
            v-if="dotted(p.cell)"
            :cx="p.x"
            :cy="p.y"
            :r="p.r * 0.34"
            fill="var(--page-panel)"
            pointer-events="none"
          />
        </g>
        <text
          v-if="h.more"
          :x="h.more.x"
          :y="h.more.y + 4.5"
          text-anchor="middle"
          font-size="13"
          font-weight="650"
          class="more"
          data-testid="scene-cells-more"
        >
          +{{ h.more.n }}
        </text>
      </g>
      <path
        v-for="l in lines"
        :key="l.id"
        class="flow"
        :data-motion="motion"
        :d="l.d"
        fill="none"
        stroke="var(--page-text)"
        :stroke-width="shape === 'tall' ? 3 : 3.4"
        pointer-events="none"
        data-testid="scene-line"
      />
    </svg>
    <p v-if="rest" class="note rest" data-testid="scene-homes-rest">{{ rest }}</p>
    <div role="group" :aria-label="$t('security.scene.containers.group')" class="chips">
      <button
        v-for="c in chips"
        :key="c.key"
        type="button"
        class="chip"
        :aria-pressed="pressed(c) ? 'true' : 'false'"
        :title="c.name"
        :data-look="lookOf(scene, c)"
        data-testid="scene-chip"
        @click="emit('pick', c.id)"
      >
        <span aria-hidden="true" class="pip"></span><span class="its">{{ c.name }}</span>
      </button>
      <button
        v-if="scene.risky.length > FIRST"
        type="button"
        class="chip"
        :aria-expanded="all ? 'true' : 'false'"
        data-testid="scene-chips-more"
        @click="all = !all"
      >
        {{
          all
            ? $t('security.scene.containers.less')
            : $t('security.scene.containers.moreRisky', { n: scene.risky.length - FIRST })
        }}
      </button>
      <button
        v-if="ordinary"
        type="button"
        class="chip"
        :aria-pressed="open.id === ordinary.id ? 'true' : 'false'"
        :data-look="lookOf(scene, ordinary)"
        data-testid="scene-chip-ordinary"
        @click="emit('pick', ordinary.id)"
      >
        <span aria-hidden="true" class="pip"></span
        >{{ $t(`security.scene.containers.ordinary.${scene.side}`) }}
      </button>
    </div>
  </div>
</template>

<style scoped src="./scene.css"></style>
<style scoped>
.top {
  gap: 0 10px;
}
.lead {
  font-size: 15px;
  line-height: 1.5;
  color: var(--page-muted);
}
.far {
  font-size: 24px;
  line-height: 1.25;
  font-weight: 730;
  letter-spacing: -0.028em;
  overflow-wrap: anywhere;
  transition: color 0.3s;
}
.far[data-ink='amber'] {
  color: var(--page-amber-text);
}
.far[data-ink='green'] {
  color: var(--page-green-text);
}
.far[data-ink='red'] {
  color: var(--page-red-text);
}
svg {
  display: block;
  width: 100%;
  height: auto;
  margin-top: 8px;
}
.home {
  transition:
    fill 0.4s,
    stroke 0.4s;
}
.cell {
  cursor: pointer;
  transition: fill 0.3s;
}
.cell:hover {
  filter: brightness(1.18);
}
.cell:focus {
  outline: none;
}
.cell:focus-visible {
  stroke: var(--page-text);
  stroke-width: 3px;
  paint-order: stroke;
  filter: brightness(1.18);
}
.more {
  fill: var(--page-muted);
}
.flow {
  stroke-dasharray: 0.1 11;
  stroke-linecap: round;
  animation: flow 0.9s linear infinite;
}
.flow[data-motion='off'] {
  animation: none;
}
.flow[data-motion='paused'] {
  animation-play-state: paused;
}
svg[data-motion='off'] .home,
svg[data-motion='off'] .cell {
  transition: none;
}
.rest {
  padding-top: 4px;
  text-align: center;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0 6px;
}
.chip {
  display: flex;
  align-items: center;
  gap: 9px;
  max-width: 100%;
  min-height: 44px;
  padding: 0 16px;
  border-radius: 99px;
  background: var(--page-pill);
  font-size: 15px;
  font-weight: 600;
  color: var(--page-text);
  --pip: var(--page-neutral);
}
.chip[data-look='ok'] {
  --pip: var(--page-green);
}
.chip[data-look='risk'] {
  --pip: var(--page-amber);
}
.chip[data-look='theirs'] {
  --pip: var(--page-red);
}
.chip[aria-pressed='true'] {
  background: var(--page-text);
  color: var(--page-on-cta);
}
.chip:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
.its {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pip {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--pip);
}
@keyframes flow {
  from {
    stroke-dashoffset: 11.1;
  }
  to {
    stroke-dashoffset: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .flow {
    animation: none;
  }
  .home,
  .cell {
    transition: none;
  }
}
</style>
