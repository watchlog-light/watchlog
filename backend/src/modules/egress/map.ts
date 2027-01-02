// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page's map (ADR-367): who talks on the left, where on the right, as names a person
// knows, made on the server from every row of the inventory and never from a cut list. Pure: the
// rows and the range's traffic come in (map-read.ts), the seats, the lines and the questions go
// out, so that a fleet of any size is a test with made-up data.
//
// What is new is decided per exact source, destination and port, as the inventory has always
// done; a place's name has no part in it. A new bucket in a cloud everybody uses is a new place.
import { identityKey, imageIdentity } from './expected.js';
import type { DestinationClass, SourceIdentity } from './inventory.js';
import { ONE_OFF_MAX_MS, type OneOff } from './one-offs.js';
import { ownPlace, placeOf, type Place } from './places.js';
import { EGRESS_NEW_CLASSES, sourceView } from './read.js';

/** At most so many rows on each side, the "more" row among them. */
export const MAP_LEFT = 8;
export const MAP_RIGHT = 11;
/** At least this many tries, none of them through: it never gets through. */
export const NEVER_MIN_TRIES = 3;
/** The questions sent in full; the count says how many there are. */
export const QUESTIONS_MAX = 12;
/** The most addresses a place's side lists, and places an app's. */
export const SIDE_MAX = 12;

/** One exact source, destination and port with the range's traffic. */
export interface MapRow {
  source: SourceIdentity;
  oneOff: OneOff | null;
  destination: string;
  port: number;
  cls: DestinationClass;
  firstSeen: Date;
  before: boolean;
  lastSeen: Date;
  /** The mark that covers it, if any. */
  mark: { id: string; kind: 'expected' | 'shut'; exact: boolean; pattern: string } | null;
  /** The firing alert "Something shut is open again" about it. */
  openAlert: string | null;
  /** First seen by any run of the one-off's image, and since when the image is known. */
  joinedFirst?: { first: Date; before: boolean } | null;
  sent: number;
  received: number;
  connections: number;
  failed: number;
  /** Completed handshakes; null when nobody counted them. */
  through: number | null;
  /** The agent said that the exact address is one of the servers' own. */
  own: boolean;
  /** The network holds one of the servers' public addresses. */
  ownNetwork: boolean;
}

export type AppKind = 'app' | 'agent' | 'updates' | 'one_off' | 'more';
/** 'open': marked "shut on purpose", and one got through (its alert fires). */
export type PlaceState = 'new' | 'open' | 'never' | 'shut' | 'known';

export interface AppSeat {
  id: string;
  kind: AppKind;
  name: string;
  /** Compose project, namespace or the one server it is on. */
  where: string | null;
  /** Servers it is on (containers, services and process groups), or null. */
  hosts: number | null;
  /** The timer or CronJob that starts it, as written there. */
  schedule?: string;
  /** What its page is, or null when there is none. */
  page: ReturnType<typeof sourceView> | null;
  /** One-offs: how many runs in the range, from which images, and the last one. */
  runs: {
    count: number;
    images: string[];
    on: string[];
    last: string;
    lastRun: ReturnType<typeof sourceView>;
    longestMs: number;
  } | null;
  /** Places it talks to, new ones first; `count` has them all. */
  places: { key: string; connections: number; state: PlaceState }[];
  count: number;
  new: number;
  /** "more": how many apps this row stands for. */
  apps: number;
}

export interface PlaceSeat {
  key: string;
  kind: Place['kind'] | 'more';
  name: string;
  what: Place['what'];
  icon: Place['icon'] | 'dots';
  shared: boolean;
  port: number | null;
  state: PlaceState;
  /** The first connection of anything of his to it (a new place: of what is new). */
  since: string;
  before: boolean;
  sent: number;
  received: number;
  connections: number;
  failed: number;
  addresses: { destination: string; port: number }[];
  addressCount: number;
  /** The names of who talks to it (the left side may hold some of them in its "more" row). */
  who: string[];
  whoCount: number;
  /** The answers that cover it, when they are for it alone and can be taken back here. */
  answers: { ids: string[]; kind: 'expected' | 'shut' } | null;
  /** What "It's shut on purpose" marks, for a place that never gets through. */
  items: AnswerItems | null;
  alertId: string | null;
  /** "more": how many places this row stands for, and how many of them are new. */
  places: number;
  new: number;
}

export interface Line {
  from: string;
  to: string;
  state: PlaceState;
  /** 1 to 4, from the bytes of the range. */
  weight: number;
}

/** What an answer marks: exactly these sources, destinations and ports. */
export type AnswerItems = {
  destination: string;
  port: number;
  sources: ReturnType<typeof sourceView>[];
}[];

