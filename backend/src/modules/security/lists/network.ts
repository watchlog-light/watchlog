// SPDX-License-Identifier: AGPL-3.0-only
// What programs shouldn't talk to (ADR-356): the host names mining pools give miners, our own list
// from the pools' own pages, and where the Tor network is entered, from the Tor Project. The agents
// compare on the machine; nothing they looked up leaves it.
import { isPublicAddress } from '../address.js';
import type { Get } from './sources.js';

export interface Pool {
  name: string;
  /** Whole host names, or with a leading dot everything below one. */
  hosts: string[];
  /** The pool's own page where they stand. */
  read: string;
}

export interface Network {
  /** The day Tor's part was made. */
  date: string;
  pools: string[];
  /** Tor's relays that clients connect to first, as address and port. */
  relays: string[];
}

/** The Tor Project's own service about its relays (CC0). */
const RELAYS =
  'https://onionoo.torproject.org/details?type=relay&running=true&flag=Guard&fields=or_addresses';
/** The agent takes no more. */
const MOST = 20_000;
const HOST = /^\.?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

export async function relays(get: Get): Promise<Pick<Network, 'date' | 'relays'>> {
  const body = await get(RELAYS);
  if (body === undefined) throw new Error(`${RELAYS} isn't there`);
  const { relays_published, relays } = JSON.parse(body) as {
    relays_published: string;
    relays: { or_addresses?: string[] }[];
  };
  const all = relays.flatMap((r) => r.or_addresses ?? []);
  return { date: relays_published.slice(0, 10), relays: [...new Set(all)].sort() };
}

/** "192.0.2.1:9001" and "[2001:db8::1]:443" of the internet. */
function isRelay(s: string): boolean {
  const m = /^(?:\[([0-9a-f:]+)\]|([\d.]+)):(\d{1,5})$/.exec(s);
  return m !== null && Number(m[3]) > 0 && Number(m[3]) < 65_536 && isPublicAddress(m[1] ?? m[2]!);
}

/** What is wrong with a new list beside the last good one; empty when it may be used. */
export function networkProblems(next: Network, last?: Network): string[] {
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date)) out.push(`its date is ${JSON.stringify(next.date)}`);
  if (last && next.date < last.date) out.push(`it is of ${next.date}, older than ${last.date}`);
  const n = next.relays.length;
  if (n < Math.max(2000, (last?.relays.length ?? 0) * 0.6) || n > MOST)
    out.push(`it has ${n} relays`);
  const odd = next.relays.find((r) => !isRelay(r));
  if (odd !== undefined) out.push(`it has a relay ${JSON.stringify(odd)}`);
  const pool = next.pools.find((p) => !HOST.test(p));
  if (next.pools.length === 0 || pool !== undefined) out.push(`it has a pool ${pool}`);
  return out;
}

/** Reads Tor's list again; the pools stay those of the release. */
export async function networkChecked(get: Get, pools: string[], last?: Network): Promise<Network> {
  const next = { ...(await relays(get)), pools };
  const wrong = networkProblems(next, last);
  if (wrong.length > 0) throw new Error(`the new network list isn't used: ${wrong.join('; ')}`);
  return next;
}
