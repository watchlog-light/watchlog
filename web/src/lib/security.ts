// SPDX-License-Identifier: AGPL-3.0-only
// The Security page's sentences and numbers (SPEC §4.20), made from what the backend stored:
// pure functions, so the tests read them for Servers and Kubernetes. The checks, their findings
// and their fixes speak through @watchlog/security-words, as the messages and MCP do; what only
// the page says is in i18n/security.json. Nothing here is guessed: a check that couldn't look is
// never counted as fine.
import type {
  SecurityAnswer,
  SecurityCheckState,
  SecurityLane,
  SecurityVisits,
} from '@watchlog/api-types';
import {
  AREAS,
  checkName,
  kindKey,
  listOf,
  rowsOf,
  sayLine,
  sayPhrase,
  templateOf,
  type Phrase,
  type SecurityArea,
  type SecurityCode,
  type SecurityFinding,
  type SecurityRow,
  type SecuritySide,
} from '@watchlog/security-words';
import { clock, dayWords } from './problem-words';

type T = (key: string, values: Record<string, unknown>, n: number) => string;
export type Row = SecurityRow<SecurityFinding>;

/** What turns keys and phrases into text: vue-i18n's `t`, and the reader's own clock. */
export interface Speaker {
  /** A sentence of the page itself; `count` picks its form when `n` is already written out. */
  page(key: string, values?: Record<string, unknown>, count?: number): string;
  /** A phrase of the words package. */
  say(phrase: Phrase | string): string;
  /** Phrases as sentences on one line. */
  line(phrases: Phrase[]): string;
}

/** "today at 09:12", "yesterday at 21:40", "7 November at 09:12". */
export function momentWords(iso: string, now: number): string {
  const day = (ms: number) => new Date(ms).toDateString();
  const which =
    day(Date.parse(iso)) === day(now)
      ? 'today'
      : day(Date.parse(iso)) === day(now - 86_400_000)
        ? 'yesterday'
        : dayWords(iso, now);
  return `${which} at ${clock(iso)}`;
}

export function speaker(t: T, now: number): Speaker {
  const count = (values: Record<string, unknown>) => (typeof values.n === 'number' ? values.n : 1);
  const render = (key: string, values: Record<string, unknown>) =>
    t(`security.words.${key}`, values, count(values));
  const dates = {
    at: (iso: string) => momentWords(iso, now),
    date: (iso: string) => dayWords(iso, now),
  };
  return {
    page: (key, values = {}, n) => t(`security.${key}`, values, n ?? count(values)),
    say: (phrase) => sayPhrase(phrase, render, dates),
    line: (phrases) => sayLine(phrases, render, dates),
  };
}

/** The findings of an answer as the page's rows, the most urgent first. */
export const rowsFor = (a: SecurityAnswer): Row[] =>
  rowsOf(a.findings as SecurityFinding[], { side: a.side, machines: a.machines.length });

/** How many rows are to fix, and how many only ask whether they are yours. */
const counted = (rows: Row[]) => {
  const odd = rows.filter((r) => r.level === 'odd').length;
  return { fix: rows.length - odd, odd };
};

// ---- the top ----

export type Mood = 'warn' | 'ok' | 'calm';
export interface Headline {
  title: string;
  line: string;
  mood: Mood;
}

/** Reasons that blind a whole machine, and not one check on it. */
const WHOLE = new Set(['no-agent', 'silent', 'old-agent', 'waiting', 'off']);

/** Why `n` machines couldn't be looked at, and what helps. */
function reason(s: Speaker, why: string, n: number, side: SecuritySide): string {
  const values = { n, machine: { key: `machine.${side}` } };
  return s.line([
    { key: templateOf(`blind.${why}`) ? `blind.${why}` : 'state.blind', values },
    ...(templateOf(`blind.${why}_fix`) ? [{ key: `blind.${why}_fix`, values }] : []),
  ]);
}

/** A check that saw nothing anywhere: a reason for the whole cluster, or one for each machine. */
function sawNothing(c: SecurityCheckState, a: SecurityAnswer): boolean {
  const blind = c.blind ?? [];
  if (c.state !== 'blind') return false;
  return (
    blind.some((b) => !b.nodes.length) ||
    new Set(blind.flatMap((b) => b.nodes)).size >= a.machines.length
  );
}

/** Whether anything at all could be looked at. */
export const couldLook = (a: SecurityAnswer): boolean =>
  a.checks.some((c) => !sawNothing(c, a)) || a.findings.length > 0;

