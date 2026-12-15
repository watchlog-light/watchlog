// SPDX-License-Identifier: AGPL-3.0-only
// What a monitor may check (ADR-290). Every target is parsed here into its canonical form and
// its host; a Cloud-checked target then has to pass the Cloud rules before it is saved:
//   - http and https only, no user info, at most 2,048 characters;
//   - no single-label or local names (localhost, .local, .internal, .home.arpa…);
//   - no refused port (the list below, with its reasons in ADR-290);
//   - every address the name resolves to is public (lib/egress.ts's classes, ADR-181) and
//     isn't one of WatchLog's own (WATCHLOG_UPTIME_DENY);
//   - the host isn't one whose owner asked us to stop (uptime_blocked_hosts).
// The prober checks all of it again before each check and connects only to the address it
// checked (agent/internal/uptime); this is the early answer, at save, in plain words.
// Agent-checked targets get the parsing only: they are the user's own network, by choice.
import { domainToASCII } from 'node:url';
import { BlockList, isIP } from 'node:net';
import type { EgressPolicy } from '../../lib/egress.js';

export const KINDS = ['http', 'keyword', 'tcp', 'ping'] as const;
export type MonitorKind = (typeof KINDS)[number];

/**
 * Ports the Cloud prober refuses, on TCP monitors and in URLs. The same list is in the
 * uptime engine; both test against agent/internal/uptime/testdata/blocked-ports.json.
 */
export const BLOCKED_PORTS: ReadonlySet<number> = new Set([
  0, // not a port
  7,
  9,
  13,
  17,
  19, // echo, discard, daytime, quote, chargen: reflection services
  23,
  2323, // telnet: the first ports botnets scan; abuse reports read a connect as an attack
  25, // SMTP: a connect without mail lists our address on blocklists (465 and 587 are fine)
  111, // rpcbind
  135,
  137,
  138,
  139,
  445, // Windows RPC, NetBIOS, SMB: worm-scan signatures
]);

const MAX_TARGET = 2048;
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

export interface ParsedTarget {
  /** The target as stored and sent to the checker (a URL, host:port or a host). */
  target: string;
  /** Lower-case, no brackets, no trailing dot: what the per-target limits count by. */
  host: string;
  port: number | null;
}

export class TargetError extends Error {
  constructor(
    message: string,
    /** `blocked`: the Cloud rules refused it; `invalid`: it isn't a target of this kind. */
    readonly kind: 'invalid' | 'blocked' = 'invalid',
  ) {
    super(message);
    this.name = 'TargetError';
  }
}

/** A host as an ASCII, lower-case name (IDN to punycode) or a bare IP; null when it isn't one. */
function canonicalHost(raw: string): string | null {
  const bare = raw.trim().replace(/^\[|\]$/g, '');
  if (!bare) return null;
  if (isIP(bare)) return bare.toLowerCase();
  const ascii = domainToASCII(bare.replace(/\.$/, ''));
  if (!ascii || ascii.length > 253) return null;
  if (!/^[a-z0-9.-]+$/.test(ascii) || ascii.split('.').some((l) => !l || l.length > 63))
    return null;
  return ascii;
}

const hostPart = (host: string) => (isIP(host) === 6 ? `[${host}]` : host);

/** Parses what a person typed for a monitor of this kind; throws TargetError. */
export function parseTarget(kind: MonitorKind, raw: string): ParsedTarget {
  const typed = raw.trim();
  if (!typed) throw new TargetError('Enter an address to check');
  if (typed.length > MAX_TARGET)
    throw new TargetError('The address is longer than 2,048 characters');
  if (kind === 'http' || kind === 'keyword') {
    // An address without a scheme is taken as https, as a browser would.
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`;
    let url: URL;
    try {
      url = new URL(withScheme);
    } catch {
      throw new TargetError('Not a web address');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new TargetError('Only http and https addresses can be checked', 'blocked');
    }
    if (url.username || url.password) {
      throw new TargetError(
        'An address with a user name or password in it is not checked',
        'blocked',
      );
    }
    const host = canonicalHost(url.hostname);
    if (!host) throw new TargetError('Not a web address');
    url.hash = '';
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    const target = url.toString();
    if (target.length > MAX_TARGET) {
      throw new TargetError('The address is longer than 2,048 characters');
    }
    return { target, host, port };
  }
  if (kind === 'tcp') {
    const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(typed);
    if (!m) throw new TargetError('Enter a host and a port, like db.example.com:5432');
    const host = canonicalHost(m[1]!);
    const port = Number(m[2]);
    if (!host) throw new TargetError('Not a host name or address');
    if (port < 1 || port > 65535) throw new TargetError('A port is a number from 1 to 65535');
    return { target: `${hostPart(host)}:${port}`, host, port };
  }
  const host = canonicalHost(typed);
  if (!host) throw new TargetError('Not a host name or address');
  return { target: host, host, port: null };
}

/** WatchLog's own addresses (WATCHLOG_UPTIME_DENY), as a list to test against. */
export function ownAddresses(cidrs: readonly string[]): BlockList {
  const list = new BlockList();
  for (const raw of cidrs) {
    const [addr = '', bits] = raw.split('/');
    const family = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    list.addSubnet(
      addr,
      bits === undefined ? (family === 'ipv6' ? 128 : 32) : Number(bits),
      family,
    );
  }
  return list;
}

export interface CloudRules {
  egress: EgressPolicy;
  own: BlockList;
  /** True when the host's owner asked WatchLog not to check it. */
  blocked: (host: string) => Promise<boolean>;
}

/**
 * The Cloud rules for a parsed target, at save: throws TargetError (kind `blocked`) with the
 * reason in plain words. The name is resolved here once; the prober resolves and checks again
 * before every check.
 */
export async function checkCloudTarget(t: ParsedTarget, rules: CloudRules): Promise<void> {
  if (!isIP(t.host)) {
    if (!t.host.includes('.')) {
      throw new TargetError(
        `${t.host} is a local name: WatchLog Cloud checks public addresses. Check it from your own agent instead.`,
        'blocked',
      );
    }
    if (t.host === 'localhost' || LOCAL_SUFFIXES.some((s) => t.host.endsWith(s))) {
      throw new TargetError(
        `${t.host} is a local name: WatchLog Cloud checks public addresses. Check it from your own agent instead.`,
        'blocked',
      );
    }
  }
  if (t.port !== null && BLOCKED_PORTS.has(t.port)) {
    throw new TargetError(
      `WatchLog Cloud doesn't check port ${t.port}: checks of it from our address read as an attack, or get it blocklisted.`,
      'blocked',
    );
  }
  if (await rules.blocked(t.host)) {
    throw new TargetError(`The owner of ${t.host} asked WatchLog not to check it.`, 'blocked');
  }
  const found = await rules.egress.checkHost(t.host);
  if (!found.ok) {
    throw new TargetError(
      found.reason === 'unresolved'
        ? `${t.host} doesn't resolve. Check the name, or check it from your own agent if it is inside your network.`
        : `WatchLog Cloud checks public addresses only: ${found.message}. Check it from your own agent instead.`,
      'blocked',
    );
  }
  for (const a of found.addresses) {
    if (rules.own.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4')) {
      throw new TargetError(`${t.host} is one of WatchLog's own addresses.`, 'blocked');
    }
  }
}
