// SPDX-License-Identifier: AGPL-3.0-only
// The scenes of the Security page (SPEC §4.20, ADR-359, ADR-360): what each tab draws from what the
// backend already stored. Pure functions, so the tests read them for Servers and Kubernetes and in
// every state. Nothing here is guessed: a door is drawn from a lane, a light from connections that
// were counted, a mark on the wall from a login finding. A picture never says more than the text,
// and an open port never looks or reads like a closed one: every state of a lane has its own look.
// The containers are in securityReach.ts.
import type { SecurityAnswer, SecurityLane, SecurityTries } from '@watchlog/api-types';
import {
  AREAS,
  kindKey,
  lockOut,
  rowsOf,
  templateOf,
  type Phrase,
  type SecurityArea,
  type SecurityFinding,
} from '@watchlog/security-words';
import type { SceneShape } from '@/composables/useCardSize';
import { clock } from './problem-words';
import {
  guessedAt,
  laneService,
  momentWords,
  reason,
  WINDOW_S,
  type Row,
  type Speaker,
} from './security';

export type Tab = SecurityArea | 'now';
/** The tabs in the drawing's order: the four with a scene first, then the plain ones. */
export const TABS: Tab[] = ['now', 'ports', 'logins', 'containers'];
for (const x of AREAS) if (!TABS.includes(x)) TABS.push(x);

const big = (n: number) => n.toLocaleString('en');
const sum = (ns: number[]) => ns.reduce((a, n) => a + n, 0);

// ---- the side box, shared by every scene ----

export interface Fact {
  k: string;
  x: string;
}
/** One command or sentence of a fix, as SecurityFix shows it. */
export interface SideStep {
  text: Phrase;
  cmd?: string;
  where?: Phrase;
}
/** What the side box shows for the pressed thing, and the one thing to do about it. */
export interface SceneDetail {
  /** Which thing it is about: another one folds the command away. */
  id: string;
  head: string;
  say: string;
  /** A heading above the facts, such as "Who tried last". */
  over?: string;
  rows: Fact[];
  /** A green tick: it was looked at and nothing is to do. */
  good?: boolean;
  /** The finding behind it: how it is fixed, and what may be answered. */
  row?: Row;
  /** The finding is about this many: what is said of it is said of all of them. */
  shared?: number;
  /** The label of the button that shows the commands. */
  ask?: string;
  /** Commands that stand there at once, without a press. */
  steps?: SideStep[];
  /** The main button leads somewhere else: its label. */
  jump?: string;
  /** Where it leads. */
  jumpTo?: Tab;
  /** The sphere's Pause and Play. */
  pause?: boolean;
  /** A login to check: "Yes, it's ours" and "No, that wasn't us". */
  question?: boolean;
  /** An answer of this browser that can be taken back. */
  undo?: boolean;
  /** The part of the attack it belongs to. */
  attack?: string;
}

/** The rows of some of a row's findings alone, so its steps are about the pressed thing only. */
export function only(a: SecurityAnswer, findings: SecurityFinding[]): Row | undefined {
  return rowsOf(findings, { side: a.side, machines: a.machines.length })[0];
}

// ---- Open ports: a door for each port ----

/**
 * How a door is drawn. `web`: open on purpose. `fix`: to close. `guess`: SSH that strangers guess
 * at. `new`: ajar, is it yours? `open`: open, and that is all we know. `login`, `key`: shut, it
 * asks who comes. `closed`: shut. `blind`: nobody could look. `done`: it was closed just now.
 */
export type DoorKind =
  'web' | 'fix' | 'guess' | 'new' | 'open' | 'login' | 'key' | 'closed' | 'blind' | 'done';
/** The kinds that stand open: a stranger can go in, or might. */
export const STANDS_OPEN: ReadonlySet<DoorKind> = new Set(['web', 'fix', 'guess', 'new', 'open']);
/** The kinds that wait for somebody: amber. */
export const TO_DO: ReadonlySet<DoorKind> = new Set(['fix', 'guess', 'new']);

/** Connections of the last half minute, by lane. */
export type VisitCounts = Record<string, { public: number; private: number }>;

export interface Door {
  /** What it is, whatever its state: a door that was closed keeps its place and stays pressed. */
  key: string;
  nodes: string[];
  /** The lane it is drawn from; null where nobody could look. */
  lane: SecurityLane | null;
  kind: DoorKind;
  name: string;
  /** The port, or '' where nobody could look. */
  port: string;
  /** The machine, where the name and the port alone don't tell two doors apart. */
  at: string;
  /** What stands under it: who came, what it asks, who can reach it. */
  came: string;
  /** How far the leaf swings, in degrees; 0 when it is shut. */
  turn: number;
  /** Connections of the last half minute. */
  visits: { public: number; private: number };
  /** What a visitor does there: goes in, is turned away, or only comes to the door. */
  way: 'in' | 'off' | 'at';
  /** The row of its finding. */
  why?: string;
  /** Why nobody could look (`blind`). */
  unseen?: string;
  /** Everything of it, for a screen reader. */
  label: string;
}

const TURN: Partial<Record<DoorKind, number>> = { web: 68, open: 50, new: 34, guess: 34 };

/** What a lane is whatever its state: a lane's own id changes with it. */
const keyOf = (l: SecurityLane) =>
  [l.namespace ?? '', l.type ?? '', l.kind || l.name, l.port].join('|');
/** The same door, before and after its state changed on some of its machines. */
export const sameDoor = (x: Pick<Door, 'key' | 'nodes'>, y: Pick<Door, 'key' | 'nodes'>) =>
  x.key === y.key &&
  ((!x.nodes.length && !y.nodes.length) || x.nodes.some((n) => y.nodes.includes(n)));

