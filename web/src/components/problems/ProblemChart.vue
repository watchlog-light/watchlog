<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  drawLine,
  drawStrip,
  fitMarks,
  isBad,
  lastOn,
  stripEnd,
  lifeUsed,
  markPull,
  onAt,
  timeTicks,
  valueAt,
  type LineChart,
  type Mark,
  type ProblemChart,
  type StripChart,
} from '@/lib/problem-chart';
import { clock, dayWords, whenShort } from '@/lib/problem-words';
import { formatTick, formatValue, type Unit } from '@/lib/units';

// A problem's one chart (ADR-334), large: a number as a line, something that runs or stops as a
// strip, a job's last runs as blocks, a certificate's life as one bar. The value now stands top
// right; moving over a line or a strip shows the value and the time there.
const props = defineProps<{
  chart: ProblemChart;
  marks?: Mark[];
  now: number;
  /** What the problem is about: a strip goes by its name. */
  about?: string;
}>();
const { t, te } = useI18n();

const line = computed(() => (props.chart.kind === 'line' ? (props.chart as LineChart) : null));
const strip = computed(() => (props.chart.kind === 'strip' ? (props.chart as StripChart) : null));
const runs = computed(() => (props.chart.kind === 'runs' ? props.chart.runs : null));
const life = computed(() => (props.chart.kind === 'validity' ? props.chart : null));

const name = computed(() => {
  const c = props.chart;
  if (c.kind === 'runs') return t('problems.chart.names.runs', { n: c.runs.length });
  if (c.kind === 'validity')
    return t('problems.chart.names.validity', { n: Math.round((c.to - c.from) / 86_400) });
  if (c.kind === 'strip') return props.about || t(`problems.chart.names.${c.words}`);
  if (c.metric === 'uptime.response') return t('problems.metric.uptime');
  const key = (c.metric ?? '').replaceAll('.', '_');
  if (te(`problems.metric.${key}`)) return t(`problems.metric.${key}`);
  // An own metric keeps the name its team gave it.
  return te(`metricNames.${key}`)
    ? t(`metricNames.${key}`)
    : c.metric || t('problems.metric.other');
});

const UNITS = new Set([
  'ratio',
  'bytes',
  'bytes_per_second',
  'cores',
  'load',
  'count',
  'per_second',
  'seconds',
]);
const unit = computed<Unit>(() =>
  UNITS.has(line.value?.unit ?? '') ? (line.value!.unit as Unit) : 'count',
);
/** A unit the shared formatter doesn't know (an own metric's "ms") stands after the number. */
const suffix = computed(() =>
  line.value?.unit && !UNITS.has(line.value.unit) ? ` ${line.value.unit}` : '',
);
const say = (v: number) => {
  // Counts below ten can be parts of one (2.5 a minute): not rounded away.
  const text =
    unit.value === 'count' && Math.abs(v) < 10 && !Number.isInteger(v)
      ? String(+v.toFixed(1))
      : formatValue(v, unit.value);
  return text + suffix.value;
};

const from = computed(() => ('from' in props.chart ? props.chart.from : 0));
const to = computed(() => ('to' in props.chart ? props.chart.to : 0));
/** Over a day long: the ticks need their day. */
const long = computed(() => to.value - from.value > 26 * 3600);
const timeText = (ts: number) =>
  long.value ? dayWords(ts * 1000, props.now, true) : clock(ts * 1000);

const marks = computed(() =>
  line.value || strip.value ? fitMarks(props.marks ?? [], from.value, to.value) : [],
);
const drawing = computed(() =>
  line.value
    ? drawLine(line.value, { marks: marks.value.length > 0 })
    : strip.value
      ? drawStrip(strip.value)
      : null,
);
const step = computed(() => {
  const k = drawing.value?.ticks ?? [];
  return k.length > 1 ? k[1]!.value - k[0]!.value : 0;
});
const limitY = computed(() =>
  line.value && line.value.limit !== null && drawing.value
    ? drawing.value.y(line.value.limit)
    : null,
);
const limitText = computed(() => {
  const c = line.value;
  if (!c || c.limit === null) return '';
  return t(c.bad?.op === '<' ? 'problems.chart.below' : 'problems.chart.above', {
    v: say(c.limit),
  });
});

const last = computed(() => (line.value ? valueAt(line.value, line.value.to) : null));