export function headline(s: Speaker, a: SecurityAnswer, rows: Row[]): Headline {
  const { fix, odd } = counted(rows);
  if (!couldLook(a)) {
    const why = a.machines.find((m) => m.blind)?.blind ?? a.checks[0]?.blind?.[0]?.why ?? 'waiting';
    const n = a.machines.filter((m) => m.blind === why).length || 1;
    return { title: s.page('title.blind'), line: reason(s, why, n, a.side), mood: 'calm' };
  }
  const line = s.page('scope');
  if (fix && odd) return { title: s.page('title.both', { fix, odd }, fix), line, mood: 'warn' };
  if (fix) return { title: s.page('title.fix', { n: fix }), line, mood: 'warn' };
  if (odd) return { title: s.page('title.odd', { n: odd }), line, mood: 'warn' };
  const some = (state: SecurityCheckState['state']) => a.checks.some((c) => c.state === state);
  if (a.checks.some((c) => c.blind)) return { title: s.page('title.partly'), line, mood: 'calm' };
  return { title: s.page(some('learning') ? 'title.learning' : 'title.none'), line, mood: 'ok' };
}

// ---- the tiles ----

export interface Tile {
  area: SecurityArea;
  name: string;
  say: string;
  mood: Mood;
}

export function tilesOf(s: Speaker, a: SecurityAnswer, rows: Row[]): Tile[] {
  return AREAS.map((area) => {
    const its = a.checks.filter((c) => c.area === area);
    const { fix, odd } = counted(rows.filter((r) => r.area === area));
    const tile = (say: string, mood: Mood) => ({
      area,
      name: s.say({ key: `area.${area}` }),
      say,
      mood,
    });
    if (fix || odd)
      return tile(
        [
          ...(fix ? [s.page('checks.fix', { n: fix })] : []),
          ...(odd ? [s.page('checks.odd', { n: odd })] : []),
        ].join(', '),
        'warn',
      );
    if (its.every((c) => sawNothing(c, a))) return tile(s.page('checks.blind'), 'calm');
    if (its.some((c) => c.blind)) return tile(s.page('checks.partly'), 'calm');
    return tile(
      s.page(its.some((c) => c.state === 'learning') ? 'checks.learning' : 'checks.fine'),
      'ok',
    );
  });
}

// ---- where it couldn't look, and what found nothing ----

export interface Unseen {
  id: string;
  why: string;
  /** A whole machine, not one check on it: then every check is meant. */
  whole: boolean;
  title: string;
  line: string;
  /** The checks it is about, by name. */
  checks: string[];
}

/** One row for each reason something couldn't be looked at, whole machines first. */
export function unseenOf(s: Speaker, a: SecurityAnswer, area?: SecurityArea | null): Unseen[] {
  const groups = new Map<string, { why: string; nodes: string[]; codes: SecurityCode[] }>();
  for (const c of a.checks) {
    if (area && c.area !== area) continue;
    for (const b of c.blind ?? []) {
      const id = WHOLE.has(b.why) ? b.why : `${b.why} ${[...b.nodes].sort().join(' ')}`;
      const g = groups.get(id) ?? { why: b.why, nodes: [], codes: [] };
      g.nodes = [...new Set([...g.nodes, ...b.nodes])].sort();
      if (!g.codes.includes(c.code as SecurityCode)) g.codes.push(c.code as SecurityCode);
      groups.set(id, g);
    }
  }
  const machine: Phrase = { key: `machine.${a.side}` };
  const every = (nodes: string[]) => nodes.length > 1 && nodes.length === a.machines.length;
  return [...groups.entries()]
    .sort(([, x], [, y]) => Number(WHOLE.has(y.why)) - Number(WHOLE.has(x.why)))
    .map(([id, { why, nodes, codes }]) => {
      const checks = codes.map((c) => s.say(checkName(c, a.side)));
      if (WHOLE.has(why))
        return {
          id,
          why,
          whole: true,
          checks,
          title: s.say(
            every(nodes)
              ? { key: 'unseen.all', values: { machine } }
              : { key: 'unseen.machine', values: { names: listOf(nodes) } },
          ),
          line: reason(s, why, nodes.length, a.side),
        };
      const where: Phrase | null = every(nodes)
        ? { key: nodes.length === 2 ? 'on.both' : 'on.all', values: { n: nodes.length, machine } }
        : nodes.length
          ? { key: 'on.names', values: { names: listOf(nodes) } }
          : null;
      return {
        id,
        why,
        whole: false,
        checks,
        title: s.say({ key: 'unseen.check', values: { names: listOf(checks) } }),
        line: [...(where ? [s.line([where])] : []), reason(s, why, nodes.length, a.side)].join(' '),
      };
    });
}