export interface Question {
  place: string;
  /** The exact name, most used first. */
  destination: string;
  port: number;
  app: string;
  apps: string[];
  appCount: number;
  first: string;
  /** Others of his that talk to the same exact address. */
  others: string[];
  sent: number;
  received: number;
  connections: number;
  /** False when it was tried and not one try got through: nothing was sent, whatever began. */
  reached: boolean;
  /** What "Yes, it's ours" marks: exactly this. */
  items: AnswerItems;
  /** The source the steps of "No" are about, and the one its updates are read of. */
  source: SourceIdentity;
}

export interface EgressMap {
  left: AppSeat[];
  right: PlaceSeat[];
  lines: Line[];
  questions: Question[];
  totals: {
    places: number;
    apps: number;
    new: number;
    never: number;
    addresses: number;
    sent: number;
    received: number;
  };
  /** The place most was sent to. */
  most: { key: string; name: string; sent: number } | null;
}

// ------------------------------------------------------------------------------ who talks

const AGENTS = new Set(['watchlog-agent', 'watchlog-agent.service']);
/** Units and programs that fetch a system's updates, by their exact names. */
const UPDATERS = new Set([
  'apt',
  'apt-daily',
  'apt-daily-upgrade',
  'apt-get',
  'apt-news',
  'dnf',
  'dnf-automatic',
  'dnf-automatic-download',
  'dnf-automatic-install',
  'dnf-automatic-notifyonly',
  'dnf-makecache',
  'esm-cache',
  'fwupd',
  'fwupd-refresh',
  'motd-news',
  'packagekit',
  'packagekitd',
  'snapd',
  'ua-timer',
  'unattended-upgrade',
  'unattended-upgrades',
  'update-notifier-download',
  'yum',
  'yum-cron',
  'zypper',
]);

const bare = (unit: string) => unit.replace(/\.service$/, '');

/**
 * Is a source shown as a one-off? One the job has decided; one that runs now from an image whose
 * runs are one-offs; and a container whose traces are older than what is kept of it, when it was
 * seen for under 10 minutes and not for as long since.
 */
function shownAsOneOff(r: MapRow, oneOffImages: Set<string>, nowMs: number): boolean {
  if (r.oneOff?.oneOff) return true;
  if (r.source.container === undefined) return false;
  if (r.oneOff?.oneOff === false) return false;
  if (r.oneOff?.image) return oneOffImages.has(r.oneOff.image);
  return (
    r.lastSeen.getTime() - r.firstSeen.getTime() < ONE_OFF_MAX_MS &&
    nowMs - r.lastSeen.getTime() > ONE_OFF_MAX_MS
  );
}

interface App {
  id: string;
  kind: AppKind;
  name: string;
  where: string | null;
}

function appOf(s: SourceIdentity): App {
  if (s.compose_service !== undefined) {
    return {
      id: `compose:${s.compose_project}/${s.compose_service}`,
      kind: 'app',
      name: s.compose_service,
      where: s.compose_project ?? null,
    };
  }
  if (s.namespace !== undefined) {
    const agent = AGENTS.has(s.workload ?? '');
    return {
      id: `workload:${s.namespace}/${s.workload_kind}/${s.workload}`,
      kind: agent ? 'agent' : 'app',
      name: s.workload ?? '',
      where: s.namespace,
    };
  }
  const name = s.container ?? bare(s.workload ?? '');
  if (AGENTS.has(name)) return { id: 'agent', kind: 'agent', name: 'WatchLog agent', where: null };
  if (s.container === undefined && UPDATERS.has(name)) {
    return { id: 'updates', kind: 'updates', name: 'System updates', where: null };
  }
  return {
    id: `${s.container !== undefined ? 'container' : s.workload_kind === 'Service' ? 'service' : 'group'}:${name}`,
    kind: 'app',
    name,
    where: null,
  };
}

const ONE_OFF: App = { id: 'one-off', kind: 'one_off', name: '', where: null };

// ------------------------------------------------------------------------------ states

interface When {
  fromMs: number;
  nowMs: number;
  /** When the cluster had learned what is usual; before it nothing is new. */
  learnedMs: number;
  lookedBack: boolean;
}

/**
 * New: the source's first connection to this exact destination and port is in the range, and
 * nobody has answered it. The first of all runs, for a one-off.
 */
export function isNew(r: MapRow, w: When): boolean {
  if (!w.lookedBack || r.mark || !EGRESS_NEW_CLASSES.has(r.cls)) return false;
  const first = r.joinedFirst ?? { first: r.firstSeen, before: r.before };
  const ms = first.first.getTime();
  return !first.before && ms >= w.fromMs && ms >= w.learnedMs;
}

