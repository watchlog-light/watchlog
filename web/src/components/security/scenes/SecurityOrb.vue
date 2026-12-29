<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { CardSize, SceneShape } from '@/composables/useCardSize';
import type { Motion } from '@/composables/useMotion';
import { shortened } from '@/lib/securityReach';
import { FLIGHT_S, STANDS_OPEN, type Door, type OrbScene } from '@/lib/securityScenes';

// Right now (SPEC §4.20, ADR-360): the sphere. Its skin is your wall, each hole a port, your
// machines inside. A light is a real connection of the last half minute, solid from outside and
// pale from your own network, so nothing flies when nobody connects. A port that is open always
// looks open, whether or not we know what it is; a shut one is an empty ring, one nobody could look
// at a dashed one. The canvas is hidden from a screen reader; the labels around it are buttons
// and carry the scene. It stands still with reduced motion, when paused, off screen and in a
// hidden tab.
const props = defineProps<{
  scene: OrbScene;
  /** The lights in words, and what has no place on the sphere. */
  lights: string;
  rest: string;
  /** Somebody said a login wasn't theirs: the wall turns red from the door they came in by. */
  breached: boolean;
  motion: Motion;
  size: CardSize;
  shape: SceneShape;
}>();
const emit = defineEmits<{ pick: [door: Door] }>();

const canvas = ref<HTMLCanvasElement | null>(null);
/** The labels stand below the sphere, not around it. */
const below = computed(() => props.size === 'narrow' || props.shape !== 'wide');

// The skin: 760 points on a sphere by the golden angle. The six holes and their labels have
// fixed places, so the wall reads the same every time.
const SKIN = Array.from({ length: 760 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 760;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963;
  return [Math.cos(a) * r, y, Math.sin(a) * r] as const;
});
const unit = (x: number, y: number) => [x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))] as const;
const HOLES = [
  unit(-0.62, -0.5),
  unit(0.66, -0.46),
  unit(0.76, 0.06),
  unit(-0.78, 0.04),
  unit(-0.56, 0.56),
  unit(0.56, 0.56),
];
const SEAT: ['l' | 'r', number][] = [
  ['l', 14],
  ['r', 14],
  ['r', 47],
  ['l', 47],
  ['l', 80],
  ['r', 80],
];
const MACHINES = [
  [0, -0.45],
  [1, -0.45],
  [-1, -0.45],
  [0.5, 0.42],
  [-0.5, 0.42],
] as const;

