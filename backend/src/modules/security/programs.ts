// SPDX-License-Identifier: AGPL-3.0-only
// What programs do on a server or node (SPEC §4.20, ADR-355). The agent tells only of programs
// that are out of place, or that did what few may do. Here it is weighed: whether it was there
// before anybody looked, whether this service or workload always does it, whether somebody did it
// in an ordinary login, and whether more than one sign speaks for a break-in. A name alone never
// does.
import {
  DEEDS,
  type SecurityCode,
  type SecurityFacts,
  type SecurityLevel,
} from '@watchlog/security-words';
import { isPublicAddress, networkOf } from './address.js';
import {
  DAY_MS,
  FIRST_LOOK_MS,
  iso,
  machineLearnsUntil,
  newerPart,
  partial,
  partOf,
  systemic,
  WITH_PROGRAMS,
  type Judge,
  type Machine,
  type SeenKind,
  type StoredReport,
} from './judge.js';
import type { Place, Program, ReportedContainer } from './report.js';

interface Need {
  code: SecurityCode;
  /** The part of the agent's look it is made of. */
  part: string;
  /** Without the kernel's help the agent reads the process list once a minute; that will do. */
  sweep?: true;
  /** It looks for what is new. */
  learns?: true;
  /** Only containers can do it. */
  boxed?: true;
}
const NEEDS: Need[] = [
  { code: 'run_from_tmp', part: 'programs', sweep: true, learns: true },
  { code: 'run_deleted', part: 'programs', sweep: true, learns: true },
  { code: 'run_memory_only', part: 'programs', sweep: true },
  { code: 'mining', part: 'programs', sweep: true },
  { code: 'server_shell', part: 'programs', learns: true },
  { code: 'fake_kernel_name', part: 'programs', sweep: true },
  { code: 'reverse_shell', part: 'programs' },
  { code: 'exec_not_in_image', part: 'programs', learns: true, boxed: true },
  { code: 'container_shell', part: 'programs', learns: true, boxed: true },
  { code: 'scan_tool', part: 'programs', learns: true },
  { code: 'process_hidden', part: 'hidden' },
  { code: 'secrets_read', part: 'reads', learns: true },
  { code: 'logs_wiped', part: 'wipes', learns: true },
  { code: 'mining_pool', part: 'pools' },
  { code: 'tor', part: 'tor', learns: true },
  { code: 'attacking_others', part: 'programs' },
  { code: 'cloud_keys', part: 'programs', learns: true, boxed: true },
  { code: 'container_escape', part: 'escapes', boxed: true },
];

/** The logs of who logged in, and of what they did: whoever empties one hides something. */
const LOGIN_LOGS = new Set([
  'auth.log',
  'secure',
  'wtmp',
  'btmp',
  'lastlog',
  'faillog',
  'audit.log',
  'journal',
]);

/** Why a check couldn't look at a machine; "ok" when it could. */
function whyNot(r: StoredReport, need: Need): string {
  const programs = newerPart(r, 'programs', WITH_PROGRAMS);
  if (need.part === 'programs')
    return programs === 'swept' ? (need.sweep ? 'ok' : 'no-ebpf') : programs;
  // The kernel's own list can be read with its help only, and then the agent says so.
  if (need.part === 'hidden' && !r.looked?.hidden)
    return programs === 'swept' ? 'no-ebpf' : programs === 'ok' ? 'waiting' : programs;
  const why = newerPart(r, need.part, WITH_PROGRAMS);
  return why === 'list-missing' ? 'no-network-list' : why;
}

export function programs(j: Judge) {
  const { look } = j;
  const strangers = strangeLogins(j);
  for (const m of look.machines) {
    const r = m.report;
    if (m.blind || !r || r.off) continue;
    const until = machineLearnsUntil(look, m.programsAt, look.programsAt);
    const boxes = look.side === 'kubernetes' || partOf(r, 'containers') !== 'absent';
    for (const need of NEEDS) {
      if (need.boxed && !boxes) continue;
      const why = whyNot(r, need);
      if (why !== 'ok') j.blind(need.code, why, m.node);
      if (why !== 'ok' && !partial(why)) continue;
      if (need.learns) j.learns(need.code, until);
      else j.looked(need.code);
    }
    const w = new Weighed(j, m, r, look.now < until, strangers);
    // The one that runs first, then the oldest: of equal ones it is always the same that is told.
    const all = [...(r.programs ?? [])].sort(
      (a, b) =>
        Number(!!a.ended) - Number(!!b.ended) || a.since - b.since || a.path.localeCompare(b.path),
    );
    for (const p of all) w.one(p, all);
  }
  const told = new Set(
    look.machines
      .filter((m) => !m.blind && m.report && !m.report.off)
      .filter((m) => newerPart(m.report!, 'programs', WITH_PROGRAMS) === 'ok')
      .map((m) => m.node),
  );
  j.keepEvents(DEEDS, (node) => told.has(node));
}