/** A cluster's website has the name of its Service; everything else is called what it is. */
const byService = (l: SecurityLane) => !!l.type && (l.kind === 'web' || !kindKey(l.kind));
/** What stands behind a port, without its number. */
function nameOf(s: Speaker, l: SecurityLane): string {
  const kind = byService(l) ? null : kindKey(l.kind);
  return (
    (kind ? s.say({ key: kind }) : l.type ? l.name : laneService(s, l)) ||
    s.page('scene.ports.port')
  );
}

/** Wrong logins at this SSH door in this hour so far. */
function triesHour(l: SecurityLane, tries: SecurityTries | null): number {
  const on = new Set(l.nodes ?? []);
  return sum((tries?.nodes ?? []).filter((n) => on.has(n.node)).map((n) => n.hour || 0));
}

export interface Seen {
  tries: SecurityTries | null;
  /** null: not asked yet. */
  visits: VisitCounts | null;
  /** The doors as they stood since the tab was opened: what was closed since then stays. */
  before?: Door[];
}

/** One door for each lane, and one for each reason nobody could look at some of the ports. */
export function doorsOf(s: Speaker, a: SecurityAnswer, seen: Seen): Door[] {
  const before = seen.before ?? [];
  const counting = new Set(a.machines.filter((m) => m.counts).map((m) => m.node));
  const doors = a.lanes.map((l) => {
    const nodes = l.nodes ?? [];
    const was = before.find((d) => d.kind === 'fix' && sameDoor(d, { key: keyOf(l), nodes }));
    return doorOf(s, a, l, seen, counting, was);
  });
  // A door whose lane is gone altogether: nothing listens there any more. Only where somebody
  // looked: a machine nobody can see now hasn't closed anything.
  const gone = before.filter(
    (d) => d.kind === 'fix' && !doors.some((x) => sameDoor(x, d)) && looksAt(a, d),
  );
  for (const d of gone)
    doors.push({ ...finished(s, d, 'closedNow'), visits: { public: 0, private: 0 } });
  doors.push(...blindDoors(s, a));
  // Two doors of one name and port are told apart by their machine.
  const same = new Map<string, number>();
  const plain = (d: Door) => `${d.name} ${d.port}`;
  for (const d of doors) same.set(plain(d), (same.get(plain(d)) ?? 0) + 1);
  return ordered(
    doors.map((d) => {
      const at = d.kind !== 'blind' && same.get(plain(d))! > 1 ? whereOf(s, a, d) : '';
      return { ...d, at, label: labelOf(s, d, at) };
    }),
    before,
  );
}

function doorOf(
  s: Speaker,
  a: SecurityAnswer,
  l: SecurityLane,
  { tries, visits }: Seen,
  counting: Set<string>,
  was: Door | undefined,
): Door {
  const nodes = l.nodes ?? [];
  const guessed = guessedAt(l, tries);
  const v = visits?.[l.id] ?? { public: 0, private: 0 };
  const kind: DoorKind =
    guessed && (l.state === 'login' || l.state === 'open') ? 'guess' : (l.state as DoorKind);
  const hour = guessed ? triesHour(l, tries) : 0;
  // "Nobody yet" is only true where every one of its machines counts who comes.
  const watched = nodes.length > 0 && nodes.every((n) => counting.has(n));
  const row = kind === 'fix' ? (l.why ?? '').replace(':', '_') : '';
  const machine: Phrase = { key: `machine.${a.side}` };
  const page = (key: string, values?: Record<string, unknown>, n?: number) =>
    s.page(`scene.ports.${key}`, values, n);
  /** Who came to a door that stands open. */
  const came = () =>
    l.reached || v.public > 0
      ? page('reached')
      : watched
        ? page(v.private > 0 ? 'nobodyOutside' : 'nobodyYet')
        : row && templateOf(`lane.${row}`)
          ? s.say({ key: `lane.${row}` })
          : page('open');
  const all = v.public + v.private;
  const under: Record<DoorKind, () => string> = {
    web: () =>
      all
        ? page('visitsNow', { n: big(all) }, all)
        : page(visits && a.machines.some((m) => m.counts) ? 'nobodyNow' : 'purpose'),
    fix: () => (hour ? page('triesHour', { n: big(hour) }, hour) : came()),
    guess: () => page('triesHour', { n: big(hour) }, hour),
    new: () => page('isYours'),
    open: came,
    login: () => page('asksLogin'),
    key: () => page('asksKey'),
    closed: () => {
      const why = l.why ?? 'private';
      return why === 'local'
        ? page('local', { machine: s.say(machine) })
        : page(['private', 'shut', 'limited'].includes(why) ? why : 'private');
    },
    blind: () => page('unseen'),
    done: () => page('closedNow'),
  };
  const door: Door = {
    key: keyOf(l),
    nodes,
    lane: l,
    kind,
    name: nameOf(s, l),
    port: String(l.port),
    at: '',
    came: under[kind](),
    turn: kind === 'fix' ? (l.reached || !hour ? 62 : 34) : (TURN[kind] ?? 0),
    visits: v,
    // At SSH nobody can tell from a connection alone whether it got in; while strangers guess and
    // everybody who did get in is known, the ones from outside were turned away.
    way: l.kind === 'ssh' ? (hour && tries?.sure ? 'off' : 'at') : 'in',
    ...(kind === 'fix' || kind === 'new' ? { why: l.why } : {}),
    label: '',
  };
  // SSH lets nobody in without a password, and an admin page mostly has a login: they stand less
  // open than a door without a lock.
  if (
    kind === 'fix' &&
    (l.kind === 'ssh' || (l.why === 'admin_page_open' && !l.reached && !v.public))
  )
    door.turn = 34;
  // What a finding was about, and now asks who comes or lets nobody in: that is what helped.
  if (was && (kind === 'closed' || kind === 'key' || kind === 'login'))
    return finished(s, door, `${kind}Now`);
  return door;
}

