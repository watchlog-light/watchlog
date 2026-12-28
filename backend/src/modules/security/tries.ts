// SPDX-License-Identifier: AGPL-3.0-only
// Who was turned away (SPEC §4.20, ADR-353), read from what each server's or node's agent said
// last: how many tries an hour, and the latest addresses with what they tried. Pure: the rows and
// the time are its input.
import { shortAddress } from './address.js';
import { TRIES_HOURS } from './report.js';
import type { StoredTries } from './judge.js';

const HOUR_S = 3600;
/** The page shows a few; more than this is no list of "just now". */
const LATEST = 20;

export interface TriesView {
  /** Tries in each of the last 24 hours of the clock, the oldest first; null: nobody could count. */
  hours: (number | null)[];
  total: number;
  /** Everybody who did get in where somebody was turned away is known. */
  sure: boolean;
  nodes: { node: string; total: number; hour: number }[];
  /** The latest of the most active addresses, one for each machine they tried. */
  latest: {
    node: string;
    addr: string;
    n: number;
    at: string;
    names: string[];
    other: boolean;
    password: boolean;
  }[];
}

export function triesOf(
  rows: { node: string; report: StoredTries }[],
  sure: ReadonlySet<string>,
  nowMs: number,
  { short = false } = {},
): TriesView {
  const thisHour = Math.floor(nowMs / 1000 / HOUR_S);
  const told = rows.filter((r) => r.report.looked === 'ok');
  const hours = Array<number>(TRIES_HOURS).fill(0);
  const nodes = told.map(({ node, report }) => {
    // The hours of a report that is some minutes old end earlier than the page's.
    const late = Math.max(0, thisHour - Math.floor(report.hour / HOUR_S));
    let total = 0;
    report.hours.forEach((n, i) => {
      const at = i - late;
      if (at < 0) return;
      hours[at]! += n;
      total += n;
    });
    return { node, total, hour: late === 0 ? (report.hours.at(-1) ?? 0) : 0 };
  });
  const latest = told
    .flatMap(({ node, report }) =>
      (report.who ?? []).map((w) => ({
        node,
        addr: short ? shortAddress(w.addr) : w.addr,
        n: w.n,
        at: new Date(w.last * 1000).toISOString(),
        names: w.names ?? [],
        other: !!w.other,
        password: !!w.password,
      })),
    )
    .sort((a, b) => b.at.localeCompare(a.at) || a.addr.localeCompare(b.addr))
    .slice(0, LATEST);
  return {
    hours: told.length > 0 ? hours : Array<null>(TRIES_HOURS).fill(null),
    total: nodes.reduce((sum, n) => sum + n.total, 0),
    sure: nodes.every((n) => n.total === 0 || sure.has(n.node)),
    nodes: nodes.filter((n) => n.total > 0).sort((a, b) => b.total - a.total),
    latest,
  };
}
