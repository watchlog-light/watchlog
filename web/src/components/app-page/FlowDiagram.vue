<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { rowRate } from '@/lib/app-page';
import type { PanelOf } from '@/lib/panels';

// Where requests go (1.6, ADR-252; the design NginxNew): from each source on the left to what
// answers it on the right, ribbons as wide as their requests a second, the failing side and its
// ribbons red, what isn't a backend grey. Hover a ribbon for its numbers; a node or a ribbon
// opens its drawer. Under 900 px wide, or without the pairs, two lists instead.
type Flow = PanelOf<'sankey'>;
type Node = Flow['left'][number];

const props = defineProps<{ panel: Flow }>();
const emit = defineEmits<{ open: [side: 'left' | 'right', id: string] }>();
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
const asLists = computed(() => !props.panel.pairs || W.value < 852);

const name = (n: Node) => (n.nameKey ? t(n.nameKey) : n.name);
const sub = (n: Node) => t(n.text.key, n.text.values ?? {});

const PAD = 21;
const MIN_SLOT = 40;
const layout = computed(() => {
  const L = props.panel.left;
  const R = props.panel.right;
  const total = Math.max(
    L.reduce((s, n) => s + n.value, 0),
    R.reduce((s, n) => s + n.value, 0),
    1e-9,
  );
  // One scale for both sides, so a ribbon is as wide at both ends.
  const H = Math.max(300, Math.min(560, 120 + 76 * Math.max(L.length, R.length)));
  const avail = H - PAD * 2;
  const k = Math.min(
    (avail - 24 * Math.max(0, L.length - 1)) / total,
    (avail - 24 * Math.max(0, R.length - 1)) / total,
  );
  const place = (nodes: Node[]) => {
    const used = nodes.reduce((s, n) => s + n.value * k, 0);
    const gap = nodes.length > 1 ? Math.min(40, (avail - used) / (nodes.length - 1)) : 0;
    const height = used + gap * Math.max(0, nodes.length - 1);
    let y = PAD + (avail - height) / 2;
    const out = nodes.map((n) => {
      const h = n.value * k;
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
  const left = place(L);
  const right = place(R);
  const bottom = Math.max(H, ...left.map((o) => o.mid + 26), ...right.map((o) => o.mid + 26));
  return { left, right, k, H: bottom };
});

const x1 = computed(() => Math.round(W.value * (258 / 1296)));
const x2 = computed(() => Math.round(W.value * (966 / 1296)));

const ribbons = computed(() => {
  const { left, right, k } = layout.value;
  const lPos = new Map(left.map((o, i) => [o.n.id, i]));
  const rPos = new Map(right.map((o, i) => [o.n.id, i]));
  const lOff = new Map(left.map((o) => [o.n.id, o.y]));
  const rOff = new Map(right.map((o) => [o.n.id, o.y]));
  const links = props.panel.links.filter((l) => lPos.has(l.from) && rPos.has(l.to));
  // Out of a source in the order of their targets, into a target in the order of the sources.
  const outOrder = [...links].sort(
    (a, b) => lPos.get(a.from)! - lPos.get(b.from)! || rPos.get(a.to)! - rPos.get(b.to)!,
  );
  const inOrder = [...links].sort(
    (a, b) => rPos.get(a.to)! - rPos.get(b.to)! || lPos.get(a.from)! - lPos.get(b.from)!,
  );
  const ys = new Map<(typeof links)[number], { a: number; b: number }>();
  for (const l of outOrder) {
    const y = lOff.get(l.from)!;
    lOff.set(l.from, y + l.value * k);
    ys.set(l, { a: y, b: 0 });
  }
  for (const l of inOrder) {
    const y = rOff.get(l.to)!;
    rOff.set(l.to, y + l.value * k);
    ys.get(l)!.b = y;
  }
  const mx = (x1.value + x2.value) / 2;
  const target = new Map(right.map((o) => [o.n.id, o.n]));
  const source = new Map(left.map((o) => [o.n.id, o.n]));
  return links.map((l) => {
    const { a, b } = ys.get(l)!;
    const h = Math.max(1, l.value * k);
    const X1 = x1.value;
    const X2 = x2.value;
    const d = `M${X1} ${a.toFixed(1)} C${mx} ${a.toFixed(1)},${mx} ${b.toFixed(1)},${X2} ${b.toFixed(1)} L${X2} ${(b + h).toFixed(1)} C${mx} ${(b + h).toFixed(1)},${mx} ${(a + h).toFixed(1)},${X1} ${(a + h).toFixed(1)} Z`;
    const to = target.get(l.to)!;
    const from = source.get(l.from)!;
    const fill =
      l.severity === 'critical' || l.severity === 'warning'
        ? 'var(--page-ribbon-red)'
        : to.muted
          ? 'var(--page-ribbon-grey)'
          : 'var(--page-ribbon)';
    return { l, d, fill, from, to, mid: { x: mx, y: (a + b) / 2 + h / 2 } };
  });
});

const barColor = (n: Node, side: 'left' | 'right') =>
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
const tip = computed(() => {
  if (hover.value === null) return null;
  const r = ribbons.value[hover.value];
  if (!r) return null;
  const share = r.l.failed !== null && r.l.value > 0 ? r.l.failed / r.l.value : null;
  return {
    ...r,
    rate: rowRate(r.l.value),
    pct: share === null ? null : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`,
  };
});
const ribbonLabel = (r: (typeof ribbons.value)[number]) =>
  t('appPage.flow.ribbon', {
    from: name(r.from),
    to: name(r.to),
    rate: rowRate(r.l.value),
    pct: r.l.failed !== null && r.l.value > 0 ? ((r.l.failed / r.l.value) * 100).toFixed(1) : '0',
  });
const openable = (n: Node) => !!n.link;
function openRibbon(i: number) {
  const r = ribbons.value[i];
  if (!r) return;
  if (openable(r.to)) emit('open', 'right', r.to.id);
  else if (openable(r.from)) emit('open', 'left', r.from.id);
}
</script>

<template>
  <div
    ref="box"
    class="rounded-[18px] bg-page-panel px-6 py-[26px] shadow-page-panel max-md:px-4"
    data-testid="flow"
    :data-mode="asLists ? 'lists' : 'diagram'"
  >
    <p v-if="panel.note" class="mb-4 text-13 text-page-muted">{{ $t(panel.note.key) }}</p>
    <div v-if="asLists" class="grid gap-6 md:grid-cols-2">
      <div v-for="side in ['left', 'right'] as const" :key="side" class="flex flex-col">
        <span class="app-eyebrow mb-2 px-2.5">{{ $t(`appPage.flow.${side}`) }}</span>
        <component
          :is="openable(n) ? 'button' : 'div'"
          v-for="n in side === 'left' ? panel.left : panel.right"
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
        :aria-label="$t('appPage.flow.aria')"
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
          <text
            :x="x1 - 22"
            :y="o.mid - 2"
            text-anchor="end"
            font-size="15"
            font-weight="600"
            style="fill: var(--page-text)"
          >
            {{ name(o.n) }}
          </text>
          <text
            :x="x1 - 22"
            :y="o.mid + 17"
            text-anchor="end"
            font-size="13"
            :style="{ fill: subColor(o.n) }"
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
            {{ name(o.n) }}
            <tspan
              v-if="o.n.sub"
              font-size="12"
              font-weight="400"
              font-family="JetBrains Mono Variable, ui-monospace, monospace"
              style="fill: var(--page-faint)"
              dx="8"
              data-testid="flow-node-path"
            >
              {{ o.n.sub }}
            </tspan>
          </text>
          <text :x="x2 + 22" :y="o.mid + 17" font-size="13" :style="{ fill: subColor(o.n) }">
            {{ sub(o.n) }}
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
          }}<template v-if="tip.pct">
            · {{ $t('appPage.flow.failed', { pct: tip.pct }) }}</template
          ></span
        >
      </div>
    </div>
  </div>
</template>