/** A door that was open when the tab was opened and isn't any more: green, not grey. */
const finished = (s: Speaker, d: Door, say: string): Door => ({
  ...d,
  kind: 'done',
  came: s.page(`scene.ports.${say}`),
  turn: 0,
  why: undefined,
});

/** Whether the check behind a door's finding could look where the door is. */
function looksAt(a: SecurityAnswer, d: Door): boolean {
  const code = (d.why ?? '').split(':')[0];
  const blind = a.checks.find((c) => c.code === code)?.blind ?? [];
  const gone = a.machines.filter((m) => m.blind).map((m) => m.node);
  return (
    !d.nodes.some((n) => gone.includes(n)) &&
    !blind.some((b) => !b.nodes.length || b.nodes.some((n) => d.nodes.includes(n)))
  );
}

/** The ports nobody could look at: a dashed door for each reason, never a closed one. */
function blindDoors(s: Speaker, a: SecurityAnswer): Door[] {
  const by = new Map<string, string[]>();
  for (const m of a.machines) if (m.blind) by.set(m.blind, [...(by.get(m.blind) ?? []), m.node]);
  const known = new Set(a.machines.filter((m) => m.blind).map((m) => m.node));
  let services: string | undefined;
  // `port_new` looks at every port there is: where it is blind, nobody knows the ports.
  for (const { why, nodes } of a.checks.find((c) => c.code === 'port_new')?.blind ?? []) {
    if (!nodes.length) services = why;
    const rest = nodes.filter((n) => !known.has(n));
    if (rest.length) by.set(why, [...(by.get(why) ?? []), ...rest]);
  }
  const door = (key: string, name: string, nodes: string[], unseen: string): Door => ({
    key,
    nodes,
    lane: null,
    kind: 'blind',
    name,
    port: '',
    at: '',
    came: s.page('scene.ports.unseen'),
    turn: 0,
    visits: { public: 0, private: 0 },
    way: 'at',
    unseen,
    label: '',
  });
  return [
    ...[...by].map(([why, nodes]) =>
      door(
        `?|${why}`,
        nodes.length === 1
          ? nodes[0]!
          : s.page('scene.ports.machines', {
              n: nodes.length,
              machine: s.say({ key: `machine.${a.side}` }),
            }),
        nodes,
        why,
      ),
    ),
    ...(services ? [door(`?|${services}|`, s.page('scene.ports.services'), [], services)] : []),
  ];
}

/** Where a door is: its machine or namespace, or how many machines. */
function whereOf(s: Speaker, a: SecurityAnswer, d: Door): string {
  if (d.lane?.namespace)
    return byService(d.lane) ? d.lane.namespace : `${d.lane.namespace}/${d.lane.name}`;
  if (d.nodes.length < 2) return d.nodes[0] ?? '';
  return s.page('scene.ports.machines', {
    n: d.nodes.length,
    machine: s.say({ key: `machine.${a.side}` }),
  });
}

function labelOf(s: Speaker, d: Door, at: string): string {
  if (d.kind === 'blind') return s.page('scene.ports.labelBlind', { name: d.name });
  const what = s.page(`scene.ports.what.${d.kind}`);
  const label = s.page(at ? 'scene.ports.labelAt' : 'scene.ports.label', {
    name: d.name,
    port: d.port,
    at,
    what,
  });
  return what.includes(d.came) ? label : `${label}, ${d.came}`;
}

/**
 * The order of the drawing: the busiest website first, then what is to close, what is new, what is
 * open, the other websites, and what is shut. A door that was just closed stays where it was.
 */
const RANK: Record<DoorKind, number> = {
  fix: 1,
  done: 1,
  guess: 2,
  new: 3,
  open: 4,
  web: 5,
  key: 6,
  login: 6,
  blind: 7,
  closed: 8,
};
function ordered(doors: Door[], before: Door[]): Door[] {
  const first = before[0]?.kind === 'web' ? doors.find((d) => sameDoor(d, before[0]!)) : undefined;
  const busiest = doors
    .filter((d) => d.kind === 'web')
    .sort(
      (x, y) =>
        y.visits.public + y.visits.private - (x.visits.public + x.visits.private) ||
        Number(y.port === '443') - Number(x.port === '443'),
    )[0];
  const front = first?.kind === 'web' ? first : busiest;
  const rank = (d: Door) => (d === front ? 0 : RANK[d.kind]);
  const place = new Map(
    doors.map((d, i) => {
      const at = before.findIndex((b) => sameDoor(b, d));
      return [d, at < 0 ? before.length + i : at] as const;
    }),
  );
  return [...doors].sort((x, y) => rank(x) - rank(y) || place.get(x)! - place.get(y)!);
}

/**
 * The doors since the tab was opened: each as it was first seen, or as it became worse. The same
 * list when nothing is new.
 */
export function remembered(before: Door[], doors: Door[]): Door[] {
  let next = before;
  for (const d of doors) {
    const i = next.findIndex((b) => sameDoor(b, d));
    if (i < 0) next = [...next, d];
    else if (d.kind === 'fix' && next[i]!.kind !== 'fix') next = next.with(i, d);
  }
  return next;
}

