// SPDX-License-Identifier: AGPL-3.0-only
// One metric, opened from What changed (the design Metric): the header in its platform's words
// (ADR-124), the pill, the sentence ("On a Tuesday at 14:00, backend usually uses 0.1 to 0.3
// cores. Since 14:31 …"), the three facts, the chart's geometry (the line blue while inside,
// amber from the minute it left, its usual band, the change and the left-its-range lines) and
// the list's words. The usual range is per hour of the week from the last 14 days, minutes when
// another alert fired on the subject left out (ADR-196). Pure: the lead resolves the metric.
import type { WhatChangedChange, WhatChangedObject } from '@watchlog/api-types';
import { localHourWords } from './anomaly';
import {
  formatValue,
  byteAxisStep,
  formatDuration,
  formatRate,
  niceStep,
  type Unit,
} from './units';
import {
  hhmm,
  metricText,
  valueText,
  nearRange,
  usualRanges,
  usualText,
  type UsualRanges,
} from './what-changed';
import { rowFactor } from './what-changed-story';

export interface OpenedMetric {
  /** The story row's id or the live series' id. */
  id: string;
  key: string;
  unit: string;
  peer: string | null;
  object: WhatChangedObject;
  state: 'inside' | 'near' | 'outside' | 'learning';
  /** Now, or the furthest once it ended (`ended`). */
  value: number | null;
  /** Null while still learning. */
  usualLow: number | null;
  usualHigh: number | null;
  /** Its second usual range (ADR-347), when it has two. */
  busyLow?: number | null;
  busyHigh?: number | null;
  /** When it left its range (outside, or ended). */
  since: string | null;
  /** When it came back (ended). */
  until: string | null;
  ended: boolean;
  /** The minutes to draw; `step` in seconds. */
  spark: { from: string; step: number; values: (number | null)[] } | null;
  /** The linked change, drawn as a dashed line. */
  change: WhatChangedChange | null;
  /** The likely cause as a phrase ("the rollout of backend, 2.14.0 → 2.15.0"), or null. */
  likely: string | null;
  /** The open "Unusual for this hour" alert. */
  alert: { id: string; startedAt: string } | null;
  kind: 'kubernetes' | 'server';
  clusterName: string;
}

export type Tr = (key: string, values?: Record<string, unknown>, plural?: number) => string;

const K = 'whatChanged.opened';

/** How the sentence speaks of the metric: CPU and memory "use", p95 "answers in", … */
export type SentenceKind = 'uses' | 'p95' | 'requests' | 'errors' | 'other';

export function sentenceKind(key: string, unit: string): SentenceKind {
  if (/\.(cpu\.usage|memory\.working_set|memory\.rss)$/.test(key)) {
    if (unit === 'cores' || unit === 'bytes') return 'uses';
  }
  if (key === 'workload.http.latency.p95') return 'p95';
  if (key === 'workload.http.requests.rate') return 'requests';
  if (key === 'workload.http.errors.ratio') return 'errors';
  return 'other';
}

/** What the state reads as: ended wins, then learning (or no usual range yet). */
export type OpenedTone = 'outside' | 'back' | 'inside' | 'near' | 'learning';

export function toneOf(m: OpenedMetric): OpenedTone {
  if (m.usualLow === null || m.usualHigh === null || m.state === 'learning') return 'learning';
  if (m.ended) return 'back';
  if (m.state === 'outside') return 'outside';
  return m.state === 'near' ? 'near' : 'inside';
}

/** The subject's name in a sentence: "backend", the Compose service, the server. */
export function nameOf(o: WhatChangedObject): string {
  return o.kind === 'container' && o.composeService ? o.composeService : o.name;
}

const cap = (s: string) => (/^p\d/.test(s) ? s : `${s.charAt(0).toUpperCase()}${s.slice(1)}`);

