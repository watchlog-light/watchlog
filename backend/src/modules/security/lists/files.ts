// SPDX-License-Identifier: AGPL-3.0-only

// The lists as files: Ubuntu's under its own licence, so each source has its own
// (backend/assets/security/, ADR-351).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Network, Pool } from './network.js';
import type { Lists } from './types.js';

const FOLDER = new URL('../../../../assets/security/', import.meta.url);
const FILES = ['exploited', 'ubuntu', 'redhat', 'debian', 'lifetimes'] as const;
type File = (typeof FILES)[number];

const path = (name: string) => fileURLToPath(new URL(name, FOLDER));

/** The lists this release was made with; undefined when a file is missing or was changed. */
export function readLists(): Lists | undefined {
  if (!existsSync(path('checksums.json'))) return undefined;
  const sums = JSON.parse(readFileSync(path('checksums.json'), 'utf8')) as Record<string, string>;
  const out = {} as Record<File, unknown>;
  for (const f of FILES) {
    if (!existsSync(path(`${f}.json`))) return undefined;
    const body = readFileSync(path(`${f}.json`), 'utf8');
    if (sha256(body) !== sums[`${f}.json`]) return undefined;
    out[f] = JSON.parse(body);
  }
  const { exploited, ...rest } = out;
  return { ...(exploited as Pick<Lists, 'date' | 'count' | 'names'>), ...rest } as Lists;
}

/** Our own list of mining pools, kept by hand (its README says how). */
export const readPools = (): string[] =>
  (JSON.parse(readFileSync(path('pools.json'), 'utf8')) as Pool[]).flatMap((p) => p.hosts);

/** The network list this release was made with; undefined when it is missing or was changed. */
export function readNetwork(): Network | undefined {
  if (!['checksums.json', 'pools.json', 'tor.json'].every((f) => existsSync(path(f))))
    return undefined;
  const sums = JSON.parse(readFileSync(path('checksums.json'), 'utf8')) as Record<string, string>;
  const body = readFileSync(path('tor.json'), 'utf8');
  if (sha256(body) !== sums['tor.json']) return undefined;
  return { ...(JSON.parse(body) as Pick<Network, 'date' | 'relays'>), pools: readPools() };
}

export function writeNetwork({ date, relays }: Network) {
  const body = `{\n  "date": ${JSON.stringify(date)},\n  "relays": [\n${relays
    .map((r) => `    ${JSON.stringify(r)}`)
    .join(',\n')}\n  ]\n}\n`;
  writeFileSync(path('tor.json'), body);
  writeSums({ 'tor.json': sha256(body) });
}

function writeSums(sums: Record<string, string>) {
  const last = existsSync(path('checksums.json'))
    ? (JSON.parse(readFileSync(path('checksums.json'), 'utf8')) as Record<string, string>)
    : {};
  const all = Object.entries({ ...last, ...sums }).sort(([a], [b]) => (a < b ? -1 : 1));
  writeFileSync(path('checksums.json'), `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`);
}

export function writeLists(l: Lists) {
  const parts: Record<File, unknown> = {
    exploited: { date: l.date, count: l.count, names: l.names },
    ubuntu: l.ubuntu,
    redhat: l.redhat,
    debian: l.debian,
    lifetimes: l.lifetimes,
  };
  const sums: Record<string, string> = {};
  for (const f of FILES) {
    const body = lines(parts[f]);
    writeFileSync(path(`${f}.json`), body);
    sums[`${f}.json`] = sha256(body);
  }
  writeSums(sums);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** One line for each package, so that a release's change can be read. */
function lines(v: unknown): string {
  const text = (x: unknown, depth: number): string => {
    if (depth === 0 || x === null || typeof x !== 'object' || Array.isArray(x))
      return JSON.stringify(x);
    const pad = '  '.repeat(4 - depth);
    const rows = Object.entries(x).map(
      ([k, y]) => `${pad}${JSON.stringify(k)}: ${text(y, depth - 1)}`,
    );
    return rows.length === 0 ? '{}' : `{\n${rows.join(',\n')}\n${pad.slice(2)}}`;
  };
  return `${text(v, 3)}\n`;
}