/** "2 doors to close"; that every door is as it should be only when somebody looked at them all. */
export function doorHead(s: Speaker, doors: Door[]): string {
  const n = (kind: DoorKind) => doors.filter((d) => d.kind === kind).length;
  if (!doors.length) return s.page('scene.ports.none');
  if (n('fix') && n('new'))
    return `${s.page('scene.ports.toCloseN', { n: n('fix') })}. ${s.page('scene.ports.newN', { n: n('new') })}.`;
  if (n('fix')) return s.page('scene.ports.toCloseN', { n: n('fix') });
  if (n('new')) return s.page('scene.ports.newN', { n: n('new') });
  return s.page(
    n('guess') || n('open') || n('blind') ? 'scene.ports.noneToClose' : 'scene.ports.allAsShould',
  );
}

/** The door that is pressed until somebody presses one: what is to do first, else the first. */
export const firstDoor = (doors: Door[]): Door | null =>
  (['fix', 'new', 'guess', 'open'] as const)
    .map((k) => doors.find((d) => d.kind === k))
    .find(Boolean) ??
  doors[0] ??
  null;

/** What is behind a port, for its side box: not the name that already stands on the door. */
const holder = (l: SecurityLane) => l.name.replace(/\.(service|socket)$/, '');

/** The side box for a pressed door: how to close it, whether it is yours, or what it is. */
export function doorDetail(
  s: Speaker,
  a: SecurityAnswer,
  door: Door,
  rows: Row[],
  tries: SecurityTries | null,
): SceneDetail {
  const id = `${door.key} ${door.nodes.join()}`;
  const side = (key: string, values: Record<string, unknown> = {}) =>
    s.page(`scene.side.${key}`, { name: door.name, ...values });
  const l = door.lane;
  if (!l)
    return {
      id,
      head: side('blind.head'),
      say: reason(s, door.unseen!, door.nodes.length || 1, a.side),
      rows: door.nodes.length ? [{ k: side('on'), x: names(door.nodes) }] : [],
    };
  const on: Fact[] = l.namespace
    ? [
        { k: side('service'), x: `${l.namespace}/${l.name}` },
        ...(l.type ? [{ k: side('type'), x: l.type }] : []),
      ]
    : door.nodes.length
      ? [{ k: side('on'), x: names(door.nodes) }]
      : [];
  const by = holder(l);
  const known = by && by.toLowerCase() !== door.name.toLowerCase() && !l.type;
  const opened: Fact[] = known ? [{ k: side(l.state === 'web' ? 'behind' : 'opened'), x: by }] : [];
  const behind: Fact[] = l.to?.length
    ? [{ k: side('behind'), x: names(l.to.map((w) => w.name)) }]
    : [];
  const all = door.visits.public + door.visits.private;
  const visits: Fact[] = all ? [{ k: side('visits'), x: big(all) }] : [];
  const strangers: Fact[] =
    l.reached || door.visits.public
      ? [{ k: side('strangers'), x: side('strangersYes') }]
      : door.came === s.page('scene.ports.nobodyYet')
        ? [{ k: side('strangers'), x: side('strangersNo') }]
        : [];
  const total =
    l.kind === 'ssh'
      ? sum((tries?.nodes ?? []).filter((n) => door.nodes.includes(n.node)).map((n) => n.total))
      : 0;
  const guesses: Fact[] = total ? [{ k: side('tries'), x: big(total) }] : [];

  if (door.why) {
    const row = rows.find((r) => r.id === door.why);
    const its = row?.findings.filter((f) => isAt(f, l)) ?? [];
    const mine = its.length ? only(a, its) : row;
    if (mine) {
      const since = (mine.findings as SecurityAnswer['findings']).map((f) => f.since).sort()[0];
      const known = dangerOf(s, door, mine, tries);
      return {
        id,
        head: known?.head ?? s.say(mine.title),
        // Where it is stands below, as a fact.
        say:
          known?.say ??
          (door.kind === 'new' && opened.length ? side('new.say') : null) ??
          s.line(
            mine.line.length > 1 && s.say(mine.line[0]!) === s.say(mine.fixes[0]!.place)
              ? mine.line.slice(1)
              : mine.line,
          ),
        rows: [
          ...on,
          ...(known?.rows ?? (door.kind === 'new' ? opened : guesses.length ? guesses : strangers)),
          ...(since ? [{ k: side('seen'), x: momentWords(since, s.now) }] : []),
        ],
        row: mine,
        ask: side(mine.code === 'ssh_password' ? 'howKeys' : 'howClose'),
      };
    }
  }
  if (door.kind === 'done') {
    const now = l.state === 'key' || l.state === 'login' ? l.state : 'closed';
    return { id, head: side(`done.${now}`), say: side('done.say'), rows: on, good: true };
  }
  const machine = s.say({ key: `machine.${a.side}` });
  if (door.kind === 'closed') {
    const why = ['private', 'local', 'shut', 'limited'].includes(l.why ?? '') ? l.why! : 'private';
    return {
      id,
      head: side('closed.head'),
      say: side(`closed.${why}`, { machine }),
      rows: [...on, ...opened, ...behind, ...visits],
    };
  }
  const website = door.kind === 'web' && !l.type;
  return {
    id,
    head: side(
      website
        ? 'web.head'
        : door.kind === 'web'
          ? 'web.named'
          : door.kind === 'open' && (l.reached || door.visits.public)
            ? 'open.public'
            : `${door.kind}.head`,
    ),
    say: side(`${door.kind}.say`),
    rows: [...on, ...opened, ...behind, ...guesses, ...visits].slice(0, 4),
  };
}

/** What answers whoever comes, by the finding that says so. */
const NO_LOGIN = new Set(['redis_open', 'mongodb_open', 'kafka_es_open']);

/**
 * What is wrong with a door to close, in the words of what somebody could do there. Only what its
 * finding says for sure; null leaves the finding's own title and line.
 */
