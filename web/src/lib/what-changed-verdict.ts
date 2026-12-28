// SPDX-License-Identifier: AGPL-3.0-only
// What changed's verdict (the "changed" state): the headline about the first thing that moved,
// in a fixed template by the kind of metric, with the change it came right after; the second
// sentence naming the others in the order they followed and the calls between them; the
// change's title and the shared time axis of "What moved, and when". Pure: given the story.
import type {
  WhatChangedChange,
  WhatChangedObject,
  WhatChangedRow,
  WhatChangedStory,
} from '@watchlog/api-types';
import {
  metricText,
  objectName,
  valueText,
  nearRange,
  usualRanges,
  usualText,
  type UsualRanges,
} from './what-changed';
import { changeFactsOf, changePhrase, rowFactor, sentenceStart } from './what-changed-story';

export type Tr = (key: string, values?: Record<string, unknown>, plural?: number) => string;

/** A piece of a sentence; names are bold in the UI. Never HTML: names are cluster data. */
export interface Part {
  text: string;
  bold?: boolean;
}

/** A call on the service map between two of the story's rows (caller → callee). */
export interface Call {
  from: string;
  to: string;
}

/** The story's calls (optional until the backend sends them). */
export const callsOf = (story: WhatChangedStory): Call[] =>
  (story as WhatChangedStory & { calls?: Call[] }).calls ?? [];

export type MetricKind =
  | 'cpu'
  | 'memory'
  | 'latency'
  | 'requests'
  | 'errors'
  | 'edgeLatency'
  | 'edgeRequests'
  | 'edgeConnections'
  | 'other';

/** The kind of a catalog key (backend/src/modules/anomaly/keys.ts), for the headline. */
export function metricKind(key: string): MetricKind {
  if (key.startsWith('own:')) return 'other';
  if (key === 'edge.http.latency.p95') return 'edgeLatency';
  if (key === 'edge.http.requests.rate') return 'edgeRequests';
  if (key === 'edge.connections.rate') return 'edgeConnections';
  if (/\.cpu\./.test(key)) return 'cpu';
  if (/\.memory\./.test(key)) return 'memory';
  if (/latency\.p95$/.test(key)) return 'latency';
  if (/(^|\.)requests\.rate$/.test(key)) return 'requests';
  if (/(errors|5xx)\.ratio$/.test(key)) return 'errors';
  return 'other';
}

/** The thing as a sentence names it: "backend", "nginx.service", "db" (a Compose service). */
export const thingName = (o: WhatChangedObject): string => objectName(o);

const num = (x: number) => String(x);

/** "half", "a third of", "a quarter of", "1/6 of", "40% of": a value below its band. */
export function fractionText(x: number, tr: Tr): string {
  if (x === 2) return tr('whatChanged.ep.frac.half');
  if (x === 3) return tr('whatChanged.ep.frac.third');
  if (x === 4) return tr('whatChanged.ep.frac.quarter');
  if (Number.isInteger(x) && x > 4) return tr('whatChanged.ep.frac.n', { n: x });
  return tr('whatChanged.ep.frac.pct', { p: Math.max(1, Math.round(100 / x)) });
}

/** Whether a value is inside its usual band (a row that lasts can be on its way back). */
export const inBand = (row: Pick<WhatChangedRow, 'value' | 'usualLow' | 'usualHigh'>) =>
  row.value >= row.usualLow && row.value <= row.usualHigh;

/** A drop to nothing: no multiple says it ("÷999+"), so it reads "to 0". */
export const atZero = (row: Pick<WhatChangedRow, 'value' | 'usualLow' | 'usualHigh'>) =>
  row.value <= 0 && row.usualLow > 0;

/** The multiple as the row shows it: "14×", "÷3", "to 0", or "back in range" once inside again. */
export function multipleText(of: Pick<WhatChangedRow, 'value'> & UsualRanges, tr: Tr) {
  const row = nearRange(of);
  if (atZero(row)) return tr('whatChanged.ep.multiple.zero');
  if (inBand(row)) return tr('whatChanged.ep.multiple.inside');
  const f = rowFactor(row.value, row.usualLow, row.usualHigh);
  const x = f.x >= 999 ? '999+' : num(f.x);
  return tr(f.dir === 'up' ? 'whatChanged.ep.multiple.up' : 'whatChanged.ep.multiple.down', { x });
}

