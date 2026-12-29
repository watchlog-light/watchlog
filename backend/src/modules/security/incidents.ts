// SPDX-License-Identifier: AGPL-3.0-only
// Someone is inside (SPEC §4.20, ADR-357): one incident at a time for a cluster or fleet. It
// opens with a finding that is a break-in by itself, or with a strange login that then hid its
// traces or left something that runs. What shares something with it belongs to it (links.js in
// packages/security-words); what only came at about the same time is kept beside it, as a
// question. It ends when every step is done, when nothing of theirs was there for a day, or when
// an Owner or Admin says that it was them. All of it is pure, the time included.
import {
  isLogin,
  isProgram,
  linkedWith,
  ORDERS,
  placeKey,
  storyOf,
  whenOf,
  type AttackItem,
  type AttackMarks,
  type PlaceFacts,
  type SecurityCode,
  type SecurityFacts,
  type SecuritySide,
  type Story,
} from '@watchlog/security-words';
import { networkOf } from './address.js';
import { said } from './covers.js';
import type { OpenFinding } from './judge.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Nothing of theirs for this long, and it is over. */
export const QUIET_MS = DAY_MS;
/** When something of theirs runs again after this long, that is news. */
const BACK_MS = 60 * MINUTE_MS;
/** What came this close to a sign, on the same machine, is asked about. */
const NEAR_MS = 30 * MINUTE_MS;
/** What a strange login did within this long is its doing. */
const PAIR_MS = DAY_MS;
/** A login that guessed its password is somebody inside for this long, or until it is dealt with. */
const GUESSED_MS = 7 * DAY_MS;
/** An app that was gone this long was taken offline; a new release takes less. */
const AWAY_MS = 2 * MINUTE_MS;
/** What an incident holds at most, and of those the other doors that stand open there. */
export const MAX_ITEMS = 60;
const MAX_DOORS = 8;
/** Of what is over it always keeps the first ones: how it began. */
const FIRST = 10;
/** The addresses a program talked to that are kept. */
export const MAX_TO = 20;

/** A finding of it as it is stored: with what an answer to it would cover. */
export type Item = AttackItem & { about: string[] };
/** How it ended. `quiet`: nothing for a day. `done`: every step is. `ours`: it was them. */
export type End = 'quiet' | 'done' | 'ours';

export interface Incident {
  /** The first moment that is known of it, and when WatchLog saw it. */
  beganAt: Date;
  openedAt: Date;
  /** When something new was found last. */
  changedAt: Date;
  /** Since when nothing of theirs is there; null while something is. */
  quietSince: Date | null;
  items: Item[];
  marks: AttackMarks;
}
export interface Followed extends Incident {
  end: End | null;
}

export interface Around {
  side: SecuritySide;
  now: Date;
  /** When the attack before this one ended. */
  after: Date | null;
  /** What an Owner or Admin said of findings (security_expected.about). */
  expected: { has(about: string): boolean };
  /** Whether nobody hears from a machine, or it is gone. */
  silent: (node: string) => boolean;
  /** Whether it is no part of the fleet or cluster any more. */
  gone: (node: string) => boolean;
  /** Whether the check of a finding couldn't look where it was. */
  unseen: (f: { code: string; facts: SecurityFacts }) => boolean;
  /** Whether anything of a workload or container runs; undefined where that isn't known. */
  runs: (node: string, where: PlaceFacts) => boolean | undefined;
}

const idOf = (f: { code: string; key: string }) => `${f.code} ${f.key}`;
const nodeOf = (f: { facts: SecurityFacts }) => f.facts.node as string | undefined;
const ms = (iso: string) => Date.parse(iso);

// ------------------------------------------------------------------ when it opens

/** The logs of who logged in; btmp only holds the wrong passwords, and is emptied for its size. */
const LOGIN_LOGS = new Set([
  'auth.log',
  'secure',
  'wtmp',
  'lastlog',
  'faillog',
  'audit.log',
  'journal',
]);
const STRANGE = new Set(['login_root', 'login_new_network', 'login_password_unusual']);
interface Who {
  user?: string;
  addr?: string;
}

