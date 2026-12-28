// SPDX-License-Identifier: AGPL-3.0-only
// What the lists say of one Linux (ADR-351): its fixed versions, for its agents, and until when
// it gets updates.
import type { FixedIn, Lifetime, Lists, ReleaseFixes } from './lists/types.js';

/** The release whose fixes a system's packages are compared with; null when there is no list. */
export function releaseOf(lists: Lists, os: string, version: string): ReleaseFixes | null {
  const major = version.split('.')[0]!;
  switch (os) {
    case 'ubuntu':
      return lists.ubuntu[`ubuntu:${version}`] ?? null;
    case 'debian':
      return lists.debian[`debian:${major}`] ?? null;
    // Rocky and AlmaLinux rebuild Red Hat's packages under the same versions, CentOS did.
    case 'rhel':
    case 'rocky':
    case 'almalinux':
      return lists.redhat[`rhel:${major}`] ?? null;
    case 'centos':
      return major === '7' ? (lists.redhat['rhel:7'] ?? null) : null;
    default:
      return null;
  }
}

/** The list as the agent reads it: one entry for each hole of a package. */
export function agentList(lists: Lists, os: string, version: string) {
  const release = releaseOf(lists, os, version);
  if (!release) return null;
  return {
    date: lists.date,
    kind: release.kind,
    packages: Object.fromEntries(
      Object.entries(release.packages).map(([name, fixes]) => [
        name,
        fixes.flatMap((f) =>
          f.cves.map((cve) => ({
            cve,
            fixed: f.fixed,
            ...(f.streams ? { streams: f.streams } : {}),
          })),
        ),
      ]),
    ),
  };
}

/** Whether every fix that closes these holes comes only with Ubuntu Pro. */
export function onlyWithPro(release: ReleaseFixes | null, name: string, cves: string[]): boolean {
  const fixes: FixedIn[] = release?.packages[name] ?? [];
  const its = fixes.filter((f) => f.cves.some((c) => cves.includes(c)));
  return its.length > 0 && its.every((f) => f.pro === true);
}

/** Until when a system gets updates; null when its dates aren't known. */
export function lifetimeOf(lists: Lists, os: string, version: string, name = ''): Lifetime | null {
  const its = lists.lifetimes[os === 'centos' && /stream/i.test(name) ? 'centos-stream' : os];
  if (!its) return null;
  return its[version] ?? its[version.split('.')[0]!] ?? null;
}