/** Nothing of it got through in the range. */
const shutOut = (r: MapRow) => r.through === 0 && r.received === 0;

/**
 * Tried, and never through, in the range: together, since each run of a one-off tries once. What
 * was marked "shut on purpose" doesn't count: it is answered.
 */
function isNever(rows: MapRow[]): boolean {
  const open = rows.filter((r) => r.mark?.kind !== 'shut');
  return (
    open.every(shutOut) &&
    sum(open, 'connections') >= NEVER_MIN_TRIES &&
    sum(open, 'failed') >= NEVER_MIN_TRIES
  );
}

/** Did anything of it say how it went? A row without traffic in the range says nothing. */
const quiet = (r: MapRow) => r.connections === 0 && r.sent === 0 && r.received === 0;

/**
 * Tried in the range, and no handshake ever finished. Told by the handshakes and not by the failed
 * tries: a container that ends at once leaves tries without a result.
 */
function triedInVain(rows: MapRow[]): boolean {
  const spoke = rows.filter((r) => !quiet(r));
  return spoke.length > 0 && spoke.every(shutOut);
}

function stateOf(rows: MapRow[], fresh: Set<MapRow>): PlaceState {
  if (rows.some((r) => fresh.has(r))) return 'new';
  if (rows.some((r) => r.openAlert)) return 'open';
  const spoke = rows.filter((r) => !quiet(r));
  // Shut on purpose stays so without a single try in the range.
  if ((spoke.length ? spoke : rows).every((r) => r.mark?.kind === 'shut')) return 'shut';
  return isNever(spoke) ? 'never' : 'known';
}

const MB = 1e6;
/** A line's width, in four steps, from the bytes of the range. */
export const weightOf = (bytes: number): number =>
  bytes < MB ? 1 : bytes < 20 * MB ? 2 : bytes < 500 * MB ? 3 : 4;

/** Traffic in steps of four times as much, so an order by it doesn't change every minute. */
const step = (bytes: number) => Math.floor(Math.log2(bytes + 1) / 2);

// ------------------------------------------------------------------------------ the map

interface Group<T> {
  it: T;
  rows: MapRow[];
}

const sum = (rows: MapRow[], f: 'sent' | 'received' | 'connections' | 'failed') =>
  Math.round(rows.reduce((n, r) => n + r[f], 0));
/** Adds to the list a map keeps under a key. */
function put<K, V>(m: Map<K, V[]>, k: K, ...v: V[]) {
  const have = m.get(k);
  if (have) for (const x of v) have.push(x);
  else m.set(k, v);
}
const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const addressKey = (r: Pick<MapRow, 'destination' | 'port'>) => `${r.destination}\u0000${r.port}`;

/** The place of a row: his own server by port, else the destination's. */
export const placeOfRow = (r: MapRow): Place =>
  r.cls === 'public_network' && (r.own || r.ownNetwork)
    ? ownPlace(r.port, r.own)
    : placeOf(r.destination, r.cls);

/** The images whose runs are one-offs, and each row's app. */
function appsOf(rows: MapRow[], nowMs: number): Map<MapRow, App> {
  const images = new Set(
    rows.flatMap((r) => (r.oneOff?.oneOff && r.oneOff.image ? [r.oneOff.image] : [])),
  );
  return new Map(rows.map((r) => [r, shownAsOneOff(r, images, nowMs) ? ONE_OFF : appOf(r.source)]));
}

/** How many places are new: the heading's and the sidebar's number, from the same rows. */
export function newPlaces(rows: MapRow[], w: When): number {
  return new Set(rows.filter((r) => isNew(r, w)).map((r) => placeOfRow(r).key)).size;
}

/**
 * What a row is marked as: a one-off by its image, any other source by itself. A run of a known
 * one-off image that isn't over yet by both: its own name holds now, the image from its end on.
 */
function markedSources(r: MapRow, shownOneOff: boolean): SourceIdentity[] {
  if (!shownOneOff || !r.oneOff?.image) return [r.source];
  const image = imageIdentity(r.oneOff.image, r.source.namespace);
  return r.oneOff.oneOff ? [image] : [r.source, image];
}

/** What a map showed a moment ago: it stays unless something else has clearly more traffic. */
export interface Shown {
  left: string[];
  right: string[];
}

