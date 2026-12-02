<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { bigNumber, pluralOf, rowRate, textValues } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// Who uses what (1.6, ADR-252; the design NginxNew; three columns since 1.7): from each source on
// the left to what answers it on the right (and, with a middle column, through it: publishers →
// queues → consumers), ribbons as wide as their value, the failing side and its ribbons red,
// what isn't a backend grey. Hover a ribbon for its numbers; a node or a ribbon opens its
// drawer. Too narrow, or without honest pairs, the columns are ranked lists instead.
type Flow = PanelOf<'sankey'>;
type Node = Flow['left'][number];
type Side = 'left' | 'middle' | 'right';

const props = defineProps<{
  panel: Flow;
  /** Each column's heading (i18n keys), from the application's definition. */
  columns: { left: string; middle?: string; right: string };
  ribbonKey?: string;
  failedKey?: string;
  ariaKey?: string;
}>();
const emit = defineEmits<{ open: [side: Side, id: string] }>();
const { t } = useI18n();

const box = ref<HTMLDivElement | null>(null);
const W = ref(1296);
let ro: ResizeObserver | null = null;
onMounted(() => {
  if (!box.value) return;
  W.value = Math.round(box.value.clientWidth) || 1296;
  ro = new ResizeObserver(([e]) => {
    if (e) W.value = Math.round(e.contentRect.width) || W.value;
  });
  ro.observe(box.value);
});
onBeforeUnmount(() => ro?.disconnect());
const three = computed(() => !!props.panel.middle?.length);
const asLists = computed(() => !props.panel.pairs || W.value < (three.value ? 1000 : 852));
const sides = computed<Side[]>(() =>
  three.value ? ['left', 'middle', 'right'] : ['left', 'right'],
);
const nodesOf = (side: Side): Node[] => props.panel[side] ?? [];