/** "Workload · shop · sample-cluster", "Service · demo-server · demo-docker"; the title. */
export function openedHeader(m: OpenedMetric, tr: Tr): { context: string; title: string } {
  const o = m.object;
  let kind: string;
  let where: string | undefined;
  switch (o.kind) {
    case 'workload':
      if (o.host && (o.workloadKind === 'Service' || o.workloadKind === 'ProcessGroup')) {
        kind = o.workloadKind === 'Service' ? 'service' : 'process';
        where = o.host;
      } else {
        kind = 'workload';
        where = o.namespace ?? o.host;
      }
      break;
    case 'container':
      kind = 'container';
      where = o.host ?? o.composeProject;
      break;
    case 'node':
      kind = 'node';
      break;
    case 'host':
      kind = 'server';
      break;
    default:
      kind = 'application';
  }
  const context = [tr(`${K}.kind.${kind}`), where, m.clusterName].filter(Boolean).join(' · ');
  const who =
    o.kind === 'workload' && o.namespace && !(kind === 'service' || kind === 'process')
      ? `${o.namespace}/${o.name}`
      : nameOf(o);
  return { context, title: tr(`${K}.title`, { who, metric: cap(metricText(m, tr)) }) };
}

// ---- Values in the sentence and the facts ----

/** Cores without trailing zeros ("0.1", "2.9"), as the design writes them. */
const coresNumber = (v: number) => String(+formatValue(v, 'cores'));

/** A value in the sentence: "2.9 cores", "512 MiB", "120 ms", "40 requests/s", "12%". */
export function amountText(v: number, unit: string, kind: SentenceKind): string {
  if (unit === 'cores') return `${coresNumber(v)} ${coresNumber(v) === '1' ? 'core' : 'cores'}`;
  if (kind === 'requests' && unit === 'per_second')
    return `${formatRate(v).slice(0, -2)} requests/s`;
  return unit === 'ratio' ? valueText(v, unit).replace(/\.0%$/, '%') : valueText(v, unit);
}

/** A value in a fact box: shorter ("40/s"). */
export function shortText(v: number | null, unit: string): string {
  if (v === null || !Number.isFinite(v)) return '–';
  return unit === 'cores' ? amountText(v, unit, 'uses') : valueText(v, unit);
}

/** Two values with the unit written once when they share it: [low part, high]. */
function sharedUnit(a: string, b: string): [string, string] {
  const sa = a.lastIndexOf(' ');
  const sb = b.lastIndexOf(' ');
  if (sa > 0 && sb > 0 && a.slice(sa) === b.slice(sb)) return [a.slice(0, sa), b];
  if (/\/s$/.test(a) && /\/s$/.test(b)) return [a.slice(0, -2), b];
  return [a, b];
}

/** "0.1 to 0.3 cores", "120 to 180 ms", "8 to 12 requests/s". */
export function rangeWords(low: number, high: number, unit: string, kind: SentenceKind, tr: Tr) {
  const a = amountText(low, unit, kind);
  const b = amountText(high, unit, kind);
  if (a === b) return a;
  const [l, h] = sharedUnit(a, b);
  return tr(`${K}.range`, { low: l, high: h });
}

/** The usual range as its fact box says it: "0.1 – 0.3" (cores: the chart says so), "120 – 180 ms". */
export function rangeFact(low: number, high: number, unit: string, tr: Tr): string {
  if (unit === 'cores')
    return tr(`${K}.fact.range`, { low: coresNumber(low), high: coresNumber(high) });
  const a = valueText(low, unit);
  const b = valueText(high, unit);
  if (a === b) return a;
  const [l, h] = sharedUnit(a, b);
  return tr(`${K}.fact.range`, { low: l, high: h });
}

/** "14×" for a rise, "÷3" for a drop: the multiple alone (the sentence says "usual"). */
export function multipleText(value: number, low: number, high: number): string {
  const f = rowFactor(value, low, high);
  const x = f.x >= 999 ? '999+' : String(f.x);
  return f.dir === 'up' ? `${x}×` : `÷${x}`;
}

// ---- Text with emphasis ----

export type PartTone = 'strong' | 'factor' | 'mono';
export interface Part {
  text: string;
  tone?: PartTone;
}

/** A sentence as text, its numbers marked: the component makes them bold or amber. */
export interface Sentence {
  parts: Part[];
  text: string;
}

const MARK = '⁣';