/** Logins that are findings: what is started in one of them isn't an administrator's work. */
function strangeLogins(j: Judge): ReadonlySet<string> {
  const out = new Set<string>();
  for (const f of j.findings)
    if (f.code.startsWith('login_') && typeof f.facts.addr === 'string')
      out.add(`${String(f.facts.user)} ${networkOf(f.facts.addr)}`);
  return out;
}

const has = (p: Program, is: string) => (p.is ?? []).includes(is);
const talksTo = (p: Program, what: string) => (p.to ?? []).some((t) => t.what === what);
const all = (signs: (string | false | undefined | null)[]) => signs.filter((s): s is string => !!s);
/** An address of the internet it is or was connected to. */
const outside = (p: Program) =>
  (p.to ?? []).some((t) => t.what !== 'cloud' && isPublicAddress(t.addr)) ||
  (!!p.tied && isPublicAddress(p.tied.addr));

/** One machine's programs, weighed. */
class Weighed {
  /** What ran before this had been running: nobody knows since when. */
  private readonly firstLook: number;
  private readonly boxes: ReadonlyMap<string, ReportedContainer>;

  constructor(
    readonly j: Judge,
    readonly m: Machine,
    private readonly r: StoredReport,
    private readonly learning: boolean,
    private readonly strangers: ReadonlySet<string>,
  ) {
    // A node that joins brings nothing of its own: a cluster is looked at as one.
    const start = j.look.side === 'servers' ? m.programsAt : j.look.programsAt;
    this.firstLook = (start ?? j.look.now).getTime() + FIRST_LOOK_MS;
    this.boxes = new Map((r.containers ?? []).map((c) => [c.name, c]));
  }

  one(p: Program, others: Program[]) {
    if (this.own(p.where)) return;
    const thing = this.thing(p.where);
    const shape = shapeOf(p.path);
    const name = `${thing} ${shape || 'memory'}`;
    this.file(p, others, name);
    this.false(p, name);
    this.shells(p, thing, shape);
    this.talk(p, thing, name);
    for (const d of p.did ?? []) this.did(p, d, thing, shape);
  }

  // ------------------------------------------------------------------ where its file is

  /** 23, 24 and 30: one answer covers all three, for this program there. */
  private file(p: Program, others: Program[], name: string) {
    const temp = has(p, 'temp');
    const codes: SecurityCode[] = [];
    if (temp) codes.push('run_from_tmp');
    if (has(p, 'gone')) codes.push('run_deleted');
    if (has(p, 'new') && !temp && !this.machinery(p.where)) codes.push('exec_not_in_image');
    if (codes.length === 0) return;
    const before = this.before(p, name);
    const signs = this.signs(p, others);
    for (const code of codes) {
      const strong =
        code === 'run_deleted'
          ? temp && !this.ordinary(p)
          : outside(p) && (temp ? signs : signs.filter((s) => s === 'shell')).length > 0;
      const about = [`program ${name}`];
      if (this.stays(code, p) || (strong && !before)) {
        this.state(code, p, signs.length > 0 ? { signs } : {}, about, 'break-in');
        continue;
      }
      // An odd program that is over isn't worth a question; a break-in is told a day longer.
      if (p.ended) continue;
      if (strong) {
        this.state(code, p, { before: true }, about, 'odd');
        continue;
      }
      const usual = this.learning || (code === 'exec_not_in_image' && this.young(p.where));
      if (this.isNew('program', name, usual || this.deployed(p.where)))
        this.state(code, p, {}, about, 'odd');
    }
  }

  /** What speaks against a program in a temporary folder that talks to the outside. */
  private signs(p: Program, others: Program[]): string[] {
    const { from } = p;
    return all([
      has(p, 'dot') && 'dot',
      p.path.startsWith('/dev/shm/') && 'shm',
      has(p, 'gone') && 'gone',
      (from?.job || from?.unit) && 'job',
      talksTo(p, 'pool') && 'pool',
      talksTo(p, 'tor') && 'tor',
      this.byServersShell(p, others) && 'shell',
      !!from?.user && !this.ordinary(p) && 'login',
    ]);
  }