export interface Rest {
  /** Checks that looked everywhere and found nothing, or had nothing to look at. */
  fine: number;
  learning: number;
  list: { code: string; name: string; state: string }[];
}

export function restOf(s: Speaker, a: SecurityAnswer, area?: SecurityArea | null): Rest {
  const its = a.checks.filter(
    (c) => (!area || c.area === area) && c.state !== 'found' && c.state !== 'blind',
  );
  const learning = its.filter((c) => c.state === 'learning').length;
  return {
    fine: its.length - learning,
    learning,
    list: its.map((c) => ({
      code: c.code,
      name: s.say(checkName(c.code as SecurityCode, a.side)),
      state: s.say({
        key: `state.${c.state}`,
        ...(c.until ? { values: { date: { date: c.until } } } : {}),
      }),
    })),
  };
}

// ---- the lanes ----

export interface LaneView {
  id: string;
  name: string;
  say: string;
  mood: Mood;
  icon: 'door' | 'lock';
  to: string;
  toSay: string;
  /** Every name behind `to`, when it doesn't say them all. */
  names: string;
}

/** Findings of a port that nobody has to open: it has no lock. */
const NO_LOCK = new Set([
  'docker_api_open',
  'redis_open',
  'postgres_open:login',
  'mongodb_open',
  'kafka_es_open:kafka',
  'kafka_es_open:elasticsearch',
  'kube_api_open',
  'service_db_public',
  'admin_page_open',
  'port_new',
]);

const MOOD: Record<SecurityLane['state'], Mood> = {
  fix: 'warn',
  new: 'warn',
  web: 'ok',
  login: 'ok',
  key: 'ok',
  closed: 'ok',
  open: 'calm',
};

/** What a lane is called: what answers there, else who holds it, else its number. */
export function laneName(s: Speaker, lane: SecurityLane): string {
  const kind = lane.type ? null : kindKey(lane.kind);
  const name =
    lane.type === 'Ingress'
      ? 'Ingress'
      : kind
        ? s.say({ key: kind })
        : lane.name.replace(/\.(service|socket)$/, '');
  return s.say(
    name
      ? { key: 'lane.at', values: { name, port: lane.port } }
      : { key: 'lane.port', values: { port: lane.port } },
  );
}

/** Whom a lane leads to: its servers, or the workloads behind a cluster's door. */
function targetOf(s: Speaker, lane: SecurityLane, a: SecurityAnswer) {
  const nodes = lane.nodes ?? [];
  const n = nodes.length;
  const machine: Phrase = { key: `machine.${a.side}` };
  if (n > 1 && n === a.machines.length)
    return s.say({ key: n === 2 ? 'target.both' : 'target.all', values: { machine } });
  if (n > 1) return s.say({ key: 'target.some', values: { n, machine } });
  if (n === 1) return nodes[0]!;
  const [first, ...rest] = (lane.to ?? []).map((w) => w.name);
  if (!first) return lane.namespace ?? '';
  return rest.length
    ? s.say({ key: 'target.more', values: { name: first, n: rest.length } })
    : first;
}

/** `came`: ports strangers used just now, before the worker's next round has seen it. */
export function laneView(
  s: Speaker,
  lane: SecurityLane,
  a: SecurityAnswer,
  came: Set<string> = new Set(),
): LaneView {
  const row = lane.state === 'fix' || lane.state === 'new' ? (lane.why ?? '') : '';
  const word = `lane.${row.replace(':', '_')}`;
  const machine: Phrase = { key: `machine.${a.side}` };
  const target = (key: string) => s.say({ key: `target.${key}`, values: { machine } });
  // "No stranger seen" is only true where every one of its machines counts who comes.
  const counting = new Set(a.machines.filter((m) => m.counts).map((m) => m.node));
  const watched = !!lane.nodes?.length && lane.nodes.every((n) => counting.has(n));
  const toSay =
    lane.state === 'closed'
      ? target(lane.why ?? 'private')
      : lane.state === 'web'
        ? target('visitors')
        : lane.reached || came.has(lane.id)
          ? target('reached')
          : watched
            ? target('unseen')
            : '';
  return {
    id: lane.id,
    name: laneName(s, lane),
    say: s.say({ key: row && templateOf(word) ? word : `lane.${row ? 'open' : lane.state}` }),
    mood: MOOD[lane.state],
    icon:
      lane.state === 'web' || lane.state === 'open' || (row !== '' && NO_LOCK.has(row))
        ? 'door'
        : 'lock',
    to: targetOf(s, lane, a),
    toSay,
    names: (lane.nodes ?? (lane.to ?? []).map((w) => w.name)).join(', '),
  };
}

