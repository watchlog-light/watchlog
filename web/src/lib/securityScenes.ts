// SPDX-License-Identifier: AGPL-3.0-only
// The four scenes of the Security page (SPEC §4.20, ADR-359): what each tab draws from what the
// backend already stored. Pure functions, so the tests read them for Servers and Kubernetes and
// in every state. Nothing here is guessed: a door is drawn from a lane, a login mark from a login
// finding, a container's reach from the power the stored findings prove. The words come from
// @watchlog/security-words and i18n/security.json through the page's Speaker.
import type { SecurityAnswer, SecurityLane, SecurityTries } from '@watchlog/api-types';
import { AREAS, type SecurityArea, type SecurityFinding } from '@watchlog/security-words';
import { clock } from './problem-words';
import { guessedAt, laneName, laneService, type Row, type Speaker } from './security';

/** The tabs, "Right now" first, then the seven areas. A scene stands behind the first four. */
export type Tab = SecurityArea | 'now';
export const TABS: Tab[] = ['now', ...AREAS];
/** Which tabs have a scene of their own; the rest show their findings as a plain list. */
export const SCENE_TABS = new Set<Tab>(['now', 'ports', 'logins', 'containers']);

// ---- Open ports: a door for each port ----

/** How a door is drawn: `web` open on purpose, `fix` to close, `shut` closed, `done` just closed. */
export type DoorKind = 'web' | 'fix' | 'shut' | 'done' | 'open';

export interface Door {
  /** The lane's id, to open the matching finding and to remember a door that was just closed. */
  id: string;
  /** The lane it is drawn from, for the side box's facts. */
  lane: SecurityLane;
  name: string;
  port: number;
  /** What is below the door: who came, who was turned away, or that it is closed. */
  came: string;
  kind: DoorKind;
  /** How far the leaf swings: wider means worse. 0 when it is shut. */
  turn: number;
  /** Whether a stranger is at it now: the floor and the walkers light up. */
  busy: boolean;
  /** `fix`/`new` carry a finding; the side box shows it and how to close it. */
  why?: string;
  label: string;
}

/** The order the drawing wants: to close first, then open on purpose, then the closed ones. */
const DOOR_ORDER: DoorKind[] = ['fix', 'web', 'open', 'shut', 'done'];

/** How far a door stands open, by how bad it is. */
function turnOf(kind: DoorKind, lane: SecurityLane, guessing: boolean): number {
  if (kind === 'web') return 68;
  if (kind === 'fix') return lane.reached ? 62 : guessing ? 48 : 40;
  if (kind === 'open') return 22;
  return 0;
}

/** A connection count of the last window, by lane id. */
export type VisitCounts = Record<string, { public: number; private: number }>;

/**
 * One door for each lane. `came` is only what the API truly has: the last window's connections for
 * a lane, a node's wrong logins this hour for SSH, or that strangers reached it. `done` marks a
 * port that was open to fix and is closed now (its finding is gone), so it is green, not grey.
 */
export function doorsOf(
  s: Speaker,
  a: SecurityAnswer,
  tries: SecurityTries | null,
  visits: VisitCounts = {},
  done: Set<string> = new Set(),
): Door[] {
  const counting = new Set(a.machines.filter((m) => m.counts).map((m) => m.node));
  return a.lanes
    .map((lane) => {
      const guessing = guessedAt(lane, tries);
      const fix = lane.state === 'fix' || lane.state === 'new';
      const kind: DoorKind = done.has(lane.id)
        ? 'done'
        : fix || guessing
          ? 'fix'
          : lane.state === 'web'
            ? 'web'
            : lane.state === 'open'
              ? 'open'
              : 'shut';
      const v = visits[lane.id];
      const live = v ? v.public + v.private : 0;
      return {
        lane,
        door: {
          id: lane.id,
          lane,
          name: laneService(s, lane) || laneName(s, lane),
          port: lane.port,
          came: cameWord(s, lane, a, tries, live, counting, done.has(lane.id)),
          kind,
          turn: turnOf(kind, lane, guessing),
          busy: kind !== 'done' && (lane.state === 'web' || guessing || lane.reached || live > 0),
          ...(fix ? { why: lane.why } : {}),
          label: doorLabel(s, lane, kind, guessing),
        } satisfies Door,
      };
    })
    .sort((x, y) => DOOR_ORDER.indexOf(x.door.kind) - DOOR_ORDER.indexOf(y.door.kind))
    .map((x) => x.door);
}

