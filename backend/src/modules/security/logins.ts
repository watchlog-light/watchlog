// SPDX-License-Identifier: AGPL-3.0-only
// Who gets in at SSH (SPEC §4.20, ADR-353): the logins that worked, against what is usual for
// the account, and how many were turned away. Networks are learned for the whole fleet or
// cluster: somebody known on one server is known on the next. One login is one finding, the most
// serious of what is odd about it.
import type { SecurityCode, SecurityFacts } from '@watchlog/security-words';
import { isLoopback, isPublicAddress, networkOf } from './address.js';
import {
  hasStayed,
  iso,
  learnsUntil,
  machineLearnsUntil,
  newerPart,
  type Judge,
  type Machine,
  type StoredReport,
} from './judge.js';
import type { ReportedLogin } from './report.js';

/** From how many wrong passwords on a login after them is a sign of a break-in. */
const WRONG = 10;
/** The same while it learns, when nobody's network is known yet: a slip of the hand isn't it. */
const WRONG_LEARNING = 100;
/** Fewer tries than this in a day aren't worth a line. */
const GUESSING = 20;

/** What a login is: it happened once, and stays on the page until it is answered. */
const EVENTS = [
  'login_after_guessing',
  'login_new_network',
  'login_root',
  'login_password_unusual',
] as const satisfies SecurityCode[];

interface Seen {
  m: Machine;
  l: ReportedLogin;
  net: string;
  /** Its server is still learned, or the whole fleet is. */
  learning: boolean;
}

export function logins(j: Judge) {
  const { look } = j;
  const all: Seen[] = [];
  const guessed: { m: Machine; r: StoredReport; learning: boolean }[] = [];
  const learningAll = look.now < learnsUntil(look, look.loginsAt);
  for (const m of look.machines) {
    const r = m.report;
    if (m.blind || !r || r.off) continue;
    const part = newerPart(r, 'logins');
    // No SSH there: nobody can come in by it.
    if (part === 'absent') continue;
    if (part !== 'ok') {
      for (const code of [...EVENTS, 'login_guessing'] as const) j.blind(code, part, m.node);
      continue;
    }
    const until = machineLearnsUntil(look, m.loginsAt, look.loginsAt);
    const learning = look.now < until;
    j.looked('login_after_guessing');
    for (const code of EVENTS) if (code !== 'login_after_guessing') j.learns(code, until);
    guessed.push({ m, r, learning });
    for (const l of r.logins ?? [])
      if (!isLoopback(l.addr)) all.push({ m, l, net: networkOf(l.addr), learning });
  }
  all.sort((a, b) => a.l.first - b.l.first);

  /** Whether an account's network counts as its own by now. */
  const known = (user: string, net: string) => {
    const before = look.seen.get(`login ${user} ${net}`);
    return !!before && (before.known || hasStayed(look, before.firstSeen.getTime()));
  };
  const ours = (user: string, net: string) =>
    known(user, net) || look.expected.has(`login ${user} ${net}`);

  // First the ones that got in by guessing: their network is never learned.
  const bad = new Set<string>();
  for (const f of look.open.values())
    if (f.code === 'login_after_guessing' && f.level === 'break-in')
      bad.add(`${String(f.facts.user)} ${networkOf(String(f.facts.addr))}`);
  const others: Seen[] = [];
  for (const x of all) {
    const { m, l, net, learning } = x;
    if (l.way !== 'password' || (l.wrong ?? 0) < (learning ? WRONG_LEARNING : WRONG)) {
      others.push(x);
      continue;
    }
    // From the office's own network it is somebody who forgot the password.
    const stranger = isPublicAddress(l.addr) && !ours(l.user, net);
    if (stranger) bad.add(`${l.user} ${net}`);
    const key = `${m.node} ${l.user} ${l.addr}`;
    const once = `guessed ${key} ${l.last}`;
    // "It wasn't us, and it's dealt with": this one is over, and its network stays a stranger's.
    if (j.answered('login_after_guessing', key, [once])) continue;
    j.found(
      'login_after_guessing',
      key,
      { ...factsOf(m, l), wrong: l.wrong, at: iso(l.last) },
      { level: stranger ? 'break-in' : 'odd', about: [once, `login ${l.user} ${net}`] },
    );
  }

  /** Where each account came from, since when; and the networks somebody usually comes from. */
  const cameFrom = new Map<string, Map<string, number>>();
  const networks = new Set<string>();
  for (const [key, s] of look.seen) {
    if (!key.startsWith('login ')) continue;
    // "login ana 203.0.0.0/16": a name may hold a space, a network never does.
    const user = key.slice('login '.length, key.lastIndexOf(' '));
    const net = key.slice(key.lastIndexOf(' ') + 1);
    cameFrom.set(user, (cameFrom.get(user) ?? new Map()).set(net, s.firstSeen.getTime()));
    if (s.known) networks.add(net);
  }
  /** Whether the account came from another network before it came from this one. */
  const cameElsewhere = (user: string, net: string) => {
    const its = cameFrom.get(user) ?? new Map<string, number>();
    const since = its.get(net) ?? Infinity;
    return [...its].some(([other, first]) => other !== net && first < since);
  };
  for (const { m, l, net, learning } of others) {
    const id = `${l.user} ${net}`;
    // The same stranger once more, or what somebody has dealt with.
    if (bad.has(id)) continue;
    const dealt = look.expected.get(`bad ${id}`);
    if (dealt && dealt.getTime() >= l.last * 1000) continue;
    const newNetwork = j.isNew('login', id, learningAll);
    const usualKey = look.seen.get(`way ${l.user} key`)?.known;
    const newWay = j.isNew('way', `${l.user} ${l.way}`, learningAll);
    if (l.user === 'root') {
      const newMachine = j.isNew('root', m.node, learning);
      const about = [
        ...(newNetwork ? [`login ${id}`] : []),
        ...(newMachine ? [`root ${m.node}`] : []),
      ];
      if (about.length > 0) {
        if (!learning) event(j, 'login_root', `${m.node} ${net}`, m, l, about);
        continue;
      }
    } else if (newNetwork && !learning) {
      // Somebody new in the team who comes from where the others do is no news.
      if (cameElsewhere(l.user, net) || !networks.has(net)) {
        event(j, 'login_new_network', `${m.node} ${id}`, m, l, [`login ${id}`]);
        continue;
      }
    }
    if (l.way === 'password' && usualKey && newWay && !learning)
      event(j, 'login_password_unusual', `${m.node} ${l.user}`, m, l, [`way ${l.user} password`]);
  }
  j.keepEvents(EVENTS);

  for (const { m, r, learning } of guessed) {
    // "None worked" is only said when every password that did work is somebody's we know.
    const doubt = all.some(
      (x) =>
        x.m === m &&
        x.l.way === 'password' &&
        isPublicAddress(x.l.addr) &&
        (learning || !!x.l.wrong || !ours(x.l.user, x.net)),
    );
    const open = j.findings.some(
      (f) => EVENTS.includes(f.code as never) && f.facts.node === m.node,
    );
    const sure = !doubt && !open;
    if (sure) j.sure.push(m.node);
    guessing(j, m, r, sure);
  }
}