type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const hex = (v: string): Rgb => {
  const h = v.replace('#', '');
  const n = parseInt(h.length === 3 ? [...h].map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
function readPalette(el: Element) {
  const g = getComputedStyle(el);
  const v = (name: string) => g.getPropertyValue(`--sc-orb-${name}`).trim();
  return {
    skin: hex(v('skin')),
    web: hex(v('web')),
    fix: hex(v('fix')),
    bad: hex(v('bad')),
    calm: hex(v('calm')),
    line: v('line'),
    core: v('core'),
    back: Number(v('back')) || 0.1,
    front: Number(v('front')) || 0.9,
    glow: Number(v('glow')) || 0.2,
    home: Number(v('home')) || 0.9,
  };
}
type Palette = ReturnType<typeof readPalette>;
let palette: Palette | null = null;

const ease = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** A colour for the canvas as 8-digit hex, built at runtime so no literal sits in the source. */
const byte = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0');
const css = (c: Rgb, o: number) => `#${byte(c[0])}${byte(c[1])}${byte(c[2])}${byte(o * 255)}`;
const tint = (a: Rgb, b: Rgb, t: number, o: number) =>
  css([mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)], o);

const hue = (p: Palette, d: Door): Rgb =>
  d.kind === 'web' || d.kind === 'done'
    ? p.web
    : d.kind === 'fix' || d.kind === 'guess' || d.kind === 'new'
      ? p.fix
      : p.calm;
/** The hole they came in by: SSH, since that is where people log in. */
const entry = computed(() => {
  const i = props.scene.doors.findIndex((d) => d.lane?.kind === 'ssh');
  return HOLES[i < 0 ? 2 : i]!;
});

let raf = 0;
let clock = 3;
let last = 0;
let red = 0; // eases to 1 while breached
/** How far each hole is closed, by door: one that was just closed shuts slowly. */
let shut = new Map<string, number>();

function draw() {
  const cv = canvas.value;
  const g = cv?.getContext('2d');
  const p = palette;
  if (!cv || !g || !p) return;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  const q = Math.min(2, window.devicePixelRatio || 1);
  if (!w) return;
  if (cv.width !== Math.round(w * q) || cv.height !== Math.round(h * q)) {
    cv.width = Math.round(w * q);
    cv.height = Math.round(h * q);
  }
  g.setTransform(q, 0, 0, q, 0, 0);
  g.clearRect(0, 0, w, h);
  g.lineCap = 'round';
  const still = props.motion === 'off';
  const R = Math.min(w * (below.value ? 0.36 : 0.26), h * 0.41);
  const cx = w / 2;
  const cy = h * 0.49;
  const yaw = still ? 0 : Math.sin(clock * 0.24) * 0.13;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const step = still ? 1 : 0.05;
  const { doors, lights } = props.scene;
  red = mix(red, props.breached ? 1 : 0, step);
  const closed = doors.map((d) => {
    const to = STANDS_OPEN.has(d.kind) ? 0 : 1;
    const was = shut.get(d.key);
    return was === undefined ? to : mix(was, to, step);
  });
  shut = new Map(doors.map((d, i) => [d.key, closed[i]!]));
  const at = (pt: readonly number[]) => {
    const x = pt[0]! * cs + pt[2]! * sn;
    const z = -pt[0]! * sn + pt[2]! * cs;
    const d = 1 + z * 0.1;
    return [cx + x * R * d, cy + pt[1]! * R * d, z] as const;
  };
  const glow = (x: number, y: number, r: number, c: Rgb, a: number) => {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, css(c, a));
    f.addColorStop(1, css(c, 0));
    g.fillStyle = f;
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
  };
  glow(cx, cy, R * 1.3, props.breached ? p.bad : p.web, p.glow);
  const from = entry.value;
  const skin = SKIN.map((pt) => {
    let open = 0;
    for (let i = 0; i < doors.length; i++) {
      const o = HOLES[i]!;
      if (pt[0] * o[0] + pt[1] * o[1] + pt[2] * o[2] > 0.972) open = Math.max(open, 1 - closed[i]!);
    }
    const near = pt[0] * from[0] + pt[1] * from[1] + pt[2] * from[2];
    const wave = red && red * ease((red * 2.6 - Math.acos(Math.max(-1, Math.min(1, near)))) / 0.5);
    return { s: at(pt), open, wave };
  });
  const dot = (o: (typeof skin)[number]) => {
    const f = (o.s[2] + 1) / 2;
    g.fillStyle = tint(p.skin, p.bad, o.wave, mix(p.back, p.front, f) * (1 - o.open));
    g.beginPath();
    g.arc(o.s[0], o.s[1], mix(0.8, 2.3, f) * (R / 185), 0, 7);
    g.fill();
  };
  skin.filter((o) => o.s[2] < 0).forEach(dot);
  // Your machines, hexagons in the middle.
  const c = R * 0.15;
  MACHINES.slice(0, props.scene.machines).forEach(([a, b], n) => {
    // Few of them stand in the middle, not where five would leave them.
    const row = Math.min(3, props.scene.machines);
    const x = cx + (row < 3 ? (n - (row - 1) / 2) * 1 : a) * c * 1.9;
    const y = cy + (props.scene.machines < 4 ? 0 : b) * c * 1.9;
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const t = Math.PI / 6 + (i * Math.PI) / 3;
      g[i ? 'lineTo' : 'moveTo'](x + Math.cos(t) * c, y + Math.sin(t) * c);
    }
    g.closePath();
    g.lineJoin = 'round';
    g.fillStyle = tint(p.web, p.bad, red * (n === 0 ? 1 : 0.35), p.home);
    g.fill();
  });
  const come = (inside: boolean) => {
    for (const v of lights) {
      const phase = (((clock + v.after) % v.every) + v.every) % v.every;
      if (phase > FLIGHT_S) continue;
      const u = phase / FLIGHT_S;
      const d = doors[v.hole]!;
      const goes = d.way === 'in' && STANDS_OPEN.has(d.kind);
      if (inside !== (goes && u > 0.6)) continue;
      const pt = at(HOLES[v.hole]!);
      const dx = pt[0] - cx;
      const dy = pt[1] - cy;
      const nn = Math.hypot(dx, dy) || 1;
      const ax = dx / nn;
      const ay = dy / nn;
      let x: number;
      let y: number;
      let a: number;
      if (u <= 0.6) {
        const t = u / 0.6;
        x = mix(pt[0] + ax * R * 0.36 - ay * v.turn * R * 1.3, pt[0], t);
        y = mix(pt[1] + ay * R * 0.62 + ax * v.turn * R * 1.3, pt[1], t);
        a = Math.min(1, t * 5);
      } else if (goes) {
        const t = ease((u - 0.6) / 0.4);
        x = mix(pt[0], cx + ax * c * 2, t);
        y = mix(pt[1], cy + ay * c * 2, t);
        a = 1 - ease((t - 0.7) / 0.3);
      } else {
        const t = (u - 0.6) / 0.4;
        // Turned away for sure falls off the wall; otherwise it only ends at the door.
        const off = d.way === 'at' ? 0 : t;
        x = pt[0] + ax * R * 0.16 * off + ay * v.turn * R * 0.6 * off;
        y = pt[1] + ay * R * 0.3 * off + off * off * R * 0.2;
        a = 1 - t;
      }
      const col = STANDS_OPEN.has(d.kind) ? hue(p, d) : p.calm;
      if (!v.outside) a *= 0.5;
      glow(x, y, 13, col, 0.35 * a);
      g.fillStyle = css(col, a);
      g.beginPath();
      g.arc(x, y, 4, 0, 7);
      g.fill();
    }
  };
  come(true);
  skin.filter((o) => o.s[2] >= 0).forEach(dot);
  doors.forEach((d, i) => {
    const pt = at(HOLES[i]!);
    const col = hue(p, d);
    const open = 1 - closed[i]!;
    const turn = Math.atan2(pt[1] - cy, pt[0] - cx);
    if (open > 0.05) glow(pt[0], pt[1], R * 0.27, col, 0.55 * open);
    g.beginPath();
    g.ellipse(pt[0], pt[1], R * 0.118 * 0.62, R * 0.118, turn, 0, 7);
    g.fillStyle = open > 0.5 ? tint(col, WHITE, 0.62, 0.95) : p.core;
    g.fill();
    const ring = ['login', 'key', 'closed'].includes(d.kind);
    g.lineWidth = ring ? 2 : 3;
    g.setLineDash(d.kind === 'blind' ? [4, 5] : []);
    g.strokeStyle = css(col, ring ? 0.75 : 1);
    g.stroke();
    g.setLineDash([]);
    if (below.value) return;
    const [side, top] = SEAT[i]!;
    g.lineWidth = 1.5;
    g.strokeStyle = p.line;
    g.beginPath();
    g.moveTo(pt[0] + Math.cos(turn) * R * 0.09, pt[1] + Math.sin(turn) * R * 0.12);
    g.lineTo(side === 'l' ? w * 0.225 : w * 0.775, (h * top) / 100);
    g.stroke();
  });
  come(false);
}