const big = (n: number) => n.toLocaleString('en');

/** Wrong logins turned away at this SSH door in the last hour, from the per-node counts. */
function triesHour(lane: SecurityLane, tries: SecurityTries | null): number {
  if (lane.kind !== 'ssh' || !tries) return 0;
  const on = new Set(lane.nodes ?? []);
  return (tries.nodes ?? [])
    .filter((n) => on.has(n.node))
    .reduce((sum, n) => sum + (n.hour || 0), 0);
}

/** What stands under a door: who came, who was turned away, or that it is closed now. Only true. */
function cameWord(
  s: Speaker,
  lane: SecurityLane,
  a: SecurityAnswer,
  tries: SecurityTries | null,
  live: number,
  counting: Set<string>,
  done: boolean,
): string {
  if (done) return s.page('scene.ports.closedNow');
  const machine = { key: `machine.${a.side}` } as const;
  if (guessedAt(lane, tries)) {
    const hour = triesHour(lane, tries);
    return hour
      ? s.page('scene.ports.triesHour', { n: big(hour) }, hour)
      : s.page('scene.ports.guessed');
  }
  if (lane.state === 'web')
    return live
      ? s.page('scene.ports.visitsNow', { n: big(live) }, live)
      : s.page('scene.ports.visitorsCome');
  if (lane.reached || live > 0) return s.say({ key: 'target.reached', values: { machine } });
  if (lane.state === 'closed')
    return s.say({ key: `target.${lane.why ?? 'private'}`, values: { machine } });
  // Open, nobody there: say so only where every machine counts who comes.
  const watched = !!lane.nodes?.length && lane.nodes.every((n) => counting.has(n));
  return watched ? s.page('scene.ports.quiet') : '';
}

function doorLabel(s: Speaker, lane: SecurityLane, kind: DoorKind, guessing: boolean): string {
  const what =
    kind === 'web'
      ? 'scene.ports.openPurpose'
      : kind === 'fix'
        ? guessing
          ? 'scene.ports.guessedAt'
          : 'scene.ports.toClose'
        : kind === 'done'
          ? 'scene.ports.closedNow'
          : 'scene.ports.closed';
  return s.page('scene.ports.doorLabel', {
    name: laneName(s, lane),
    port: lane.port,
    what: s.page(what),
  });
}

/** "2 doors to close", else that every door is as it should be. */
export function doorHead(s: Speaker, doors: Door[]): string {
  const n = doors.filter((d) => d.kind === 'fix').length;
  return n ? s.page('scene.ports.toCloseN', { n }) : s.page('scene.ports.allAsShould');
}

// ---- Right now: the sphere, a hole for each port, your machines inside ----

/** A hole in the sphere's skin: one of the most important ports. */
export interface OrbHole {
  laneId: string;
  kind: 'web' | 'fix' | 'shut';
  name: string;
  say: string;
  /** The seat label's colour. */
  ink: 'green' | 'amber' | 'muted';
  /** Connections of the last window: how many lights fly through. */
  lit: number;
  /** The share of them from outside, 0 to 1. */
  outside: number;
}
export interface OrbScene {
  holes: OrbHole[];
  /** How many machine-hexagons sit in the middle, 1 to 5. */
  machines: number;
  /** Nothing is connecting: nothing flies, and the scene says so. */
  anyLight: boolean;
  /** Whether connections are counted here at all (the agent's eBPF part). */
  counting: boolean;
}

const LIGHT_CAP = 14;
const INK: Record<'web' | 'fix' | 'done' | 'open' | 'shut', 'green' | 'amber' | 'muted'> = {
  web: 'green',
  done: 'green',
  fix: 'amber',
  open: 'muted',
  shut: 'muted',
};

