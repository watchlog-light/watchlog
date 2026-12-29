// SPDX-License-Identifier: AGPL-3.0-only
// What the Security checks are given and what they give back (SPEC §4.20, ADR-348), and the
// `Judge` that collects it: findings, what each check could and couldn't look at, and what was
// seen. The checks themselves are in evaluate.ts (what is open), logins.ts (who gets in),
// changes.ts (what changed), programs.ts (what runs) and network.ts (what it talks to). All of it
// is pure: the time and everything known are its input.
import { createHash } from 'node:crypto';
import {
  CHECKS,
  checksOf,
  isLogin,
  rowId,
  type PlaceFacts,
  type SecurityCode,
  type SecurityFacts,
  type SecurityLevel,
  type SecuritySide,
} from '@watchlog/security-words';
import { machineryNamespace } from './expected.js';
import { settled } from './incidents.js';
import type { Lists } from './lists/types.js';
import type { ClusterReport, MachineReport, Tries } from './report.js';

export const DAY_MS = 86_400_000;
/** What a key has at most, in bytes: the database's index holds no more than about 2,700. */
export const KEY_MAX = 1000;
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
/**
 * A key as it is stored. It is made of names that whoever runs something chooses: of a longer one
 * its beginning and a hash, so that two stay two and the same one stays itself.
 */
export function keyed(key: string): string {
  if (key.length * 3 <= KEY_MAX || Buffer.byteLength(key) <= KEY_MAX) return key;
  return `${Buffer.from(key)
    .subarray(0, KEY_MAX - 80)
    .toString()}… ${hashOf(key)}`;
}
/** Something new counts as known after this long. */
export const KNOWN_AFTER_DAYS = 7;
/** The agent sends its report again every 10 minutes; one older than this is no look. */
export const STALE_MS = 30 * 60_000;
/** Who was turned away is sent when it changes, and again every hour. */
export const TRIES_STALE_MS = 90 * 60_000;

/**
 * A report as stored: known fields only, without its source and node. `kept` is the newest
 * version of a report that the backend which stored it knew; none was stored before the third.
 */
export type StoredReport = Omit<MachineReport, 'source' | 'node'> & { kept?: number };
export type StoredClusterReport = Omit<ClusterReport, 'source'>;
export type StoredTries = Omit<Tries, 'source' | 'node'>;

export interface Machine {
  node: string;
  /** Why there is no look at it, when there is none: its agent is old, silent, missing… */
  blind: string | null;
  report: StoredReport | null;
  /** Ports a public address connected to in the last 7 days, as they are bound now. */
  visited: ReadonlySet<number>;
  /** When Security first looked at it: its own learning starts there. */
  firstAt: Date;
  /** When its logins, what changes on it and its programs were looked at first; null: not yet. */
  loginsAt: Date | null;
  changesAt: Date | null;
  programsAt: Date | null;
  /** Whether its agent counts the connections of what runs there, and their bytes. */
  flows: 'ok' | 'no-bytes' | 'none';
  /** Who was turned away there; null when it hasn't said. */
  tries: StoredTries | null;
}

/** An application the collector reads: whether it let it in without a login. */
export interface OpenApplication {
  namespace: string;
  workload: string;
  type: string;
  noLogin: boolean;
}

export interface Workload {
  namespace: string;
  kind: string;
  name: string;
  images: string[];
}

/** A finding that is open now, as it is stored. */
export interface OpenFinding {
  code: SecurityCode;
  level: SecurityLevel;
  key: string;
  facts: Record<string, unknown>;
  about: string[];
  firstSeen: Date;
  /** Nobody can say now whether it is still there. */
  unseen?: boolean;
}

/** Something that talks to the outside, as Egress names it. */
export interface Talker {
  /** The server; none for a workload of a cluster or a Compose service. */
  node?: string;
  kind: string;
  name: string;
  namespace?: string;
  project?: string;
  destination: string;
  port: number;
  /** When it began, or was seen first. */
  since: Date;
  /** Connections in ten minutes, or bytes in an hour. */
  n?: number;
  /** Too few for the rule on its own: Egress lists it beside another one that has enough. */
  few?: boolean;
  /** When it was made itself, if that was in the last day. */
  made?: Date;
}

/** What Egress says that Security shows too (network.ts); `off`: its rule is turned off. */
export interface Outward {
  rawIp: Talker[] | 'off';
  uploads: Talker[] | 'off';
  /** Where databases began to connect to in the last days. */
  databases: Talker[];
}