/** Kinds whose "right after" can say "it" when the change is on the thing itself. */
const SELF_KINDS = new Set([
  'rollout',
  'image',
  'scale',
  'recreate',
  'service_start',
  'service_restart',
  'service_failed',
  'unit_changed',
  'release',
  'node',
]);

/** Whether a change is on the row's thing itself (its name, and namespace or host when known). */
export function changeOnThing(c: WhatChangedChange, o: WhatChangedObject): boolean {
  if (c.name !== o.name && c.name !== thingName(o)) return false;
  if (c.namespace && o.namespace && c.namespace !== o.namespace) return false;
  if (c.host && o.host && c.host !== o.host) return false;
  if (c.kind === 'node') return o.kind === 'node' || o.kind === 'host';
  return true;
}

/** ", right after it was rolled out", ", right after backup.timer ran". */
export function afterPhrase(c: WhatChangedChange, o: WhatChangedObject, tr: Tr): string {
  const self = SELF_KINDS.has(c.kind) && changeOnThing(c, o);
  return tr(`whatChanged.ep.after.${self ? 'self' : 'other'}.${c.kind}`, {
    target: c.name,
    host: c.host ?? '',
  });
}

/**
 * The verdict's headline: one sentence about the first thing that moved, from a fixed template
 * by the kind of metric, above or below its band, in the past tense once the episode ended,
 * with the linked change it came right after.
 */
export function headline(
  of: Pick<WhatChangedRow, 'key' | 'peer' | 'object' | 'value'> & UsualRanges,
  change: WhatChangedChange | null,
  ended: boolean,
  tr: Tr,
): string {
  const row = nearRange(of);
  const f = rowFactor(row.value, row.usualLow, row.usualHigh);
  let kind = metricKind(row.key);
  // An edge's own words are for a rise; a drop reads as the metric against usual.
  if (f.dir === 'down' && kind.startsWith('edge')) kind = 'other';
  const values = {
    thing: thingName(row.object),
    x: f.x >= 999 ? '999+' : num(f.x),
    frac: f.dir === 'down' ? fractionText(f.x, tr) : '',
    metric: metricText(row, tr),
    peer: row.peer ?? '',
  };
  const tense = ended ? 'past' : 'now';
  // At zero no multiple says it; back inside its band (it lasts until 10 minutes inside), none
  // is true now, so the sentence says only that it left.
  const shape = atZero(row) ? 'zero' : inBand(row) ? 'left' : null;
  const main = shape
    ? tr(`whatChanged.ep.headline.${shape}.${tense}`, values)
    : tr(`whatChanged.ep.headline.${f.dir}.${kind}.${tense}`, values);
  const after = change ? afterPhrase(change, row.object, tr) : '';
  return `${main}${after}.`;
}

/**
 * "a", "a and b", "a, b and c" as parts, each name bold; open ("a, b, c"), when "and N more"
 * follows.
 */
function listParts(names: string[], tr: Tr, open = false): Part[] {
  const out: Part[] = [];
  names.forEach((n, i) => {
    if (i > 0)
      out.push({
        text:
          i === names.length - 1 && !open
            ? tr('whatChanged.ep.list.and')
            : tr('whatChanged.ep.list.comma'),
      });
    out.push({ text: n, bold: true });
  });
  return out;
}

/**
 * A sentence from an i18n template whose values may be parts: each part list replaces its
 * placeholder, the rest stays plain text.
 */
export function fill(
  key: string,
  values: Record<string, string | number | Part[]>,
  tr: Tr,
  n?: number,
): Part[] {
  const marks: Record<string, Part[]> = {};
  const plain: Record<string, unknown> = {};
  let i = 0;
  for (const [k, v] of Object.entries(values)) {
    if (Array.isArray(v)) {
      const m = `\uE000${i++}\uE001`;
      marks[m] = v;
      plain[k] = m;
    } else plain[k] = v;
  }
  const text = n === undefined ? tr(key, plain) : tr(key, plain, n);
  const out: Part[] = [];
  for (const piece of text.split(/(\uE000\d+\uE001)/)) {
    if (!piece) continue;
    if (marks[piece]) out.push(...marks[piece]);
    else out.push({ text: piece });
  }
  return out;
}