function dangerOf(
  s: Speaker,
  door: Door,
  row: Row,
  tries: SecurityTries | null,
): { head: string; say: string; rows?: Fact[] } | null {
  const l = door.lane!;
  const danger = (key: string, n?: number) =>
    s.page(`scene.side.danger.${key}`, { name: door.name, service: l.name, ...(n ? { n } : {}) });
  const facts = row.findings.map((f) => f.facts as Record<string, unknown>);
  const came = l.reached || door.visits.public > 0;
  if (
    NO_LOGIN.has(row.code) ||
    (row.code === 'postgres_open' && facts.every((f) => f.login === 'none'))
  )
    return {
      head: danger('noLogin.head'),
      say: danger(came ? 'noLogin.reached' : 'noLogin.say'),
      rows: [{ k: s.page('scene.side.password'), x: s.page('scene.side.none') }],
    };
  if (row.code === 'docker_api_open')
    return { head: danger('docker.head'), say: danger(came ? 'docker.reached' : 'docker.say') };
  if (row.code === 'ssh_password') {
    const guessed = (tries?.nodes ?? []).filter((n) => n.total > 0);
    const here = guessed.filter((n) => door.nodes.includes(n.node));
    // The hours are counted for all machines together.
    const allDay =
      here.length === guessed.length && (tries?.hours ?? []).filter((n) => n).length > 20;
    return {
      head: danger('ssh.head'),
      say: danger(!here.length ? 'ssh.say' : allDay ? 'ssh.allDay' : 'ssh.guessed'),
    };
  }
  // Somebody from outside came, or its address is a public one: not guessed from its kind.
  const open = came || facts.every((f) => f.public === 'yes');
  if (row.code === 'service_db_public' && open && !facts.some((f) => f.usual))
    return {
      head: danger('database.head'),
      say: danger(
        l.type === 'NodePort' ? 'database.node' : came ? 'database.reached' : 'database.say',
      ),
      // That strangers came is said already.
      rows: [],
    };
  return null;
}

/** Whether every finding of a row has a door that says it. */
export const atDoors = (doors: Door[], row: Row): boolean =>
  row.findings.every((f) => doors.some((d) => d.why === row.id && !!d.lane && isAt(f, d.lane)));

/** Whether a finding is about this lane: its port on one of its machines, or its Service. */
function isAt(f: SecurityFinding, l: SecurityLane): boolean {
  const x = f.facts as Record<string, unknown>;
  if (l.namespace) return x.namespace === l.namespace && x.name === l.name;
  return (
    (l.nodes ?? []).includes(String(x.node)) && (x.port === undefined || Number(x.port) === l.port)
  );
}

/** "web-1", "web-1, web-2", "web-1, web-2 and 5 more". */
const names = (list: string[]) =>
  list.length > 3 ? `${list.slice(0, 2).join(', ')} +${list.length - 2}` : list.join(', ');

// ---- Right now: the sphere, a hole for each port, your machines inside ----

/** This many doors stand around the sphere. */
export const HOLES = 6;
/** How long a light is on its way, in seconds. */
export const FLIGHT_S = 4.6;
/** More lights than this at one hole at once are too many to see. */
const MOST_AT_ONCE = 10;
const SCALES = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];

export interface Light {
  /** The hole it flies to. */
  hole: number;
  /** It sets off every so many seconds, first after `after`. */
  every: number;
  after: number;
  /** From where, -0.5 to 0.5. */
  turn: number;
  outside: boolean;
}
export interface OrbScene {
  doors: Door[];
  /** How many machines sit in the middle, 1 to 5. */
  machines: number;
  lights: Light[];
  /** How many connections one light is. */
  scale: number;
  /** Connections of the last half minute at every port. */
  total: number;
  /** Whether anybody counts connections here. */
  counts: boolean;
  /** The ports that have no hole, as a line below the sphere. */
  rest: string;
}

/**
 * The first six doors become the sphere's holes. As many lights set off in half a minute as
 * connections came in the last one; at a busy port one light is several, and the scene says so.
 */
export function orbScene(s: Speaker, a: SecurityAnswer, doors: Door[]): OrbScene {
  const holes = doors.slice(0, HOLES);
  const all = (d: Door) => d.visits.public + d.visits.private;
  const most = Math.max(0, ...holes.map(all));
  const scale =
    SCALES.find((x) => (most * FLIGHT_S) / (WINDOW_S * x) <= MOST_AT_ONCE) ?? SCALES.at(-1)!;
  const lights = holes.flatMap((d, hole) => {
    const flights = all(d) ? Math.max(1, Math.round(all(d) / scale)) : 0;
    const n = Math.ceil((flights * FLIGHT_S) / WINDOW_S);
    const every = n ? Math.max(FLIGHT_S, (n * WINDOW_S) / flights) : 0;
    const outside = d.visits.public / (all(d) || 1);
    return Array.from({ length: n }, (_, j) => ({
      hole,
      every,
      after: (j * every) / n + hole * 0.7,
      turn: ((j * 37 + hole * 53) % 100) / 100 - 0.5,
      outside: j < Math.max(d.visits.public ? 1 : 0, Math.round(n * outside)),
    }));
  });
  const more = doors.slice(HOLES);
  return {
    doors: holes,
    machines: Math.min(5, Math.max(1, a.machines.length)),
    lights,
    scale,
    total: sum(doors.map(all)),
    counts: a.machines.some((m) => m.counts),
    rest: more.length
      ? s.page(more.every((d) => d.kind === 'closed') ? 'scene.orb.restClosed' : 'scene.orb.rest', {
          n: more.length,
        })
      : '',
  };
}