const INK: Partial<Record<Door['kind'], 'amber' | 'green'>> = {
  fix: 'amber',
  guess: 'amber',
  new: 'amber',
  done: 'green',
};
/** The labels around the sphere, each a button that opens its door in the next tab. */
const seats = computed(() =>
  props.scene.doors.map((door, i) => ({
    door,
    side: SEAT[i]![0],
    top: `${SEAT[i]![1]}%`,
    ink: INK[door.kind],
  })),
);

function frame(t: number) {
  clock += Math.min(0.1, t / 1000 - (last || t / 1000));
  last = t / 1000;
  draw();
  raf = requestAnimationFrame(frame);
}
/** Runs while it may move; otherwise one picture, and nothing until something changes. */
function start() {
  cancelAnimationFrame(raf);
  last = 0;
  if (!canvas.value) return;
  palette = readPalette(canvas.value);
  if (props.motion === 'on') raf = requestAnimationFrame(frame);
  else draw();
}
const again = () => {
  if (props.motion !== 'on') draw();
};
let themes: MutationObserver | undefined;
let sizes: ResizeObserver | undefined;
onMounted(() => {
  start();
  themes = new MutationObserver(start);
  themes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class'],
  });
  if (typeof ResizeObserver === 'undefined') return;
  sizes = new ResizeObserver(again);
  sizes.observe(canvas.value!);
});
watch(() => props.motion, start);
watch(() => [props.scene, props.breached, below.value], again, { flush: 'post' });
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  themes?.disconnect();
  sizes?.disconnect();
});
</script>

