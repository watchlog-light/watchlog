// SPDX-License-Identifier: AGPL-3.0-only
// What changed on a server or node that somebody who got in would change to stay (SPEC §4.20,
// ADR-354): accounts, admin rights, SSH keys, jobs that download, services, libraries and
// modules that load themselves, the system's own programs, settings, the login log and the
// services that watch over it. The agent remembers its machine and says since when something is
// new; here it is weighed: what came while Security was learning is normal, what a package or
// the network brought explains itself, and what every other server has for long isn't news.
import type { SecurityCode, SecurityFacts, SecurityLevel } from '@watchlog/security-words';
import {
  DAY_MS,
  FIRST_LOOK_MS,
  iso,
  KNOWN_AFTER_DAYS,
  learnsUntil,
  machineLearnsUntil,
  newerPart,
  type Judge,
  type Look,
  type Machine,
  type StoredClusterReport,
} from './judge.js';
import type { ReportedChanges } from './report.js';

/** Which part of an agent's look each check needs. */
const PARTS: [part: string, code: SecurityCode][] = [
  ['users', 'user_new'],
  ['admins', 'user_admin'],
  ['keys', 'ssh_key_new'],
  ['cron', 'cron_downloads'],
  ['units', 'service_new'],
  ['preload', 'ld_preload'],
  ['modules', 'kernel_module_new'],
  ['files', 'system_file_replaced'],
  ['sshd', 'sshd_config_changed'],
  ['sudoers', 'sudoers_changed'],
  ['log', 'login_log_emptied'],
  ['guards', 'security_service_stopped'],
  ['dns', 'dns_changed'],
];
/** Strong by itself, or seen as it happens: nothing has to be learned for these. */
const AT_ONCE = new Set<SecurityCode>([
  'ld_preload',
  'system_file_replaced',
  'login_log_emptied',
  'security_service_stopped',
]);

export function changes(j: Judge) {
  const { look } = j;
  const elsewhere = longKnown(look);
  for (const m of look.machines) {
    const r = m.report;
    if (m.blind || !r || r.off) continue;
    const until = machineLearnsUntil(look, m.changesAt, look.changesAt);
    for (const [part, code] of PARTS) {
      const why = newerPart(r, part);
      if (why === 'absent') continue;
      if (why !== 'ok') j.blind(code, why, m.node);
      if (why !== 'ok' && why !== 'partly') continue;
      if (AT_ONCE.has(code)) j.looked(code);
      else j.learns(code, until);
    }
    if (r.changes) one(new Changed(j, m, until, r.os?.id ?? ''), r.changes, elsewhere);
  }
  j.keepEvents(['login_log_emptied']);
}

/** What one machine's agent says is new, weighed. */
class Changed {
  private readonly firstLook: Date;

  constructor(
    readonly j: Judge,
    readonly m: Machine,
    private readonly until: Date,
    readonly os: string,
  ) {
    this.firstLook = new Date((m.changesAt ?? j.look.now).getTime() + FIRST_LOOK_MS);
  }

  /**
   * Since when something odd is new; null when it isn't, or not any more. An agent whose memory
   * went with its pod says nothing is new: what was open before goes on then.
   */
  odd(code: SecurityCode, key: string, since: number | undefined): string | null {
    const open = this.j.open(code, key);
    const at = since ? iso(since) : (open?.facts.since as string | undefined);
    if (!at || new Date(at) < this.until) return null;
    const first = Math.min(open?.firstSeen.getTime() ?? Infinity, Date.parse(at));
    return this.j.look.now.getTime() - first < KNOWN_AFTER_DAYS * DAY_MS ? at : null;
  }

  /**
   * The same of what is a sign of a break-in by itself: only the first look has to be over, and
   * it never becomes normal by staying. What was there at the first look is odd: nobody knows
   * how long it had been there.
   */
  strong(
    code: SecurityCode,
    key: string,
    since: number | undefined,
  ): { level: SecurityLevel; facts: SecurityFacts } {
    const open = this.j.open(code, key);
    if (open?.level === 'break-in')
      return { level: 'break-in', facts: { since: open.facts.since } };
    return since && new Date(since * 1000) >= this.firstLook
      ? { level: 'break-in', facts: { since: iso(since) } }
      : { level: 'odd', facts: { before: true } };
  }