export function buildMap(rows: MapRow[], w: When, before?: Shown): EgressMap {
  const apps = appsOf(rows, w.nowMs);
  const fresh = new Set(rows.filter((r) => isNew(r, w)));
  const left = new Map<string, Group<App>>();
  const right = new Map<string, Group<Place>>();
  const links = new Map<string, MapRow[]>();
  const placeKey = new Map<MapRow, string>();
  for (const r of rows) {
    const app = apps.get(r)!;
    const place = placeOfRow(r);
    placeKey.set(r, place.key);
    const a = left.get(app.id) ?? { it: app, rows: [] };
    a.rows.push(r);
    left.set(app.id, a);
    const p = right.get(place.key) ?? { it: place, rows: [] };
    p.rows.push(r);
    right.set(place.key, p);
    const k = `${app.id}\u0000${place.key}`;
    put(links, k, r);
  }
  const linkState = new Map([...links].map(([k, l]) => [k, stateOf(l, fresh)]));
  const placeState = new Map([...right].map(([k, p]) => [k, stateOf(p.rows, fresh)]));

  // Kept first: new, never gets through, then the most traffic. What was shown a moment ago
  // gives way only to four times as much, so two rows never swap places every minute.
  const rank = { new: 0, open: 0, never: 1, shut: 2, known: 2 };
  const bytes = (l: MapRow[]) => sum(l, 'sent') + sum(l, 'received');
  const use = (l: MapRow[], kept: boolean) => Math.log2(bytes(l) + 1) / 2 + (kept ? 1 : 0);
  const keptLeft = new Set(before?.left);
  const keptRight = new Set(before?.right);
  const placeUse = new Map([...right].map(([k, p]) => [k, use(p.rows, keptRight.has(k))]));
  const appUse = new Map([...left].map(([k, a]) => [k, use(a.rows, keptLeft.has(k))]));
  const places = [...right.entries()].sort(
    ([a], [b]) =>
      rank[placeState.get(a)!] - rank[placeState.get(b)!] ||
      placeUse.get(b)! - placeUse.get(a)! ||
      text(a, b),
  );
  const linksOf = new Map<string, string[]>();
  for (const k of links.keys()) {
    const [app] = k.split('\u0000') as [string];
    put(linksOf, app, k);
  }
  const appRank = (id: string) => Math.min(...linksOf.get(id)!.map((k) => rank[linkState.get(k)!]));
  const appRanks = new Map([...left.keys()].map((id) => [id, appRank(id)]));
  const talkers = [...left.entries()].sort(
    ([a], [b]) =>
      appRanks.get(a)! - appRanks.get(b)! || appUse.get(b)! - appUse.get(a)! || text(a, b),
  );
  const cut = <T>(list: T[], max: number): [T[], T[]] =>
    list.length <= max ? [list, []] : [list.slice(0, max - 1), list.slice(max - 1)];
  const [shownPlaces, morePlaces] = cut(places, MAP_RIGHT);
  const [shownApps, moreApps] = cut(talkers, MAP_LEFT);
  const seatOfPlace = new Map(morePlaces.map(([k]) => [k, 'more']));
  const seatOfApp = new Map(moreApps.map(([k]) => [k, 'more']));

  // The lines between the seats; what goes from or to a "more" row is one line.
  const between = new Map<string, MapRow[]>();
  for (const [k, l] of links) {
    const [app, place] = k.split('\u0000') as [string, string];
    const s = `${seatOfApp.get(app) ?? app}\u0000${seatOfPlace.get(place) ?? place}`;
    put(between, s, ...l);
  }
  const order = crossLeast(
    shownApps.map(([k]) => k),
    shownPlaces.map(([k]) => k),
    [...between.keys()].map((k) => k.split('\u0000') as [string, string]),
  );
  const appById = new Map(shownApps);
  const placeByKey = new Map(shownPlaces);
  const nameOf = (r: MapRow) => apps.get(r)!.name;

  const appSeat = (id: string): AppSeat => {
    const g = appById.get(id)!;
    const its = linksOf
      .get(id)!
      .map((k) => ({
        key: k.split('\u0000')[1]!,
        connections: sum(links.get(k)!, 'connections'),
        state: linkState.get(k)!,
      }))
      .sort(
        (a, b) =>
          rank[a.state] - rank[b.state] || b.connections - a.connections || text(a.key, b.key),
      );
    const hosts = new Set(g.rows.flatMap((r) => (r.source.host ? [r.source.host] : [])));
    return {
      id,
      kind: g.it.kind,
      name: g.it.name,
      where: g.it.where ?? (hosts.size === 1 ? [...hosts][0]! : null),
      hosts: hosts.size || null,
      page: pageOf(g),
      runs: g.it.kind === 'one_off' ? runsOf(g.rows) : null,
      places: its.slice(0, SIDE_MAX),
      count: its.length,
      new: its.filter((x) => x.state === 'new').length,
      apps: 1,
    };
  };
  const placeSeat = (key: string): PlaceSeat => {
    const g = placeByKey.get(key)!;
    const state = placeState.get(key)!;
    const about = state === 'new' ? g.rows.filter((r) => fresh.has(r)) : g.rows;
    return {
      ...placeBase(g, about, nameOf),
      state,
      items:
        state === 'never'
          ? itemsOf(
              g.rows.filter((r) => r.mark?.kind !== 'shut'),
              apps,
            )
          : null,
      alertId: g.rows.find((r) => r.openAlert)?.openAlert ?? null,
      places: 1,
      new: state === 'new' ? 1 : 0,
    };
  };
  const moreNew = morePlaces.filter(([k]) => placeState.get(k) === 'new').length;
  const moreRows = morePlaces.flatMap(([, p]) => p.rows);
  const moreAppIds = new Set(moreApps.map(([k]) => k));

  const leftSeats = order.left.map(appSeat);
  if (moreApps.length) {
    const fromMore = [...links.keys()].filter((k) => moreAppIds.has(k.split('\u0000')[0]!));
    leftSeats.push({
      id: 'more',
      kind: 'more',
      name: '',
      where: null,
      hosts: null,
      page: null,
      runs: null,
      places: [],
      count: new Set(fromMore.map((k) => k.split('\u0000')[1])).size,
      new: new Set(
        fromMore.filter((k) => linkState.get(k) === 'new').map((k) => k.split('\u0000')[1]),
      ).size,
      apps: moreApps.length,
    });
  }
  const rightSeats = order.right.map(placeSeat);
  if (morePlaces.length) {
    rightSeats.push({
      ...placeBase(
        { it: { ...placeOf('Internet', 'internet'), key: 'more' }, rows: moreRows },
        moreRows,
        nameOf,
      ),
      kind: 'more',
      icon: 'dots',
      answers: null,
      items: null,
      alertId: null,
      state: moreNew ? 'new' : 'known',
      places: morePlaces.length,
      new: moreNew,
    });
  }
  const lines = [...between].map(([k, l]): Line => {
    const [from, to] = k.split('\u0000') as [string, string];
    return { from, to, state: stateOf(l, fresh), weight: weightOf(bytes(l)) };
  });
  const at = new Map<string, number>([
    ...leftSeats.map((s, i) => [`l:${s.id}`, i] as const),
    ...rightSeats.map((s, i) => [`r:${s.key}`, i] as const),
  ]);
  lines.sort(
    (a, b) =>
      at.get(`r:${a.to}`)! - at.get(`r:${b.to}`)! ||
      at.get(`l:${a.from}`)! - at.get(`l:${b.from}`)!,
  );

  const most = [...right.values()].reduce<Group<Place> | null>(
    (m, p) => (sum(p.rows, 'sent') > (m ? sum(m.rows, 'sent') : 0) ? p : m),
    null,
  );
  const states = [...placeState.values()];
  return {
    left: leftSeats,
    right: rightSeats,
    lines,
    questions: questionsOf(rows, fresh, apps, placeKey, right),
    totals: {
      places: right.size,
      apps: left.size,
      new: states.filter((s) => s === 'new').length,
      never: states.filter((s) => s === 'never').length,
      addresses: new Set(rows.map(addressKey)).size,
      sent: sum(rows, 'sent'),
      received: sum(rows, 'received'),
    },
    most: most ? { key: most.it.key, name: most.it.name, sent: sum(most.rows, 'sent') } : null,
  };
}