/** What the lights are, beside the sphere's heading. */
export const lightsSay = (s: Speaker, scene: OrbScene): string =>
  scene.total
    ? scene.scale > 1
      ? s.page('scene.lights.many', { n: big(scene.scale) }, scene.scale)
      : s.page('scene.lights.one')
    : s.page(scene.counts ? 'scene.lights.none' : 'scene.lights.blind');

/** What stands below the sphere: ports without a hole, and what a pale light is. */
export const belowOrb = (s: Speaker, scene: OrbScene): string =>
  [
    ...(scene.rest ? [`${scene.rest}.`] : []),
    ...(scene.lights.some((l) => !l.outside) ? [s.page('scene.lights.pale')] : []),
  ].join(' ');

/** Where the visits of the last half minute went: to the website, and to what else. */
function whereTo(s: Speaker, doors: Door[]): string {
  const all = (d: Door) => d.visits.public + d.visits.private;
  const its = doors.filter((d) => all(d) > 0);
  const web = its.filter((d) => d.kind === 'web');
  const other = its.filter((d) => d.kind !== 'web');
  const to = sum(other.map(all));
  const at = (d: Door) => (d.name === s.page('scene.ports.port') ? `${d.name} ${d.port}` : d.name);
  if (!other.length) return s.page('scene.orb.allWeb', {}, web.length);
  if (!web.length)
    return other.length === 1
      ? s.page('scene.orb.one', { name: at(other[0]!) })
      : s.page('scene.orb.more', { n: other.length });
  const values = { web: big(sum(web.map(all))), other: big(to) };
  return other.length === 1
    ? s.page('scene.orb.webAndOne', { ...values, name: at(other[0]!) })
    : s.page('scene.orb.webAndMore', values);
}

/** The side box of the sphere: who is here now, and the next thing to do. */
export function orbDetail(
  s: Speaker,
  a: SecurityAnswer,
  doors: Door[],
  {
    tries,
    hours,
    logins,
    notOurs,
  }: {
    tries: SecurityTries | null;
    hours: (number | null)[];
    /** Logins that wait for an answer. */
    logins: number;
    /** A login somebody said wasn't theirs. */
    notOurs: SecurityFinding | null;
  },
): SceneDetail {
  const orb = (key: string, values: Record<string, unknown> = {}, n?: number) =>
    s.page(`scene.orb.${key}`, values, n);
  if (notOurs) {
    const { user, node, at } = notOurs.facts as Record<string, string>;
    return {
      id: 'inside',
      head: orb('inside', { who: user, node }),
      say: orb('insideSay', { time: momentWords(at!, s.now) }),
      rows: loginFacts(s, notOurs),
      jump: orb('lockOut'),
      jumpTo: 'logins',
      pause: true,
    };
  }
  const total = sum(doors.map((d) => d.visits.public + d.visits.private));
  const counts = a.machines.some((m) => m.counts);
  const fix = doors.filter((d) => d.kind === 'fix');
  const news = doors.filter((d) => d.kind === 'new').length;
  const met = fix.find((d) => d.lane?.reached && d.lane.kind !== 'ssh');
  const day = sum(hours.map((h) => h ?? 0));
  const rows: Fact[] = [
    ...(met ? [{ k: orb('strangers', { name: met.name }), x: orb('strangersYes') }] : []),
    ...(tries ? [{ k: orb('wrongHour'), x: big(sum(tries.nodes.map((n) => n.hour || 0))) }] : []),
    ...(news ? [{ k: orb('newPorts'), x: big(news) }] : []),
    { k: orb('toCheck'), x: big(logins) },
    ...(hours.some((h) => h !== null) ? [{ k: orb('day'), x: big(day) }] : []),
  ];
  const [jump, jumpTo]: [string?, Tab?] = fix.length
    ? [orb('close', { n: fix.length }), 'ports']
    : logins
      ? [orb('checkLogin', { n: logins }), 'logins']
      : news
        ? [orb('checkPort', { n: news }), 'ports']
        : [];
  return {
    id: 'now',
    head: total ? orb('visits', { n: big(total) }, total) : orb(counts ? 'nobody' : 'blind'),
    say: total ? whereTo(s, doors) : orb(counts ? 'nobodySay' : 'blindSay'),
    rows: rows.slice(0, 3),
    ...(jump ? { jump, jumpTo } : {}),
    pause: true,
  };
}

// ---- Logins: a wall of the wrong passwords, the ones to check above it ----

/** The wall as drawn: a column for each hour, dots from the ground up. */
export const WALL = { width: 800, height: 264, foot: 258 };
/** The same on a phone: the last twelve hours. */
export const TALL = { width: 360, hours: 12 };
/** Beside the side box on a tablet: all of them, two dots side by side. */
export const MID = { width: 440 };
const PER_DOT = [
  1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 125, 150, 200, 250, 300, 400,
  500, 600, 800, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 10_000, 25_000, 50_000, 100_000,
];
/** How far apart the dots may stand, by how many stand side by side. */
const STEPS: Record<number, number> = { 1: 24, 2: 15, 3: 9.2 };

export interface Column {
  /** Which of the 24 hours. */
  i: number;
  x: number;
  /** The dots as one SVG path; '' for a quiet hour. */
  d: string;
  /** Where the dots end. */
  top: number;
  /** Nobody counted this hour: a gap that says so, not an empty column. */
  gap: boolean;
  /** "14:00". */
  hour: string;
  label: string;
}
export interface Wall {
  width: number;
  columns: Column[];
  /** How wide one hour is. */
  box: number;
  step: number;
  perRow: number;
  /** How many tries one dot is. */
  perDot: number;
  total: number;
  /** Whether anybody counted at all. */
  counted: boolean;
}

