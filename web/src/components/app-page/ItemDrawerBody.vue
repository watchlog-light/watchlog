<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import type { Panel } from '@watchlog/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import ServicePanel from '@/components/panels/ServicePanel.vue';
import { bigNumber, rowRate, rowSeconds, textValues, pluralOf } from '@/lib/app-page';
import { ownWords, type PanelOf } from '@/lib/panels';
import type { PlotMarker } from './ChartPlot.vue';
import DrawerChart from './DrawerChart.vue';
import StatePill from './StatePill.vue';

// What an item's page shows (a site, a URL pattern, an upstream, a client address), in the
// drawer's style (1.6, ADR-252; the design NginxDrawer): the cause in a red box, the servers
// side by side, the charts small with their legend, the lists as rows; the rest as the panels
// they are. The two buttons (open the workload, add an alert) are the page's footer.
const props = defineProps<{
  panels: Panel[];
  window: [number, number];
  alerting: boolean;
  /** The page's changes, drawn on every chart (1.6.1). */
  markers?: PlotMarker[];
  /** The item this drawer shows ("upstream:catalog"): its own link isn't offered again. */
  self?: string;
}>();
const emit = defineEmits<{ open: [tab: string, id: string]; zoom: [from: number, to: number] }>();
const { t, te } = useI18n();

const cause = computed(
  () => props.panels.find((p) => p.kind === 'cause') as PanelOf<'cause'> | undefined,
);
/** The cause's first sentence in bold, as the design does. */
const causeText = computed(() => {
  // The page's failures say why; the item page's older words would only repeat it.
  if (failures.value) return null;
  const c = cause.value?.text;
  if (!c) return null;
  const s = t(c.key, c.values ?? {}, pluralOf(c.values));
  const i = s.search(/[.:](\s|$)/);
  return i > 0 ? { lead: s.slice(0, i + 1), rest: s.slice(i + 1) } : { lead: s, rest: '' };
});
/** Why it fails, from the page's source with the page's shares (1.6.1): first in the drawer. */
const failures = computed(
  () =>
    props.panels.find((p) => p.kind === 'causes' && p.items.length) as
      PanelOf<'causes'> | undefined,
);
const MARK = '\u0000';
const failureLines = computed(() =>
  (failures.value?.items ?? []).map((it) => {
    const v = it.text.values ?? {};
    // The value drawn bold: `backend` (Nginx), else `name`.
    const key = typeof v.backend === 'string' && v.backend ? 'backend' : 'name';
    const name = typeof v[key] === 'string' && v[key] ? (v[key] as string) : null;
    const s = t(it.text.key, { ...v, ...(name ? { [key]: MARK } : {}) }, pluralOf(v));
    // Bold only where the sentence names the backend.
    const parts = name && s.includes(MARK) ? s.split(MARK) : [s, ''];
    const [before, after] = parts;
    const up = it.link && it.link.kind === 'item' ? it.link : null;
    return {
      it,
      before: before ?? '',
      name: name && s.includes(MARK) ? name : null,
      after: after ?? '',
      up: up && `${up.tab}:${up.id}` !== props.self ? up : null,
    };
  }),
);
const body = computed(() =>
  props.panels.filter(
    (p) => !['cause', 'causes', 'stat', 'scoped_alerts'].includes(p.kind) && p.state !== 'empty',
  ),
);
const BAR_TONE: Record<string, string> = {
  '1xx': 'var(--page-green)',
  '2xx': 'var(--page-green)',
  '3xx': 'var(--page-green)',
  '4xx': 'var(--page-amber)',
  '499': 'var(--page-amber)',
  '5xx': 'var(--page-red)',
};
const SPLIT = ['var(--page-violet)', 'var(--page-blue)', 'var(--page-green)', 'var(--page-amber)'];
const barWords = (l: string) => (te(l) ? t(l) : l);
function barsOf(p: PanelOf<'bars'>) {
  const total = p.items.reduce((a, b) => a + b.value, 0) || 1;
  return p.items.map((b, i) => ({
    label: barWords(b.label),
    share: b.value / total,
    value: p.unit === 'ratio' ? `${Math.round(b.value * 100)}%` : b.value.toLocaleString('en'),
    color: BAR_TONE[b.label] ?? SPLIT[i % SPLIT.length]!,
  }));
}
const alerts = computed(() => props.panels.find((p) => p.kind === 'scoped_alerts'));
const changed = ref(0);

const cardState = (s: string | undefined) =>
  s === 'critical'
    ? 'var(--page-red-text)'
    : s === 'warning'
      ? 'var(--page-amber)'
      : 'var(--page-green-text)';
const cell = (c: string | number | null) =>
  c === null ? '–' : typeof c === 'string' ? ownWords(c, t, te) : c;