// ---- who comes ----

type Counts = SecurityVisits['lanes'][number];
/** The window the backend counts, and how often the page asks. */
export const WINDOW_S = 30;
const MAX_DOTS = 40;

export interface Dot {
  key: string;
  outside: boolean;
  /** Seconds until it sets off. */
  delay: number;
}

/**
 * A dot for each connection of the last window, sent off one after another until the next
 * answer; more than 40 look like 40 (the number itself is said beside them).
 */
export function dotsOf(v: Counts | undefined, round: number): Dot[] {
  const all = v ? v.public + v.private : 0;
  const n = Math.min(all, MAX_DOTS);
  // The two kinds mixed in their share; at least one of each that came.
  const outside = !v?.public
    ? 0
    : !v.private
      ? n
      : Math.min(n - 1, Math.max(1, Math.round((v.public / all) * n)));
  return Array.from({ length: n }, (_, i) => ({
    key: `${round}-${i}`,
    outside: Math.floor(((i + 1) * outside) / n) > Math.floor((i * outside) / n),
    delay: Math.round((i / n) * WINDOW_S * 10) / 10,
  }));
}

export interface Visit {
  id: string;
  name: string;
  say: string;
  at: number;
}

const big = (n: number) => n.toLocaleString('en');

/** What came in by the busiest lanes in one answer, strangers first. */
export function visitsOf(
  s: Speaker,
  a: SecurityAnswer,
  v: SecurityVisits,
  at: number,
  most = 3,
): Visit[] {
  const lanes = new Map(a.lanes.map((l) => [l.id, l]));
  return [...v.lanes]
    .filter((x) => lanes.has(x.id) && x.public + x.private > 0)
    .sort((x, y) => y.public - x.public || y.private - x.private)
    .slice(0, most)
    .map((x) => ({
      id: `${at} ${x.id}`,
      name: laneName(s, lanes.get(x.id)!),
      at,
      say:
        x.public && x.private
          ? s.page('visitors.both', { a: big(x.public), b: big(x.private) })
          : x.public
            ? s.page('visitors.public', { n: big(x.public) }, x.public)
            : s.page('visitors.private', { n: big(x.private) }, x.private),
    }));
}

/** "now", "30 s ago", "2 min ago". */
export function agoWords(s: Speaker, at: number, now: number): string {
  const sec = Math.max(0, Math.round((now - at) / 1000));
  if (sec < 10) return s.page('visitors.now');
  if (sec < 100) return s.page('visitors.seconds', { n: Math.round(sec / 5) * 5 });
  return s.page('visitors.minutes', { n: Math.round(sec / 60) });
}

/** The chart is 1000 wide and 96 high. */
export const CHART = { width: 1000, height: 96 };

export interface Bar {
  x: number;
  y: number;
  width: number;
  height: number;
  now: boolean;
  /** "14:00: 1,204", for a pointer. */
  title: string;
}

/** A bar for each hour that was counted; an hour without data leaves its gap. */
export function barsOf(s: Speaker, hours: (number | null)[], now: number): Bar[] {
  const most = Math.max(1, ...hours.map((h) => h ?? 0));
  const step = CHART.width / hours.length;
  const start = now - (now % 3_600_000);
  return hours.flatMap((n, i) => {
    if (n === null) return [];
    // A quiet hour is a line, so that it isn't taken for one nobody looked at.
    const height = n === 0 ? 1.5 : Math.max(3, (n / most) * 90);
    return [
      {
        x: Math.round((i * step + 3.8) * 10) / 10,
        y: Math.round((CHART.height - 1 - height) * 10) / 10,
        width: Math.round((step - 7.6) * 10) / 10,
        height: Math.round(height * 10) / 10,
        now: i === hours.length - 1,
        title: s.page('hours.bar', {
          hour: clock(start - (hours.length - 1 - i) * 3_600_000),
          n: big(n),
        }),
      },
    ];
  });
}
