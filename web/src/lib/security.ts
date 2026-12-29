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
} from '@watchlog/api-types';
import {
  answerOf,
  AREAS,
  canBeDone,
  checkName,
  hunts,
  isLogin,
  kindKey,
  listOf,
  quietOf,
  rowsOf,
  sawNothing,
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
  /** The reader's time, which every "today at" is said from. */
  now: number;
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
    now,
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

/** Why `n` machines couldn't be looked at, and what helps. */
export function reason(s: Speaker, why: string, n: number, side: SecuritySide): string {
  const values = { n, machine: { key: `machine.${side}` } };
  return s.line([
    { key: templateOf(`blind.${why}`) ? `blind.${why}` : 'state.blind', values },
    ...(templateOf(`blind.${why}_fix`) ? [{ key: `blind.${why}_fix`, values }] : []),
  ]);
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

/** What the headline knows beside the answer. */
export interface Told {
  tries?: SecurityTries | null;
  /** Open ports to close: each is a door, where one row can hold several. */
  doors?: number;
  /** A login somebody said wasn't theirs. */
  notOurs?: SecurityFinding | null;
}

export function headline(s: Speaker, a: SecurityAnswer, rows: Row[], told: Told = {}): Headline {
  const { tries = null, doors, notOurs = null } = told;
  const n = counted(rows);
  if (doors !== undefined) {
    const about = new Set(a.lanes.flatMap((l) => (l.state === 'fix' && l.why ? [l.why] : [])));
    n.fix += doors - rows.filter((r) => r.level === 'fix' && about.has(r.id)).length;
  }
  const quiet = quietOf(a);
  const some = (state: SecurityCheckState['state']) => a.checks.some((c) => c.state === state);
  if (quiet === 'blind') {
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
  if (notOurs)
    return {
      title: s.page('title.notYours'),
      line: s.page('top.lockOut', { time: clock(notOurs.facts.at as string) }),
      note: '',
      mood: 'bad',
    };
  // Nobody looks for a break-in here: then the page can only say what is open.
  if (quiet === 'unseen') {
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
    return { title, line, note: '', mood: 'warn' };
  }
  const blind = hunting.filter((c) => c.blind?.length);
  // The same as the tabs say, not only where a break-in would show.
  const unseen = blind.length ? a.checks.filter((c) => c.blind?.length) : [];
  const names = [...new Set(unseen.flatMap((c) => c.blind!.flatMap((b) => b.nodes)))].sort();
  const areas = AREAS.filter((x) => unseen.some((c) => c.area === x));
  const how = { partly: 'quietPartly', learning: 'quietLearning', nobody: 'quiet' }[quiet];
  // "One login to check", as the scene says it, when that is all there is to answer.
  const [odd] = rows.filter((r) => r.level === 'odd');
  const login = n.odd === 1 && odd!.findings.length === 1 && isLogin(odd!.code);
  // Only where every check that would see somebody looked everywhere, and nobody was inside
  // lately, does one answer settle it.
  const settled = how === 'quiet' && !a.past;
  return {
    // "Nobody got in" is only said where every check that would see it looked everywhere, and
    // nothing waits for an answer: a login, a change or a program nobody has answered for may be
    // the break-in itself.
    title: n.odd
      ? login
        ? s.page('title.login')
        : s.page('title.odd', { n: n.odd })
      : s.page(how !== 'quiet' ? `title.${how}` : a.past ? 'title.now' : 'title.nobody'),
    line: [
      ...(n.odd
        ? [settled ? s.page('top.nobody', {}, n.odd) : s.page(`top.ours.${how}`, {}, n.odd)]
        : []),
      // Somebody did get in, not long ago.
      ...sentence(a.past ? s.page('past.count', { n: a.past }) : ''),
      ...sentence(n.fix ? s.page('title.fix', { n: n.fix }) : ''),
      // Who was turned away is on the Logins tab; it stands here when there is nothing to do.
      ...(!n.fix && !n.odd
        ? tries?.total
          ? [triesLine(s, tries)]
          : sentence(s.page('title.none'))
        : []),
    ].join(' '),
    note: names.length
      ? s.page('top.partly', {
          names: s.say(listOf(names)),
          areas: s.say(listOf(areas.map((x) => s.say({ key: `area.${x}` })))),
        })
      : '',
    // Grey is only for "nobody could look": where some of it couldn't be seen, that is amber.
    mood: n.odd || blind.length ? 'warn' : 'ok',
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
  /** Everything of it, for a screen reader. */
  say: string;
  /** The most serious thing alone, on the tab. */
  short: string;
  mood: Mood;
}

/** `doors`: how many ports are to close; `notYours`: a login somebody said wasn't theirs. */
export function tilesOf(
  s: Speaker,
  a: SecurityAnswer,
  rows: Row[],
  { doors = 0, notYours = false }: { doors?: number; notYours?: boolean } = {},
): Tile[] {
  const still = stillOf(a);
  return AREAS.map((area) => {
    const its = a.checks.filter((c) => c.area === area);
    const { signs, fix, odd } = counted(rows.filter((r) => r.area === area));
    const ours = its.reduce((n, c) => n + (c.ours ?? 0), 0);
    const tile = (key: string, mood: Mood, n = 1, say = s.page(`checks.${key}`, { n })) => ({
      area,
      name: s.say({ key: `area.${area}` }),
      say,
      short: s.page(`checks.short.${key}`, { n }),
      mood,
    });
    if (signs || fix || odd) {
      const say = [
        ...(signs ? [s.page('checks.signs', { n: signs })] : []),
        ...(odd ? [s.page('checks.odd', { n: odd })] : []),
        ...(fix ? [s.page('checks.fix', { n: fix })] : []),
      ].join(', ');
      if (signs) return tile('signs', 'bad', signs, say);
      if (area === 'logins' && notYours)
        return tile('notYours', 'bad', 1, `${s.page('checks.notYours')}, ${say}`);
      if (area === 'ports' && doors) return tile('close', 'warn', doors, say);
      // As in the headline: what may be the break-in itself comes before what to fix.
      return odd ? tile('odd', 'warn', odd, say) : tile('fix', 'warn', fix, say);
    }
    if (still.has(area)) return tile('stopped', 'ok');
    if (its.every((c) => sawNothing(c, a))) return tile('blind', 'calm');
    if (its.some((c) => c.blind)) return tile('partly', 'calm');
    // What somebody said is theirs is still there: the tile doesn't call it nothing.
    if (ours) return tile('ours', 'ok', ours);
    // No SSH, no containers: nothing was found because there was nothing to look at.
    if (its.every((c) => c.state === 'none')) return tile('none', 'calm');
    return tile(its.some((c) => c.state === 'learning') ? 'learning' : 'fine', 'ok');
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

interface Rest {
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

/** Every check of an area by name, with what it says when that isn't "nothing found". */
export function everythingIn(
  s: Speaker,
  a: SecurityAnswer,
  area: SecurityArea,
  tries?: SecurityTries | null,
): { code: string; name: string; state: string }[] {
  const rest = new Map(restOf(s, a, area, tries).list.map((c) => [c.code, c.state]));
  return a.checks
    .filter((c) => c.area === area)
    .map((c) => ({
      code: c.code,
      name: s.say(checkName(c.code as SecurityCode, a.side)),
      state:
        c.state === 'found'
          ? s.page('checks.found')
          : c.state === 'blind'
            ? s.page(sawNothing(c, a) ? 'scene.ports.unseen' : 'checks.partlyWhy')
            : c.state === 'fine' && !c.ours && !(c.code === 'login_guessing' && tries?.total)
              ? ''
              : (rest.get(c.code) ?? ''),
    }));
}

export interface Plain {
  mood: Mood;
  head: string;
  say: string;
  /** The only finding there is: its buttons stand under it. */
  row?: Row;
}

/** What a tab without a scene says in large letters: its one finding, how many, or that it is fine. */
export function plainOf(s: Speaker, a: SecurityAnswer, area: SecurityArea, rows: Row[]): Plain {
  const its = rows.filter((r) => r.area === area);
  const { signs, ...todos } = counted(its);
  const rest = restOf(s, a, area);
  const mood: Mood = signs ? 'bad' : 'warn';
  const page = (key: string, values: Record<string, unknown> = {}) =>
    s.page(`scene.plain.${key}`, values);
  if (its.length === 1)
    return { mood, head: s.say(its[0]!.title), say: s.line(its[0]!.line), row: its[0]! };
  if (its.length)
    return {
      mood,
      head: signs ? s.page('title.signs', { n: signs }) : todo(s, todos),
      say: rest.fine ? page('others', { n: rest.fine }) : '',
    };
  const checks = a.checks.filter((c) => c.area === area);
  const ago = a.lookedAt ? agoWords(s, Date.parse(a.lookedAt), s.now) : s.page('visitors.now');
  const looked = rest.list.filter((c) => c.state !== s.say({ key: 'state.none' })).length;
  const saw = looked ? page('looked', { n: looked, ago }) : '';
  if (checks.length && checks.every((c) => sawNothing(c, a))) {
    const why = checks[0]!.blind![0]!;
    return {
      mood: 'calm',
      head: page('blind'),
      say: reason(s, why.why, why.nodes.length || 1, a.side),
    };
  }
  if (checks.some((c) => c.blind)) return { mood: 'calm', head: page('partly'), say: saw };
  if (checks.every((c) => c.state === 'none')) return { mood: 'calm', head: page('none'), say: '' };
  return rest.learning
    ? {
        mood: 'ok',
        head: page('learning'),
        say: [saw, page('learns', { n: rest.learning })].filter(Boolean).join(' '),
      }
    : { mood: 'ok', head: page('fine'), say: saw };
}

// ---- the ports ----

/** What answers on a lane, with no port: "SSH", "Redis", "Website" — for the door scene, which
 *  shows the port on its own line. Empty when only the number is known. */
export function laneService(s: Speaker, lane: SecurityLane): string {
  const kind = lane.type ? null : kindKey(lane.kind);
  return lane.type === 'Ingress'
    ? 'Ingress'
    : kind
      ? s.say({ key: kind })
      : lane.name.replace(/\.(service|socket)$/, '');
}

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

// ---- who comes ----

/** The window the backend counts, and how often the page asks. */
export const WINDOW_S = 30;
const big = (n: number) => n.toLocaleString('en');

/** "now", "30 s ago", "2 min ago", "3 h ago". */
export function agoWords(s: Speaker, at: number, now: number): string {
  const sec = Math.max(0, Math.round((now - at) / 1000));
  if (sec < 10) return s.page('visitors.now');
  if (sec < 100) return s.page('visitors.seconds', { n: Math.round(sec / 5) * 5 });
  if (sec < 6000) return s.page('visitors.minutes', { n: Math.round(sec / 60) });
  return s.page('visitors.hours', { n: Math.round(sec / 3600) });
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