function placeBase(
  g: Group<Place>,
  about: MapRow[],
  nameOf: (r: MapRow) => string,
): Omit<PlaceSeat, 'state' | 'places' | 'new' | 'items' | 'alertId'> {
  const first = about.reduce((a, b) => (firstOf(b).first < firstOf(a).first ? b : a));
  const byAddress = new Map<string, MapRow[]>();
  for (const r of g.rows) put(byAddress, addressKey(r), r);
  const addresses = [...byAddress.values()]
    .sort(
      (a, b) =>
        Number(b.some((r) => about.includes(r))) - Number(a.some((r) => about.includes(r))) ||
        sum(b, 'sent') + sum(b, 'received') - sum(a, 'sent') - sum(a, 'received') ||
        text(addressKey(a[0]!), addressKey(b[0]!)),
    )
    .map((l) => ({ destination: l[0]!.destination, port: l[0]!.port }));
  const who = new Map<string, number>();
  for (const r of about) who.set(nameOf(r), (who.get(nameOf(r)) ?? 0) + r.sent + r.received);
  const names = [...who].sort(([a, x], [b, y]) => step(y) - step(x) || text(a, b)).map(([n]) => n);
  const own = g.it.kind === 'own' || g.it.kind === 'own_network';
  return {
    key: g.it.key,
    kind: g.it.kind,
    name: g.it.name,
    what: g.it.what,
    icon: g.it.icon,
    shared: g.it.shared,
    port: own ? g.rows[0]!.port : null,
    since: firstOf(first).first.toISOString(),
    before: firstOf(first).before,
    sent: sum(g.rows, 'sent'),
    received: sum(g.rows, 'received'),
    connections: sum(g.rows, 'connections'),
    failed: sum(g.rows, 'failed'),
    addresses: addresses.slice(0, SIDE_MAX),
    addressCount: addresses.length,
    who: names.slice(0, SIDE_MAX),
    whoCount: names.length,
    answers: answersOf(g.rows),
  };
}