/** A table's rows as the page's rows: the name, a pill, the rate and the p95 when they're there. */
function rowsOf(p: PanelOf<'table'>) {
  const col = (k: string) => p.columns.findIndex((c) => c.endsWith(`.${k}`));
  const [iRps, iR5, iP95, i499] = [col('rps'), col('r5'), col('p95'), col('r499')];
  return p.rows.slice(0, 12).map((r) => {
    const name = String(r.cells[0] ?? '');
    const sp = name.indexOf(' ');
    const method = /^[A-Z]+$/.test(name.slice(0, sp)) ? name.slice(0, sp) : null;
    const r5 = iR5 >= 0 ? r.cells[iR5] : null;
    const r499 = i499 >= 0 ? r.cells[i499] : null;
    const failing = typeof r5 === 'string' && parseFloat(r5) >= 1;
    const giving = !failing && typeof r499 === 'string' && parseFloat(r499) >= 2;
    return {
      r,
      method,
      name: method ? name.slice(sp + 1) : name,
      pill: failing
        ? {
            text: t('appPage.rows.fail', { pct: parseFloat(r5 as string) }),
            sev: r.severity ?? 'warning',
          }
        : giving
          ? {
              text: t('appPage.rows.giveUp', { pct: parseFloat(r499 as string) }),
              sev: 'warning' as const,
            }
          : iR5 >= 0
            ? { text: t('appPage.rows.fine'), sev: null }
            : null,
      rate:
        iRps >= 0 && typeof r.cells[iRps] === 'number'
          ? rowRate(r.cells[iRps] as number)
          : iRps >= 0
            ? cell(r.cells[iRps] ?? null)
            : null,
      p95: iP95 >= 0 ? cell(r.cells[iP95] ?? null) : null,
      rest: iRps < 0 ? r.cells.slice(1, 3).map((c) => cell(c)) : [],
    };
  });
}
/** A server card's rows in the design's words: "298/s · 0.2% 5xx", "p95 190 ms". */
type CardRow = PanelOf<'cards'>['items'][number]['rows'][number];
function cardLines(rows: CardRow[]): string[] {
  const short = (r: CardRow): string => {
    const k = r.labelKey.split('.').pop() ?? '';
    const v = r.value;
    if (r.text)
      return `${k === 'since' ? `${t('appPage.drawer.since')} ` : ''}${t(r.text.key, r.text.values ?? {}, pluralOf(r.text.values))}`;
    if (v === null) return `${t(r.labelKey)} –`;
    if (typeof v === 'string') return `${t(r.labelKey)} ${v}`;
    if (r.unit === 'per_second')
      return k === 'tried' ? t('appPage.drawer.tried', { v: rowRate(v) }) : rowRate(v);
    if (r.unit === 'ratio')
      return `${Math.round(v * 1000) / 10}% ${k === 'r5' ? '5xx' : t(r.labelKey).toLowerCase()}`;
    if (r.unit === 'seconds')
      return `${k === 'p95' ? 'p95' : t(r.labelKey).toLowerCase()} ${rowSeconds(v)}`;
    // Bytes, a byte rate, a count, cores: in its unit ("sends 15.3 KB/s", "opened 1,204").
    const b = bigNumber(v, r.unit ?? 'count');
    return `${t(r.labelKey)} ${b.n}${b.u}`;
  };
  const parts = rows.map(short);
  return parts.length > 1 ? [`${parts[0]} · ${parts[1]}`, ...parts.slice(2, 3)] : parts;
}
</script>