// ---- reading a moment ----
const plot = ref<HTMLElement | null>(null);
const at = ref<number | null>(null);
function move(e: PointerEvent) {
  const box = plot.value?.getBoundingClientRect();
  if (!box?.width) return;
  const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  at.value = from.value + share * (to.value - from.value);
}
const leave = () => (at.value = null);
function key(e: KeyboardEvent) {
  const by = (to.value - from.value) / 48;
  if (e.key === 'ArrowLeft') at.value = Math.max(from.value, (at.value ?? to.value) - by);
  else if (e.key === 'ArrowRight') at.value = Math.min(to.value, (at.value ?? from.value) + by);
  else if (e.key === 'Escape') at.value = null;
  else return;
  e.preventDefault();
}
const hover = computed(() => {
  if (at.value === null) return null;
  if (line.value) return valueAt(line.value, at.value)?.ts ?? null;
  return at.value;
});

/** Top right: the value now, or at the moment under the pointer. */
const reading = computed<{ value: string; when: string; bad: boolean } | null>(() => {
  const ts = hover.value;
  const when =
    ts === null ? t('problems.chart.now') : t('problems.chart.at', { time: clock(ts * 1000) });
  if (line.value) {
    const v = ts === null ? last.value : valueAt(line.value, ts);
    if (!v) return null;
    // Data that ended before now is not "now".
    const old = ts === null && line.value.to - v.ts > 600;
    return {
      value: say(v.value),
      when: old ? t('problems.chart.at', { time: clock(v.ts * 1000) }) : when,
      bad: isBad(line.value, v.value),
    };
  }
  if (strip.value) {
    const c = strip.value;
    const on = ts === null ? lastOn(c) : onAt(c, ts);
    if (on === null) return { value: t('problems.chart.noData'), when, bad: false };
    const words = t(`problems.chart.${on ? 'on' : 'off'}.${c.words}`);
    const end = stripEnd(c);
    const old = ts === null && c.to - end > 600;
    return {
      value: words.charAt(0).toUpperCase() + words.slice(1),
      when: old ? t('problems.chart.at', { time: clock(end * 1000) }) : when,
      bad: !on,
    };
  }
  if (runs.value) {
    const list = runs.value;
    const newest = list.at(-1)!;
    // Since the last run that worked: one that never started doesn't end a row of failures.
    let n = 0;
    for (let i = list.length - 1; i >= 0 && list[i]!.result !== 'worked'; i--)
      if (list[i]!.result === newest.result) n++;
    // No good run among them: the row may be longer than what is shown, and the title counts it.
    const all = !list.some((r) => r.result === 'worked') && n > 1;
    if (newest.result === 'failed')
      return {
        value: t(
          all
            ? 'problems.chart.allFailed'
            : n > 1
              ? 'problems.chart.failedRow'
              : 'problems.chart.lastFailed',
          { n },
        ),
        when: '',
        bad: true,
      };
    if (newest.result === 'missed')
      return { value: t('problems.chart.missedRow', { n }), when: '', bad: true };
    return {
      value: t(
        newest.result === 'running' ? 'problems.chart.running' : 'problems.chart.lastWorked',
      ),
      when: '',
      bad: false,
    };
  }
  if (life.value) {
    const left = life.value.to - life.value.now;
    if (left <= 0) return { value: t('problems.chart.expired'), when: '', bad: true };
    const n = Math.floor(left / 86_400);
    return {
      value: n ? t('problems.chart.left', { n }) : t('problems.chart.leftHours'),
      when: '',
      bad: true,
    };
  }
  return null;
});

const legend = computed<{ tone: 'on' | 'off' | 'missed'; words: string }[]>(() => {
  if (strip.value) {
    const w = strip.value.words;
    return [
      { tone: 'on', words: t(`problems.chart.on.${w}`) },
      { tone: 'off', words: t(`problems.chart.off.${w}`) },
    ];
  }
  if (runs.value) {
    const has = (r: string) => runs.value!.some((x) => x.result === r);
    return [
      ...(has('worked') || has('running')
        ? [{ tone: 'on' as const, words: t('problems.chart.worked') }]
        : []),
      ...(has('failed') ? [{ tone: 'off' as const, words: t('problems.chart.failed') }] : []),
      ...(has('missed') ? [{ tone: 'missed' as const, words: t('problems.chart.missed') }] : []),
    ];
  }
  return [];
});

