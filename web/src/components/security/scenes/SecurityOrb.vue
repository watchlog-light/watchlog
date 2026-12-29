<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Motion } from '@/composables/useMotion';
import type { OrbScene } from '@/lib/securityScenes';

// Right now (SPEC §4.20, ADR-359): the sphere. Its skin is your wall, each hole a port, your
// machines inside. A light is one real connection of the last half minute — solid from outside,
// pale from your own network — so nothing flies when nobody connects, and no light is ever
// invented. The sphere sways but never turns away; a visitor flies in at an open port and bounces
// off a lock. The canvas is hidden from a screen reader; the door labels around it carry the
// scene. It stands still with reduced motion, when paused, off screen and in a hidden tab.
const props = defineProps<{
  scene: OrbScene;
  /** The user said a login wasn't them: the sphere turns red, a wave from where they came in. */
  breached: boolean;
  motion: Motion;
}>();
const emit = defineEmits<{ pick: [laneId: string] }>();

const box = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);

// The skin: 760 points on a sphere by the golden angle. The six holes and their seat labels sit at
// fixed places, so the wall reads the same every time.
const SKIN = Array.from({ length: 760 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 760;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963;
  return [Math.cos(a) * r, y, Math.sin(a) * r] as const;
});
const unit = (x: number, y: number): readonly [number, number, number] => [
  x,
  y,
  Math.sqrt(Math.max(0, 1 - x * x - y * y)),
];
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
interface Palette {
  skin: Rgb;
  web: Rgb;
  fix: Rgb;
  bad: Rgb;
  calm: Rgb;
  line: string;
  core: string;
  back: number;
}
const hex = (v: string): Rgb => {
  const h = v.trim().replace('#', '');
  const n = parseInt(
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h,
    16,
  );
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
let palette: Palette | null = null;
function readPalette(el: Element): Palette {
  const g = getComputedStyle(el);
  const v = (name: string) => g.getPropertyValue(name).trim();
  return {
    skin: hex(v('--sc-orb-skin')),
    web: hex(v('--sc-orb-web')),
    fix: hex(v('--sc-orb-fix')),
    bad: hex(v('--sc-orb-bad')),
    calm: hex(v('--sc-orb-calm')),
    line: v('--sc-orb-line'),
    core: v('--sc-orb-core'),
    back: parseFloat(v('--sc-orb-back')) || 0.1,
  };
}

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
const css = (c: Rgb, o: number) => '#' + byte(c[0]) + byte(c[1]) + byte(c[2]) + byte(o * 255);
const tint = (a: Rgb, b: Rgb, t: number, o: number) =>
  css([mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)], o);

/** The lights: one per real connection, solid from outside and pale from your own network. */
const COMES = computed(() =>
  props.scene.holes.flatMap((h, i) => {
    const out = Math.round(h.lit * h.outside);
    return Array.from({ length: h.lit }, (_, j) => ({
      i,
      every: h.kind === 'web' ? 4.6 : 4 + (i % 3),
      at: j * 0.5 + i * 0.7,
      turn: ((j * 37 + i * 53) % 100) / 100 - 0.5,
      outside: j < out,
    }));
  }),
);
const narrow = () => typeof window !== 'undefined' && window.innerWidth < 980;

let raf = 0;
let clock = 3;
let last = 0;
const bad = ref(0); // eases to 1 while breached

