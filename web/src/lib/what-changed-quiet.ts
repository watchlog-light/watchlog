// SPDX-License-Identifier: AGPL-3.0-only
// What changed when nothing is outside (the quiet page): the last 7 days as a strip of day
// cells, each episode marked in its day by its time of day; and the window's changes grouped
// by kind in each platform's words, repeated names collapsed into one chip. Pure: given the
// answer and now.
import type { WhatChangedChange, WhatChangedClause } from '@watchlog/api-types';
import { changePhrase, type Tr } from './what-changed-story';

/** An episode as the strip needs it: when it started, and when it ended (null: still outside). */
export interface EpisodeMark {
  from: string;
  to: string | null;
}

export interface WeekSegment {
  /** From the day's local midnight, in % of the day. */
  left: number;
  /** In % of the day, cut at the day's end; the drawing keeps at least a sliver. */
  width: number;
  /** The rest of an episode that started on an earlier day (drawn, not counted). */
  continued: boolean;
}

export interface WeekDay {
  /** The day's local midnight. */
  startMs: number;
  /** "Mon", in local time. */
  weekday: string;
  today: boolean;
  segments: WeekSegment[];
}

export interface WeekStrip {
  /** Seven days, the oldest first; the last is today. */
  days: WeekDay[];
  /** Episodes that started in these seven days. */
  count: number;
  /** Their minutes together (an open one counts until now). */
  minutes: number;
  /** The newest of them: when it started, its day in `days`, how long, whether still open. */
  last: { from: string; day: number; minutes: number; open: boolean } | null;
}

const DAYS = 7;
const MIN = 60_000;

/** Local midnight of the day `offset` days from the one `ms` falls in (DST-safe: no 24 h sums). */
function midnight(ms: number, offset = 0): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
}

const pct = (x: number) => Math.round(x * 10_000) / 100;

/** "Mon" in local time. */
export function weekdayShort(ms: number, locale = 'en'): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(ms));
}

/** "Tuesday" in local time. */
export function weekdayLong(ms: number, locale = 'en'): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(new Date(ms));
}

/** The hour `ms` falls in, as the usual range is learned: "01:00". */
export function hourOf(ms: number): string {
  return `${String(new Date(ms).getHours()).padStart(2, '0')}:00`;
}

/** The short weekday of a moment, or null when it is today (the caller says "Today"). */
export function shortDay(ms: number, nowMs: number, locale = 'en'): string | null {
  return midnight(ms) === midnight(nowMs) ? null : weekdayShort(ms, locale);
}

/** An episode's minutes, an open one until now. */
export function episodeMinutes(e: EpisodeMark, nowMs: number): number {
  const a = Date.parse(e.from);
  const b = e.to ? Date.parse(e.to) : nowMs;
  return Math.max(0, Math.round((Math.min(b, nowMs) - a) / MIN));
}

/**
 * The last 7 days as day cells: today and the six days before it, local time. Each episode
 * goes in the day it started, placed by its time of day (left = time since local midnight
 * over the day's length, 1440 minutes but on a DST day); one that crosses midnight is cut at
 * the cell's end and its rest drawn at the start of the next day(s), counted once.
 */
export function weekStrip(marks: EpisodeMark[], nowMs: number, locale = 'en'): WeekStrip {
  const starts = Array.from({ length: DAYS + 1 }, (_, i) => midnight(nowMs, i - (DAYS - 1)));
  const days: WeekDay[] = starts.slice(0, DAYS).map((startMs, i) => ({
    startMs,
    weekday: weekdayShort(startMs, locale),
    today: i === DAYS - 1,
    segments: [],
  }));
  const first = starts[0]!;
  let count = 0;
  let total = 0;
  let last: WeekStrip['last'] = null;
  for (const m of marks) {
    const a = Date.parse(m.from);
    if (!Number.isFinite(a) || a > nowMs) continue;
    const b = Math.max(a, Math.min(m.to ? Date.parse(m.to) : nowMs, nowMs));
    days.forEach((d, i) => {
      const end = starts[i + 1]!;
      if (a >= end || (a < d.startMs && b <= d.startMs)) return;
      const len = end - d.startMs;
      const from = Math.max(a, d.startMs);
      d.segments.push({
        left: pct((from - d.startMs) / len),
        width: pct((Math.min(b, end) - from) / len),
        continued: a < d.startMs,
      });
    });
    if (a < first) continue;
    count += 1;
    total += b - a;
    if (!last || a > Date.parse(last.from)) {
      const day = days.findIndex((d, i) => a >= d.startMs && a < starts[i + 1]!);
      last = { from: m.from, day, minutes: Math.round((b - a) / MIN), open: !m.to };
    }
  }
  for (const d of days) d.segments.sort((x, y) => x.left - y.left);
  return { days, count, minutes: Math.round(total / MIN), last };
}