/** Words from i18n with some values marked (a marker no message contains). */
function marked(
  tr: Tr,
  key: string,
  plain: Record<string, unknown>,
  emphasis: Record<string, Part>,
): Part[] {
  const values: Record<string, unknown> = { ...plain };
  for (const name of Object.keys(emphasis)) values[name] = `${MARK}${name}${MARK}`;
  return tr(key, values)
    .split(MARK)
    .map((chunk, i) => (i % 2 === 1 ? (emphasis[chunk] ?? { text: chunk }) : { text: chunk }))
    .filter((p) => p.text !== '');
}

const joined = (parts: Part[]): Sentence => ({
  parts,
  text: parts.map((p) => p.text).join(''),
});

const msOf = (iso: string | null | undefined, fallback: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : fallback;
};

/** "68 min": how long it was (or has been) outside. */
export function outsideFor(m: OpenedMetric, nowMs: number): string | null {
  if (!m.since) return null;
  const from = Date.parse(m.since);
  const to = m.ended ? msOf(m.until, nowMs) : nowMs;
  if (!Number.isFinite(from)) return null;
  const s = Math.max(0, (to - from) / 1000);
  // "68 min" up to two hours, as the design says it; then "2 h 10 min".
  return s >= 90 && s < 7200 ? `${Math.round(s / 60)} min` : formatDuration(s);
}

/**
 * The sentence. Outside: "On a Tuesday at 14:00, backend usually uses 0.1 to 0.3 cores. Since
 * 14:31 it has been using about 2.9 cores: 14× usual." The weekday and hour are those of `since`
 * (inside: now), in the viewer's time zone.
 */
export function openedSentence(
  m: OpenedMetric,
  tr: Tr,
  nowMs = Date.now(),
  locale = 'en',
): Sentence {
  const tone = toneOf(m);
  const who = nameOf(m.object);
  const metric = metricText(m, tr);
  const kind = sentenceKind(m.key, m.unit);
  const value = m.value !== null && Number.isFinite(m.value) ? m.value : null;
  const strong = (text: string): Part => ({ text, tone: 'strong' });

  if (tone === 'learning') {
    const parts = marked(tr, `${K}.learning.text`, { who, metric }, {});
    if (value !== null) {
      parts.push(
        { text: ' ' },
        ...marked(tr, `${K}.learning.now`, {}, { value: strong(shortText(value, m.unit)) }),
      );
    }
    return joined(parts);
  }

  const both = m as OpenedMetric & UsualRanges;
  const { usualLow: low, usualHigh: high } = nearRange({ ...both, value });
  const atIso = tone === 'inside' || tone === 'near' ? new Date(nowMs).toISOString() : m.since;
  const w = localHourWords(atIso ?? new Date(nowMs).toISOString(), locale);
  const when = tr(`${K}.when`, { day: w.day, hour: w.hour });
  const parts = marked(
    tr,
    `${K}.usual.${kind}`,
    { when, who, metric },
    {
      range: strong(usualText(both, m.unit, tr, (a, b) => rangeWords(a, b, m.unit, kind, tr))),
    },
  );
  parts.push({ text: ' ' });
  const amount = value === null ? null : strong(amountText(value, m.unit, kind));
  if (tone === 'inside' || tone === 'near') {
    if (amount === null) parts.pop();
    else
      parts.push(
        ...marked(tr, `${K}.inside.${kind}`, { tail: tr(`${K}.tail.${tone}`) }, { value: amount }),
      );
    return joined(parts);
  }
  const since = hhmm(m.since ?? new Date(nowMs).toISOString(), locale);
  if (amount === null) {
    parts.push(...marked(tr, `${K}.outside.noValue`, { since }, {}));
    return joined(parts);
  }
  const factor: Part = { text: multipleText(value!, low, high), tone: 'factor' };
  // At zero no multiple says it ("÷999+"); back inside the band (a row lasts until 10 minutes
  // inside) none is true: the sentence says only where it was.
  const bare = (value! <= 0 && low > 0) || (value! >= low && value! <= high);
  const said = bare ? 'bare' : kind;
  if (tone === 'back') {
    const until = hhmm(m.until ?? new Date(nowMs).toISOString(), locale);
    parts.push(...marked(tr, `${K}.ended.${said}`, { since, until }, { value: amount, factor }));
  } else {
    parts.push(...marked(tr, `${K}.outside.${said}`, { since }, { value: amount, factor }));
  }
  return joined(parts);
}