const name = (n: Node) => (n.nameKey ? t(n.nameKey) : n.name);
const sub = (n: Node) => t(n.text.key, n.text.values ?? {}, pluralOf(n.text.values));
const fmtValue = (v: number) => {
  const unit = props.panel.unit;
  if (unit === 'per_second') return rowRate(v);
  // A share of the database's time reads "61%", bytes and durations in their units.
  if (unit === 'ratio' || unit === 'bytes' || unit === 'bytes_per_second' || unit === 'seconds') {
    const b = bigNumber(v, unit);
    return `${b.n}${b.u}`;
  }
  // Averages such as busy workers: "5.1", never "5.061".
  return v.toLocaleString('en', { maximumFractionDigits: Math.abs(v) < 10 ? 1 : 0 });
};
/** About how wide a character is in Inter, in ems: narrow, wide or ordinary. */
const em = (c: string) =>
  /[il.,:;|!'()[\]{} ]/.test(c) ? 0.3 : /[A-Z MW mw@%]/.test(c) ? 0.68 : /\d/.test(c) ? 0.57 : 0.52;
const textWidth = (text: string, size: number, bold = false) =>
  [...text].reduce((w, c) => w + em(c), 0) * size * (bold ? 1.06 : 1);
/** A label cut to the room its column has: an SVG text neither wraps nor stops at the card. */
const fit = (text: string, room: number, size: number, bold = false) => {
  if (textWidth(text, size, bold) <= room) return text;
  const chars = [...text];
  while (chars.length > 3 && textWidth(`${chars.join('')}…`, size, bold) > room) chars.pop();
  return `${chars.join('')}…`;
};
/** The room a right node's address has after its name, or none when it would not fit. */
const pathFit = (n: Node, room: number) => {
  if (!n.sub) return '';
  const left = room - textWidth(fit(name(n), room, 15, true), 15, true) - 8;
  return left < textWidth('…:1', 12) ? '' : fit(n.sub, left, 12);
};

const PAD = 21;
const MIN_SLOT = 40;
type Placed = { n: Node; y: number; h: number; mid: number };
// A node is drawn at least as tall as its ribbons: a topic whose rate is unknown ("– in") still
// has groups reading it, and a node of 0 with ribbons of 100 would scale them past the card.
const sizes = computed(() => {
  const into = new Map<string, number>();
  const out = new Map<string, number>();
  for (const l of props.panel.links) {
    out.set(l.from, (out.get(l.from) ?? 0) + l.value);
    into.set(l.to, (into.get(l.to) ?? 0) + l.value);
  }
  return { into, out };
});
const size = (n: Node) =>
  Math.max(n.value || 0, sizes.value.into.get(n.id) ?? 0, sizes.value.out.get(n.id) ?? 0);
const layout = computed(() => {
  const cols = sides.value.map(nodesOf);
  const total = Math.max(...cols.map((c) => c.reduce((s, n) => s + size(n), 0)), 1e-9);
  // One scale for every column, so a ribbon is as wide at both ends.
  const most = Math.max(...cols.map((c) => c.length));
  const H = Math.max(300, Math.min(560, 120 + 76 * most));
  const avail = H - PAD * 2;
  const k = Math.min(...cols.map((c) => (avail - 24 * Math.max(0, c.length - 1)) / total));
  const place = (nodes: Node[]): Placed[] => {
    const used = nodes.reduce((s, n) => s + size(n) * k, 0);
    const gap = nodes.length > 1 ? Math.min(40, (avail - used) / (nodes.length - 1)) : 0;
    const height = used + gap * Math.max(0, nodes.length - 1);
    let y = PAD + (avail - height) / 2;
    const out = nodes.map((n) => {
      const h = size(n) * k;
      const o = { n, y, h, mid: y + h / 2 };
      y += h + gap;
      return o;
    });
    // Labels need room: push a label's middle down when it would meet the one above.
    let last = -Infinity;
    for (const o of out) {
      o.mid = Math.max(o.mid, last + MIN_SLOT);
      last = o.mid;
    }
    return out;
  };
  const left = place(nodesOf('left'));
  const middle = three.value ? place(nodesOf('middle')) : [];
  const right = place(nodesOf('right'));
  const bottom = Math.max(H, ...[...left, ...middle, ...right].map((o) => o.mid + 26));
  return { left, middle, right, k, H: bottom };
});

// Two columns: the bars end at the design's 258 and start at 966 of 1296. Three: the middle
// bar (8 px) sits at the middle.
const x1 = computed(() => Math.round(W.value * ((three.value ? 220 : 258) / 1296)));
const x2 = computed(() => Math.round(W.value * ((three.value ? 1000 : 966) / 1296)));
const xm = computed(() => Math.round(W.value * (560 / 1296)));

type Link = Flow['links'][number];
type Ribbon = {
  l: Link;
  d: string;
  fill: string;
  from: Node;
  to: Node;
  fromSide: Side;
  toSide: Side;
  mid: { x: number; y: number };
};
/** The ribbons between two neighbouring columns; `xa` is where A's bars end, `xb` where B's start. */
function between(
  A: Placed[],
  B: Placed[],
  xa: number,
  xb: number,
  fromSide: Side,
  toSide: Side,
  outOff: Map<string, number>,
  inOff: Map<string, number>,
): Ribbon[] {
  const k = layout.value.k;
  const aPos = new Map(A.map((o, i) => [o.n.id, i]));
  const bPos = new Map(B.map((o, i) => [o.n.id, i]));
  const links = props.panel.links.filter((l) => aPos.has(l.from) && bPos.has(l.to));
  // Out of a source in the order of their targets, into a target in the order of the sources.
  const outOrder = [...links].sort(
    (a, b) => aPos.get(a.from)! - aPos.get(b.from)! || bPos.get(a.to)! - bPos.get(b.to)!,
  );
  const inOrder = [...links].sort(
    (a, b) => bPos.get(a.to)! - bPos.get(b.to)! || aPos.get(a.from)! - aPos.get(b.from)!,
  );
  const ys = new Map<Link, { a: number; b: number }>();
  for (const l of outOrder) {
    const y = outOff.get(l.from)!;
    outOff.set(l.from, y + l.value * k);
    ys.set(l, { a: y, b: 0 });
  }
  for (const l of inOrder) {
    const y = inOff.get(l.to)!;
    inOff.set(l.to, y + l.value * k);
    ys.get(l)!.b = y;
  }
  const mx = (xa + xb) / 2;
  const target = new Map(B.map((o) => [o.n.id, o.n]));
  const source = new Map(A.map((o) => [o.n.id, o.n]));
  return links.map((l) => {
    const { a, b } = ys.get(l)!;
    const h = Math.max(1, l.value * k);
    const d = `M${xa} ${a.toFixed(1)} C${mx} ${a.toFixed(1)},${mx} ${b.toFixed(1)},${xb} ${b.toFixed(1)} L${xb} ${(b + h).toFixed(1)} C${mx} ${(b + h).toFixed(1)},${mx} ${(a + h).toFixed(1)},${xa} ${(a + h).toFixed(1)} Z`;
    const to = target.get(l.to)!;
    const from = source.get(l.from)!;
    const fill =
      l.severity === 'critical' || l.severity === 'warning'
        ? 'var(--page-ribbon-red)'
        : to.muted
          ? 'var(--page-ribbon-grey)'
          : 'var(--page-ribbon)';
    return { l, d, fill, from, to, fromSide, toSide, mid: { x: mx, y: (a + b) / 2 + h / 2 } };
  });
}
const ribbons = computed<Ribbon[]>(() => {
  const { left, middle, right } = layout.value;
  const offs = (list: Placed[]) => new Map(list.map((o) => [o.n.id, o.y]));
  if (!three.value)
    return between(left, right, x1.value, x2.value, 'left', 'right', offs(left), offs(right));
  return [
    ...between(left, middle, x1.value, xm.value - 4, 'left', 'middle', offs(left), offs(middle)),
    ...between(middle, right, xm.value + 4, x2.value, 'middle', 'right', offs(middle), offs(right)),
  ];
});

const barColor = (n: Node, side: Side) =>
  n.severity === 'critical'
    ? 'var(--page-red)'
    : n.severity === 'warning'
      ? 'var(--page-amber)'
      : side === 'left'
        ? 'var(--page-blue)'
        : n.muted
          ? 'var(--page-neutral)'
          : 'var(--page-green)';
const subColor = (n: Node) =>
  n.severity === 'critical'
    ? 'var(--page-red-text)'
    : n.severity === 'warning'
      ? 'var(--page-amber)'
      : 'var(--page-muted)';

const hover = ref<number | null>(null);
const pctOf = (l: Link) => {
  const share = l.failed !== null && l.value > 0 ? l.failed / l.value : null;
  return share === null ? null : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
};
const tip = computed(() => {
  if (hover.value === null) return null;
  const r = ribbons.value[hover.value];
  if (!r) return null;
  return { ...r, rate: fmtValue(r.l.value), pct: props.failedKey ? pctOf(r.l) : null };
});
const ribbonLabel = (r: Ribbon) =>
  t(props.ribbonKey ?? 'appPage.flow.ribbon', {
    from: name(r.from),
    to: name(r.to),
    rate: fmtValue(r.l.value),
    pct: r.l.failed !== null && r.l.value > 0 ? ((r.l.failed / r.l.value) * 100).toFixed(1) : '0',
  });
const openable = (n: Node) => !!n.link;
function openRibbon(i: number) {
  const r = ribbons.value[i];
  if (!r) return;
  if (openable(r.to)) emit('open', r.toSide, r.to.id);
  else if (openable(r.from)) emit('open', r.fromSide, r.from.id);
}
</script>

<template>
  <div
    ref="box"
    class="rounded-[18px] bg-page-panel px-6 py-[26px] shadow-page-panel max-md:px-4"
    data-testid="flow"
    :data-mode="asLists ? 'lists' : 'diagram'"
  >
    <p v-if="panel.note" class="mb-4 text-13 text-page-muted">
      {{ $t(panel.note.key, textValues(panel.note.values)) }}
    </p>
    <div v-if="asLists" :class="['grid gap-6 md:grid-cols-2', three ? 'xl:grid-cols-3' : '']">
      <div v-for="side in sides" :key="side" class="flex min-w-0 flex-col">
        <span class="app-eyebrow mb-2 px-2.5">{{ $t(columns[side] ?? columns.right) }}</span>
        <component
          :is="openable(n) ? 'button' : 'div'"
          v-for="n in nodesOf(side)"
          :key="n.id"
          :type="openable(n) ? 'button' : undefined"
          class="flex items-center gap-3 rounded-[12px] px-2.5 py-2.5 text-left hover:bg-page-raised"
          data-testid="flow-row"
          @click="openable(n) && emit('open', side, n.id)"
        >
          <span
            class="h-8 w-1.5 shrink-0 rounded-[3px]"
            :style="{ background: barColor(n, side) }"
            aria-hidden="true"
          />
          <span class="flex min-w-0 flex-col">
            <span class="truncate text-[15px] font-semibold text-page-text"
              >{{ name(n)
              }}<span v-if="n.sub" class="ml-2 font-mono text-12 font-normal text-page-faint">{{
                n.sub
              }}</span></span
            >
            <span class="truncate text-13" :style="{ color: subColor(n) }">{{ sub(n) }}</span>
          </span>
        </component>
      </div>
    </div>
    <div v-else class="relative">
      <svg
        :viewBox="`0 0 ${W} ${layout.H}`"
        width="100%"
        :height="layout.H"
        role="group"
        :aria-label="$t(ariaKey ?? 'appPage.flow.aria')"
        class="block overflow-visible"
      >
        <path
          v-for="(r, i) in ribbons"
          :key="`${r.l.from}-${r.l.to}`"
          :d="r.d"
          :style="{ fill: r.fill, opacity: hover === null || hover === i ? 1 : 0.45 }"
          class="cursor-pointer outline-none transition-opacity"
          tabindex="0"
          role="button"
          :aria-label="ribbonLabel(r)"
          data-testid="flow-ribbon"
          :data-severity="r.l.severity ?? ''"
          @mouseenter="hover = i"
          @mouseleave="hover = null"
          @focus="hover = i"
          @blur="hover = null"
          @click="openRibbon(i)"
          @keydown.enter.prevent="openRibbon(i)"
          @keydown.space.prevent="openRibbon(i)"
        />
        <g
          v-for="o in layout.left"
          :key="`l-${o.n.id}`"
          :class="openable(o.n) ? 'cursor-pointer' : ''"
          :tabindex="openable(o.n) ? 0 : undefined"
          :role="openable(o.n) ? 'button' : undefined"
          :aria-label="`${name(o.n)}, ${sub(o.n)}`"
          data-testid="flow-node"
          @click="openable(o.n) && emit('open', 'left', o.n.id)"
          @keydown.enter.prevent="openable(o.n) && emit('open', 'left', o.n.id)"
        >
          <rect
            :x="x1 - 8"
            :y="o.y"
            width="8"
            :height="Math.max(3, o.h)"
            rx="3"
            :style="{ fill: barColor(o.n, 'left') }"
          />
          <title>{{ name(o.n) }} · {{ sub(o.n) }}</title>
          <text
            :x="x1 - 22"
            :y="o.mid - 2"
            text-anchor="end"
            font-size="15"
            font-weight="600"
            style="fill: var(--page-text)"
          >
            {{ fit(name(o.n), x1 - 22, 15, true) }}
          </text>
          <text
            :x="x1 - 22"
            :y="o.mid + 17"
            text-anchor="end"
            font-size="13"
            :style="{ fill: subColor(o.n) }"
            data-testid="flow-node-sub"
          >
            {{ fit(sub(o.n), x1 - 22, 13) }}
          </text>
        </g>
        <g
          v-for="o in layout.middle"
          :key="`m-${o.n.id}`"
          :class="openable(o.n) ? 'cursor-pointer' : ''"
          :tabindex="openable(o.n) ? 0 : undefined"
          :role="openable(o.n) ? 'button' : undefined"
          :aria-label="`${name(o.n)}, ${sub(o.n)}`"
          data-testid="flow-node"
          data-column="middle"
          @click="openable(o.n) && emit('open', 'middle', o.n.id)"
          @keydown.enter.prevent="openable(o.n) && emit('open', 'middle', o.n.id)"
        >
          <rect
            :x="xm - 4"
            :y="o.y"
            width="8"
            :height="Math.max(3, o.h)"
            rx="3"
            :style="{ fill: barColor(o.n, 'middle') }"
          />
          <!-- Over the ribbons: a halo in the panel's colour keeps the words readable. -->
          <text
            :x="xm + 18"
            :y="o.mid - 2"
            font-size="15"
            font-weight="600"
            paint-order="stroke"
            stroke-width="5"
            stroke-linejoin="round"
            style="fill: var(--page-text); stroke: var(--page-panel)"
          >
            {{ name(o.n) }}
          </text>
          <text
            :x="xm + 18"
            :y="o.mid + 17"
            font-size="13"
            paint-order="stroke"
            stroke-width="5"
            stroke-linejoin="round"
            :style="{ fill: subColor(o.n), stroke: 'var(--page-panel)' }"
          >
            {{ sub(o.n) }}
          </text>
        </g>
        <g
          v-for="o in layout.right"
          :key="`r-${o.n.id}`"
          :class="openable(o.n) ? 'cursor-pointer' : ''"
          :tabindex="openable(o.n) ? 0 : undefined"
          :role="openable(o.n) ? 'button' : undefined"
          :aria-label="`${name(o.n)}, ${sub(o.n)}`"
          data-testid="flow-node"
          @click="openable(o.n) && emit('open', 'right', o.n.id)"
          @keydown.enter.prevent="openable(o.n) && emit('open', 'right', o.n.id)"
        >
          <title>{{ name(o.n) }} · {{ sub(o.n) }}</title>
          <rect
            :x="x2"
            :y="o.y"
            width="8"
            :height="Math.max(3, o.h)"
            rx="3"
            :style="{ fill: barColor(o.n, 'right') }"
          />
          <text
            :x="x2 + 22"
            :y="o.mid - 2"
            font-size="15"
            font-weight="600"
            style="fill: var(--page-text)"
          >
            {{ fit(name(o.n), W - x2 - 22, 15, true) }}
            <tspan
              v-if="pathFit(o.n, W - x2 - 22)"
              font-size="12"
              font-weight="400"
              font-family="JetBrains Mono Variable, ui-monospace, monospace"
              style="fill: var(--page-faint)"
              dx="8"
              data-testid="flow-node-path"
            >
              {{ pathFit(o.n, W - x2 - 22) }}
            </tspan>
          </text>
          <text
            :x="x2 + 22"
            :y="o.mid + 17"
            font-size="13"
            :style="{ fill: subColor(o.n) }"
            data-testid="flow-node-sub"
          >
            {{ fit(sub(o.n), W - x2 - 22, 13) }}
          </text>
        </g>
      </svg>
      <div
        v-if="tip"
        class="pointer-events-none absolute z-10 flex flex-col gap-1 rounded-[12px] bg-page-tooltip px-3.5 py-3 text-13 shadow-page-tooltip"
        :style="{
          left: `${(tip.mid.x / W) * 100}%`,
          top: `${tip.mid.y}px`,
          transform: 'translate(-50%, -110%)',
        }"
        data-testid="flow-tooltip"
      >
        <span class="font-semibold whitespace-nowrap text-page-text"
          >{{ name(tip.from) }} → {{ name(tip.to) }}</span
        >
        <span class="whitespace-nowrap text-page-muted tabular-nums"
          >{{ tip.rate
          }}<template v-if="tip.pct && failedKey">
            · {{ $t(failedKey, { pct: tip.pct }) }}</template
          ></span
        >
      </div>
    </div>
  </div>
</template>