/** Whose login hid something, or left something that runs; an administrator does neither. */
function whoLeft(f: Item): Who | undefined {
  if (f.code === 'logs_wiped' && LOGIN_LOGS.has(String(f.facts.file))) return f.facts.from as Who;
  if (f.code === 'service_new' && (f.facts.how === 'runs' || f.facts.how === 'temp'))
    return (f.facts.by as { from?: Who } | undefined)?.from;
  return undefined;
}

/** What makes it an incident: a break-in by itself, or what a strange login did next. */
function signsOf(items: Item[]): Set<string> {
  const out = new Set(items.filter((i) => i.level === 'break-in').map((i) => i.id));
  const logins = items.filter((i) => STRANGE.has(i.code));
  for (const i of items) {
    const { user, addr } = whoLeft(i) ?? {};
    if (!user || !addr) continue;
    const by = logins.some(
      ({ at, facts: f }) =>
        f.node === i.facts.node &&
        f.user === user &&
        networkOf(String(f.addr)) === networkOf(addr) &&
        ms(i.at) >= ms(at) &&
        ms(i.at) - ms(at) <= PAIR_MS,
    );
    if (by) out.add(i.id);
  }
  return out;
}

// ------------------------------------------------------------------ what belongs to it

/** What a program does no longer once the agent stops to say so; the rest stays known. */
const PASSING = ['ended', 'paused', 'cpu', 'hot'];
const without = (o: object, keys: string[]) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
interface Destination {
  addr: string;
  port: number;
  what?: string;
  open?: boolean;
  at: string;
}

/** A finding's facts as they are now, with what was known of it before. */
function merged(before: SecurityFacts, now: SecurityFacts): SecurityFacts {
  const its = (now.to ?? []) as Destination[];
  const closed = ((before.to ?? []) as Destination[])
    .filter((t) => !its.some((x) => x.addr === t.addr && x.port === t.port))
    .map((t) => without(t, ['open']) as Destination);
  let to = [...its, ...closed];
  if (to.length > MAX_TO) {
    // Those that are open now, then those that say something by themselves, then the newest.
    const last = (t: Destination) => (t.open ? 0 : t.what ? 1 : 2);
    to = to.sort((a, b) => last(a) - last(b) || ms(b.at) - ms(a.at)).slice(0, MAX_TO);
  }
  // It ran in one pod and runs in another: it comes with the workload, not with the pod.
  const again = before.again || (before.pod && now.pod && before.pod !== now.pod);
  return {
    ...without(before, PASSING),
    ...now,
    ...(again ? { again: true } : {}),
    ...(to.length > 0 ? { to } : {}),
  };
}

/** A finding as a part of the incident. One from before the last attack ended has come back now. */
function itemOf(f: OpenFinding, { now, after }: Around): Item {
  const found = (after && f.firstSeen <= after ? now : f.firstSeen).toISOString();
  const { code, key, level, facts, about } = f;
  return {
    id: idOf(f),
    code,
    key,
    level,
    link: 'time',
    facts,
    about,
    at: whenOf({ facts, found }),
    found,
  };
}

/** The part as the look sees it now: `f` is its finding, none when it isn't there any more. */
function seen(i: Item, f: OpenFinding | undefined, look: Around): Item {
  const at = look.now.toISOString();
  const node = nodeOf(i) ?? '';
  const next: Item = f
    ? {
        ...i,
        // What is known to be a break-in doesn't become less.
        level: i.level === 'break-in' ? i.level : f.level,
        facts: merged(i.facts, f.facts),
        about: f.about,
      }
    : { ...i };
  delete next.unseen;
  if (f) {
    delete next.over;
    delete next.frozen;
    if (f.facts.ended) next.over = f.facts.ended as string;
    else if (f.unseen) next.unseen = true;
    if (f.facts.paused) next.frozen = i.frozen ?? at;
  } else if (!i.over) {
    // What couldn't be looked at isn't over.
    if (look.unseen(i)) next.unseen = true;
    // A login isn't undone by its age: only somebody can say that it is dealt with.
    else if (!isLogin(i.code) || said(i.about, 'done', look.expected)) next.over = at;
  }

  // Whether the app it was done in is offline. One that is back at once was only made anew.
  const runs = placeKey('', next.facts as PlaceFacts)
    ? look.runs(node, next.facts as PlaceFacts)
    : undefined;
  if (runs === false) next.away = i.away ?? at;
  else if (runs && i.away && look.now.getTime() - ms(i.away) < AWAY_MS) delete next.away;
  return next;
}

