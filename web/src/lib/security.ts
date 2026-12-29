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
  SecurityOurs,
  SecurityTries,
  SecurityVisits,
} from '@watchlog/api-types';
import {
  answerOf,
  AREAS,
  canBeDone,
  checkName,
  kindKey,
  listOf,
  rowsOf,
  sayLine,
  sayPhrase,
  storyOf,
  templateOf,
  type AttackItem,
  type Phrase,
  type PhraseValue,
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
  /** A phrase of the words package, or a value of one. */
  say(phrase: PhraseValue): string;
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

/** A word with a hyphen stays on one line, such as "break-in" on a narrow tile. */
export const unbroken = (text: string): string => text.replaceAll('-', '\u2011');

/** The parts of the attack that stand still or are gone, by the ids their findings name. */
const stopped = (a: SecurityAnswer): Set<string> =>
  new Set((a.incident?.items ?? []).flatMap((i) => (i.frozen || i.over ? [i.id] : [])));

/** The parts of the attack that have a circle: a door nobody came through belongs to it only as
 * something to close, and is told in its own row. */
function drawn(a: SecurityAnswer): Set<string> {
  if (!a.incident) return new Set();
  const { circles, more } = storyOf(a.incident.items as AttackItem[], { side: a.side, name: '' });
  return new Set([...circles, ...more].flatMap((c) => c.items));
}

/**
 * The findings of an answer as the page's rows, the most urgent first. What they ran and somebody
 * froze is still there, but it isn't running, as its row would say: the attack shows it.
 */
export function rowsFor(a: SecurityAnswer): Row[] {
  const still = stopped(a);
  const shown = drawn(a);
  const findings = a.findings
    .filter((f) => !f.attack || !still.has(f.attack))
    .map((f) => (f.attack && !shown.has(f.attack) ? { ...f, attack: undefined } : f));
  return rowsOf(findings as SecurityFinding[], { side: a.side, machines: a.machines.length });
}

/** The areas where something of the attack was stopped and is still there, with one part each. */
export function stillOf(a: SecurityAnswer): Map<string, string> {
  const still = stopped(a);
  const area = new Map(a.checks.map((c) => [c.code, c.area]));
  return new Map(
    a.findings.flatMap((f) =>
      f.attack && still.has(f.attack) ? [[area.get(f.code) ?? '', f.attack] as const] : [],
    ),
  );
}

/**
 * How many rows are a sign of a break-in, how many are to fix, and how many only ask whether they
 * are yours.
 */
const counted = (rows: Row[]) => {
  const of = (level: Row['level']) => rows.filter((r) => r.level === level).length;
  return { signs: of('break-in'), fix: of('fix'), odd: of('odd') };
};

// ---- the top ----

export type Mood = 'bad' | 'warn' | 'ok' | 'calm';
export interface Headline {
  title: string;
  line: string;
  /** What it doesn't look at, or couldn't: said beside every sentence about a break-in. */
  note: string;
  mood: Mood;
  /** The row it is about, for a button that leads there. */
  row?: string;
}

/** The areas whose checks look for somebody who got in, and for what they do and leave behind. */
const HUNTS = new Set<string>([
  'logins',
  'programs',
  'network',
  'changes',
] satisfies SecurityArea[]);
/** Getting out of a container is one of them, though it stands with the containers. */
const hunts = (c: SecurityCheckState) => HUNTS.has(c.area) || c.code === 'container_escape';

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

/** Whether a sign of a break-in could be seen anywhere: by an agent that looks for them. */
export function canHunt(a: SecurityAnswer): boolean {
  return a.checks.some((c) => hunts(c) && c.state !== 'none' && !sawNothing(c, a));
}

/** Every machine's agent is too old to see what programs do: an update is the first thing to do. */
export function tooOld(a: SecurityAnswer): boolean {
  const c = a.checks.find((x) => x.area === 'programs' && x.state === 'blind');
  return !!c && !!c.blind?.some((b) => b.why === 'old-agent') && sawNothing(c, a);
}

/** "3 things to fix, 2 to check"; '' when there is nothing. */
function todo(s: Speaker, { fix, odd }: { fix: number; odd: number }): string {
  if (fix && odd) return s.page('title.both', { fix, odd }, fix);
  if (fix) return s.page('title.fix', { n: fix });
  return odd ? s.page('title.odd', { n: odd }) : '';
}
const sentence = (text: string) => (text ? [`${text}.`] : []);

export function headline(
  s: Speaker,
  a: SecurityAnswer,
  rows: Row[],
  tries: SecurityTries | null = null,
): Headline {
  const n = counted(rows);
  const some = (state: SecurityCheckState['state']) => a.checks.some((c) => c.state === state);
  if (!couldLook(a)) {
    const why = a.machines.find((m) => m.blind)?.blind ?? a.checks[0]?.blind?.[0]?.why ?? 'waiting';
    const blind = a.machines.filter((m) => m.blind === why).length || 1;
    const line = reason(s, why, blind, a.side);
    return { title: s.page('title.blind'), line, note: '', mood: 'calm' };
  }
  const hunting = a.checks.filter(hunts);
  if (n.signs) {
    const its = rows.filter((r) => r.level === 'break-in');
    const nodes = [...new Set(its.flatMap((r) => r.findings.map((f) => f.facts.node as string)))];
    const one = its.length === 1 ? its[0]! : null;
    return {
      title: s.page('title.signs', { n: n.signs }),
      line: one
        ? s.line([one.title, one.line[0]!])
        : [
            s.line([{ key: 'on.names', values: { names: listOf(nodes.sort()) } }]),
            s.page('top.first'),
          ].join(' '),
      note: '',
      mood: 'bad',
      row: its[0]!.id,
    };
  }
  // Nobody looks for a break-in here: then the page can only say what is open.
  if (!canHunt(a)) {
    const why = hunting.flatMap((c) => c.blind ?? [])[0];
    const line = [
      s.page('top.blind'),
      ...(why ? [reason(s, why.why, why.nodes.length || 1, a.side)] : []),
    ].join(' ');
    const title =
      todo(s, n) ||
      s.page(
        a.checks.some((c) => c.blind)
          ? 'title.partly'
          : some('learning')
            ? 'title.learning'
            : 'title.none',
      );
    return { title, line, note: '', mood: n.fix || n.odd ? 'warn' : 'calm' };
  }
  const blind = hunting.filter((c) => c.blind?.length);
  const names = [...new Set(blind.flatMap((c) => c.blind!.flatMap((b) => b.nodes)))].sort();
  const areas = AREAS.filter((x) => blind.some((c) => c.area === x));
  const how = blind.length
    ? 'quietPartly'
    : hunting.some((c) => c.state === 'learning')
      ? 'quietLearning'
      : 'quiet';
  return {
    // "Nobody got in" is only said where every check that would see it looked everywhere, and
    // nothing waits for an answer: a login, a change or a program nobody has answered for may be
    // the break-in itself.
    title: n.odd
      ? s.page('title.odd', { n: n.odd })
      : s.page(how === 'quiet' ? 'title.nobody' : `title.${how}`),
    line: [
      ...(n.odd ? [s.page(`top.ours.${how}`, {}, n.odd)] : []),
      ...(tries?.total ? [triesLine(s, tries)] : []),
      ...sentence(
        n.fix
          ? s.page('title.fix', { n: n.fix })
          : n.odd || tries?.total
            ? ''
            : s.page('title.none'),
      ),
    ].join(' '),
    note: names.length
      ? s.page('top.partly', {
          names: s.say(listOf(names)),
          areas: s.say(listOf(areas.map((x) => s.say({ key: `area.${x}` })))),
        })
      : '',
    mood: n.odd ? 'warn' : blind.length ? 'calm' : 'ok',
  };
}

/** "4,813 tries since yesterday. All turned away.": the second only when it is known. */
const triesLine = (s: Speaker, tries: SecurityTries): string =>
  [
    s.page('top.tries', { tries: big(tries.total) }, tries.total),
    ...(tries.sure ? [s.page('top.turned')] : []),
  ].join(' ');

// ---- the tiles ----

export interface Tile {
  area: SecurityArea;
  name: string;
  say: string;
  mood: Mood;
}

export function tilesOf(s: Speaker, a: SecurityAnswer, rows: Row[]): Tile[] {
  const still = stillOf(a);
  return AREAS.map((area) => {
    const its = a.checks.filter((c) => c.area === area);
    const { signs, fix, odd } = counted(rows.filter((r) => r.area === area));
    const ours = its.reduce((n, c) => n + (c.ours ?? 0), 0);
    const tile = (say: string, mood: Mood) => ({
      area,
      name: s.say({ key: `area.${area}` }),
      say,
      mood,
    });
    if (signs || fix || odd)
      return tile(
        [
          ...(signs ? [s.page('checks.signs', { n: signs })] : []),
          ...(fix ? [s.page('checks.fix', { n: fix })] : []),
          ...(odd ? [s.page('checks.odd', { n: odd })] : []),
        ].join(', '),
        signs ? 'bad' : 'warn',
      );
    if (still.has(area)) return tile(s.page('checks.stopped'), 'ok');
    if (its.every((c) => sawNothing(c, a))) return tile(s.page('checks.blind'), 'calm');
    if (its.some((c) => c.blind)) return tile(s.page('checks.partly'), 'calm');
    // What somebody said is theirs is still there: the tile doesn't call it nothing.
    if (ours) return tile(s.page('checks.ours', { n: ours }), 'ok');
    // No SSH, no containers: nothing was found because there was nothing to look at.
    if (its.every((c) => c.state === 'none')) return tile(s.page('checks.none'), 'calm');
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
  /** The machines nobody could look at at all, each with its reason: then every check is meant. */
  const gone = new Map(a.machines.flatMap((m) => (m.blind ? [[m.node, m.blind] as const] : [])));
  type Group = { why: string; whole: boolean; nodes: string[]; codes: SecurityCode[] };
  const groups = new Map<string, Group>();
  const add = (id: string, why: string, whole: boolean, nodes: string[], code: string) => {
    const g = groups.get(id) ?? { why, whole, nodes: [], codes: [] };
    g.nodes = [...new Set([...g.nodes, ...nodes])].sort();
    if (!g.codes.includes(code as SecurityCode)) g.codes.push(code as SecurityCode);
    groups.set(id, g);
  };
  for (const c of a.checks) {
    if (area && c.area !== area) continue;
    for (const { why, nodes } of c.blind ?? []) {
      const whole = nodes.filter((n) => gone.get(n) === why);
      const some = nodes.filter((n) => gone.get(n) !== why);
      if (whole.length) add(why, why, true, whole, c.code);
      if (some.length || !nodes.length)
        add(`${why} ${[...some].sort().join(' ')}`, why, false, some, c.code);
    }
  }
  const machine: Phrase = { key: `machine.${a.side}` };
  const every = (nodes: string[]) => nodes.length > 1 && nodes.length === a.machines.length;
  return [...groups.entries()]
    .sort(([, x], [, y]) => Number(y.whole) - Number(x.whole))
    .map(([id, { why, whole, nodes, codes }]) => {
      const checks = codes.map((c) => s.say(checkName(c, a.side)));
      if (whole)
        return {
          id,
          why,
          whole,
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
        whole,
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

export function restOf(
  s: Speaker,
  a: SecurityAnswer,
  area?: SecurityArea | null,
  tries?: SecurityTries | null,
): Rest {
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
      state:
        c.ours && c.state !== 'learning'
          ? s.page('rest.ours', { n: c.ours })
          : c.code === 'login_guessing' && c.state === 'fine' && tries?.total
            ? // They try, and there is nothing to do: too few, or only a key opens SSH.
              s.page('rest.tried', { tries: big(tries.total) }, tries.total)
            : s.say({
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
  mood: LaneMood;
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

type LaneMood = Exclude<Mood, 'bad'>;
const MOOD: Record<SecurityLane['state'], LaneMood> = {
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

/** Lanes whose words stay as they are while somebody guesses: they let nobody in that way. */
const HOLDS = new Set<SecurityLane['state']>(['key', 'closed']);

/** Whether somebody was turned away at this door: within the hour, or since yesterday. */
export function guessedAt(
  lane: SecurityLane,
  tries: SecurityTries | null,
  since: 'hour' | 'total' = 'hour',
): boolean {
  if (lane.kind !== 'ssh') return false;
  const by = new Set((tries?.nodes ?? []).filter((n) => n[since] > 0).map((n) => n.node));
  return (lane.nodes ?? []).some((n) => by.has(n));
}

/** `came`: ports strangers used just now, before the worker's next round has seen it. */
export function laneView(
  s: Speaker,
  lane: SecurityLane,
  a: SecurityAnswer,
  came: Set<string> = new Set(),
  tries: SecurityTries | null = null,
): LaneView {
  const row = lane.state === 'fix' || lane.state === 'new' ? (lane.why ?? '') : '';
  const guessed = guessedAt(lane, tries);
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
        : guessed && tries?.sure
          ? target('turned')
          : lane.reached || came.has(lane.id)
            ? target('reached')
            : watched && !guessedAt(lane, tries, 'total')
              ? target('unseen')
              : '';
  return {
    id: lane.id,
    name: laneName(s, lane),
    say: s.say({
      key:
        guessed && !HOLDS.has(lane.state)
          ? 'lane.guessed'
          : row && templateOf(word)
            ? word
            : `lane.${row ? 'open' : lane.state}`,
    }),
    mood: guessed && !HOLDS.has(lane.state) ? 'warn' : MOOD[lane.state],
    icon:
      !guessed &&
      (lane.state === 'web' || lane.state === 'open' || (row !== '' && NO_LOCK.has(row)))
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

/** "now", "30 s ago", "2 min ago", "3 h ago". */
export function agoWords(s: Speaker, at: number, now: number): string {
  const sec = Math.max(0, Math.round((now - at) / 1000));
  if (sec < 10) return s.page('visitors.now');
  if (sec < 100) return s.page('visitors.seconds', { n: Math.round(sec / 5) * 5 });
  if (sec < 6000) return s.page('visitors.minutes', { n: Math.round(sec / 60) });
  return s.page('visitors.hours', { n: Math.round(sec / 3600) });
}

/** Tries older than this aren't "just now" any more. */
const JUST_NOW_MS = 10 * 60_000;

/** What the panel of tries is called: "just now" only when the last one was. */
export const triedTitle = (s: Speaker, tries: SecurityTries, now: number): string =>
  s.page(
    tries.latest.some((w) => now - Date.parse(w.at) < JUST_NOW_MS) ? 'tries.now' : 'tries.day',
  );

/**
 * The latest who were turned away at SSH: the address, and what it tried where. A name the
 * agent doesn't send, because somebody may have typed a password there, is "another name".
 */
export function triedOf(s: Speaker, tries: SecurityTries, most = 5): Visit[] {
  return tries.latest.slice(0, most).map((w) => {
    const other = s.page(w.names.length ? 'tries.others' : 'tries.otherOnly');
    const names = [...w.names, ...(w.other ? [other] : [])];
    const values = { who: names.length ? s.say(listOf(names)) : '', node: w.node };
    return {
      id: `${w.node} ${w.addr} ${w.at}`,
      name: w.addr,
      at: Date.parse(w.at),
      say: [
        s.page(names.length ? 'tries.tried' : 'tries.came', values),
        ...(w.n > 1
          ? [s.page('tries.times', { n: big(w.n) }, w.n)]
          : w.password
            ? [s.page('tries.wrong')]
            : []),
      ].join(', '),
    };
  });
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

// ---- "Yes, it's ours" ----

/** The two answers of ADR-352: it is theirs (or on purpose), or it wasn't and is dealt with. */
export type AnswerHow = 'ours' | 'done';

/** What a group of findings may be answered with; null: nobody can say that a hole is fine. */
export function answersOf(findings: SecurityFinding[]): {
  kind: 'ours' | 'purpose';
  /** What somebody did can be over: it wasn't theirs, and they dealt with it. */
  done: boolean;
} | null {
  const kind = findings[0] ? answerOf(findings[0]) : null;
  return kind && { kind, done: findings.every((f) => canBeDone(f.code)) };
}

export interface Ours {
  id: string;
  title: string;
  line: string;
}

/** What somebody said is theirs, or on purpose, as sentences: what, where, who said it and when. */
export function oursOf(s: Speaker, a: SecurityAnswer, ours: SecurityOurs, now: number): Ours[] {
  return ours.items.flatMap((x) => {
    const row = rowsOf([x as unknown as SecurityFinding], {
      side: a.side,
      machines: a.machines.length,
    })[0];
    if (!row) return [];
    const how = x.how === 'done' ? 'done' : answerOf(x) === 'purpose' ? 'purpose' : 'ours';
    const date = dayWords(x.at, now);
    return [
      {
        id: x.id,
        title: s.say(row.title),
        line: [
          s.line([row.fixes[0]!.place]),
          x.by
            ? s.page(`answers.said.${how}`, { name: x.by, date })
            : s.page(`answers.marked.${how}`, { date }),
        ].join(' '),
      },
    ];
  });
}