/** The start of an hour, `back` hours before this one. */
const hourAt = (now: number, back: number) => now - (now % 3_600_000) - back * 3_600_000;

/**
 * Dots as large as the wall allows: the tallest hour reaches near its top, whether that is six
 * tries or six thousand.
 */
function dotsFor(most: number, scale: number, widest: number) {
  const room = WALL.foot - 5;
  const fits = (perRow: number, step: number) => (Math.floor(room / step) + 1) * perRow;
  const least = STEPS[3]! * scale;
  const perDot =
    PER_DOT.find((p) => Math.round(most / p) <= fits(widest, least)) ?? PER_DOT.at(-1)!;
  const dots = Math.max(1, Math.round(most / perDot));
  if (perDot === 1)
    for (const perRow of [1, 2].slice(0, widest - 1)) {
      const step = STEPS[perRow]! * scale;
      const rows = Math.ceil(dots / perRow);
      if (dots <= fits(perRow, step)) return { perDot, perRow, step };
      // A little closer together, before a third stands beside them.
      const tight = room / Math.max(1, rows - 1);
      if (tight >= step * 0.8) return { perDot, perRow, step: tight };
    }
  return { perDot, perRow: widest, step: least };
}

export function wallOf(
  s: Speaker,
  all: (number | null)[],
  now: number,
  { shape = 'wide', total }: { shape?: SceneShape; total?: number } = {},
): Wall {
  const from = shape === 'tall' ? Math.max(0, all.length - TALL.hours) : 0;
  const hours = all.slice(from);
  const width = { wide: WALL, mid: MID, tall: TALL }[shape].width;
  const box = width / Math.max(1, hours.length);
  const { perDot, perRow, step } = dotsFor(
    Math.max(0, ...hours.map((h) => h ?? 0)),
    shape === 'wide' ? 1 : 0.93,
    shape === 'mid' ? 2 : 3,
  );
  const columns = hours.map((n, k) => {
    const i = k + from;
    const hour = clock(hourAt(now, all.length - 1 - i));
    // Whoever came is seen: an hour with a try has a dot.
    const dots = n ? Math.max(1, Math.round(n / perDot)) : 0;
    const x0 = k * box + (box - (perRow - 1) * step) / 2;
    let d = '';
    for (let j = 0; j < dots; j++)
      d += `M${(x0 + (j % perRow) * step).toFixed(1)} ${(WALL.foot - Math.floor(j / perRow) * step).toFixed(1)}h.01`;
    return {
      i,
      x: Math.round(k * box * 10) / 10,
      d,
      top: WALL.foot - Math.ceil(dots / perRow) * step,
      gap: n === null,
      hour,
      label:
        n === null
          ? s.page('scene.logins.hourLabelGap', { hour })
          : s.page('scene.logins.hourLabel', { hour, n: big(n) }, n),
    };
  });
  return {
    width,
    columns,
    box,
    step,
    perRow,
    perDot,
    total: total ?? sum(all.map((h) => h ?? 0)),
    counted: all.some((h) => h !== null),
  };
}

/**
 * "4,813 wrong. One to check.", and "All turned away." only when that is known and no login stands
 * above the wall that may not be yours.
 */
export function wallHead(
  s: Speaker,
  wall: Wall,
  tries: SecurityTries | null,
  marks: LoginMark[] = [],
): string {
  const n = (kind: LoginMark['kind']) => marks.filter((m) => m.kind === kind).length;
  const second = n('bad')
    ? s.page('scene.logins.gotIn', { n: n('bad') })
    : n('no')
      ? s.page('scene.logins.notYours')
      : n('ask')
        ? s.page('scene.logins.toCheck', { n: n('ask') })
        : wall.total && tries?.sure
          ? s.page('scene.logins.turned')
          : '';
  const first = wall.total
    ? s.page('scene.logins.wrong', { n: big(wall.total) }, wall.total)
    : s.page('scene.logins.none');
  return [first, second].filter(Boolean).join(' ');
}

export interface LoginMark {
  /** The finding's own id. */
  id: string;
  /** Which of the 24 hours. */
  hour: number;
  /** `ask`: was this you? `no`: somebody said it wasn't. `bad`: a sign of a break-in. */
  kind: 'ask' | 'no' | 'bad';
  finding: SecurityFinding;
  /** "deploy 09:12". */
  name: string;
  label: string;
}
/** More marks than this can't stand side by side; the others are rows below. */
const MOST_MARKS = 8;

/**
 * The logins above the wall: the ones somebody has to look at. The agents send no ordinary login,
 * so the wall never says how many were right.
 */
export function marksOf(
  s: Speaker,
  a: SecurityAnswer,
  now: number,
  notOurs: string | null = null,
): LoginMark[] {
  const area = new Map(a.checks.map((c) => [c.code, c.area]));
  const marks = (a.findings as SecurityAnswer['findings']).flatMap((f) => {
    const { at, user } = f.facts as { at?: string; user?: string };
    if (area.get(f.code) !== 'logins' || f.level === 'fix' || !at || !user) return [];
    const back = Math.round((hourAt(now, 0) - hourAt(Date.parse(at), 0)) / 3_600_000);
    if (!(back >= 0 && back < 24)) return [];
    const kind = f.level === 'break-in' ? 'bad' : f.id === notOurs ? 'no' : 'ask';
    const say = { who: user, time: clock(at) };
    return [
      {
        id: f.id,
        hour: 23 - back,
        kind: kind as LoginMark['kind'],
        finding: f as unknown as SecurityFinding,
        name: s.page('scene.logins.mark', say),
        label: s.page(
          `scene.logins.${kind === 'ask' ? 'markLabel' : kind === 'no' ? 'markNo' : 'markBad'}`,
          say,
        ),
        when: Date.parse(at),
      },
    ];
  });
  return marks
    .sort((x, y) => y.when - x.when)
    .slice(0, MOST_MARKS)
    .reverse()
    .map(({ id, hour, kind, finding, name, label }) => ({ id, hour, kind, finding, name, label }));
}