export type Platform = 'kubernetes' | 'server';
export type ChangeKind = WhatChangedChange['kind'];
export type GroupId =
  | 'rollouts'
  | 'images'
  | 'scaling'
  | 'nodes'
  | 'ci'
  | 'helm'
  | 'runs'
  | 'services'
  | 'failed'
  | 'containers'
  | 'units'
  | 'executables'
  | 'network';

interface GroupDef {
  id: GroupId;
  kinds: ChangeKind[];
  /** Shown with "none" when empty; the others only when something of theirs happened. */
  always: boolean;
}

const NETWORK: ChangeKind[] = [
  'port_down',
  'port_up',
  'port_speed',
  'port_errors',
  'uplink_errors',
  'device_reboot',
];

/** Each platform's groups in their fixed order. */
export const CHANGE_GROUPS: Record<Platform, GroupDef[]> = {
  kubernetes: [
    { id: 'rollouts', kinds: ['rollout'], always: true },
    { id: 'images', kinds: ['image'], always: true },
    { id: 'scaling', kinds: ['scale'], always: true },
    { id: 'nodes', kinds: ['node'], always: true },
    { id: 'ci', kinds: ['external'], always: true },
    { id: 'helm', kinds: ['release'], always: false },
    { id: 'network', kinds: NETWORK, always: false },
  ],
  server: [
    { id: 'runs', kinds: ['job_run'], always: true },
    { id: 'services', kinds: ['service_start', 'service_restart'], always: true },
    { id: 'failed', kinds: ['service_failed'], always: true },
    { id: 'containers', kinds: ['compose', 'recreate', 'image'], always: true },
    { id: 'ci', kinds: ['external'], always: true },
    { id: 'units', kinds: ['unit_changed'], always: false },
    { id: 'executables', kinds: ['release'], always: false },
    { id: 'network', kinds: NETWORK, always: false },
  ],
};

export interface ChangeChip {
  name: string;
  count: number;
  /** A lone service start or restart: when (the chip shows its time instead of "×1"). */
  at: string | null;
}

export interface ChangeGroup {
  id: GroupId;
  count: number;
  /** Most often first, then the latest. */
  chips: ChangeChip[];
}

/** A change's name on a chip: "shop/backend" on a cluster, the unit or container on a server. */
const chipName = (c: WhatChangedChange, platform: Platform) =>
  platform === 'kubernetes' && c.namespace ? `${c.namespace}/${c.name}` : c.name;

/**
 * The window's changes by kind in the platform's words, in a fixed order, with counts. Within
 * a group a name that happened several times is one chip with its count ("cron.hourly ×6").
 */
export function groupChanges(changes: WhatChangedChange[], platform: Platform): ChangeGroup[] {
  return CHANGE_GROUPS[platform].flatMap((g) => {
    const mine = changes.filter((c) => g.kinds.includes(c.kind));
    if (!mine.length && !g.always) return [];
    const by = new Map<string, { count: number; latest: string }>();
    for (const c of mine) {
      const name = chipName(c, platform);
      const seen = by.get(name);
      if (!seen) by.set(name, { count: 1, latest: c.at });
      else {
        seen.count += 1;
        if (c.at > seen.latest) seen.latest = c.at;
      }
    }
    const chips = [...by.entries()]
      .sort(
        ([an, a], [bn, b]) =>
          b.count - a.count || b.latest.localeCompare(a.latest) || an.localeCompare(bn),
      )
      .map(([name, v]) => ({
        name,
        count: v.count,
        at: g.id === 'services' && v.count === 1 ? v.latest : null,
      }));
    return [{ id: g.id, count: mine.length, chips }];
  });
}

/** The kinds worded in the past tense for "Likely cause: …"; another falls back to the phrase. */
const DONE_KINDS = new Set<string>([
  'rollout',
  'image',
  'scale',
  'compose',
  'recreate',
  'node',
  'service_start',
  'service_restart',
  'service_failed',
  'unit_changed',
  'release',
  'job_run',
  'port_down',
  'port_up',
  'port_speed',
  'port_errors',
  'uplink_errors',
  'device_reboot',
  'external',
] satisfies ChangeKind[]);

/** An episode's linked change as it happened: "pm2-app.service restarted", "apt-daily.timer ran". */
export function causeDoneText(cause: Pick<WhatChangedClause, 'facts'>, tr: Tr): string {
  const f = cause.facts;
  const kind = String(f.change ?? '');
  if (!DONE_KINDS.has(kind)) return changePhrase(f, tr);
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  return tr(`whatChanged.calm.done.${kind}`, {
    target: s(f.target),
    host: s(f.host),
    namespace: s(f.namespace),
    from: s(f.from),
    to: s(f.to),
    title: s(f.title),
    source: s(f.source),
  });
}
