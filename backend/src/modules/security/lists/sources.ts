// SPDX-License-Identifier: AGPL-3.0-only

// The sources of Security's lists (ADR-351): their addresses, and how each one's answer is read.
// Licences and attribution: backend/assets/security/README.md.
import { CVE, sorted, type Fix, type Lifetime } from './types.js';

/** Reads an address; undefined when there is nothing there (404). */
export type Get = (url: string) => Promise<string | undefined>;

const KEV =
  'https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json';
const NOTICES = 'https://api.github.com/repos/canonical/ubuntu-security-notices/git/trees/';
const NOTICES_RAW =
  'https://raw.githubusercontent.com/canonical/ubuntu-security-notices/main/osv/cve';
const REDHAT = 'https://access.redhat.com/hydra/rest/securitydata/cve';
const CHANGELOGS = 'https://metadata.ftp-master.debian.org/changelogs/main';
const LIFETIMES = 'https://endoflife.date/api/v1/products';

async function json<T>(get: Get, url: string): Promise<T> {
  const body = await get(url);
  if (body === undefined) throw new Error(`${url} isn't there`);
  return JSON.parse(body) as T;
}

/**
 * Holes that packages were rebuilt for although nobody can reach them there: jQuery's, in the pages of
 * documentation that gcc and others carry. Only the packages named here have them.
 */
const ONLY_IN: Record<string, string[]> = { 'CVE-2020-11023': ['jquery', 'drupal7'] };
export const reachable = (f: Fix) => ONLY_IN[f.cve]?.includes(f.package) ?? true;

/** Runs a few at a time and keeps the order. */
async function each<A, B>(list: A[], run: (a: A) => Promise<B>, slots = 8): Promise<B[]> {
  const out = new Array<B>(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(slots, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        out[i] = await run(list[i]!);
      }
    }),
  );
  return out;
}

export interface Exploited {
  date: string;
  names: Map<string, string>;
}

/** CISA's catalog: the holes attackers are known to use. */
export async function exploited(get: Get): Promise<Exploited> {
  const k = await json<{
    dateReleased: string;
    vulnerabilities: { cveID: string; vulnerabilityName: string }[];
  }>(get, KEV);
  const names = new Map<string, string>();
  for (const v of k.vulnerabilities) {
    if (!CVE.test(v.cveID)) continue;
    names.set(v.cveID, v.vulnerabilityName.replace(/\s+/g, ' ').trim().slice(0, 160));
  }
  return { date: k.dateReleased.slice(0, 10), names };
}

interface Osv {
  affected?: {
    package?: { ecosystem?: string; name?: string };
    ranges?: { events?: { introduced?: string; fixed?: string }[] }[];
  }[];
}

/** Ubuntu's fixes: one file for each hole, in the public repository of its security notices. */
export async function ubuntu(get: Get, holes: Set<string>): Promise<Fix[]> {
  type Tree = { tree: { path: string; sha: string }[]; truncated?: boolean };
  const below = async (sha: string, path: string) => {
    const found = (await json<Tree>(get, NOTICES + sha)).tree.find((x) => x.path === path);
    if (!found) throw new Error(`Ubuntu's notices have no ${path}`);
    return found.sha;
  };
  const years = await json<Tree>(get, NOTICES + (await below(await below('main', 'osv'), 'cve')));
  const wanted = new Set([...holes].map((c) => c.slice(4, 8)));
  const files: string[] = [];
  for (const y of years.tree) {
    if (!wanted.has(y.path)) continue;
    const list = await json<Tree>(get, NOTICES + y.sha);
    if (list.truncated) throw new Error(`Ubuntu's list of ${y.path} is cut`);
    for (const f of list.tree) {
      const cve = f.path.replace(/^UBUNTU-/, '').replace(/\.json$/, '');
      if (holes.has(cve)) files.push(`${NOTICES_RAW}/${y.path}/${f.path}`);
    }
  }
  const out = await each(files, async (url) => {
    const body = await get(url);
    return body === undefined ? [] : ubuntuFixes(JSON.parse(body) as Osv, cveOf(url));
  });
  return out.flat();
}

const cveOf = (url: string) => /CVE-\d+-\d+/.exec(url.slice(url.lastIndexOf('/')))![0];

export function ubuntuFixes(o: Osv, cve: string): Fix[] {
  const out: Fix[] = [];
  for (const a of o.affected ?? []) {
    // "Ubuntu:24.04:LTS", "Ubuntu:25.10", "Ubuntu:Pro:18.04:LTS"; its FIPS and realtime lines, which
    // reuse the names with versions of their own, are left out.
    const m = /^Ubuntu:(Pro:)?(\d\d\.\d\d)(:LTS)?$/.exec(a.package?.ecosystem ?? '');
    const fixed = a.ranges?.flatMap((r) => r.events ?? []).find((e) => e.fixed)?.fixed;
    if (!m || !a.package?.name || !fixed) continue;
    out.push({
      release: `ubuntu:${m[2]}`,
      kind: 'deb',
      package: a.package.name,
      cve,
      fixed,
      pro: !!m[1],
    });
  }
  return out;
}

interface RedHatCve {
  affected_release?: { product_name?: string; package?: string; advisory?: string }[];
}

/** An advisory with more packages than this updates a whole desktop: which one had the hole isn't told. */
const MANY = 5;