  found(
    code: SecurityCode,
    key: string,
    facts: SecurityFacts,
    about: string[],
    level?: SecurityLevel,
  ) {
    this.j.found(
      code,
      `${this.m.node} ${key}`,
      { node: this.m.node, ...facts },
      { about, ...(level ? { level } : {}) },
    );
  }
}

function one(c: Changed, s: ReportedChanges, elsewhere: Elsewhere) {
  const { node } = c.m;
  /** A name the agent told while the thing was new, also from an agent that no longer does. */
  const named = (code: SecurityCode, id: string, name: string | undefined) =>
    name ?? (c.j.open(code, `${node} ${id}`)?.facts.user as string | undefined) ?? '';

  // Accounts. One that is new and an admin at once is one finding, not two.
  const made = new Map<string, string>();
  for (const u of s.users ?? []) {
    const since = u.pkg ? null : c.odd('user_new', `${node} ${u.id}`, u.since);
    if (since) made.set(named('user_new', u.id, u.name), u.id);
  }
  const told = new Set<string>();
  for (const a of s.admins ?? []) {
    const key = `${node} ${a.id}`;
    const user = named('user_admin', a.id, a.name);
    const id = made.get(user);
    const about = [`right ${key}`, ...(user && id ? [`user ${node} ${id}`] : [])];
    const facts = { user, group: a.group, ...(user && id ? { made: true } : {}) };
    if (a.group === 'uid0') {
      const { level, facts: when } = c.strong('user_admin', key, a.since);
      c.found('user_admin', a.id, { ...facts, ...when }, about, level);
      told.add(user);
      continue;
    }
    const since = c.odd('user_admin', key, a.since);
    if (!since) continue;
    c.found('user_admin', a.id, { ...facts, since }, about);
    told.add(user);
  }
  for (const u of s.users ?? []) {
    const key = `${node} ${u.id}`;
    const since = u.pkg ? null : c.odd('user_new', key, u.since);
    const user = named('user_new', u.id, u.name);
    if (since && !told.has(user)) c.found('user_new', u.id, { user, since }, [`user ${key}`]);
  }

  for (const k of s.keys ?? []) {
    const key = `${node} ${k.id}`;
    const since = c.odd('ssh_key_new', key, k.since);
    if (!since || elsewhere.has('sshkey', k.print, node)) continue;
    const before = c.j.open('ssh_key_new', key)?.facts;
    const file = k.file ?? (before?.file as string | undefined);
    c.found(
      'ssh_key_new',
      k.id,
      {
        user: named('ssh_key_new', k.id, k.name),
        type: k.type,
        print: k.print,
        line: k.line,
        ...(file ? { file } : {}),
        ...(k.root ? { root: true } : {}),
        since,
      },
      [`sshkey ${k.print}`],
    );
  }

  for (const job of s.jobs ?? []) {
    const key = `${node} ${job.id}`;
    const facts = { name: job.name, file: job.source, how: job.how };
    if (job.how === 'runs' || job.how === 'temp') {
      const { level, facts: when } = c.strong('cron_downloads', key, job.since);
      c.found('cron_downloads', job.id, { ...facts, ...when }, [`cron ${key}`], level);
      continue;
    }
    const since = c.odd('cron_downloads', key, job.since);
    if (since) c.found('cron_downloads', job.id, { ...facts, since }, [`cron ${key}`]);
  }

  for (const u of s.units ?? []) {
    const what = unitKey(u);
    const since = c.odd('service_new', `${node} ${u.name}`, u.since);
    if (since && !elsewhere.has('unit', what, node))
      c.found('service_new', u.name, { name: u.name, ...(u.how ? { how: u.how } : {}), since }, [
        `unit ${what}`,
      ]);
  }

  if (s.preload) {
    const { id, file, known, since } = s.preload;
    const about = [`preload ${node} ${id}`];
    if (known) {
      const at = c.odd('ld_preload', `${node} ${id}`, since);
      if (at) c.found('ld_preload', id, { file, known, since: at }, about, 'odd');
    } else {
      const { level, facts } = c.strong('ld_preload', `${node} ${id}`, since);
      c.found('ld_preload', id, { file, ...facts }, about, level);
    }
  }

  for (const mod of s.modules ?? []) {
    const since = c.odd('kernel_module_new', `${node} ${mod.name}`, mod.since);
    if (since && !elsewhere.has('module', mod.name, node))
      c.found('kernel_module_new', mod.name, { name: mod.name, since }, [`module ${mod.name}`]);
  }

  for (const f of s.files ?? []) {
    const key = `${node} ${f.id}`;
    const { level, facts } = c.strong('system_file_replaced', key, f.watched ? f.since : undefined);
    c.found(
      'system_file_replaced',
      f.id,
      { file: f.file, package: f.package, os: c.os, ...facts },
      [`file ${key}`],
      level,
    );
  }

  if (s.ssh && !s.ssh.pkg) {
    const since = c.odd('sshd_config_changed', `${node} ${s.ssh.id}`, s.ssh.since);
    const before = c.j.open('sshd_config_changed', `${node} ${s.ssh.id}`)?.facts;
    const moved = s.ssh.moved ?? (before?.moved as string[] | undefined) ?? [];
    if (since)
      c.found('sshd_config_changed', s.ssh.id, { moved, os: c.os, since }, [
        `sshd ${node} ${s.ssh.id}`,
      ]);
  }
  if (s.sudo && !s.sudo.pkg) {
    const { id, n, free, was } = s.sudo;
    const since = c.odd('sudoers_changed', `${node} ${id}`, s.sudo.since);
    if (since)
      c.found('sudoers_changed', id, { n, free, ...(was ? { was } : {}), since }, [
        `sudoers ${node} ${id}`,
      ]);
  }
  if (s.dns && !s.dns.given) {
    const { id, servers } = s.dns;
    const since = c.odd('dns_changed', `${node} ${id}`, s.dns.since);
    if (since) c.found('dns_changed', id, { servers: servers ?? [], since }, [`dns ${node} ${id}`]);
  }

  const now = c.j.look.now.getTime();
  const lately = (at: number) => now - at * 1000 < KNOWN_AFTER_DAYS * DAY_MS;
  for (const w of s.wiped ?? [])
    if (lately(w.at))
      c.found('login_log_emptied', `${w.file} ${w.at}`, { file: w.file, at: iso(w.at) }, [
        `wiped ${node} ${w.file} ${w.at}`,
      ]);
  for (const g of s.guards?.stopped ?? [])
    if (lately(g.at))
      c.found('security_service_stopped', g.name, { name: g.name, at: iso(g.at) }, [
        `guard ${node} ${g.name} ${g.at}`,
      ]);
}