export interface Placed {
  mark: LoginMark;
  /** Across the wall, 0 to 1. */
  at: number;
  /** The line from the mark down to the dots of its hour. */
  stem: string;
  /** Where its name has room: beside it, or nowhere. */
  name: 'left' | 'right' | null;
}

/** Where the marks stand: over their hour, pushed apart where two would cover each other. */
export function placed(marks: LoginMark[], wall: Wall): Placed[] {
  const its = marks.flatMap((mark) => {
    const c = wall.columns.find((x) => x.i === mark.hour);
    return c ? [{ mark, c, over: c.x + wall.box / 2 }] : [];
  });
  const apart = wall.width === WALL.width ? 56 : 52;
  const at = its.map((x) => x.over);
  for (let i = 1; i < at.length; i++) at[i] = Math.max(at[i]!, at[i - 1]! + apart);
  const end = wall.width - 24;
  for (let i = at.length - 1; i >= 0; i--)
    at[i] = Math.min(at[i]!, i === at.length - 1 ? end : at[i + 1]! - apart);
  // About eight units a letter, and the mark itself.
  const room = (m: LoginMark) => m.name.length * 8.5 + 40;
  return its.map(({ mark, c, over }, i) => {
    const x = at[i]!;
    const left = x - (i ? at[i - 1]! + 30 : 0);
    const right = (i < at.length - 1 ? at[i + 1]! - 30 : wall.width) - x;
    const down = Math.max(10, c.top - 4).toFixed(0);
    return {
      mark,
      at: x / wall.width,
      stem:
        Math.abs(x - over) < 1
          ? `M${x.toFixed(1)} -6V${down}`
          : `M${x.toFixed(1)} -6L${over.toFixed(1)} 14V${down}`,
      name: left >= room(mark) ? 'left' : right >= room(mark) ? 'right' : null,
    };
  });
}

/** From where, with what, and on which machine somebody logged in. */
function loginFacts(s: Speaker, f: SecurityFinding): Fact[] {
  const x = f.facts as Record<string, unknown>;
  const way = x.way === 'key' || x.way === 'password' ? x.way : null;
  return [
    { k: s.page('scene.logins.from'), x: String(x.addr ?? '') },
    { k: s.page('scene.logins.with'), x: way ? s.page(`scene.logins.way.${way}`) : '' },
    { k: s.page('scene.side.on'), x: String(x.node ?? '') },
  ].filter((r) => r.x);
}

/** The side box for a pressed login: was this you, or how to lock it out. */
export function loginDetail(s: Speaker, a: SecurityAnswer, mark: LoginMark): SceneDetail {
  const f = mark.finding;
  const x = f.facts as Record<string, string>;
  const row = only(a, [f]);
  if (mark.kind === 'no') {
    const { text, cmd } = lockOut(f.facts);
    return {
      id: `${mark.id} no`,
      head:
        x.user === 'root'
          ? s.page('scene.logins.lockRoot')
          : s.page('scene.logins.lockHead', { who: x.user }),
      say: s.say(text),
      rows: [],
      steps: cmd
        ? [{ text, cmd, where: { key: 'where.here', values: { names: x.node ?? '' } } }]
        : [],
      undo: true,
    };
  }
  const fresh = f.code === 'login_new_network';
  return {
    id: mark.id,
    head: mark.kind === 'bad' && row ? s.say(row.title) : s.page('scene.logins.was'),
    say:
      fresh || !row
        ? s.page('scene.logins.wasSay', { who: x.user, time: momentWords(x.at!, s.now) })
        : s.line(mark.kind === 'bad' ? row.line : [row.title, ...row.line]),
    rows: loginFacts(s, f),
    ...(row ? { row } : {}),
    ...(mark.kind === 'bad'
      ? { ask: s.page('fix.now') }
      : { question: true, ask: s.page('scene.side.howCheck') }),
  };
}

/** The side box for a pressed hour: how many were wrong then, and who tried last. */
export function hourDetail(
  s: Speaker,
  i: number,
  hours: (number | null)[],
  tries: SecurityTries | null,
  now: number,
): SceneDetail {
  const start = hourAt(now, hours.length - 1 - i);
  const n = hours[i] ?? null;
  const its = (tries?.latest ?? [])
    .filter((w) => hourAt(Date.parse(w.at), 0) === start)
    .slice(0, 3);
  const most = hours.reduce<number>((at, h, k) => ((h ?? 0) > (hours[at] ?? 0) ? k : at), 0);
  const line = (key: string, values: Record<string, unknown> = {}, count?: number) =>
    s.page(`scene.logins.${key}`, values, count);
  return {
    id: `hour ${start}`,
    head: line('hour', { from: clock(start), to: clock(start + 3_600_000) }),
    say:
      n === null
        ? line('hourGap')
        : n
          ? [line('hourSay', { n: big(n) }, n), ...(tries?.sure ? [line('noneIn')] : [])].join(' ')
          : line('hourNone'),
    ...(its.length ? { over: line('last') } : {}),
    rows: its.length
      ? its.map((w) => ({ k: w.addr, x: line('times', { n: big(w.n) }, w.n) }))
      : tries?.total
        ? [
            { k: line('day'), x: big(tries.total) },
            { k: line('busiest'), x: clock(hourAt(now, hours.length - 1 - most)) },
          ]
        : [],
  };
}