export interface Look {
  side: SecuritySide;
  now: Date;
  machines: Machine[];
  /** The cluster agent's report; null when there is none, with the reason in `clusterBlind`. */
  cluster: StoredClusterReport | null;
  clusterBlind: string | null;
  /** A cluster's workloads with their images, and the Applications in it. */
  workloads: Workload[];
  applications: OpenApplication[];
  systemNamespaces: ReadonlySet<string>;
  /** WatchLog's own: `namespace/kind/name` in a cluster, `node/container` on servers. */
  own: ReadonlySet<string>;
  lists: Lists | null;
  /** When Security first looked at this cluster (null: it never did), and how long it learns. */
  startedAt: Date | null;
  /** The same of the logins, of what changes and of the programs, which came later. */
  loginsAt: Date | null;
  changesAt: Date | null;
  programsAt: Date | null;
  learningDays: number;
  /** What was seen before, by `kind key`: when, and whether it counts as known. */
  seen: ReadonlyMap<string, { firstSeen: Date; known: boolean }>;
  /** Places of images known anywhere in the organisation. */
  knownPlaces: ReadonlySet<string>;
  /** Workloads that were deployed in the last 10 minutes: `kind/namespace/name`, `Container/node/name`. */
  deployed: ReadonlySet<string>;
  /** When a workload (`Deployment shop/api`) or a container (`container api`) was made first. */
  born: ReadonlyMap<string, Date>;
  outward: Outward;
  /** What an Owner or Admin said is theirs, or on purpose (security_expected.about), and when. */
  expected: ReadonlyMap<string, Date>;
  /** The findings that are open, by `code key`. */
  open: ReadonlyMap<string, OpenFinding>;
  /** When somebody got in, while they are inside. */
  inside: Date | null;
  /** What attacks that are over were made of, by `code key`, and when they ended. */
  over: ReadonlyMap<string, Date>;
}

export interface Found {
  code: SecurityCode;
  level: SecurityLevel;
  key: string;
  facts: SecurityFacts;
  /** What "Yes, it's ours" on it covers from then on; empty: it can't be said of this one. */
  about: string[];
  /** It goes on because nobody can say now that it is over. */
  unseen?: boolean;
}

/** What is remembered: ports, places of images, admins, CronJobs that download; of logins the
 * account with its network, how it logs in, and the machines root was on; of programs where one
 * runs that doesn't belong there and what it does (programs.ts), and who talks to a bare address
 * or uploads much (network.ts); and what still stands there of an attack that is over, as a hash. */
export type SeenKind =
  | 'port'
  | 'image'
  | 'admin'
  | 'cronjob'
  | 'login'
  | 'way'
  | 'root'
  | 'program'
  | 'does'
  | 'before'
  | 'wiped'
  | 'talks'
  | 'settled';
export interface SeenNow {
  kind: SeenKind;
  key: string;
  /** Learned: normal from the start. */
  known: boolean;
}

export type State = 'found' | 'fine' | 'blind' | 'learning' | 'none';
export interface Blind {
  why: string;
  /** Where; empty for the cluster as a whole. */
  nodes: string[];
}
export interface CheckState {
  state: State;
  /** Where it couldn't look, whatever it found elsewhere. */
  blind?: Blind[];
  /** The day a learning check begins to say what is new. */
  until?: string;
  /** How many findings are left out because somebody said they are theirs, or on purpose. */
  ours?: number;
}

export interface Judged {
  findings: Found[];
  checks: Record<string, CheckState>;
  seen: SeenNow[];
  /** Machines where everybody who logged in is known: whoever else tried was turned away. */
  sure: string[];
}

/**
 * What is there in the first minutes is where we start from, also with a learning time of 0:
 * nobody knows how long it had been there. Long enough for every node and the cluster agent.
 */
export const FIRST_LOOK_MS = 10 * 60_000;
/** A cluster's nodes come and go: what is done to one in its first hour is how it is set up. */
const NODE_SETUP_MS = 60 * 60_000;

/** When something that was first looked at then has been learned. */
export const learnsUntil = (look: Look, start: Date | null) =>
  new Date((start ?? look.now).getTime() + Math.max(look.learningDays * DAY_MS, FIRST_LOOK_MS));

/**
 * When a machine's own logins or changes have been learned. A server is learned on its own, as
 * its ports are; a node is one of many, set up in its first hour (or less, where learning is
 * shorter than that).
 */
export function machineLearnsUntil(look: Look, start: Date | null, cluster: Date | null): Date {
  const all = learnsUntil(look, cluster);
  const own =
    look.side === 'servers'
      ? learnsUntil(look, start)
      : new Date(
          (start ?? look.now).getTime() +
            Math.max(Math.min(look.learningDays * DAY_MS, NODE_SETUP_MS), FIRST_LOOK_MS),
        );
  return own > all ? own : all;
}

/** A new workload does everything for the first time: its first day is how it is set up. */
export const isYoung = (look: Look, made: Date | undefined) =>
  !!made &&
  look.now.getTime() - made.getTime() <
    Math.max(Math.min(look.learningDays * DAY_MS, DAY_MS), FIRST_LOOK_MS);