function draw() {
  const cv = canvas.value;
  const p = palette;
  if (!cv || !p) return;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  const q = Math.min(2, window.devicePixelRatio || 1);
  if (!w) return;
  if (cv.width !== Math.round(w * q)) {
    cv.width = Math.round(w * q);
    cv.height = Math.round(h * q);
  }
  const g = cv.getContext('2d');
  if (!g) return;
  g.setTransform(q, 0, 0, q, 0, 0);
  g.clearRect(0, 0, w, h);
  g.lineCap = 'round';
  const still = props.motion !== 'on';
  const small = narrow();
  const R = Math.min(w * (small ? 0.36 : 0.26), h * 0.41);
  const cx = w / 2;
  const cy = h * 0.49;
  const yaw = still ? 0 : Math.sin(clock * 0.24) * 0.13;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const step = still ? 1 : 0.07;
  bad.value = mix(bad.value, props.breached ? 1 : 0, step);
  const holes = props.scene.holes;
  const open = HOLES.map((_, i) => (i < holes.length && holes[i]!.kind !== 'shut' ? 1 : 0));
  const at = (pt: readonly number[]) => {
    const x = pt[0]! * cs + pt[2]! * sn;
    const z = -pt[0]! * sn + pt[2]! * cs;
    const d = 1 + z * 0.1;
    return [cx + x * R * d, cy + pt[1]! * R * d, z] as const;
  };
  const core = props.breached ? p.bad : p.web;
  const glow = (x: number, y: number, r: number, c: Rgb, a: number) => {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, css(c, a));
    f.addColorStop(1, css(c, 0));
    g.fillStyle = f;
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
  };
  glow(cx, cy, R * 1.3, core, 0.18);
  const entry = HOLES[2]!;
  const skin = SKIN.map((pt) => {
    let o = 0;
    HOLES.forEach((hl, i) => {
      if (i >= holes.length) return;
      const a = pt[0]! * hl[0]! + pt[1]! * hl[1]! + pt[2]! * hl[2]!;
      if (a > 0.972) o = Math.max(o, open[i]!);
    });
    const wave =
      bad.value *
      ease(
        (bad.value * 2.6 -
          Math.acos(
            Math.max(-1, Math.min(1, pt[0]! * entry[0]! + pt[1]! * entry[1]! + pt[2]! * entry[2]!)),
          )) /
          0.5,
      );
    return { s: at(pt), open: o, wave };
  });
  const dot = (o: { s: readonly number[]; open: number; wave: number }) => {
    const f = (o.s[2]! + 1) / 2;
    g.fillStyle = tint(p.skin, p.bad, o.wave, mix(p.back, 0.86, f) * (1 - o.open));
    g.beginPath();
    g.arc(o.s[0]!, o.s[1]!, mix(0.8, 2.3, f) * (R / 185), 0, 7);
    g.fill();
  };
  skin.filter((o) => o.s[2]! < 0).forEach(dot);
  // your machines, hexagons in the middle
  const c = R * 0.15;
  MACHINES.slice(0, props.scene.machines).forEach(([a, b], n) => {
    const x = cx + a * c * 1.9;
    const y = cy + b * c * 1.9;
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const t = Math.PI / 6 + (i * Math.PI) / 3;
      g[i ? 'lineTo' : 'moveTo'](x + Math.cos(t) * c, y + Math.sin(t) * c);
    }
    g.closePath();
    g.lineJoin = 'round';
    g.fillStyle = tint(p.web, p.bad, bad.value * (n === 0 ? 1 : 0.35), 0.9);
    g.fill();
  });
  const come = (inside: boolean) =>
    COMES.value.forEach((v) => {
      if (still) return;
      const kind = holes[v.i]!.kind;
      const shut = kind === 'shut';
      const u = ((((clock + v.at) % v.every) + v.every) % v.every) / v.every;
      const pt = at(HOLES[v.i]!);
      const dx = pt[0]! - cx;
      const dy = pt[1]! - cy;
      const nn = Math.hypot(dx, dy) || 1;
      const ax = dx / nn;
      const ay = dy / nn;
      const far = [
        pt[0]! + ax * R * 0.36 - ay * v.turn * R * 1.3,
        pt[1]! + ay * R * 0.62 + ax * v.turn * R * 1.3,
      ];
      let x: number;
      let y: number;
      let a: number;
      const goes = u > 0.6;
      if (goes !== inside && !shut) return;
      if (shut && inside) return;
      if (u <= 0.6) {
        const t = u / 0.6;
        x = mix(far[0]!, pt[0]!, t);
        y = mix(far[1]!, pt[1]!, t);
        a = Math.min(1, t * 5);
      } else if (!shut) {
        const t = ease((u - 0.6) / 0.4);
        x = mix(pt[0]!, cx + ax * c * 2, t);
        y = mix(pt[1]!, cy + ay * c * 2, t);
        a = 1 - ease((t - 0.7) / 0.3);
      } else {
        const t = (u - 0.6) / 0.4;
        x = pt[0]! + ax * R * 0.16 * t + ay * v.turn * R * 0.6 * t;
        y = pt[1]! + ay * R * 0.3 * t + t * t * R * 0.2;
        a = 1 - t;
      }
      const col = kind === 'web' ? p.web : kind === 'fix' ? p.fix : p.calm;
      const o = v.outside ? a : a * 0.5;
      glow(x, y, 13, col, 0.3 * o);
      g.fillStyle = css(col, o);
      g.beginPath();
      g.arc(x, y, 4, 0, 7);
      g.fill();
    });
  come(true);
  skin.filter((o) => o.s[2]! >= 0).forEach(dot);
  HOLES.forEach((hl, i) => {
    if (i >= holes.length) return;
    const pt = at(hl);
    const kind = holes[i]!.kind;
    const col = kind === 'web' ? p.web : kind === 'fix' ? p.fix : p.calm;
    const o = open[i]!;
    const turn = Math.atan2(pt[1]! - cy, pt[0]! - cx);
    if (o > 0.05) glow(pt[0]!, pt[1]!, R * 0.27, col, 0.5 * o);
    g.beginPath();
    g.ellipse(pt[0]!, pt[1]!, R * 0.118 * 0.62, R * 0.118, turn, 0, 7);
    g.fillStyle = o > 0.5 ? tint(col, [255, 255, 255], 0.62, 0.95) : p.core;
    g.fill();
    g.lineWidth = kind === 'shut' ? 2 : 3;
    g.strokeStyle = css(col, kind === 'shut' ? 0.75 : 1);
    g.stroke();
    if (!small) {
      const [side, top] = SEAT[i]!;
      const x1 = side === 'l' ? w * 0.225 : w * 0.775;
      const y1 = (h * top) / 100;
      const ax = pt[0]! + Math.cos(turn) * R * 0.09;
      const ay = pt[1]! + Math.sin(turn) * R * 0.12;
      g.lineWidth = 1.5;
      g.strokeStyle = p.line;
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(x1, y1);
      g.stroke();
    }
  });
  come(false);
}