  /** Whether a shell that a web server or database had just started is what started it. */
  private byServersShell(p: Program, others: Program[]): boolean {
    return (
      !!p.by &&
      others.some(
        (s) =>
          has(s, 'server') &&
          whereOf(s.where) === whereOf(p.where) &&
          s.path.endsWith(`/${p.by}`) &&
          s.since <= p.since &&
          (!s.ended || s.ended >= p.since) &&
          this.j.findings.some((f) => f.code === 'server_shell' && f.key === this.shellKey(s)),
      )
    );
  }

  /** It ran before anybody looked, or did then: a new start of it isn't news. */
  private before(p: Program, name: string): boolean {
    const key = this.j.look.side === 'servers' ? `${this.m.node} ${name}` : name;
    const was = p.since * 1000 < this.firstLook;
    if (was || this.j.look.seen.has(`before ${key}`)) this.j.isNew('before', key, true);
    return was || this.j.look.seen.has(`before ${key}`);
  }

  // ------------------------------------------------------------------ what it pretends to be

  /** 25, 26, 28 and 33: what no ordinary program is, whenever it began. */
  private false(p: Program, name: string) {
    if (has(p, 'memory')) {
      // A container runtime runs a copy of itself from memory, for a moment.
      const about = `${name} by ${p.by ?? ''}`.trimEnd();
      if (!has(p, 'runtime')) this.state('run_memory_only', p, {}, [`program ${about}`]);
      else if (!p.ended && this.isNew('program', about))
        this.state('run_memory_only', p, {}, [`program ${about}`], 'odd');
    }
    const signs = all([talksTo(p, 'pool') && 'pool', has(p, 'miner') && 'miner', p.hot && 'hot']);
    if (signs.length >= 2) this.state('mining', p, { signs }, [`does mine ${name}`]);
    if (has(p, 'kernel')) this.state('fake_kernel_name', p, {}, [`does pretend ${name}`]);
    if (has(p, 'hidden')) this.state('process_hidden', p, {}, [`does hide ${name}`]);
  }

  // ------------------------------------------------------------------ shells and tools

  private shells(p: Program, thing: string, shape: string) {
    // 29. Tied to an address of the internet it is a break-in, however short it was.
    if (p.tied) {
      const { addr } = p.tied;
      const about = `tied ${thing} ${addr}`;
      const key = `${this.at(p)} ${addr}`;
      if (isPublicAddress(addr)) this.event('reverse_shell', key, p, p.since, {}, `does ${about}`);
      else if (this.isNew('does', about))
        this.event('reverse_shell', key, p, p.since, {}, `does ${about}`, 'odd');
    }
    // 27. A person who runs a script in a login isn't a web server.
    if (has(p, 'server') && p.where.kind !== 'login' && !this.machinery(p.where)) {
      const about = `shell ${thing} ${p.by ?? ''}`.trimEnd();
      if (this.isNew('does', about, this.learning || this.young(p.where)))
        this.event('server_shell', this.shellKey(p), p, p.since, {}, `does ${about}`);
    }
    // 31. Through a port that takes orders from anyone it is a break-in.
    if (has(p, 'console')) {
      const { addr, port } = p.from ?? {};
      if (addr && port && isPublicAddress(addr))
        this.event(
          'container_shell',
          `${this.at(p)} ${addr}`,
          p,
          p.since,
          { used: true },
          `door ${this.m.node} ${networkOf(addr)}`,
          'break-in',
        );
      else if (
        !this.machinery(p.where) &&
        this.isNew('does', `console ${thing}`, this.learning || this.young(p.where))
      )
        this.event('container_shell', this.at(p), p, p.since, {}, `does console ${thing}`);
    }
    // 32.
    if (has(p, 'scanner') && this.isNew('program', `${thing} ${shape}`))
      this.event(
        'scan_tool',
        `${this.at(p)} ${shape}`,
        p,
        p.since,
        {},
        `program ${thing} ${shape}`,
      );
  }

  private shellKey(p: Program) {
    return `${this.at(p)} ${p.by ?? ''}`.trimEnd();
  }

  // ------------------------------------------------------------------ whom it talks to

  private talk(p: Program, thing: string, name: string) {
    // 46.
    if (talksTo(p, 'pool')) this.state('mining_pool', p, {}, [`does mine ${name}`]);
    // 47.
    if (talksTo(p, 'tor') && !p.ended && this.isNew('does', `tor ${name}`))
      this.state('tor', p, {}, [`does tor ${name}`]);
    // 53. The cluster's own drivers get their rights this way.
    if (talksTo(p, 'cloud') && this.boxed(p.where) && !this.machinery(p.where)) {
      const about = `cloud ${thing}`;
      if (this.isNew('does', about, this.learning || this.young(p.where)))
        this.event('cloud_keys', this.at(p), p, this.firstTo(p, 'cloud'), {}, `does ${about}`);
    }
  }