/** What the picture says, for who can't see it. */
const summary = computed(() => {
  if (line.value && last.value) {
    const max = Math.max(
      ...line.value.points.flatMap(([, v]) => (typeof v === 'number' ? [v] : [])),
    );
    return t('problems.chart.summaryLine', {
      name: name.value,
      from: timeText(from.value),
      to: timeText(to.value),
      max: say(max),
      now: say(last.value.value),
    });
  }
  if (strip.value)
    return t('problems.chart.summaryStrip', {
      name: name.value,
      from: timeText(from.value),
      to: timeText(to.value),
      now: t(`problems.chart.${lastOn(strip.value) ? 'on' : 'off'}.${strip.value.words}`),
      n: Math.max(strip.value.crashes.length, strip.value.segments.filter((x) => !x.on).length),
    });
  return t('problems.chart.label', { name: name.value, value: reading.value?.value ?? '' });
});

const runTitle = (r: { at: number | null; result: string }) =>
  [r.at === null ? null : whenShort(r.at * 1000, props.now), t(`problems.chart.${r.result}`)]
    .filter(Boolean)
    .join(' · ');
const runEnds = computed(() => {
  const known = (runs.value ?? []).filter((r) => r.at !== null);
  return known.length > 1
    ? [
        whenShort(known[0]!.at! * 1000, props.now),
        t('problems.chart.lastRun', { when: whenShort(known.at(-1)!.at! * 1000, props.now) }),
      ]
    : [];
});
const SWATCH = {
  on: 'bg-pb-on',
  off: 'bg-pb-off',
  missed: 'border-[1.5px] border-dashed border-pb-line',
};
</script>