const unitKey = (u: { name: string; how?: string }) => (u.how ? `${u.name} ${u.how}` : u.name);

/** What other machines have had for as long as something new stays new. */
interface Elsewhere {
  has(kind: 'sshkey' | 'unit' | 'module', key: string, but: string): boolean;
}

function longKnown(look: Look): Elsewhere {
  const nodes = new Map<string, Set<string>>();
  const long = Math.max(look.learningDays, 1) * DAY_MS;
  for (const m of look.machines) {
    const s = m.report?.changes;
    // A machine that has only just been looked at says nothing about how long it had something.
    if (!s || !m.changesAt || look.now.getTime() - m.changesAt.getTime() < long) continue;
    const add = (kind: string, key: string, since: number | undefined) => {
      if (since && look.now.getTime() - since * 1000 < KNOWN_AFTER_DAYS * DAY_MS) return;
      const id = `${kind} ${key}`;
      nodes.set(id, (nodes.get(id) ?? new Set()).add(m.node));
    };
    for (const k of s.keys ?? []) add('sshkey', k.print, k.since);
    for (const u of s.units ?? []) add('unit', unitKey(u), u.since);
    for (const mod of s.modules ?? []) add('module', mod.name, mod.since);
  }
  return {
    has: (kind, key, but) => [...(nodes.get(`${kind} ${key}`) ?? [])].some((node) => node !== but),
  };
}

/** A cluster's CronJobs that download something: always odd, and new or not by our own memory. */
export function cronJobs(
  j: Judge,
  r: StoredClusterReport,
  systemic: (look: Look, namespace: string) => boolean,
) {
  const part = newerPart(r, 'cronjobs');
  if (part !== 'ok') return j.blind('cron_downloads', part);
  const learning = j.learns('cron_downloads', learnsUntil(j.look, j.look.changesAt));
  for (const c of r.cronJobs ?? []) {
    if (systemic(j.look, c.namespace)) continue;
    const key = `${c.namespace}/${c.name} ${c.how}`;
    const since = j.isNew('cronjob', key, learning);
    if (since)
      j.found(
        'cron_downloads',
        key,
        { namespace: c.namespace, name: c.name, how: c.how, since: since.toISOString() },
        { level: 'odd', about: [`cronjob ${key}`] },
      );
  }
}