  private firstTo(p: Program, what: string) {
    return Math.min(...(p.to ?? []).filter((t) => t.what === what).map((t) => t.at));
  }

  // ------------------------------------------------------------------ what it did

  private did(p: Program, d: NonNullable<Program['did']>[number], thing: string, shape: string) {
    const what = `${thing} ${shape || 'memory'}`;
    const key = `${this.at(p)} ${shape}`.trimEnd();
    switch (d.what) {
      // 34. An administrator reads what they like; one who isn't known doesn't.
      case 'read': {
        if (this.machinery(p.where) || this.ordinary(p)) return;
        const about = `read ${what} ${d.file ?? ''}`;
        const young = d.file === 'token' && this.young(p.where);
        if (this.isNew('does', about, this.learning || young))
          this.event(
            'secrets_read',
            `${key} ${d.file}`,
            p,
            d.at,
            { file: d.file },
            `does ${about}`,
          );
        return;
      }
      // 35.
      case 'wipe': {
        const about = `wipe ${what} ${d.file ?? ''}`;
        this.j.isNew('wiped', `${this.m.node} ${d.file} ${d.at}`, true);
        const login = LOGIN_LOGS.has(d.file ?? '');
        if (!login && (this.ordinary(p) || !this.isNew('does', about))) return;
        this.event('logs_wiped', `${key} ${d.file}`, p, d.at, { file: d.file }, `does ${about}`);
        return;
      }
      // 58. What has the whole machine's power anyway doesn't have to break out.
      case 'leave': {
        if (!this.boxed(p.where) || this.machinery(p.where)) return;
        const about = `leave ${what}`;
        if (this.powerful(p.where) === false)
          this.event('container_escape', key, p, d.at, {}, `does ${about}`);
        else if (this.isNew('does', about, this.learning || this.young(p.where)))
          this.event('container_escape', key, p, d.at, { powerful: true }, `does ${about}`, 'odd');
        return;
      }
      // 50.
      case 'scan': {
        const facts = { port: d.port, n: d.n };
        this.event(
          'attacking_others',
          `${key} ${d.port}`,
          p,
          d.at,
          facts,
          `does scan ${what} ${d.port}`,
        );
      }
    }
  }

  // ------------------------------------------------------------------ findings

  /** What holds while the program runs, and is told a day longer when it is a break-in. */
  private state(
    code: SecurityCode,
    p: Program,
    extra: SecurityFacts,
    about: string[],
    level?: SecurityLevel,
  ) {
    this.j.found(
      code,
      this.keyOf(p),
      { ...this.facts(p), ...extra },
      { about, ...(level ? { level } : {}) },
    );
  }

  /** What happened: its first time stays, though it may happen again. */
  private event(
    code: SecurityCode,
    key: string,
    p: Program,
    at: number,
    extra: SecurityFacts,
    about: string,
    level?: SecurityLevel,
  ) {
    // "It wasn't us, and it's dealt with": this one is over, whatever comes later is new.
    const past = `past ${code} ${key} ${at}`;
    if (this.j.answered(code, key, [past])) return;
    const first = this.j.open(code, key)?.facts.at as string | undefined;
    this.j.found(
      code,
      key,
      { ...this.facts(p), ...extra, at: first ?? iso(at) },
      { about: [past, about], ...(level ? { level } : {}) },
    );
  }

  /** A break-in doesn't become less because the connection that showed it is closed. */
  private stays(code: SecurityCode, p: Program) {
    return this.j.open(code, this.keyOf(p))?.level === 'break-in';
  }

  private isNew(kind: SeenKind, key: string, usual = this.learning) {
    return !!this.j.isNew(kind, key, usual);
  }

  private facts(p: Program): SecurityFacts {
    const box = p.where.kind === 'container' ? this.boxes.get(p.where.name ?? '') : undefined;
    const to = (p.to ?? []).map((t) => ({ ...t, at: iso(t.at) }));
    return {
      node: this.m.node,
      ...p.where,
      ...(box?.image ? { image: box.image } : {}),
      ...(box?.paused ? { paused: true } : {}),
      ...(this.boxed(p.where) && this.powerful(p.where) ? { power: true } : {}),
      ...(this.born(p.where) ? { made: this.born(p.where)!.toISOString() } : {}),
      path: p.path,
      since: iso(p.since),
      ...(p.ended ? { ended: iso(p.ended) } : {}),
      ...(p.by ? { by: p.by } : {}),
      ...(p.of ? { of: p.of } : {}),
      ...(p.root ? { root: true } : {}),
      ...(p.from ? { from: p.from } : {}),
      ...(p.cpu ? { cpu: p.cpu } : {}),
      ...(p.hot ? { hot: true } : {}),
      ...(p.tied ? { tied: p.tied } : {}),
      ...(to.length > 0 ? { to } : {}),
    };
  }