/**
 * Whether something new has been there long enough to be normal by now. What came shortly before
 * somebody got in, or since, never is while they are inside.
 */
export const hasStayed = (look: Look, since: number) =>
  (look.inside ?? look.now).getTime() - since >= KNOWN_AFTER_DAYS * DAY_MS;

/** What accepting an open door covers: that door, in that state. */
const purpose = (code: SecurityCode, key: string, facts: SecurityFacts) =>
  `fix ${rowId({ code, facts })} ${key}`;

/** The checks' states and findings, collected machine by machine. */
export class Judge {
  readonly findings: Found[] = [];
  readonly seen: SeenNow[] = [];
  readonly sure: string[] = [];
  private readonly looks = new Map<string, Set<'fine' | 'learning'>>();
  private readonly untils = new Map<string, Date>();
  private readonly blinds = new Map<string, Map<string, Set<string>>>();
  private readonly ours = new Map<string, Set<string>>();
  private readonly here: ReadonlySet<string>;

  constructor(readonly look: Look) {
    this.here = new Set(checksOf(look.side));
  }

  /**
   * A finding. `about` is what somebody can say of it ("Yes, it's ours"); of an open door it is
   * the door itself, and of a missing update nothing. One that was said of is left out, and
   * counted.
   */
  found(
    code: SecurityCode,
    key: string,
    facts: SecurityFacts,
    {
      level = CHECKS[code].level,
      about = [],
      unseen = false,
    }: { level?: SecurityLevel; about?: string[]; unseen?: boolean } = {},
  ): boolean {
    if (!this.here.has(code)) return false;
    const covers = (
      level !== 'fix' ? about : CHECKS[code].area === 'updates' ? [] : [purpose(code, key, facts)]
    ).map(keyed);
    if (this.answered(code, key, covers)) return false;
    if (this.leftover(code, keyed(key), level, facts)) return false;
    this.findings.push({
      code,
      level,
      key: keyed(key),
      facts,
      about: covers,
      ...(unseen ? { unseen } : {}),
    });
    return true;
  }

  /**
   * Whether it is what an attack that is over has left standing: a frozen container, say. That is
   * remembered for as long as it stands there, which can be longer than the attack is.
   */
  private leftover(
    code: SecurityCode,
    key: string,
    level: SecurityLevel,
    facts: SecurityFacts,
  ): boolean {
    const id = `${code} ${key}`;
    const hash = hashOf(id);
    const until = this.look.over.get(id) ?? this.look.seen.get(`settled ${hash}`)?.firstSeen;
    if (!until || !settled({ code, level, facts }, until)) return false;
    if (!isLogin(code)) this.seen.push({ kind: 'settled', key: hash, known: true });
    return true;
  }

  /** Whether somebody has said of all this that it is theirs: it is left out, and counted. */
  answered(code: SecurityCode, key: string, about: string[]): boolean {
    if (about.length === 0 || !about.every((a) => this.look.expected.has(keyed(a)))) return false;
    this.ours.set(code, (this.ours.get(code) ?? new Set()).add(key));
    return true;
  }

  /** The check could look here, and what it looks for was there to look at. */
  looked(code: SecurityCode, as: 'fine' | 'learning' = 'fine', until?: Date) {
    const s = this.looks.get(code) ?? new Set();
    s.add(as);
    this.looks.set(code, s);
    const before = this.untils.get(code);
    if (until && (!before || until > before)) this.untils.set(code, until);
  }

  /** The check looks for what is new, so it learns first: true while it does. */
  learns(code: SecurityCode, until: Date): boolean {
    const learning = this.look.now < until;
    this.looked(code, learning ? 'learning' : 'fine', learning ? until : undefined);
    return learning;
  }

  blind(code: SecurityCode, why: string, node = '') {
    const by = this.blinds.get(code) ?? new Map<string, Set<string>>();
    const nodes = by.get(why) ?? new Set<string>();
    if (node) nodes.add(node);
    by.set(why, nodes);
    this.blinds.set(code, by);
  }

  /**
   * Something that is only a finding while it is new: true when it is new and no longer
   * learning. A first look, the learning days and a deploy that explains it make it known.
   */
  isNew(kind: SeenKind, name: string, learning: boolean, explained = false): Date | null {
    const key = keyed(name);
    const known =
      learning ||
      explained ||
      (kind === 'image' && this.look.knownPlaces.has(key)) ||
      this.knows(kind, key);
    this.seen.push({ kind, key, known });
    return known ? null : (this.look.seen.get(`${kind} ${key}`)?.firstSeen ?? this.look.now);
  }

  /** Was it known before this look, or has it been there for long enough? */
  knows(kind: SeenKind, key: string): boolean {
    const before = this.saw(kind, key);
    return !!before && (before.known || hasStayed(this.look, before.firstSeen.getTime()));
  }