/** What an attack's drawing has a form for, or a door that takes orders. */
const tells = (i: Item) => i.level !== 'fix' || ORDERS.includes(i.code as SecurityCode);
/** A door that stands open there: how they came in may be one of them. */
const isDoor = (i: Item) =>
  i.level === 'fix' &&
  (i.code.endsWith('_open') || i.code === 'ssh_password') &&
  i.facts.grade !== 'private';

const LINKS: Item['link'][] = ['sign', 'linked', 'door', 'time'];
const rank = (i: Item) => LINKS.indexOf(i.link);

/** Everything that belongs to it, the signs first; empty when there is no sign. */
function partsOf(before: Item[], others: Item[]): Item[] {
  const all = [...before, ...others];
  const signs = signsOf(all);
  if (signs.size === 0) return [];
  const linked = linkedWith(
    all.filter((i) => tells(i)),
    [...signs],
  );
  const its = all.filter((i) => signs.has(i.id));
  const nodes = new Set(its.map(nodeOf));
  // A new port that takes orders from anyone is that door, once.
  const portOf = (i: Item) => `${nodeOf(i)} ${String(i.facts.port)}`;
  const doorAt = new Set(all.filter(isDoor).map(portOf));
  const near = (i: Item) =>
    i.level === 'odd' &&
    !i.facts.before &&
    !(i.code === 'port_new' && doorAt.has(portOf(i))) &&
    its.some(
      (s) =>
        (nodeOf(i) === undefined || nodeOf(i) === nodeOf(s)) &&
        Math.abs(ms(s.at) - ms(i.at)) <= NEAR_MS,
    );
  const known = new Set(before);
  const linkOf = (i: Item): Item['link'] | null => {
    if (signs.has(i.id)) return 'sign';
    if (linked.has(i.id)) return i.level === 'fix' ? 'door' : 'linked';
    if (known.has(i) && i.link === 'time') return 'time';
    if (isDoor(i) && (nodes.has(nodeOf(i)) || known.has(i))) return 'door';
    return near(i) ? 'time' : null;
  };
  let doors = 0;
  return fit(
    all.flatMap((i) => {
      const link = linkOf(i);
      if (!link || (link === 'door' && !linked.has(i.id) && ++doors > MAX_DOORS)) return [];
      return [{ ...i, link }];
    }),
  ).sort((a, b) => rank(a) - rank(b) || oldest(a, b));
}

const oldest = (a: Item, b: Item) => ms(a.at) - ms(b.at) || (a.id < b.id ? -1 : 1);

/**
 * What is kept when there is more than an incident holds: how it began, what they left in place,
 * what runs, how they may have come in, the first that are over, the questions, and of what else
 * is over the newest. Whoever starts a hundred programs must not push the one that runs out of it.
 */
function fit(items: Item[]): Item[] {
  if (items.length <= MAX_ITEMS) return items;
  const theirs = items.filter((i) => i.link === 'sign' || i.link === 'linked').sort(oldest);
  const over = theirs.filter((i) => i.over);
  const still = theirs.filter((i) => !i.over);
  const running = still.filter((i) => isProgram(i) && !i.frozen);
  const kept = new Set<Item>();
  for (const some of [
    theirs.slice(0, 1),
    still.filter((i) => !isProgram(i)),
    running.filter((i) => i.link === 'sign'),
    running,
    still,
    items.filter((i) => i.link === 'door'),
    over.slice(0, FIRST),
    items.filter((i) => i.link === 'time').sort(oldest),
    over.reverse(),
  ])
    for (const i of some) if (kept.size < MAX_ITEMS) kept.add(i);
  return [...kept];
}

// ------------------------------------------------------------------ how it goes on

/** The same thing in the same place: a second address or file there isn't news. */
const thingOf = (i: Item) => {
  const node = nodeOf(i) ?? '';
  const place = placeKey(node, i.facts as PlaceFacts);
  return `${i.code} ${place ?? `${node} ${String(i.facts.user ?? '')}`}`;
};