const factsOf = (m: Machine, l: ReportedLogin): SecurityFacts => ({
  node: m.node,
  user: l.user,
  addr: l.addr,
  way: l.way,
  ...(l.key ? { key: l.key } : {}),
});

/**
 * A login as a finding: the first one of its kind, though more may follow; of a stranger who was
 * locked out, the first one since.
 */
function event(
  j: Judge,
  code: SecurityCode,
  key: string,
  m: Machine,
  l: ReportedLogin,
  about: string[],
) {
  const over = j.look.over.get(`${code} ${key}`);
  const at = over && l.last * 1000 > over.getTime() ? l.last : l.first;
  const facts = j.open(code, key)?.facts ?? { ...factsOf(m, l), at: iso(at) };
  j.found(code, key, facts, { about });
}

/** Somebody is guessing: only worth a word where a password would let them in. */
function guessing(j: Judge, m: Machine, r: StoredReport, none: boolean) {
  const why = m.tries ? m.tries.looked : 'waiting';
  if (why === 'absent') return;
  if (why !== 'ok') return j.blind('login_guessing', why, m.node);
  j.looked('login_guessing');
  const n = m.tries!.hours.reduce((sum, h) => sum + h, 0);
  if (n < GUESSING || (r.ssh?.password !== 'yes' && r.ssh?.password !== 'some')) return;
  j.found('login_guessing', m.node, {
    node: m.node,
    n,
    some: r.ssh.password === 'some',
    include: r.ssh.include,
    os: r.os?.id ?? '',
    ...(none ? { none: true } : {}),
  });
}