/** The six most important ports become the sphere's holes; the lights are their real connections. */
export function orbScene(
  s: Speaker,
  a: SecurityAnswer,
  doors: Door[],
  visits: VisitCounts,
): OrbScene {
  const counting = a.machines.some((m) => m.counts);
  const holes = doors.slice(0, 6).map((d) => {
    const v = visits[d.id];
    const total = v ? v.public + v.private : 0;
    return {
      laneId: d.id,
      kind: (d.kind === 'done' ? 'web' : d.kind === 'open' ? 'shut' : d.kind) as OrbHole['kind'],
      name: d.name,
      say: d.came,
      ink: INK[d.kind],
      lit: Math.min(total, LIGHT_CAP),
      outside: total ? v!.public / total : 0,
    } satisfies OrbHole;
  });
  return {
    holes,
    machines: Math.min(5, Math.max(1, a.machines.length)),
    anyLight: holes.some((h) => h.lit > 0),
    counting,
  };
}

/** Someone the user said isn't them: the sphere turns red and names where they are. */
export interface Breach {
  who: string;
  node: string;
  at: string;
  row?: Row;
}

/** The side box of the sphere: how many are at the doors, or who got past the wall. */
export function orbDetail(
  s: Speaker,
  a: SecurityAnswer,
  doors: Door[],
  tries: SecurityTries | null,
  visits: VisitCounts,
  breach: Breach | null,
): SceneDetail {
  if (breach)
    return {
      head: s.page('scene.orb.insideHead', { who: breach.who, node: breach.node }),
      say: s.page('scene.orb.insideSay', { time: clock(breach.at) }),
      rows: [],
      jump: s.page('scene.orb.lockOut'),
      jumpTo: 'logins',
      pause: true,
      ...(breach.row ? { row: breach.row } : {}),
    };
  const totalVisits = Object.values(visits).reduce((n, v) => n + v.public + v.private, 0);
  const wrongHour = (tries?.nodes ?? []).reduce((n, x) => n + (x.hour || 0), 0);
  const toCheck = a.findings.filter(
    (f) => a.checks.find((c) => c.code === f.code)?.area === 'logins' && f.level === 'odd',
  ).length;
  const doorsLeft = doors.filter((d) => d.kind === 'fix').length;
  const rows = [
    ...(tries ? [{ k: s.page('scene.orb.wrongHour'), x: big(wrongHour) }] : []),
    { k: s.page('scene.orb.toCheck'), x: big(toCheck) },
  ];
  return {
    head: totalVisits
      ? s.page('scene.orb.visits', { n: big(totalVisits) }, totalVisits)
      : s.page('scene.orb.head'),
    say: totalVisits
      ? s.page(a.side === 'kubernetes' ? 'scene.orb.cameKube' : 'scene.orb.cameServers')
      : s.page('scene.orb.nobody'),
    rows,
    ...(doorsLeft
      ? {
          jump: s.page('scene.ports.toCloseN', { n: doorsLeft }, doorsLeft),
          jumpTo: 'ports' as Tab,
        }
      : toCheck
        ? { jump: s.page('scene.orb.checkLogin'), jumpTo: 'logins' as Tab }
        : {}),
    pause: true,
  };
}

// ---- Logins: a wall of the wrong passwords, the ones to check above it ----

/** The wall is this wide and tall, like the drawing. */
export const WALL = { width: 800, height: 264, step: 9.2, perRow: 3, foot: 258 };
/** So many tries a dot may stand for, so the wall never grows past the drawing. */
const PER_DOT = [1, 5, 10, 50, 100, 500, 1000, 5000];
const DOT_CAP = 60;

export interface Column {
  i: number;
  x: number;
  /** The dots as one SVG path; '' for a quiet hour. */
  d: string;
  /** This hour wasn't counted: a gap that says so, not an empty column. */
  gap: boolean;
  title: string;
}
export interface Wall {
  columns: Column[];
  /** How many tries one dot stands for. */
  perDot: number;
  total: number;
  hours: (number | null)[];
}

/** How many tries a dot stands for, so the tallest column stays within the wall. */
function perDotFor(hours: (number | null)[]): number {
  const most = Math.max(0, ...hours.map((h) => h ?? 0));
  return PER_DOT.find((p) => Math.round(most / p) <= DOT_CAP) ?? PER_DOT.at(-1)!;
}