const firstOf = (r: MapRow) => r.joinedFirst ?? { first: r.firstSeen, before: r.before };

/**
 * The answers that can be taken back at the place: every row has one, each is for exact
 * destinations, and all are of one kind. A wider mark (a pattern, every source) covers more than
 * this place, so it is taken back in the list of marks, where its text says what it covers.
 */
function answersOf(rows: MapRow[]): PlaceSeat['answers'] {
  const marks = rows.map((r) => r.mark);
  if (!marks.length || marks.some((m) => !m || !m.exact)) return null;
  const kinds = new Set(marks.map((m) => m!.kind));
  if (kinds.size !== 1) return null;
  return { ids: [...new Set(marks.map((m) => m!.id))], kind: marks[0]!.kind };
}

function pageOf(g: Group<App>): ReturnType<typeof sourceView> | null {
  if (g.it.kind === 'one_off' || g.it.kind === 'updates') return null;
  // The one used last, for what runs on several servers.
  const r = g.rows.reduce((a, b) => (b.lastSeen > a.lastSeen ? b : a));
  return sourceView(r.source);
}

function runsOf(rows: MapRow[]): AppSeat['runs'] {
  const runs = new Map<string, MapRow>();
  for (const r of rows) runs.set(identityKey(r.source), r);
  const images = new Map<string, number>();
  for (const r of runs.values()) {
    const i = r.oneOff?.image;
    if (i) images.set(i, (images.get(i) ?? 0) + 1);
  }
  const list = [...runs.values()];
  const endOf = (r: MapRow) => (r.oneOff?.to ?? r.lastSeen).getTime();
  const last = list.reduce((a, b) => (endOf(b) > endOf(a) ? b : a));
  const spans = list.map((r) =>
    r.oneOff?.from && r.oneOff.to ? r.oneOff.to.getTime() - r.oneOff.from.getTime() : 0,
  );
  return {
    count: list.length,
    images: [...images].sort(([a, x], [b, y]) => y - x || text(a, b)).map(([i]) => i),
    on: [...new Set(list.map((r) => r.source.host ?? r.source.namespace ?? ''))].sort(text),
    last: new Date(endOf(last)).toISOString(),
    lastRun: sourceView(last.source),
    longestMs: Math.max(0, ...spans),
  };
}

/**
 * The order of both sides in which the lines cross least, by the middle of each row's
 * neighbours (a few passes, both ways). From the links alone: the same links give the same
 * order, whatever the traffic does. "More" rows stand last and aren't moved.
 */
export function crossLeast(
  left: string[],
  right: string[],
  links: [string, string][],
): { left: string[]; right: string[] } {
  let l = [...left].sort(text);
  let r = [...right].sort(text);
  const toRight = new Map<string, string[]>();
  const toLeft = new Map<string, string[]>();
  // Sorted: a sum of fractions isn't the same in another order.
  for (const [a, b] of [...links].sort(([a, x], [b, y]) => text(a, b) || text(x, y))) {
    put(toRight, a, b);
    put(toLeft, b, a);
  }
  const sorted = (list: string[], other: string[], near: Map<string, string[]>) => {
    const pos = new Map(other.map((x, i) => [x, (i + 0.5) / other.length]));
    const mid = new Map(
      list.map((x, i) => {
        const p = (near.get(x) ?? []).flatMap((n) => (pos.has(n) ? [pos.get(n)!] : []));
        return [x, p.length ? p.reduce((a, b) => a + b, 0) / p.length : (i + 0.5) / list.length];
      }),
    );
    return [...list].sort((a, b) => mid.get(a)! - mid.get(b)! || text(a, b));
  };
  const at = (list: string[]) => new Map(list.map((x, i) => [x, i]));
  const crossings = (a: string[], b: string[]) => {
    const pa = at(a);
    const pb = at(b);
    const e = links
      .filter(([x, y]) => pa.has(x) && pb.has(y))
      .map(([x, y]) => [pa.get(x)!, pb.get(y)!] as const);
    let n = 0;
    for (let i = 0; i < e.length; i++)
      for (let j = i + 1; j < e.length; j++)
        if ((e[i]![0] - e[j]![0]) * (e[i]![1] - e[j]![1]) < 0) n++;
    return n;
  };
  let best = { l, r, n: crossings(l, r) };
  for (let i = 0; i < 8 && best.n > 0; i++) {
    r = sorted(r, l, toLeft);
    l = sorted(l, r, toRight);
    const n = crossings(l, r);
    if (n < best.n) best = { l, r, n };
  }
  // Then swap neighbours while that helps.
  for (let again = true, turns = 0; again && best.n > 0 && turns < 12; turns++) {
    again = false;
    for (const side of ['l', 'r'] as const) {
      for (let i = 0; i + 1 < best[side].length; i++) {
        const t = [...best[side]];
        [t[i], t[i + 1]] = [t[i + 1]!, t[i]!];
        const n = side === 'l' ? crossings(t, best.r) : crossings(best.l, t);
        if (n < best.n) {
          best = side === 'l' ? { l: t, r: best.r, n } : { l: best.l, r: t, n };
          again = true;
        }
      }
    }
  }
  return { left: best.l, right: best.r };
}