export interface Fact {
  label: string;
  value: string;
  /** The second usual range (ADR-347), on a line of its own. */
  second?: string;
}

/** The three facts: now (or the furthest), the usual range, how long outside (or the state). */
export function openedFacts(m: OpenedMetric, tr: Tr, nowMs = Date.now()): Fact[] {
  const tone = toneOf(m);
  const first: Fact = {
    label: tr(`${K}.fact.${tone === 'back' ? 'furthest' : 'now'}`),
    value: shortText(m.value, m.unit),
  };
  const ranges =
    tone === 'learning'
      ? [tr(`${K}.fact.stillLearning`)]
      : usualRanges(m as OpenedMetric & UsualRanges).map((r) =>
          rangeFact(r.low, r.high, m.unit, tr),
        );
  const usual: Fact = {
    label: tr(`${K}.fact.usual`),
    value: ranges[0]!,
    ...(ranges[1] && ranges[1] !== ranges[0]
      ? { second: tr(`${K}.fact.or`, { range: ranges[1] }) }
      : {}),
  };
  if (tone === 'outside' || tone === 'back') {
    return [
      first,
      usual,
      { label: tr(`${K}.fact.outsideFor`), value: outsideFor(m, nowMs) ?? '–' },
    ];
  }
  const state = tone === 'learning' ? 'learning' : tone === 'near' ? 'near' : 'asUsual';
  return [first, usual, { label: tr(`${K}.fact.state`), value: tr(`${K}.fact.${state}`) }];
}

/** The pill's words and the line beside it ("since 14:31 · 68 min so far"). */
export function openedPill(
  m: OpenedMetric,
  tr: Tr,
  nowMs = Date.now(),
  locale = 'en',
): { tone: OpenedTone; label: string; sub: Part[] } {
  const tone = toneOf(m);
  const label = tr(`${K}.pill.${tone}`);
  const duration = outsideFor(m, nowMs);
  if (tone === 'outside' && m.since && duration) {
    return {
      tone,
      label,
      sub: marked(
        tr,
        `${K}.pill.since`,
        { duration },
        { at: { text: hhmm(m.since, locale), tone: 'mono' } },
      ),
    };
  }
  if (tone === 'back' && m.since && duration) {
    const until = m.until ?? new Date(nowMs).toISOString();
    return {
      tone,
      label,
      sub: marked(
        tr,
        `${K}.pill.ended`,
        { duration },
        {
          from: { text: hhmm(m.since, locale), tone: 'mono' },
          to: { text: hhmm(until, locale), tone: 'mono' },
        },
      ),
    };
  }
  return { tone, label, sub: [] };
}

/** The change's chip over the chart: "Rollout 2.14.0 → 2.15.0", else the marker's words. */
export function changeChip(c: WhatChangedChange, tr: Tr): string {
  const from = c.facts.from;
  const to = c.facts.to;
  const has = (v: unknown) => v !== null && v !== undefined && v !== '';
  if ((c.kind === 'rollout' || c.kind === 'image') && has(from) && has(to)) {
    return tr(`${K}.chip.${c.kind}`, { from: String(from), to: String(to) });
  }
  return cap(
    tr(`whatChanged.marker.${c.kind}`, {
      target: c.name,
      from: has(from) ? String(from) : '',
      to: has(to) ? String(to) : '',
      title: c.name,
    }),
  );
}

/** "2 minutes before it left its range.": the likely cause's second line, from the change. */
export function likelyGap(m: OpenedMetric, tr: Tr): string | null {
  if (!m.change || !m.since) return null;
  const gap = Math.round((Date.parse(m.since) - Date.parse(m.change.at)) / 60_000);
  if (!Number.isFinite(gap)) return null;
  if (gap === 0) return tr(`${K}.likely.same`);
  const n = Math.abs(gap);
  const minutes = tr('whatChanged.minutes', { n }, n);
  return tr(`${K}.likely.${gap > 0 ? 'before' : 'after'}`, { gap: minutes });
}