/** The wall: a column of dots for each of the 24 hours; a null hour is a gap, never empty. */
export function wallOf(s: Speaker, hours: (number | null)[], now: number): Wall {
  const perDot = perDotFor(hours);
  const colW = WALL.width / Math.max(1, hours.length);
  const start = now - (now % 3_600_000);
  const columns = hours.map((n, i) => {
    const gap = n === null;
    const dots = gap ? 0 : Math.round((n as number) / perDot);
    const x0 = i * colW + (colW - (WALL.perRow - 1) * WALL.step) / 2;
    let d = '';
    for (let j = 0; j < dots; j++)
      d += `M${(x0 + (j % WALL.perRow) * WALL.step).toFixed(1)} ${(WALL.foot - Math.floor(j / WALL.perRow) * WALL.step).toFixed(1)}h.01`;
    const hour = clock(start - (hours.length - 1 - i) * 3_600_000);
    return {
      i,
      x: Math.round(i * colW * 10) / 10,
      d,
      gap,
      title: gap ? `${hour}: ${s.page('scene.logins.notCounted')}` : `${hour}: ${big(n as number)}`,
    };
  });
  return { columns, perDot, total: hours.reduce<number>((a, h) => a + (h ?? 0), 0), hours };
}

export interface LoginMark {
  id: string;
  /** Across the 24 hours, 0 to 1. */
  at: number;
  kind: 'ask' | 'ours';
  /** The finding behind a "?" mark; the side box asks "Was this you?". */
  finding?: SecurityFinding;
  label: string;
}

/**
 * The logins that stand above the wall: the odd ones to check (a "?"), and the ones a team marked
 * as theirs within a day (a tick). Never an ordinary successful login — the agent doesn't send
 * those — so the scene never claims "4 right".
 */
export function marksOf(s: Speaker, a: SecurityAnswer, now: number): LoginMark[] {
  const area = new Map(a.checks.map((c) => [c.code, c.area]));
  const place = (iso: string) => {
    const h = (now - Date.parse(iso)) / 3_600_000;
    return h >= 0 && h < 24 ? (24 - h) / 24 : null;
  };
  // Only logins the agent flagged (odd, with a time) earn a mark. Ordinary successful logins
  // aren't in the answer, so the wall never claims "N right" that nobody counted.
  const marks: LoginMark[] = [];
  for (const f of a.findings as SecurityFinding[]) {
    const at = f.facts.at as string | undefined;
    if (area.get(f.code) !== 'logins' || f.level !== 'odd' || !at) continue;
    const pos = place(at);
    if (pos === null) continue;
    marks.push({
      id: `${f.code}:${at}`,
      at: pos,
      kind: 'ask',
      finding: f,
      label: s.page('scene.logins.mark', { who: f.facts.user as string, time: clock(at) }),
    });
  }
  return marks.sort((x, y) => x.at - y.at);
}

/** The headline of the wall: "{total} wrong.", and "{n} right." only when such logins are known. */
export function wallHead(s: Speaker, wall: Wall, marks: LoginMark[]): string {
  const right = marks.filter((m) => m.kind === 'ours').length;
  return [
    s.page('scene.logins.wrong', { n: big(wall.total) }, wall.total),
    ...(right ? [s.page('scene.logins.right', { n: right }, right)] : []),
  ].join(' ');
}

/** How a login came in, in plain words. */
function wayWord(s: Speaker, way: unknown): string {
  return s.page(
    `scene.logins.way.${way === 'key' ? 'key' : way === 'password' ? 'password' : 'other'}`,
  );
}

/** The side box for a pressed login: "Was this you?" for a mark to check, or that it is known. */
export function loginDetail(s: Speaker, mark: LoginMark, rows: Row[]): SceneDetail {
  const f = mark.finding;
  if (!f) {
    // A login the team already marked as theirs.
    const [who, time] = mark.label.split(/\s+(?=\S+$)/);
    return {
      head: s.page('scene.logins.okHead', { who, time }),
      say: s.page('scene.logins.okSay'),
      rows: [],
      good: true,
    };
  }
  const row = rows.find((r) => r.findings.includes(f));
  const facts = f.facts as Record<string, unknown>;
  return {
    head: s.page('scene.logins.was'),
    say: s.page('scene.logins.wasSay', {
      who: facts.user as string,
      time: clock(facts.at as string),
    }),
    rows: [
      { k: s.page('scene.logins.from'), x: String(facts.addr ?? '') },
      { k: s.page('scene.logins.with'), x: wayWord(s, facts.way) },
      { k: s.page('scene.side.on'), x: String(facts.node ?? '') },
    ].filter((r) => r.x),
    question: true,
    ...(row ? { row } : {}),
  };
}