<template>
  <div
    class="scene"
    :data-size="size"
    :data-shape="below ? shape : undefined"
    :data-below="below || undefined"
    data-testid="scene-orb"
  >
    <div class="top">
      <h2 class="shead"><slot name="head" /></h2>
      <span class="note" data-testid="orb-lights">{{ lights }}</span>
    </div>
    <div class="orbbox">
      <canvas ref="canvas" aria-hidden="true" class="orbcv" />
      <div role="group" :aria-label="$t('security.scene.orb.seats')" class="seats">
        <button
          v-for="d in seats"
          :key="`${d.door.key} ${d.door.nodes.join()}`"
          type="button"
          class="seat"
          :class="d.side"
          :style="{ top: below ? undefined : d.top }"
          :aria-label="d.door.label"
          :data-kind="d.door.kind"
          :data-ink="d.ink"
          :data-open="STANDS_OPEN.has(d.door.kind) ? 'true' : 'false'"
          data-testid="orb-seat"
          @click="emit('pick', d.door)"
        >
          <span aria-hidden="true" class="pip"></span>
          <span class="words">
            <b class="name" :title="d.door.name">
              <span>{{ shortened(d.door.name, 24) }}</span
              >{{ ' '
              }}<span class="port"
                >{{ d.door.port
                }}<template v-if="d.door.at"> · {{ shortened(d.door.at, 14) }}</template></span
              >
            </b>
            <span class="say">{{ d.door.came }}</span>
          </span>
        </button>
      </div>
    </div>
    <p v-if="rest" class="note rest" data-testid="orb-rest">{{ rest }}</p>
  </div>
</template>

<style scoped src="./scene.css"></style>
<style scoped>
.orbbox {
  position: relative;
  margin-top: 8px;
}
.orbcv {
  display: block;
  width: 100%;
  height: 470px;
}
.rest {
  padding: 2px 0 6px;
  text-align: center;
}
.seat {
  position: absolute;
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 20%;
  min-height: 56px;
  margin-top: -28px;
  padding: 6px 10px;
  border-radius: 14px;
  color: var(--page-text);
  transition: background 0.2s;
  --ink: var(--page-muted);
  --pip: var(--page-neutral);
}
@media (hover: hover) {
  .seat:hover {
    background: var(--page-raised);
  }
}
.seat:focus-visible {
  outline: 3px solid var(--page-text);
  outline-offset: 2px;
}
.seat[data-kind='web'],
.seat[data-ink='green'] {
  --pip: var(--page-green);
}
.seat[data-ink='green'] {
  --ink: var(--page-green-text);
}
.seat[data-ink='amber'] {
  --ink: var(--page-amber-text);
  --pip: var(--page-amber);
}
.seat.l {
  left: 2%;
  justify-content: flex-end;
  text-align: right;
}
.seat.r {
  right: 2%;
  text-align: left;
}
.words {
  min-width: 0;
}
.name {
  display: block;
  font-size: 16px;
  line-height: 1.3;
  font-weight: 680;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}
.port {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--page-muted);
}
.say {
  display: block;
  font-size: 14px;
  line-height: 1.35;
  font-weight: 550;
  color: var(--ink);
}
.pip {
  display: none;
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--pip);
}
.scene[data-size='middle'] .orbcv {
  height: 400px;
}
.scene[data-size='middle'] .seat {
  width: 23%;
  padding: 6px 2px;
}
.scene[data-size='middle'] .seat.l {
  left: 0;
}
.scene[data-size='middle'] .seat.r {
  right: 0;
}
.scene[data-below] .orbcv {
  height: 360px;
}
.scene[data-below] .seats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.scene[data-below] .seat {
  position: static;
  justify-content: flex-start;
  gap: 10px;
  width: auto;
  margin: 0;
  padding: 10px 12px;
  background: var(--page-raised);
  text-align: left;
}
.scene[data-below] .pip {
  display: block;
}
/* Beside the side box on a tablet: the sphere alone, and the labels below both. */
.scene[data-shape='mid'],
.scene[data-shape='mid'] .orbbox {
  display: contents;
}
.scene[data-shape='mid'] .top {
  grid-area: 1 / 1;
  padding: 8px 6px 0;
}
.scene[data-shape='mid'] .orbcv {
  grid-area: 2 / 1;
  align-self: center;
}
.scene[data-shape='mid'] .seats {
  grid-area: 3 / 1 / auto / -1;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.scene[data-shape='mid'] .rest {
  grid-area: 4 / 1 / auto / -1;
}
</style>