/** Exactly these rows, as the API takes an answer: one-offs by their image. */
function itemsOf(rows: MapRow[], apps: Map<MapRow, App>): AnswerItems {
  const used = new Map<string, MapRow[]>();
  for (const r of rows) put(used, addressKey(r), r);
  return [...used.values()]
    .filter((l) => l[0]!.port > 0)
    .sort((a, b) => sum(b, 'sent') - sum(a, 'sent') || text(addressKey(a[0]!), addressKey(b[0]!)))
    .map((l) => ({
      destination: l[0]!.destination,
      port: l[0]!.port,
      sources: [
        ...new Map(
          l
            .flatMap((r) => markedSources(r, apps.get(r) === ONE_OFF))
            .map((s) => [identityKey(s), s]),
        ).values(),
      ]
        .slice(0, 500)
        .map(sourceView),
    }));
}

/** The questions, the ones that look worst first: no known name, much sent, the newest. */
function questionsOf(
  rows: MapRow[],
  fresh: Set<MapRow>,
  apps: Map<MapRow, App>,
  placeKey: Map<MapRow, string>,
  places: Map<string, Group<Place>>,
): Question[] {
  const byPlace = new Map<string, MapRow[]>();
  for (const r of fresh) {
    const k = placeKey.get(r)!;
    put(byPlace, k, r);
  }
  const worst = (k: string, l: MapRow[]) => {
    const p = places.get(k)!.it;
    return [p.kind === 'known' ? 1 : 0, -step(sum(l, 'sent')), p.shared ? 0 : 1] as const;
  };
  const sorted = [...byPlace].sort(([a, x], [b, y]) => {
    const i = worst(a, x);
    const j = worst(b, y);
    return i[0] - j[0] || i[1] - j[1] || i[2] - j[2] || text(a, b);
  });
  return sorted.slice(0, QUESTIONS_MAX).map(([place, l]) => {
    const used = new Map<string, MapRow[]>();
    for (const r of l) put(used, addressKey(r), r);
    const byUse = [...used.values()].sort(
      (a, b) => sum(b, 'sent') - sum(a, 'sent') || text(addressKey(a[0]!), addressKey(b[0]!)),
    );
    const mine = new Map<string, { name: string; sent: number; row: MapRow }>();
    for (const r of l) {
      const a = apps.get(r)!;
      const m = mine.get(a.id);
      if (!m) mine.set(a.id, { name: a.name, sent: r.sent, row: r });
      else {
        m.sent += r.sent;
        if (r.sent > m.row.sent) m.row = r;
      }
    }
    const list = [...mine].sort(([a, x], [b, y]) => y.sent - x.sent || text(a, b));
    const others = new Map<string, string>();
    for (const r of rows) {
      if (fresh.has(r) || !used.has(addressKey(r))) continue;
      const a = apps.get(r)!;
      if (!mine.has(a.id)) others.set(a.id, a.name);
    }
    const head = byUse[0]![0]!;
    return {
      place,
      destination: head.destination,
      port: head.port,
      app: list[0]![0],
      apps: list.slice(0, SIDE_MAX).map(([, a]) => a.name),
      appCount: list.length,
      first: new Date(Math.min(...l.map((r) => firstOf(r).first.getTime()))).toISOString(),
      others: [...others.values()].sort(text).slice(0, SIDE_MAX),
      sent: sum(l, 'sent'),
      received: sum(l, 'received'),
      connections: sum(l, 'connections'),
      reached: !triedInVain(l),
      items: itemsOf(l, apps),
      source: list[0]![1].row.source,
    };
  });
}