<template>
  <figure class="mt-6.5" :data-chart="chart.kind" data-testid="problem-chart">
    <figcaption class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span class="text-14 font-semibold text-text" data-testid="problem-chart-name">{{
          name
        }}</span>
        <span v-if="legend.length" class="flex flex-wrap gap-x-3 text-13 text-text-muted">
          <span v-for="l in legend" :key="l.tone" class="inline-flex items-center gap-1.5">
            <span :class="['size-[11px] rounded-[4px]', SWATCH[l.tone]]" aria-hidden="true" />{{
              l.words
            }}
          </span>
        </span>
      </span>
      <span v-if="reading" class="flex items-baseline gap-1.5" data-testid="problem-chart-value">
        <span
          :class="[
            'text-[22px] leading-tight font-bold tabular-nums',
            reading.bad ? 'text-pb-value' : 'text-text',
          ]"
          >{{ reading.value }}</span
        >
        <span v-if="reading.when" class="text-[13.5px] text-text-muted">{{ reading.when }}</span>
      </span>
    </figcaption>

    <!-- A number, or something that runs or stops. -->
    <div v-if="line || strip" :class="['mt-3 flex', line ? 'gap-2' : '']">
      <div v-if="line" class="relative h-49 w-12 shrink-0" aria-hidden="true">
        <span
          v-for="k in drawing!.ticks"
          :key="k.value"
          class="absolute right-0 -translate-y-1/2 text-12 whitespace-nowrap text-text-muted tabular-nums"
          :style="{ top: `${k.y}%` }"
          >{{ k.value === 0 ? '0' : formatTick(k.value, unit, step) + suffix }}</span
        >
      </div>
      <div class="min-w-0 flex-1">
        <div
          ref="plot"
          :class="[
            'relative touch-pan-y rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-text',
            line ? 'h-49' : marks.length ? 'h-15.5 pt-7' : 'h-8.5',
          ]"
          role="img"
          tabindex="0"
          :aria-label="summary"
          data-testid="problem-plot"
          @pointermove="move"
          @pointerdown="move"
          @pointerleave="leave"
          @keydown="key"
          @blur="leave"
        >
          <span
            v-for="k in drawing!.ticks"
            :key="k.value"
            class="absolute inset-x-0 h-px bg-border"
            :style="{ top: `${k.y}%` }"
            aria-hidden="true"
          />
          <svg
            :class="['relative block w-full', line ? 'h-full' : 'h-8.5 rounded-[9px] bg-bg']"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path v-if="drawing!.on" :d="drawing!.on" class="fill-pb-on" />
            <path v-if="drawing!.off" :d="drawing!.off" class="fill-pb-off" />
            <path v-if="drawing!.wash" :d="drawing!.wash" class="fill-pb-wash" />
            <path
              v-if="drawing!.fine"
              :d="drawing!.fine"
              class="fill-none stroke-pb-fine"
              stroke-width="2.2"
              stroke-linejoin="round"
              stroke-linecap="round"
              vector-effect="non-scaling-stroke"
            />
            <path
              v-if="drawing!.bad"
              :d="drawing!.bad"
              class="fill-none stroke-pb-line"
              stroke-width="3"
              stroke-linejoin="round"
              stroke-linecap="round"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <!-- The rule's threshold. -->
          <template v-if="limitY !== null">
            <span
              class="absolute inset-x-0 border-t-2 border-dashed border-text"
              :style="{ top: `${limitY}%` }"
              aria-hidden="true"
            />
            <span
              :class="[
                'absolute left-0 bg-surface-1 pr-2 text-12 font-semibold text-text',
                limitY < 14 ? 'mt-1' : '-translate-y-full',
              ]"
              :style="{ top: `${limitY}%` }"
              data-testid="problem-chart-limit"
              >{{ limitText }}</span
            >
          </template>
          <!-- Moments: a kill, a release, a change. -->
          <template v-for="m in marks" :key="m.ts">
            <span
              class="absolute bottom-0 w-[1.5px] bg-text"
              :class="line ? 'top-5.5' : 'top-5'"
              :style="{ left: `${drawing!.x(m.ts)}%` }"
              aria-hidden="true"
            />
            <span
              class="absolute top-0 bg-surface-1 px-0.5 text-12 font-semibold whitespace-nowrap text-text"
              :style="{
                left: `${drawing!.x(m.ts)}%`,
                transform: `translateX(${markPull(drawing!.x(m.ts))})`,
              }"
              data-testid="problem-chart-mark"
              >{{ m.label }}</span
            >
          </template>
          <span
            v-if="line && last && hover === null"
            :class="[
              'absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface-1',
              isBad(line, last.value) ? 'bg-pb-line' : 'bg-pb-fine',
            ]"
            :style="{ left: `${drawing!.x(last.ts)}%`, top: `${drawing!.y(last.value)}%` }"
            aria-hidden="true"
          />
          <span
            v-if="hover !== null"
            class="pointer-events-none absolute inset-y-0 w-px bg-text"
            :style="{ left: `${drawing!.x(hover)}%` }"
            aria-hidden="true"
            data-testid="problem-chart-guide"
          />
        </div>
        <div
          class="mt-[7px] flex justify-between text-12 text-text-muted tabular-nums"
          aria-hidden="true"
        >
          <span v-for="ts in timeTicks({ from, to })" :key="ts">{{ timeText(ts) }}</span>
        </div>
      </div>
    </div>

    <!-- A job's last runs. -->
    <template v-else-if="runs">
      <ol class="mt-3 flex gap-[5px]" :aria-label="name">
        <li
          v-for="(r, i) in runs"
          :key="i"
          :class="[
            'h-8.5 min-w-0 flex-1 rounded-[7px]',
            r.result === 'failed'
              ? 'bg-pb-off'
              : r.result === 'missed'
                ? 'border-[1.5px] border-dashed border-pb-line'
                : 'bg-pb-on',
            r.result === 'running' && 'opacity-60',
          ]"
          :title="runTitle(r)"
          :data-result="r.result"
          data-testid="problem-run"
        >
          <span class="sr-only">{{ runTitle(r) }}</span>
        </li>
      </ol>
      <div
        v-if="runEnds.length"
        class="mt-[7px] flex justify-between text-12 text-text-muted"
        aria-hidden="true"
      >
        <span v-for="(e, i) in runEnds" :key="i">{{ e }}</span>
      </div>
    </template>

    <!-- A certificate's life. -->
    <template v-else-if="life">
      <div
        class="mt-3 flex h-8.5 overflow-hidden rounded-[9px] bg-border"
        role="img"
        :aria-label="summary"
      >
        <span
          class="ml-auto h-full bg-pb-off"
          :style="{ width: `${Math.max(1.5, 100 * (1 - lifeUsed(life)))}%` }"
          data-testid="problem-life-left"
        />
      </div>
      <div class="mt-[7px] flex justify-between gap-3 text-12 text-text-muted">
        <span>{{
          $t('problems.chart.issued', { date: dayWords(life.from * 1000, now, true) })
        }}</span>
        <span>{{
          $t(life.to < life.now ? 'problems.chart.expiredOn' : 'problems.chart.expires', {
            date: dayWords(life.to * 1000, now, true),
          })
        }}</span>
      </div>
    </template>
  </figure>
</template>