  /** What is remembered of something, from the looks before. */
  saw(kind: SeenKind, key: string) {
    return this.look.seen.get(`${kind} ${keyed(key)}`);
  }

  /** The open finding of a check about one thing. */
  open(code: SecurityCode, key: string): OpenFinding | undefined {
    return this.look.open.get(`${code} ${keyed(key)}`);
  }

  /** The open findings of these checks that this look didn't find again. */
  *missing(codes: readonly SecurityCode[]): Generator<OpenFinding> {
    const now = new Set(this.findings.map((f) => `${f.code} ${f.key}`));
    for (const [id, f] of this.look.open) if (codes.includes(f.code) && !now.has(id)) yield f;
  }

  /**
   * What happened once stays on the page for 7 days, or until somebody answers it, though the
   * agents tell it for a day only. `asNow` says how one is that this look didn't find again.
   */
  keepEvents(
    codes: readonly SecurityCode[],
    asNow: (f: OpenFinding) => { facts: SecurityFacts; unseen?: boolean } = ({ facts }) => ({
      facts,
    }),
  ) {
    const nodes = new Set(this.look.machines.map((m) => m.node));
    for (const f of [...this.missing(codes)]) {
      if (!nodes.has(String(f.facts.node))) continue;
      if (this.look.now.getTime() - f.firstSeen.getTime() >= KNOWN_AFTER_DAYS * DAY_MS) continue;
      const { facts, unseen } = asNow(f);
      this.found(f.code, f.key, facts, { level: f.level, about: f.about, unseen });
    }
  }

  states(): Record<string, CheckState> {
    const out: Record<string, CheckState> = {};
    const found = new Set(this.findings.map((f) => f.code));
    for (const code of checksOf(this.look.side)) {
      const blind = [...(this.blinds.get(code) ?? [])].map(([why, nodes]) => ({
        why,
        nodes: [...nodes].sort(),
      }));
      const looks = this.looks.get(code);
      const state: State = found.has(code)
        ? 'found'
        : blind.length > 0
          ? 'blind'
          : looks?.has('learning')
            ? 'learning'
            : looks
              ? 'fine'
              : 'none';
      const until = this.untils.get(code) ?? learnsUntil(this.look, this.look.startedAt);
      const ours = this.ours.get(code)?.size;
      out[code] = {
        state,
        ...(blind.length > 0 ? { blind } : {}),
        ...(state === 'learning' ? { until: until.toISOString() } : {}),
        ...(ours ? { ours } : {}),
      };
    }
    return out;
  }
}

/** The part of a report, when it could be looked at; else why not ("absent": there is none). */
export const partOf = (r: { looked?: Record<string, string> | null }, part: string) =>
  r.looked?.[part] ?? 'ok';
/** Reasons that don't keep a check from its answer. */
export const usable = (why: string) => why === 'ok' || why === 'sampled';

/** The version of the agents' reports that has the logins and what changed, and the programs'. */
const WITH_LOGINS = 2;
export const WITH_PROGRAMS = 3;
/**
 * A part that came later than Security itself: an older agent says nothing of it, which isn't
 * "fine", and an older backend stored that the agent had looked but not what it saw.
 */
export const newerPart = (
  r: { v: number; kept?: number; looked?: Record<string, string> | null },
  part: string,
  need = WITH_LOGINS,
): string => {
  if (r.v < need) return 'old-agent';
  if ((r.kept ?? WITH_LOGINS) < need) return 'waiting';
  return r.looked?.[part] ?? 'waiting';
};
/** Reasons that keep a check from a part of its answer only. */
export const partial = (why: string) => why === 'partly' || why === 'started' || why === 'busy';

/** Whether anything of a workload or container runs; undefined where that isn't known. */
export function runsNow(look: Look, node: string, where: PlaceFacts): boolean | undefined {
  if (where.namespace !== undefined)
    // Nobody says what runs, or it is the list that is missing.
    return look.workloads.length === 0 ||
      look.clusterBlind === 'silent' ||
      look.clusterBlind === 'no-cluster-agent'
      ? undefined
      : look.workloads.some(
          (w) => w.namespace === where.namespace && w.kind === where.kind && w.name === where.name,
        );
  const r = look.machines.find((m) => m.node === node)?.report;
  if (where.kind !== 'container' || !r || r.off || !usable(partOf(r, 'containers')))
    return undefined;
  return (r.containers ?? []).some((c) => c.name === where.name);
}

/** Whether a namespace is the cluster's own machinery. */
export const systemic = (look: Look, namespace: string) =>
  look.systemNamespaces.has(namespace) || machineryNamespace(namespace);

/** A moment as facts hold it. */
export const iso = (unix: number) => new Date(unix * 1000).toISOString();