/** Parts as plain text (copy, aria). */
export const partsText = (parts: Part[]) => parts.map((p) => p.text).join('');

const minutesBetween = (a: string, b: string) =>
  Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60_000));

/** The rows by first move, ties in the story's own order (the backend's, by first move). */
export const byFirst = <T extends Pick<WhatChangedRow, 'since' | 'id'>>(rows: T[]) =>
  rows.slice().sort((a, b) => a.since.localeCompare(b.since));

/** "backend calls postgres" for each call between two of these rows, in the order they moved. */
export function callPhrases(
  rows: Pick<WhatChangedRow, 'id' | 'since' | 'object'>[],
  calls: Call[],
  tr: Tr,
): string[] {
  const order = byFirst(rows);
  const at = new Map(order.map((r, i) => [r.id, i]));
  const byId = new Map(order.map((r) => [r.id, r]));
  const seen = new Set<string>();
  return calls
    .filter((c) => byId.has(c.from) && byId.has(c.to))
    .map((c) => ({ c, later: Math.max(at.get(c.from)!, at.get(c.to)!) }))
    .sort((a, b) => a.later - b.later)
    .map(({ c }) => ({
      caller: thingName(byId.get(c.from)!.object),
      callee: thingName(byId.get(c.to)!.object),
    }))
    .filter((p) => {
      const k = `${p.caller}\u0000${p.callee}`;
      if (p.caller === p.callee || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((p) => tr('whatChanged.ep.calls', p));
}

/** The most names the second sentence lists before "and N more". */
const MAX_NAMED = 3;

/**
 * The verdict's second sentence: the others in the order they followed, with the minutes after
 * the first ("postgres and api followed 8 minutes later"), and the calls between them where the
 * service map has them. Alone: its value against usual, and "Nothing else moved with it."
 */
export function secondSentence(
  rows: WhatChangedRow[],
  calls: Call[],
  tr: Tr,
  ended = false,
): Part[] {
  const order = byFirst(rows);
  const first = order[0];
  if (!first) return [];
  const firstName = thingName(first.object);
  // Each other thing once, at its first move.
  const others: { name: string; gap: number }[] = [];
  for (const r of order.slice(1)) {
    const name = thingName(r.object);
    if (name === firstName || others.some((o) => o.name === name)) continue;
    others.push({ name, gap: minutesBetween(first.since, r.since) });
  }
  if (!others.length) {
    const value = valueText(first.value, first.unit);
    const usual = usualText(first, first.unit, tr);
    return [
      ...fill(
        `whatChanged.ep.second.alone.${ended ? 'past' : 'now'}`,
        { metric: metricText(first, tr), value: [{ text: value, bold: true }], usual },
        tr,
      ),
      { text: ' ' },
      { text: tr('whatChanged.ep.second.nothingElse') },
    ];
  }
  const minutes = (n: number) => tr('whatChanged.minutes', { n }, n);
  let parts: Part[];
  if (others.length > MAX_NAMED) {
    const named = others.slice(0, MAX_NAMED).map((o) => o.name);
    const last = others[others.length - 1]!.gap;
    parts = fill(
      'whatChanged.ep.second.many',
      {
        names: listParts(named, tr, true),
        n: others.length - MAX_NAMED,
        gap: minutes(last),
      },
      tr,
      others.length - MAX_NAMED,
    );
  } else {
    // Groups of things that followed at the same minute.
    const groups: { names: string[]; gap: number }[] = [];
    for (const o of others) {
      const g = groups.find((x) => x.gap === o.gap);
      if (g) g.names.push(o.name);
      else groups.push({ names: [o.name], gap: o.gap });
    }
    parts = [];
    groups.forEach((g, i) => {
      const key =
        g.gap === 0
          ? `whatChanged.ep.second.${i === 0 ? 'same' : 'thenSame'}`
          : `whatChanged.ep.second.${i === 0 ? 'followed' : 'then'}`;
      if (i > 0) parts.push({ text: tr('whatChanged.ep.list.comma') });
      parts.push(...fill(key, { names: listParts(g.names, tr), gap: minutes(g.gap) }, tr));
    });
  }
  const said = callPhrases(order, calls, tr);
  if (said.length) {
    const joined =
      said.length === 1
        ? said[0]!
        : `${said.slice(0, -1).join(tr('whatChanged.ep.list.comma'))}${tr('whatChanged.ep.list.commaAnd')}${said[said.length - 1]}`;
    parts.push({ text: tr('whatChanged.ep.second.callsLead', { calls: joined }) });
  }
  parts.push({ text: '.' });
  return parts;
}

/** "The rollout of backend, 2.14.0 → 2.15.0": the change as the cause box's title. */
export function changeTitle(c: WhatChangedChange, tr: Tr): string {
  if (c.kind === 'external')
    return tr('whatChanged.ep.cause.external', {
      title: String(c.facts.title ?? c.name),
      source: String(c.facts.source ?? ''),
    });
  const phrase = sentenceStart(changePhrase(changeFactsOf(c), tr));
  const { from, to } = c.facts;
  const fromTo =
    (c.kind === 'rollout' || c.kind === 'image') && from != null && to != null
      ? tr('whatChanged.ep.cause.fromTo', { from: String(from), to: String(to) })
      : '';
  return `${phrase}${fromTo}`;
}

/** "Rollout · backend 2.14.0 → 2.15.0", "Deploy reported by CI · storefront 418". */
export function changeLine(c: WhatChangedChange, tr: Tr): string {
  const kind = tr(`whatChanged.ep.kind.${c.kind}`);
  const name = c.kind === 'external' ? String(c.facts.title ?? c.name) : c.name;
  const { from, to } = c.facts;
  const fromTo =
    from != null && to != null && from !== '' && to !== ''
      ? ` ${tr('whatChanged.spread.fromTo', { from: String(from), to: String(to) })}`
      : '';
  return `${kind} · ${name}${fromTo}`;
}

/** Whether a change in the list is the story's linked change. */
export const isLinked = (c: WhatChangedChange, linked: WhatChangedChange | null) =>
  !!linked && c.at === linked.at && c.kind === linked.kind && c.name === linked.name;

/** The span "What moved, and when" draws: 30 minutes before the first move to 5 after the end, or now. */
export function movedSpan(
  rows: Pick<WhatChangedRow, 'since'>[],
  end: string | null,
  nowMs: number,
): { from: number; to: number; live: boolean } {
  const first = Math.min(...rows.map((r) => Date.parse(r.since)));
  const start = (Number.isFinite(first) ? first : nowMs) - 30 * 60_000;
  const stop = end ? Math.min(nowMs, Date.parse(end) + 5 * 60_000) : nowMs;
  return { from: start, to: Math.max(start + 60_000, stop), live: !end };
}

/** The clock steps the axis may label, in minutes. */
const AXIS_STEPS = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360];
/** The most labels on the axis, besides the end's own. */
export const AXIS_MAX = 5;

/**
 * Axis labels on round clock times, in % of the span, at the smallest step that keeps at most
 * five of them (20 minutes for the usual hour and a half); the end is "now" while it lasts.
 */
export function axisTicks(
  span: { from: number; to: number },
  clock: (iso: string) => string,
): { left: number; label: string }[] {
  const len = span.to - span.from;
  const step =
    (AXIS_STEPS.find((m) => len / (m * 60_000) <= AXIS_MAX) ?? AXIS_STEPS[AXIS_STEPS.length - 1]!) *
    60_000;
  const out: { left: number; label: string }[] = [];
  for (let t = Math.ceil(span.from / step) * step; t <= span.to; t += step) {
    const left = ((t - span.from) / len) * 100;
    // Leave room for the end's own label.
    if (left > 92) break;
    out.push({ left, label: clock(new Date(t).toISOString()) });
  }
  return out;
}

/** "Changed around then": 30 minutes before the first move to 5 minutes after. */
export const AROUND_BEFORE_MS = 30 * 60_000;
export const AROUND_AFTER_MS = 5 * 60_000;

/**
 * The changes "Changed around then" lists and the charts mark: those from 30 minutes before the
 * first move to 5 minutes after, and the linked change wherever it is. The story brings every
 * change of the episode; a long one has dozens.
 */
export function aroundChanges(
  changes: WhatChangedChange[],
  rows: Pick<WhatChangedRow, 'since'>[],
  linked: WhatChangedChange | null,
): WhatChangedChange[] {
  const first = Math.min(...rows.map((r) => Date.parse(r.since)));
  if (!Number.isFinite(first)) return changes.slice();
  return changes.filter((c) => {
    if (isLinked(c, linked)) return true;
    const t = Date.parse(c.at);
    return t >= first - AROUND_BEFORE_MS && t <= first + AROUND_AFTER_MS;
  });
}

/** A time as % of the span, or null outside it. */
export function spanPct(span: { from: number; to: number }, iso: string): number | null {
  const t = Date.parse(iso);
  if (!(t >= span.from && t <= span.to)) return null;
  return ((t - span.from) / (span.to - span.from)) * 100;
}

export interface RowChart {
  /** Its usual bands, one or two (ADR-347). */
  bands: { y: number; h: number }[];
  /** Inside its band (blue), each a path. */
  inside: string[];
  /** Outside, from the minute it left until it came back (amber). */
  outside: string[];
  /** Where it left, in the viewBox's x; null outside the span. */
  exitX: number | null;
}

/**
 * A row's chart in a `w`×`h` box over the span: the usual band, the line blue while inside and
 * amber from the minute it left (row.since) to the minute it came back (row.until).
 */
export function rowChart(
  s: { from: string; step: number; values: (number | null)[] },
  row: Pick<WhatChangedRow, 'since' | 'until'> & UsualRanges,
  span: { from: number; to: number },
  w = 600,
  h = 84,
): RowChart | null {
  const t0 = Date.parse(s.from);
  const pts = s.values
    .map((v, i) => ({ t: t0 + i * s.step * 1000, v }))
    .filter(
      (p): p is { t: number; v: number } =>
        p.v !== null && Number.isFinite(p.v) && p.t >= span.from && p.t <= span.to,
    );
  if (pts.length < 2) return null;
  const vals = pts.map((p) => p.v);
  const ranges = usualRanges(row);
  const min = Math.min(...ranges.map((r) => r.low), ...vals);
  const max = Math.max(...ranges.map((r) => r.high), ...vals);
  const range = max - min || 1;
  const pad = 6;
  const y = (v: number) => pad + (h - 2 * pad) * (1 - (v - min) / range);
  const x = (t: number) => ((t - span.from) / (span.to - span.from)) * w;
  const left = Date.parse(row.since);
  const back = row.until ? Date.parse(row.until) : Infinity;
  const out = (t: number) => t >= left && t < back;
  const inside: string[] = [];
  const outside: string[] = [];
  let cur = '';
  let state: boolean | null = null;
  let prev: { t: number; v: number } | null = null;
  const close = () => {
    if (cur && state !== null) (state ? outside : inside).push(cur.trim());
  };
  for (const p of pts) {
    const o = out(p.t);
    const gap = prev && p.t - prev.t > s.step * 1000 * 1.5;
    if (state === null || o !== state || gap) {
      close();
      // A new stretch starts where the last one ended, so the line stays whole.
      cur = prev && !gap ? `M${x(prev.t).toFixed(1)} ${y(prev.v).toFixed(1)} ` : '';
      cur += `${cur ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)} `;
      state = o;
    } else cur += `L${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)} `;
    prev = p;
  }
  close();
  const ex = left >= span.from && left <= span.to ? x(left) : null;
  return {
    bands: ranges.map((r) => ({ y: y(r.high), h: Math.max(2, y(r.low) - y(r.high)) })),
    inside,
    outside,
    exitX: ex,
  };
}