  /** The place as a finding names it, and the program there. */
  private at = (p: Program) => `${this.m.node} ${whereOf(p.where)}`;
  private keyOf = (p: Program) => `${this.at(p)} ${shapeOf(p.path) || 'memory'}`;

  // ------------------------------------------------------------------ where it runs

  /** What runs there, by a name that stays the same when it is started again. */
  private thing(where: Place): string {
    if (where.kind !== 'container') return whereOf(where, shapeOf);
    const box = this.boxes.get(where.name ?? '');
    const project = where.project ?? box?.project;
    if (project) return `container ${project}/${shapeOf(where.name ?? '')}`;
    // One without a name of its own gets another one each time.
    return box?.image ? `image ${box.image}` : `container ${shapeOf(where.name ?? '')}`;
  }

  private boxed = (where: Place) => where.kind === 'container' || where.namespace !== undefined;
  private machinery = (where: Place) =>
    where.namespace !== undefined && systemic(this.j.look, where.namespace);
  private own = (where: Place) =>
    this.j.look.own.has(
      where.namespace !== undefined
        ? `${where.namespace}/${where.kind}/${where.name}`
        : `${this.m.node}/${where.name}`,
    ) && this.boxed(where);

  /** When a container or workload was made, if that was in the last day. */
  private born = (where: Place) =>
    this.boxed(where) ? this.j.look.born.get(whereOf(where)) : undefined;

  /** A new workload does everything for the first time: its first day is how it is. */
  private young(where: Place): boolean {
    const { look } = this.j;
    if (!this.boxed(where)) return false;
    // Not one that somebody made from outside.
    const maker = where.namespace === undefined && this.boxes.get(where.name ?? '')?.from?.addr;
    if (maker && isPublicAddress(maker)) return false;
    const born = this.born(where);
    const day = Math.max(Math.min(look.learningDays * DAY_MS, DAY_MS), FIRST_LOOK_MS);
    return !!born && look.now.getTime() - born.getTime() < day;
  }

  private deployed = (where: Place) =>
    this.j.look.deployed.has(
      where.namespace !== undefined
        ? `${where.kind}/${where.namespace}/${where.name}`
        : `Container/${this.m.node}/${where.name}`,
    ) && this.boxed(where);

  /** Whether a container has the whole machine's power; undefined when that isn't known. */
  private powerful(where: Place): boolean | undefined {
    if (where.namespace === undefined) {
      const box = this.boxes.get(where.name ?? '');
      return box && !!box.privileged;
    }
    const { cluster, workloads } = this.j.look;
    const same = (w: { namespace: string; kind: string; name: string }) =>
      w.namespace === where.namespace && w.kind === where.kind && w.name === where.name;
    if (!cluster || cluster.off || !workloads.some(same)) return undefined;
    return !!cluster.workloads?.find(same)?.privileged?.length;
  }

  /** Whether somebody did it in a login that is nobody's news. */
  private ordinary(p: Program): boolean {
    const { user, addr } = p.from ?? {};
    if (user && addr) return !this.strangers.has(`${user} ${networkOf(addr)}`);
    return p.where.kind === 'login';
  }
}

/** A place in words: "service nginx.service", "Deployment shop/api", "login". */
export function whereOf(where: Place, name: (n: string) => string = (n) => n): string {
  const its = name(where.name ?? '');
  const full = where.namespace !== undefined ? `${where.namespace}/${its}` : its;
  return `${where.kind} ${full}`.trimEnd();
}

/** A word of a path that is another one each time: numbers, and letters at random. */
function changing(word: string): string {
  const turns = (word.match(/[a-z](?=\d)|\d(?=[a-z])/gi) ?? []).length;
  if (turns > 1) return '*';
  if (/\d/.test(word)) return word.replace(/\d+/, '*');
  const capitals = (word.match(/[a-z](?=[A-Z])/g) ?? []).length;
  return capitals >= 2 && capitals / word.length >= 0.2 ? '*' : word;
}
/** A path or a name with what changes left out: `/tmp/go-build*\/b*\/exe/main`. */
export const shapeOf = (path: string) =>
  path
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '*')
    .replace(/\btmp\.[A-Za-z0-9]{6,}/g, 'tmp.*')
    .replace(/[A-Za-z0-9]+/g, changing);