/** The side box for a pressed hour: how many were wrong then. Per-hour names aren't kept. */
export function hourDetail(
  s: Speaker,
  i: number,
  hours: (number | null)[],
  now: number,
): SceneDetail {
  const start = now - (now % 3_600_000) - (hours.length - 1 - i) * 3_600_000;
  const n = hours[i] ?? null;
  return {
    head: s.page('scene.logins.hour', { from: clock(start), to: clock(start + 3_600_000) }),
    say:
      n === null
        ? s.page('scene.logins.hourGap')
        : s.page('scene.logins.hourSay', { n: big(n) }, n),
    rows: [],
  };
}

// ---- the side box, shared by every scene ----

/**
 * What the side box shows for the pressed thing. A `row` behind it carries the finding, so the box
 * can offer how to close it and "Yes, it's ours"; without one it only describes what is there.
 */
export interface SceneDetail {
  head: string;
  say: string;
  /** A heading above the fact rows, e.g. "Names they tried most". */
  over?: string;
  rows: { k: string; x: string }[];
  /** A green tick: nothing to do here. */
  good?: boolean;
  /** The finding, when there is one: the box shows its steps and the answer. */
  row?: Row;
  /** The label of the button that reveals the command, by what the finding is. */
  ask?: string;
  /** A main button that jumps to the work (the sphere's "Close 2 doors"). */
  jump?: string;
  /** Which tab that button jumps to. */
  jumpTo?: Tab;
  /** The sphere's Pause/Play. */
  pause?: boolean;
  /** A login to check: "Yes, it's ours" and "No, that wasn't us". */
  question?: boolean;
}

/** The names of the servers or nodes a lane is on, as one line. */
function onRow(s: Speaker, lane: SecurityLane): { k: string; x: string }[] {
  if (lane.namespace)
    return [{ k: s.page('scene.side.service'), x: `${lane.namespace}/${lane.name}` }];
  const nodes = lane.nodes ?? [];
  return nodes.length ? [{ k: s.page('scene.side.on'), x: nodes.join(', ') }] : [];
}

/** The side box for a pressed door: the finding and how to close it, or what the port is. */
export function doorDetail(s: Speaker, door: Door, rows: Row[]): SceneDetail {
  if (door.kind === 'fix' && door.why) {
    const row = rows.find((r) => r.id === door.why);
    if (row)
      return {
        head: s.say(row.title),
        say: s.line(row.line),
        rows: onRow(s, door.lane),
        row,
        ask: s.page('scene.side.howClose'),
      };
  }
  // Open on purpose, open, or closed: described from the lane, nothing to do.
  const state = door.kind === 'done' ? 'closed' : door.kind;
  return {
    head:
      door.kind === 'done'
        ? s.page('scene.side.doneHead', { name: door.name })
        : s.page(`scene.side.${state}.head`, { name: door.name }),
    say: door.kind === 'done' ? s.page('scene.side.doneSay') : closedSay(s, door),
    rows: onRow(s, door.lane),
    good: true,
  };
}

/** Why a closed door is closed, or what an open one is: one true sentence. */
function closedSay(s: Speaker, door: Door): string {
  if (door.kind === 'shut') {
    const why = door.lane.why ?? 'private';
    const key = ['private', 'local', 'shut', 'limited'].includes(why) ? why : 'private';
    return s.page(`scene.side.shut.${key}`);
  }
  return s.page(`scene.side.${door.kind}.say`);
}

// ---- Containers: how far someone inside gets ----
// From the stored findings only. A pod's service-account rights are reported by nobody, so we
// never draw "would control the cluster" from a pod; only a privileged escape to the host, or a
// cluster-admin binding the cluster itself told us about, earns that. We draw no "can also talk
// to" lines, because this answer doesn't carry a checked source for them (README, WINS 3 and 4).