/** Red Hat's fixes, also those of Rocky Linux and AlmaLinux: they rebuild the same versions. */
export async function redhat(get: Get, holes: Set<string>): Promise<Fix[]> {
  const all = [...holes].sort();
  const pages: string[][] = [];
  for (let i = 0; i < all.length; i += 100) pages.push(all.slice(i, i + 100));
  const known = await each(
    pages,
    (p) => json<{ CVE: string }[]>(get, `${REDHAT}.json?per_page=1000&ids=${p.join(',')}`),
    4,
  );
  const cves = known.flat().flatMap((x) => (holes.has(x.CVE) ? [x.CVE] : []));
  const out = await each(cves, async (cve) => {
    const body = await get(`${REDHAT}/${cve}.json`);
    return body === undefined ? [] : redhatFixes(JSON.parse(body) as RedHatCve, cve);
  });
  return out.flat();
}

export function redhatFixes(o: RedHatCve, cve: string): Fix[] {
  const out: Fix[] = [];
  const together = new Map<string, Set<string>>();
  const nameOf = (p?: string) => p?.replace(/-\d+:.*$/, '') ?? '';
  for (const a of o.affected_release ?? []) {
    const key = `${a.advisory} ${a.product_name}`;
    together.set(key, (together.get(key) ?? new Set()).add(nameOf(a.package)));
  }
  for (const a of o.affected_release ?? []) {
    if ((together.get(`${a.advisory} ${a.product_name}`)?.size ?? 0) > MANY) continue;
    // "Red Hat Enterprise Linux 9", or "… 9.2 Extended Update Support" for a minor release that is
    // kept alive. A package is "name-epoch:version-release"; a module has another form.
    const os = /^Red Hat Enterprise Linux (\d+)(?:\.(\d+) .*)?$/.exec(a.product_name ?? '');
    const p = /^([A-Za-z0-9][A-Za-z0-9+._-]*)-\d+:([^-:]+-[^-:]+)$/.exec(a.package ?? '');
    if (!os || !p || !/\.el\d/.test(p[2]!) || p[2]!.includes('.module')) continue;
    const stream = os[2] === undefined ? undefined : `${os[1]}_${os[2]}`;
    out.push({
      release: `rhel:${os[1]}`,
      kind: 'rpm',
      package: p[1]!,
      cve,
      fixed: p[2]!,
      ...(stream ? { stream } : {}),
    });
  }
  return out;
}

/**
 * Debian's fixes, from the packages' own changelogs: the version whose entry names a hole. The
 * packages are those Ubuntu, which is built from Debian, had to fix. A hole no changelog names
 * gives no claim.
 */
export async function debian(
  get: Get,
  holes: Set<string>,
  packages: string[],
  releases: string[],
): Promise<Fix[]> {
  const suites = ['stable', 'oldstable', 'oldoldstable'].slice(0, releases.length);
  const jobs = packages.flatMap((p) => suites.map((s, i) => ({ p, s, release: releases[i]! })));
  const out = await each(jobs, async ({ p, s, release }) => {
    const folder = p.startsWith('lib') ? p.slice(0, 4) : p.slice(0, 1);
    const body = await get(`${CHANGELOGS}/${folder}/${p}/${s}_changelog`);
    return body === undefined ? [] : debianFixes(body, p, `debian:${release}`, holes);
  });
  return out.flat();
}

export function debianFixes(
  changelog: string,
  name: string,
  release: string,
  holes: Set<string>,
): Fix[] {
  const fixed = new Map<string, string>();
  let version = '';
  // The newest entry stands first: the oldest one that names a hole is where it was closed.
  for (const line of changelog.split('\n')) {
    const head = /^([a-z0-9][a-z0-9+.-]*) \(([^)\s]+)\) /.exec(line);
    if (head) version = head[1] === name ? head[2]! : '';
    else if (version)
      for (const c of line.match(/CVE-\d{4}-\d{4,7}/g) ?? [])
        if (holes.has(c)) fixed.set(c, version);
  }
  return [...fixed].map(([cve, v]) => ({ release, kind: 'deb', package: name, cve, fixed: v }));
}

/** The distributions whose end of updates is known, and their names there. */
const PRODUCTS: Record<string, string> = {
  ubuntu: 'ubuntu',
  debian: 'debian',
  rhel: 'rhel',
  rocky: 'rocky-linux',
  almalinux: 'almalinux',
  centos: 'centos',
  'centos-stream': 'centos-stream',
  fedora: 'fedora',
  amzn: 'amazon-linux',
  'opensuse-leap': 'opensuse',
  sles: 'sles',
  ol: 'oracle-linux',
  alpine: 'alpine-linux',
};

export async function lifetimes(get: Get): Promise<Record<string, Record<string, Lifetime>>> {
  type Product = {
    result: {
      releases: {
        name: string;
        releaseDate: string;
        eolFrom: string | null;
        eoesFrom?: string | null;
      }[];
    };
  };
  const out: Record<string, Record<string, Lifetime>> = {};
  await each(Object.entries(PRODUCTS), async ([id, product]) => {
    const p = await json<Product>(get, `${LIFETIMES}/${product}`);
    const list: Record<string, Lifetime> = {};
    for (const r of p.result.releases) {
      if (!r.eolFrom || !/^\d+(\.\d+)?$/.test(r.name)) continue;
      list[r.name] = { eol: r.eolFrom, ...(r.eoesFrom ? { extended: r.eoesFrom } : {}) };
    }
    out[id] = sorted(list);
  });
  return sorted(out);
}

/** Debian's releases, the newest one that is out first. */
export function debianReleases(list: Record<string, Lifetime>): string[] {
  return Object.keys(list)
    .sort((a, b) => Number(b) - Number(a))
    .slice(0, 3);
}