<template>
  <div
    v-if="failureLines.length"
    class="flex flex-col gap-2.5 rounded-[16px] bg-page-cause px-[18px] py-4 text-[15px] leading-normal shadow-[inset_0_0_0_1px_var(--page-cause-ring)]"
    data-testid="drawer-cause"
  >
    <div v-for="l in failureLines" :key="l.it.id" class="flex gap-3" data-testid="drawer-failure">
      <span class="w-11 shrink-0 font-bold tabular-nums">{{ Math.round(l.it.share * 100) }}%</span>
      <span class="min-w-0">
        <b class="font-bold">{{ $t(l.it.title.key, textValues(l.it.title.values)) }}.</b>
        {{ l.before }}<b v-if="l.name" class="font-semibold">{{ l.name }}</b
        >{{ l.after }}
        <button
          v-if="l.up"
          type="button"
          class="ml-1 font-semibold whitespace-nowrap text-page-green-text hover:text-page-green-hover max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
          data-testid="drawer-failure-upstream"
          @click="emit('open', l.up.tab, l.up.id)"
        >
          {{ $t('appPage.drawer.openUpstream', { name: l.up.name }) }} →
        </button>
      </span>
    </div>
  </div>
  <div
    v-else-if="causeText"
    class="rounded-[16px] bg-page-cause px-[18px] py-4 text-[15px] leading-normal shadow-[inset_0_0_0_1px_var(--page-cause-ring)]"
    data-testid="drawer-cause"
  >
    <b class="font-bold">{{ causeText.lead }}</b
    >{{ causeText.rest }}
  </div>
  <template v-for="p in body" :key="p.id">
    <div v-if="p.kind === 'cards'" class="flex flex-wrap gap-2.5" data-testid="drawer-cards">
      <div
        v-for="c in (p as PanelOf<'cards'>).items"
        :key="c.name"
        :class="[
          'flex min-w-[140px] flex-[1_1_0] flex-col gap-1.5 rounded-[14px] p-3.5',
          c.severity === 'critical' || c.severity === 'warning'
            ? 'bg-page-cause shadow-[inset_0_0_0_1px_var(--page-cause-ring)]'
            : 'bg-page-raised',
        ]"
        data-testid="drawer-card"
      >
        <span class="truncate font-mono text-13 font-medium text-page-text" :title="c.name">{{
          c.name
        }}</span>
        <span class="text-13 font-semibold" :style="{ color: cardState(c.severity) }">{{
          $t(c.state.key, c.state.values ?? {}, pluralOf(c.state.values))
        }}</span>
        <span
          v-for="(line, k) in cardLines(c.rows)"
          :key="k"
          class="text-13 text-page-muted tabular-nums"
          >{{ line }}</span
        >
      </div>
    </div>
    <DrawerChart
      v-else-if="p.kind === 'line' || p.kind === 'stack'"
      :panel="p as PanelOf<'line'>"
      :window="window"
      :markers="markers"
      @zoom="(a, b) => emit('zoom', a, b)"
    />
    <div v-else-if="p.kind === 'bars'" class="flex flex-col gap-2" data-testid="drawer-bars">
      <span class="text-[15px] font-semibold text-page-text">{{ $t(p.title) }}</span>
      <div class="flex h-2 gap-0.5 overflow-hidden rounded-[4px]" aria-hidden="true">
        <span
          v-for="b in barsOf(p as PanelOf<'bars'>)"
          :key="b.label"
          :style="{ flex: b.share, background: b.color }"
        />
      </div>
      <div class="flex flex-wrap gap-x-3.5 gap-y-1 text-13 text-page-muted">
        <span v-for="b in barsOf(p as PanelOf<'bars'>)" :key="b.label"
          ><span :style="{ color: b.color }" aria-hidden="true">●</span> {{ b.label }}
          <span class="font-semibold text-page-text tabular-nums">{{ b.value }}</span></span
        >
      </div>
    </div>
    <div v-else-if="p.kind === 'table'" class="flex flex-col" data-testid="drawer-rows">
      <span class="mb-1 text-[15px] font-semibold text-page-text">{{ $t(p.title) }}</span>
      <component
        :is="r.r.link ? 'button' : 'div'"
        v-for="(r, i) in rowsOf(p as PanelOf<'table'>)"
        :key="i"
        :type="r.r.link ? 'button' : undefined"
        class="flex w-full items-center gap-3.5 rounded-[12px] px-2.5 py-3 text-left hover:bg-page-raised"
        data-testid="drawer-row"
        @click="r.r.link && r.r.link.kind === 'item' && emit('open', r.r.link.tab, r.r.link.id)"
      >
        <span
          v-if="r.method"
          class="w-[38px] shrink-0 font-mono text-11 font-medium text-page-muted uppercase"
          >{{ r.method }}</span
        >
        <span class="min-w-0 flex-auto truncate font-mono text-14 text-page-text">{{
          r.name
        }}</span>
        <StatePill v-if="r.pill" :severity="r.pill.sev">{{ r.pill.text }}</StatePill>
        <span
          v-for="(x, j) in r.rest"
          :key="j"
          class="shrink-0 text-14 text-page-muted tabular-nums"
          >{{ x }}</span
        >
        <span
          v-if="r.rate !== null"
          class="w-16 shrink-0 text-right text-14 text-page-muted tabular-nums"
          >{{ r.rate }}</span
        >
        <span
          v-if="r.p95 !== null"
          class="w-[62px] shrink-0 text-right text-14 tabular-nums"
          :style="{
            color:
              r.r.severity === 'critical'
                ? 'var(--page-red-text)'
                : r.r.severity === 'warning'
                  ? 'var(--page-amber)'
                  : 'var(--page-text)',
          }"
          >{{ r.p95 }}</span
        >
      </component>
    </div>
    <ServicePanel v-else :panel="p" :window="window" class="min-w-0" />
  </template>
  <ServicePanel
    v-if="alerting && alerts"
    :key="changed"
    :panel="alerts"
    :window="window"
    class="min-w-0"
    data-testid="drawer-alerts"
    @changed="changed++"
  />
</template>
