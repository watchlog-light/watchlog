// SPDX-License-Identifier: AGPL-3.0-only

// Security's lists from outside (ADR-351): which version of a package closed a hole that attackers
// are known to use, for each distribution release, and until when a release gets updates.

/** How a distribution's package versions compare. */
export type Kind = 'deb' | 'rpm';

/** A fixed version of a source package and the holes it closed. */
export interface FixedIn {
  fixed: string;
  cves: string[];
  /** Only with Ubuntu Pro. */
  pro?: true;
  /** The versions that closed them in a minor release of its own (RHEL's "9_2"). */
  streams?: Record<string, string>;
}

/** A distribution release's fixes, by source package. */
export interface ReleaseFixes {
  kind: Kind;
  packages: Record<string, FixedIn[]>;
}

/** Until when a release gets updates: for everybody, and for those who pay for longer. */
export interface Lifetime {
  eol: string;
  extended?: string;
}

/** One data file: the fixes of a source, by release ("ubuntu:24.04", "rhel:9", "debian:12"). */
export type Fixes = Record<string, ReleaseFixes>;

export interface Lists {
  /** The day CISA released the catalog these were made from. */
  date: string;
  /** How many holes it had. */
  count: number;
  /** CISA's name of each hole that is in a list here. */
  names: Record<string, string>;
  ubuntu: Fixes;
  redhat: Fixes;
  debian: Fixes;
  /** By distribution and version. */
  lifetimes: Record<string, Record<string, Lifetime>>;
}

/** One fix as a source tells it. */
export interface Fix {
  release: string;
  kind: Kind;
  package: string;
  cve: string;
  fixed: string;
  pro?: boolean;
  stream?: string;
}

export const CVE = /^CVE-\d{4}-\d{4,7}$/;
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9+._-]{0,79}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+:~^_-]{0,99}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Puts single fixes together: by release and package, one entry per fixed version. */
export function group(fixes: Fix[]): Fixes {
  const out: Fixes = {};
  // The fixes of one hole in one package first: a minor release's own version beside the usual one.
  const holes = new Map<string, Fix & { streams: Record<string, string> }>();
  for (const f of fixes) {
    const key = `${f.release} ${f.package} ${f.cve}`;
    const h = holes.get(key) ?? { ...f, fixed: '', pro: true, streams: {} };
    if (f.stream) {
      h.streams[f.stream] ??= f.fixed;
    } else if (!h.fixed || (h.pro && !f.pro)) {
      h.fixed = f.fixed;
      h.pro = f.pro ?? false;
    }
    holes.set(key, h);
  }
  for (const h of holes.values()) {
    if (!h.fixed) continue; // closed only in a minor release somebody pays for
    const release = (out[h.release] ??= { kind: h.kind, packages: {} });
    const list = (release.packages[h.package] ??= []);
    const streams = Object.keys(h.streams).length > 0 ? sorted(h.streams) : undefined;
    const same = list.find(
      (x) =>
        x.fixed === h.fixed &&
        (x.pro ?? false) === (h.pro ?? false) &&
        JSON.stringify(x.streams) === JSON.stringify(streams),
    );
    if (same) same.cves.push(h.cve);
    else
      list.push({
        fixed: h.fixed,
        cves: [h.cve],
        ...(h.pro ? { pro: true as const } : {}),
        ...(streams ? { streams } : {}),
      });
  }
  for (const release of Object.values(out)) {
    for (const list of Object.values(release.packages)) {
      for (const x of list) x.cves.sort();
      list.sort((a, b) => (a.cves[0]! < b.cves[0]! ? -1 : 1));
    }
    release.packages = sorted(release.packages);
  }
  return sorted(out);
}

export function sorted<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** How many (release, package, hole) there are. */
export function size(fixes: Fixes): number {
  let n = 0;
  for (const r of Object.values(fixes))
    for (const list of Object.values(r.packages)) for (const x of list) n += x.cves.length;
  return n;
}

/**
 * What is wrong with a new list, compared with the last good one: a shape that isn't a version or
 * a name, or one that shrank by more than a tenth. Empty when it may be used.
 */
export function problems(next: Lists, last?: Lists): string[] {
  const out: string[] = [];
  if (!DAY.test(next.date)) out.push(`the catalog's date is ${JSON.stringify(next.date)}`);
  if (last && next.date < last.date)
    out.push(`the catalog is of ${next.date}, older than ${last.date}`);
  if (next.count < Math.max(1500, (last?.count ?? 0) * 0.95))
    out.push(`the catalog has ${next.count} holes`);
  for (const name of ['ubuntu', 'redhat', 'debian'] as const) {
    const n = size(next[name]);
    if (n === 0 || (last && n < size(last[name]) * 0.9)) out.push(`${name} has ${n} fixes`);
    for (const [release, r] of Object.entries(next[name])) {
      if (!/^[a-z]+:\d+(\.\d+)?$/.test(release)) out.push(`${name} has a release ${release}`);
      for (const [pkg, list] of Object.entries(r.packages)) {
        if (!PACKAGE.test(pkg)) out.push(`${release} has a package ${JSON.stringify(pkg)}`);
        for (const x of list) {
          const versions = [x.fixed, ...Object.values(x.streams ?? {})];
          if (versions.some((v) => !VERSION.test(v)))
            out.push(`${release} ${pkg} has a version ${JSON.stringify(versions)}`);
          if (x.cves.some((c) => !CVE.test(c)))
            out.push(`${release} ${pkg} has ${JSON.stringify(x.cves)}`);
        }
      }
    }
  }
  const days = Object.values(next.lifetimes).flatMap((v) => Object.values(v));
  if (
    days.length < 50 ||
    days.some((d) => !DAY.test(d.eol) || (d.extended && !DAY.test(d.extended)))
  )
    out.push(`the lifetimes have ${days.length} releases or a date that isn't one`);
  return out.slice(0, 20);
}