/** The list's rows' words: the alert, and how "usual" was learned. */
export function openedNotes(
  m: OpenedMetric,
  tr: Tr,
  nowMs = Date.now(),
  locale = 'en',
): { alert: string; learnedTitle: string; learned: string } {
  const who = nameOf(m.object);
  const metric = metricText(m, tr);
  const learning = toneOf(m) === 'learning';
  const at =
    m.since && (m.state === 'outside' || m.ended) ? m.since : new Date(nowMs).toISOString();
  const day = localHourWords(at, locale).day;
  const two = m.busyLow != null && m.busyHigh != null;
  return {
    alert: tr(`${K}.alert.text`, { who, metric }),
    learnedTitle: tr(`${K}.learned.${learning ? 'learningTitle' : 'title'}`),
    learned: tr(`${K}.learned.${learning ? 'learningText' : two ? 'textTwo' : 'text'}`, {
      who,
      metric,
      day,
    }),
  };
}

// ---- The chart ----

export interface AxisLabel {
  /** In the viewBox. */
  at: number;
  /** In percent of the plot. */
  pct: number;
  label: string;
}

export interface OpenedChart {
  width: number;
  height: number;
  /** The line while inside (blue), from the minute it left (amber), and back inside (blue). */
  before: string;
  outside: string;
  after: string;
  /** The usual bands, one or two (ADR-347); none while learning. */
  bands: { y: number; h: number }[];
  /** 3–4 values up the left, the top one first. */
  yTicks: AxisLabel[];
  /** Every 20 minutes (local HH:MM), and "now" at the end. */
  xLabels: (AxisLabel & { align: 'start' | 'center' | 'end' })[];
  /** The change (dashed) and the minute it left its range (dotted), or null off the chart. */
  changeX: number | null;
  leftX: number | null;
  /** "CPU, cores · 14:00 to now". */
  title: string;
  /** One sentence for screen readers. */
  aria: string;
}

const LABEL_STEPS_MIN = [20, 30, 60, 120, 180, 360, 720];

function tickText(v: number, unit: string): string {
  if (v === 0) return '0';
  if (unit === 'cores') return String(+v.toPrecision(6));
  return formatValue(v, unit as Unit);
}

/**
 * The chart in a `width × height` box: the scale fits the line and the band from 0, the ticks
 * are nice values (bytes in binary units). Null without at least two minutes to draw.
 */