/** Whether a sign of it still holds. */
function alive(i: Item, story: Story, look: Around): boolean {
  if (i.link !== 'sign' || i.over || i.frozen || lost(i, look)) return false;
  if (!isLogin(i.code) && !i.unseen) return true;
  // Nothing says that a stranger who had the password is gone, or what nobody can see, but the
  // step that ends it.
  if (isLogin(i.code) && look.now.getTime() - ms(i.at) >= GUESSED_MS) return false;
  return !story.steps.some((s) => s.done && s.items.includes(i.id));
}
/** Nobody will ever look at it again: its machine is gone. */
const lost = (i: Item, look: Around) => !!i.unseen && look.gone(nodeOf(i) ?? '');

/**
 * The incident after a look: `before` is the open one, `open` are the findings that are open
 * now. null when there is none.
 */
export function follow(
  before: Incident | null,
  open: OpenFinding[],
  look: Around,
): Followed | null {
  const { now, expected } = look;
  if (!before && open.every((f) => f.level === 'fix')) return null;
  const here = new Map(open.map((f) => [idOf(f), f]));
  const marks = before?.marks ?? {};
  // Whoever left a server for good never sees its findings end.
  const left = new Set(Object.values(marks).flatMap((m) => m.nodes ?? []));
  const kept = (before?.items ?? [])
    // What is theirs is no part of an attack.
    .filter((i) => !said(i.about, 'ours', expected))
    .map((i) => seen(i, here.get(i.id), look))
    .map((i) => {
      const node = nodeOf(i) ?? '';
      if (i.over || !left.has(node) || !look.silent(node)) return i;
      const gone = { ...i, over: now.toISOString() };
      delete gone.unseen;
      return gone;
    });
  const ids = new Set(kept.map((i) => i.id));
  const others = open.filter((f) => !ids.has(idOf(f))).map((f) => seen(itemOf(f, look), f, look));
  const items = partsOf(kept, others);
  if (items.length === 0)
    return (
      before && {
        ...before,
        quietSince: before.quietSince ?? now,
        end: 'ours',
      }
    );

  const story = storyOf(items, { side: look.side, name: '', marks });
  const live = items.some((i) => alive(i, story, look));
  const quiet = before?.quietSince ?? null;

  // What is news: a new thing of theirs, or that they are back.
  const known = new Set((before?.items ?? []).filter((i) => rank(i) < 2).map(thingOf));
  const news = items.some((i) => rank(i) < 2 && !known.has(thingOf(i)));
  const back = live && !!quiet && now.getTime() - quiet.getTime() >= BACK_MS;
  const openedAt =
    before?.openedAt ??
    new Date(Math.min(...items.filter((i) => i.link === 'sign').map((i) => ms(i.found))));

  // It is over with the last step, or a day after the last of theirs was there: also a program
  // that only hangs together with it, and what they left.
  const byId = new Map(items.map((i) => [i.id, i]));
  const lets = story.steps.some(
    (s) =>
      !s.done &&
      (s.kind === 'stop' || s.kind === 'undo') &&
      s.items.some((id) => !lost(byId.get(id)!, look)),
  );
  const quietSince = live || lets ? null : (quiet ?? now);
  const end =
    quietSince === null
      ? null
      : story.steps.every((s) => s.done)
        ? 'done'
        : now.getTime() - quietSince.getTime() >= QUIET_MS
          ? 'quiet'
          : null;
  return {
    beganAt: new Date(story.began),
    openedAt,
    changedAt: before && !news && !back ? before.changedAt : before ? now : openedAt,
    quietSince,
    items,
    marks,
    end,
  };
}

/**
 * Whether a finding is a past one of an attack that ended at `until`: a program that is gone, a
 * container that stands still, a login from then. What runs again or came later is news.
 */
export function settled(
  f: { code: string; level: string; facts: SecurityFacts },
  until: Date,
): boolean {
  const at = f.facts.at ?? f.facts.since;
  if (typeof at !== 'string' || ms(at) > until.getTime()) return false;
  if (f.facts.ended || f.facts.paused || isLogin(f.code)) return true;
  return f.facts.at !== undefined && f.level !== 'break-in';
}