// ------------------------------------------------------------------------------ the list

/** What the list can be filtered by: every name there is, one-offs' random ones left out. */
export interface ListChoices {
  namespaces: string[];
  workloads: string[];
  hosts: string[];
  projects: string[];
  containers: string[];
}
const CHOICES_MAX = 500;
export function choicesOf(rows: MapRow[], nowMs: number): ListChoices {
  const apps = appsOf(rows, nowMs);
  const mine = rows.filter((r) => apps.get(r) !== ONE_OFF).map((r) => r.source);
  const names = (f: (s: SourceIdentity) => string | undefined) =>
    [...new Set(mine.map(f).filter((x): x is string => !!x))].sort(text).slice(0, CHOICES_MAX);
  return {
    namespaces: names((s) => s.namespace),
    workloads: names((s) => s.workload),
    hosts: names((s) => s.host),
    projects: names((s) => s.compose_project),
    containers: names((s) => s.container),
  };
}

export interface ListRow {
  destination: string;
  port: number;
  class: DestinationClass;
  /** The key of its place on the map. */
  key: string;
  /** "Stripe", or null for what isn't on the list of places. */
  place: string | null;
  who: string[];
  whoCount: number;
  /** One-off containers or Jobs of one image: how many runs. */
  oneOff: { image: string | null; runs: number } | null;
  since: string;
  before: boolean;
  lastSeen: string;
  sent: number;
  received: number;
  connections: number;
  failed: number;
  state: PlaceState;
  expected: { pattern: string; kind: 'expected' | 'shut' } | null;
  alertId: string | null;
}

/**
 * Every address and port is one row, the one-offs of an image one of their own; with its words.
 * `only`: what one seat of the map stands for.
 */
export function listRows(
  all: MapRow[],
  w: When,
  only: { app?: string; place?: string } = {},
): { row: ListRow; words: string[] }[] {
  const apps = appsOf(all, w.nowMs);
  const rows = all.filter(
    (r) =>
      (!only.app || apps.get(r)!.id === only.app) &&
      (!only.place || placeOfRow(r).key === only.place),
  );
  const fresh = new Set(rows.filter((r) => isNew(r, w)));
  const groups = new Map<string, MapRow[]>();
  for (const r of rows) {
    const image = apps.get(r) === ONE_OFF ? `\u0000${r.oneOff?.image ?? '?'}` : '';
    const k = `${addressKey(r)}${image}`;
    put(groups, k, r);
  }
  const out = [...groups.values()].map((l) => {
    const r = l[0]!;
    const used = new Map<string, number>();
    for (const x of l) {
      const n = apps.get(x)!.name;
      if (n) used.set(n, (used.get(n) ?? 0) + x.sent + x.received);
    }
    const who = [...used].sort(([a, x], [b, y]) => step(y) - step(x) || text(a, b)).map(([n]) => n);
    const first = l.reduce((a, b) => (firstOf(b).first < firstOf(a).first ? b : a));
    const place = placeOfRow(r);
    const row: ListRow = {
      destination: r.destination,
      port: r.port,
      class: r.cls,
      key: place.key,
      place: place.kind === 'known' ? place.name : null,
      who: who.slice(0, SIDE_MAX),
      whoCount: who.length,
      oneOff:
        apps.get(r) === ONE_OFF
          ? {
              image: r.oneOff?.image ?? null,
              runs: new Set(l.map((x) => identityKey(x.source))).size,
            }
          : null,
      since: firstOf(first).first.toISOString(),
      before: firstOf(first).before,
      lastSeen: new Date(Math.max(...l.map((x) => x.lastSeen.getTime()))).toISOString(),
      sent: sum(l, 'sent'),
      received: sum(l, 'received'),
      connections: sum(l, 'connections'),
      failed: sum(l, 'failed'),
      state: stateOf(l, fresh),
      expected: l.every((x) => x.mark) ? { pattern: r.mark!.pattern, kind: r.mark!.kind } : null,
      alertId: l.find((x) => x.openAlert)?.openAlert ?? null,
    };
    const words = [
      `${r.destination}:${r.port}`,
      place.name,
      r.oneOff?.image ?? '',
      ...who,
      ...new Set(l.flatMap((x) => Object.values(x.source))),
    ];
    return { row, words };
  });
  const rank = { new: 0, open: 0, never: 1, shut: 2, known: 2 };
  return out.sort(
    ({ row: a }, { row: b }) =>
      rank[a.state] - rank[b.state] ||
      step(b.sent + b.received) - step(a.sent + a.received) ||
      text(a.destination, b.destination) ||
      a.port - b.port ||
      text(a.oneOff?.image ?? '', b.oneOff?.image ?? ''),
  );
}