export function openedChart(
  m: OpenedMetric,
  tr: Tr,
  nowMs = Date.now(),
  locale = 'en',
  width = 600,
  height = 170,
): OpenedChart | null {
  const s = m.spark;
  if (!s || !(s.step > 0)) return null;
  const nums = s.values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (nums.length < 2 || s.values.length < 2) return null;
  const tone = toneOf(m);
  const t0 = Date.parse(s.from);
  if (!Number.isFinite(t0)) return null;
  const stepMs = s.step * 1000;
  const n = s.values.length;
  const tEnd = t0 + (n - 1) * stepMs;
  const span = tEnd - t0;
  const xOf = (t: number) => ((t - t0) / span) * width;

  // The scale: from 0 (or below, for a negative value) to a nice value over the line and band.
  const hasBand = tone !== 'learning';
  const ranges = hasBand ? usualRanges(m as OpenedMetric & UsualRanges) : [];
  const lo = Math.min(0, ...nums, ...ranges.map((r) => r.low));
  const hi = Math.max(...nums, ...ranges.map((r) => r.high));
  const range = hi - lo;
  const step = m.unit === 'bytes' ? byteAxisStep(range, 3) : range > 0 ? niceStep(range, 3) : 1;
  const top = lo + Math.max(1, Math.ceil(range / step - 1e-9)) * step;
  const padTop = 6;
  const padBottom = 4;
  const yOf = (v: number) => padTop + (1 - (v - lo) / (top - lo)) * (height - padTop - padBottom);
  const yTicks: AxisLabel[] = [];
  for (let v = top; v >= lo - step / 2; v -= step) {
    const val = +v.toPrecision(12);
    yTicks.push({ at: yOf(val), pct: (yOf(val) / height) * 100, label: tickText(val, m.unit) });
  }

  // The line: blue before it left, amber from then, blue again once back.
  const sinceT = tone === 'outside' || tone === 'back' ? msOf(m.since, NaN) : NaN;
  const untilT = tone === 'back' ? msOf(m.until, NaN) : NaN;
  const zoneOf = (t: number): 'before' | 'outside' | 'after' =>
    Number.isFinite(sinceT) && t >= sinceT
      ? Number.isFinite(untilT) && t > untilT
        ? 'after'
        : 'outside'
      : 'before';
  const paths = { before: '', outside: '', after: '' };
  let prev: { zone: keyof typeof paths; pt: string } | null = null;
  s.values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      prev = null;
      return;
    }
    const t = t0 + i * stepMs;
    const pt = `${xOf(t).toFixed(1)} ${yOf(v).toFixed(1)}`;
    const zone = zoneOf(t);
    const last: { zone: keyof typeof paths; pt: string } | null = prev;
    if (last && last.zone === zone) paths[zone] += ` L${pt}`;
    else {
      // A new stretch: the earlier colour runs up to this minute, then this one starts here.
      if (last) paths[last.zone] += ` L${pt}`;
      paths[zone] += `${paths[zone] ? ' ' : ''}M${pt}`;
    }
    prev = { zone, pt };
  });

  const bands = ranges.map((r) => ({
    y: yOf(r.high),
    h: Math.max(1, yOf(r.low) - yOf(r.high)),
  }));

  // Time labels: every 20 minutes on the viewer's clock (wider on a long chart), "now" last.
  const atNow = nowMs - tEnd <= 2 * stepMs + 60_000;
  const every = (LABEL_STEPS_MIN.find((mins) => span / (mins * 60_000) <= 6) ?? 1440) * 60_000;
  const offset = -new Date(t0).getTimezoneOffset() * 60_000;
  const xLabels: OpenedChart['xLabels'] = [];
  for (let t = Math.ceil((t0 + offset) / every) * every - offset; t <= tEnd; t += every) {
    const x = xOf(t);
    if (x > width * 0.9) break;
    xLabels.push({
      at: x,
      pct: (x / width) * 100,
      label: hhmm(new Date(t).toISOString(), locale),
      align: x < width * 0.04 ? 'start' : 'center',
    });
  }
  xLabels.push({
    at: width,
    pct: 100,
    label: atNow ? tr(`${K}.chart.now`) : hhmm(new Date(tEnd).toISOString(), locale),
    align: 'end',
  });

  const inRange = (t: number) => Number.isFinite(t) && t >= t0 && t <= tEnd;
  const changeT = m.change ? Date.parse(m.change.at) : NaN;
  const changeX = inRange(changeT) ? xOf(changeT) : null;
  const leftX = inRange(sinceT) ? xOf(sinceT) : null;

  const metricWords = cap(metricText(m, tr));
  const metric = m.unit === 'cores' ? tr(`${K}.chart.cores`, { metric: metricWords }) : metricWords;
  const from = hhmm(s.from, locale);
  const title = atNow
    ? tr(`${K}.chart.title`, { metric, from })
    : tr(`${K}.chart.titleTo`, { metric, from, to: hhmm(new Date(tEnd).toISOString(), locale) });

  const who = nameOf(m.object);
  const value = shortText(m.value, m.unit);
  const aria = tr(`${K}.chart.aria.${tone}`, {
    who,
    metric: metricText(m, tr),
    value,
    since: m.since ? hhmm(m.since, locale) : '',
    until: m.until ? hhmm(m.until, locale) : '',
  });

  return {
    width,
    height,
    before: paths.before,
    outside: paths.outside,
    after: paths.after,
    bands,
    yTicks,
    xLabels,
    changeX,
    leftX,
    title,
    aria,
  };
}