/** The seat labels around the sphere, each a button that opens its door in the next tab. */
const seats = computed(() =>
  props.scene.holes.map((h, i) => ({
    laneId: h.laneId,
    side: SEAT[i]?.[0] ?? 'l',
    top: `${SEAT[i]?.[1] ?? 14}%`,
    name: h.name,
    say: h.say,
    ink:
      h.ink === 'green'
        ? 'text-page-green-text'
        : h.ink === 'amber'
          ? 'text-sec-amber-text'
          : 'text-page-muted',
    dot:
      h.ink === 'green' ? 'bg-page-green' : h.ink === 'amber' ? 'bg-page-amber' : 'bg-page-neutral',
    label: `${h.name}: ${h.say}`,
  })),
);

function frame(t: number) {
  if (props.motion === 'on') clock += Math.min(0.1, t / 1000 - (last || t / 1000));
  last = t / 1000;
  const cv = canvas.value;
  if (cv) {
    const b = cv.getBoundingClientRect();
    if (b.bottom > -40 && b.top < window.innerHeight + 40) draw();
  }
  raf = requestAnimationFrame(frame);
}
function start() {
  stop();
  palette = canvas.value ? readPalette(canvas.value) : null;
  if (props.motion === 'off') {
    draw(); // one static frame
    return;
  }
  raf = requestAnimationFrame(frame);
}
function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
}
let themes: MutationObserver | null = null;
onMounted(() => {
  start();
  // Re-read the palette when the theme changes under us.
  themes = new MutationObserver(() => {
    if (canvas.value) palette = readPalette(canvas.value);
  });
  themes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class'],
  });
});
watch(
  () => props.motion,
  () => start(),
);
watch(
  () => [props.scene, props.breached],
  () => {
    if (props.motion === 'off') draw();
  },
  { deep: true },
);
onBeforeUnmount(() => {
  stop();
  themes?.disconnect();
});
</script>

<template>
  <div class="scene">
    <div class="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-0.5">
      <h2 class="shead text-[21px] leading-tight font-[720] tracking-[-0.025em] text-page-text">
        <slot name="head" />
      </h2>
      <span class="text-14 text-page-muted">{{ $t('security.scene.lights') }}</span>
    </div>
    <div ref="box" class="orbbox relative mt-2">
      <canvas
        ref="canvas"
        aria-hidden="true"
        class="orbcv block h-[470px] w-full max-md:h-[360px]"
      />
      <div role="group" :aria-label="$t('security.scene.ports.head')" class="seats">
        <button
          v-for="d in seats"
          :key="d.laneId"
          type="button"
          class="seat"
          :class="d.side === 'l' ? 'l' : 'r'"
          :style="{ top: d.top }"
          :aria-label="d.label"
          data-testid="orb-seat"
          @click="emit('pick', d.laneId)"
        >
          <span aria-hidden="true" class="pip" :class="d.dot"></span>
          <span class="min-w-0">
            <b class="block text-16 leading-tight font-[680] tracking-[-0.01em]">{{ d.name }}</b>
            <span class="block text-14 leading-snug font-[550]" :class="d.ink">{{ d.say }}</span>
          </span>
        </button>
      </div>
    </div>
    <p v-if="!scene.anyLight" class="mt-2 text-15 text-page-muted" data-testid="orb-quiet">
      {{ scene.counting ? $t('security.scene.orb.nobody') : $t('security.visitors.blind') }}
    </p>
  </div>
</template>

<style scoped>
.scene {
  flex: 999 1 600px;
  min-width: 0;
  padding: 10px 12px 0;
}
.seat {
  position: absolute;
  display: flex;
  align-items: center;
  min-height: 56px;
  width: 20%;
  box-sizing: border-box;
  margin-top: -28px;
  padding: 6px 10px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--page-text);
  transition: background 0.2s;
}
.seat:hover {
  background: var(--page-raised);
}
.seat.l {
  left: 2%;
  text-align: right;
  justify-content: flex-end;
}
.seat.r {
  right: 2%;
  text-align: left;
}
.pip {
  display: none;
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
@media (max-width: 980px) {
  .orbcv {
    height: 360px;
  }
  .seats {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .seat {
    position: static;
    width: auto;
    margin: 0;
    gap: 10px;
    padding: 10px 12px;
    background: var(--page-raised);
    text-align: left !important;
    justify-content: flex-start !important;
  }
  .pip {
    display: block;
  }
}
</style>