/** How far someone who got into a container could reach — only what the findings prove. */
export type Reach = 'cluster' | 'machine' | 'some';
const REACH: Record<string, { reach: Reach; ink: 'bad' | 'amber' }> = {
  container_privileged: { reach: 'machine', ink: 'bad' },
  container_docker_socket: { reach: 'machine', ink: 'bad' },
  container_host_disk: { reach: 'machine', ink: 'bad' },
  cluster_admin_new: { reach: 'cluster', ink: 'bad' },
  container_root: { reach: 'some', ink: 'amber' },
  pod_host_network: { reach: 'some', ink: 'amber' },
};
const REACH_RANK: Record<Reach, number> = { cluster: 0, machine: 1, some: 2 };
/** At most this many risky ones are drawn; the rest become a "+N" chip. */
export const MOST_CELLS = 7;

export interface Cell {
  id: string;
  name: string;
  /** A machine on a fleet, a workload in a cluster. */
  kind: 'node' | 'workload';
  reach: Reach;
  ink: 'bad' | 'amber';
  /** The worst finding on it, for the side box's steps. */
  finding: SecurityFinding;
}
export interface ReachScene {
  /** The risky ones, worst first, capped at MOST_CELLS. */
  cells: Cell[];
  /** Risky ones past the cap, kept so the "+N" chip can reveal them. */
  overflow: Cell[];
  /** On a fleet, machines we looked at and found nothing risky on. 0 in a cluster, where the whole
   *  pod inventory isn't in this answer, so we never claim a clean count we can't prove. */
  clear: number;
  side: SecurityAnswer['side'];
  /** A container check couldn't run somewhere: said in the words below, never as "all fine". */
  blind: boolean;
}

function cellName(side: SecurityAnswer['side'], f: SecurityFinding): { id: string; name: string } {
  const x = f.facts as Record<string, unknown>;
  if (side === 'servers' && x.node) return { id: String(x.node), name: String(x.node) };
  const ns = x.namespace ? `${String(x.namespace)}/` : '';
  const name = x.name ? `${ns}${String(x.name)}` : String(x.binding ?? x.node ?? f.code);
  return { id: name, name };
}

export function reachOf(s: Speaker, a: SecurityAnswer): ReachScene {
  const area = new Map(a.checks.map((c) => [c.code, c.area] as const));
  const by = new Map<string, Cell>();
  for (const f of a.findings as SecurityFinding[]) {
    const spec = REACH[f.code];
    if (!spec || area.get(f.code) !== 'containers') continue;
    const { id, name } = cellName(a.side, f);
    const prev = by.get(id);
    if (!prev || REACH_RANK[spec.reach] < REACH_RANK[prev.reach])
      by.set(id, {
        id,
        name,
        kind: a.side === 'servers' ? 'node' : 'workload',
        reach: spec.reach,
        ink: spec.ink,
        finding: f,
      });
  }
  const all = [...by.values()].sort(
    (x, y) => REACH_RANK[x.reach] - REACH_RANK[y.reach] || x.name.localeCompare(y.name),
  );
  const clear =
    a.side === 'servers' ? a.machines.filter((m) => !m.blind && !by.has(m.node)).length : 0;
  return {
    cells: all.slice(0, MOST_CELLS),
    overflow: all.slice(MOST_CELLS),
    clear,
    side: a.side,
    blind: a.checks.some((c) => c.area === 'containers' && !!c.blind),
  };
}

/** The short reach phrase, on a hexagon and at the top of its side box. */
export function reachSay(s: Speaker, cell: Cell): string {
  if (cell.reach === 'machine')
    return s.page('scene.containers.controlMachine', { name: cell.name });
  if (cell.reach === 'cluster') return s.page('scene.containers.controlAll');
  return s.page('scene.containers.reach.more');
}

/** The side box for a pressed hexagon: how far someone inside gets, and how to take it away. */
export function reachDetail(s: Speaker, cell: Cell, rows: Row[]): SceneDetail {
  const f = cell.finding;
  const row = rows.find((r) => r.findings.includes(f));
  const facts = f.facts as Record<string, unknown>;
  const out: { k: string; x: string }[] = [];
  if (facts.namespace) out.push({ k: s.page('scene.side.namespace'), x: String(facts.namespace) });
  if (facts.node) out.push({ k: s.page('scene.side.on'), x: String(facts.node) });
  return {
    head: s.page('scene.containers.ifIn', { name: cell.name }),
    say: cell.reach === 'some' && row ? s.line(row.line) : reachSay(s, cell),
    rows: out,
    ...(row ? { row } : {}),
    ask: s.page('scene.side.howTake'),
  };
}
