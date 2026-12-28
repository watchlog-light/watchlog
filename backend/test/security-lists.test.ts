// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { build, buildChecked } from '../src/modules/security/lists/build.js';
import { httpGet } from '../src/modules/security/lists/fetch.js';
import { readLists } from '../src/modules/security/lists/files.js';
import {
  debianFixes,
  debianReleases,
  reachable,
  redhatFixes,
  ubuntuFixes,
} from '../src/modules/security/lists/sources.js';
import {
  group,
  problems,
  size,
  type Fix,
  type Lists,
} from '../src/modules/security/lists/types.js';

const holes = new Set(['CVE-2024-1086', 'CVE-2025-32463', 'CVE-2020-11023']);

describe('what each source says', () => {
  it("reads Ubuntu's fixes per release, and tells those that need Ubuntu Pro", () => {
    const of = (ecosystem: string, name: string, fixed?: string) => ({
      package: { ecosystem, name },
      ranges: [{ events: [{ introduced: '0' }, ...(fixed ? [{ fixed }] : [])] }],
    });
    const got = ubuntuFixes(
      {
        affected: [
          of('Ubuntu:24.04:LTS', 'sudo', '1.9.15p5-3ubuntu5.24.04.1'),
          of('Ubuntu:25.10', 'sudo', '1.9.17p2-1ubuntu1'),
          of('Ubuntu:Pro:18.04:LTS', 'sudo', '1.8.21p2-3ubuntu1.6+esm1'),
          of('Ubuntu:Pro:FIPS-updates:22.04:LTS', 'openssl', '3.0.2-0ubuntu1.10+Fips1'),
          of('Ubuntu:22.04:LTS', 'sudo'), // no fix yet: nothing to say
        ],
      },
      'CVE-2025-32463',
    );
    expect(got.map((f) => [f.release, f.package, f.fixed, f.pro])).toEqual([
      ['ubuntu:24.04', 'sudo', '1.9.15p5-3ubuntu5.24.04.1', false],
      ['ubuntu:25.10', 'sudo', '1.9.17p2-1ubuntu1', false],
      ['ubuntu:18.04', 'sudo', '1.8.21p2-3ubuntu1.6+esm1', true],
    ]);
  });

  it("reads Red Hat's, with a minor release's own version, without modules and whole desktops", () => {
    const at = (product_name: string, pkg: string, advisory = 'RHSA-1') => ({
      product_name,
      package: pkg,
      advisory,
    });
    const got = redhatFixes(
      {
        affected_release: [
          at('Red Hat Enterprise Linux 9', 'kernel-0:5.14.0-427.13.1.el9_4'),
          at(
            'Red Hat Enterprise Linux 9.2 Extended Update Support',
            'kernel-0:5.14.0-284.55.1.el9_2',
          ),
          at('Red Hat Enterprise Linux 9.2 Extended Update Support', 'kpatch-patch'),
          at('Red Hat Enterprise Linux 8', 'nodejs:18-8090020240220093835.a75119d5'),
          at('Red Hat Enterprise Linux 9', 'bind-32:9.16.23-14.el9_3'),
          at('RHOL-5.7-RHEL-8', 'openshift-logging/loki-rhel8:v2.9.6-15'),
          ...['gdm', 'gjs', 'SDL', 'evince', 'baobab', 'webkit2gtk3'].map((p) =>
            at('Red Hat Enterprise Linux 8', `${p}-0:1.0-1.el8`, 'RHSA-2019:3553'),
          ),
        ],
      },
      'CVE-2024-1086',
    );
    expect(got.map((f) => [f.release, f.package, f.fixed, f.stream])).toEqual([
      ['rhel:9', 'kernel', '5.14.0-427.13.1.el9_4', undefined],
      ['rhel:9', 'kernel', '5.14.0-284.55.1.el9_2', '9_2'],
      ['rhel:9', 'bind', '9.16.23-14.el9_3', undefined],
    ]);
  });

  it("reads Debian's from a changelog: where a hole was named first, not where it is named again", () => {
    const text = [
      'sudo (1.9.13p3-1+deb12u4) bookworm; urgency=medium',
      '',
      '  * Follow-up of CVE-2025-32463',
      '',
      ' -- Somebody <x@example.com>  Sat, 11 Apr 2026 12:01:00 +0000',
      '',
      'sudo (1.9.13p3-1+deb12u2) bookworm-security; urgency=high',
      '',
      '  * Fix CVE-2025-32463 and CVE-2025-32462.',
      '',
      'sudo (1.9.13p3-1) unstable; urgency=medium',
      '',
      '  * New upstream version',
    ].join('\n');
    expect(debianFixes(text, 'sudo', 'debian:12', holes)).toEqual([
      {
        release: 'debian:12',
        kind: 'deb',
        package: 'sudo',
        cve: 'CVE-2025-32463',
        fixed: '1.9.13p3-1+deb12u2',
      },
    ]);
    expect(debianFixes(text, 'other', 'debian:12', holes)).toEqual([]);
    expect(
      debianReleases({
        '11': { eol: 'x' },
        '13': { eol: 'x' },
        '12': { eol: 'x' },
        '9': { eol: 'x' },
      }),
    ).toEqual(['13', '12', '11']);
  });

  it('leaves out a hole nobody can reach in a package', () => {
    const f = (cve: string, pkg: string) => ({ cve, package: pkg }) as Fix;
    expect(reachable(f('CVE-2020-11023', 'gcc'))).toBe(false);
    expect(reachable(f('CVE-2020-11023', 'jquery'))).toBe(true);
    expect(reachable(f('CVE-2024-1086', 'linux'))).toBe(true);
  });
});

describe('putting them together', () => {
  const fix = (x: Partial<Fix>): Fix => ({
    release: 'ubuntu:20.04',
    kind: 'deb',
    package: 'linux',
    cve: 'CVE-2024-1086',
    fixed: '1',
    ...x,
  });

  it('prefers a fix everybody gets to one that needs Ubuntu Pro', () => {
    const g = group([
      fix({ fixed: '5.4.0-999.1', pro: true }),
      fix({ fixed: '5.4.0-174.193', pro: false }),
    ]);
    expect(g['ubuntu:20.04']!.packages.linux).toEqual([
      { fixed: '5.4.0-174.193', cves: ['CVE-2024-1086'] },
    ]);
    expect(group([fix({ fixed: '9', pro: true })])['ubuntu:20.04']!.packages.linux).toEqual([
      { fixed: '9', cves: ['CVE-2024-1086'], pro: true },
    ]);
  });

  it('keeps holes closed by one version together, and drops one closed only for a paid minor release', () => {
    const rpm = { release: 'rhel:9', kind: 'rpm' as const, package: 'kernel' };
    const g = group([
      fix({ ...rpm, cve: 'CVE-2024-2', fixed: '5' }),
      fix({ ...rpm, cve: 'CVE-2024-1', fixed: '5' }),
      fix({ ...rpm, cve: 'CVE-2024-3', fixed: '7' }),
      fix({ ...rpm, cve: 'CVE-2024-3', fixed: '3', stream: '9_2' }),
      fix({ ...rpm, cve: 'CVE-2024-4', fixed: '3', stream: '9_0' }),
    ]);
    expect(g['rhel:9']!.packages.kernel).toEqual([
      { fixed: '5', cves: ['CVE-2024-1', 'CVE-2024-2'] },
      { fixed: '7', cves: ['CVE-2024-3'], streams: { '9_2': '3' } },
    ]);
    expect(size(g)).toBe(3);
  });
});

// The whole build, over a small world of answers.
const world: Record<string, unknown> = {
  'https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json': {
    dateReleased: '2026-12-23T17:48:01.4745Z',
    vulnerabilities: [
      { cveID: 'CVE-2025-32463', vulnerabilityName: 'Sudo Inclusion of\n Functionality' },
      { cveID: 'CVE-2020-9999', vulnerabilityName: 'Some Router' },
      { cveID: '<img>', vulnerabilityName: 'x' },
    ],
  },
  'https://api.github.com/repos/canonical/ubuntu-security-notices/git/trees/main': {
    tree: [{ path: 'osv', sha: 'a' }],
  },
  'https://api.github.com/repos/canonical/ubuntu-security-notices/git/trees/a': {
    tree: [{ path: 'cve', sha: 'b' }],
  },
  'https://api.github.com/repos/canonical/ubuntu-security-notices/git/trees/b': {
    tree: [
      { path: '2025', sha: 'c' },
      { path: '2001', sha: 'd' },
    ],
  },
  'https://api.github.com/repos/canonical/ubuntu-security-notices/git/trees/c': {
    tree: [
      { path: 'UBUNTU-CVE-2025-32463.json', sha: 'e' },
      { path: 'UBUNTU-CVE-2025-1.json', sha: 'f' },
    ],
  },
  'https://raw.githubusercontent.com/canonical/ubuntu-security-notices/main/osv/cve/2025/UBUNTU-CVE-2025-32463.json':
    {
      affected: [
        {
          package: { ecosystem: 'Ubuntu:24.04:LTS', name: 'sudo' },
          ranges: [{ events: [{ fixed: '1.9.15p5-3ubuntu5.24.04.1' }] }],
        },
      ],
    },
  'https://access.redhat.com/hydra/rest/securitydata/cve.json?per_page=1000&ids=CVE-2020-9999,CVE-2025-32463':
    [{ CVE: 'CVE-2025-32463' }],
  'https://access.redhat.com/hydra/rest/securitydata/cve/CVE-2025-32463.json': {
    affected_release: [
      { product_name: 'Red Hat Enterprise Linux 10', package: 'sudo-0:1.9.15-8.p5.el10_0.2' },
    ],
  },
};
const fake =
  (over: Record<string, unknown> = {}) =>
  (url: string) => {
    const product = /endoflife\.date\/api\/v1\/products\/([a-z-]+)$/.exec(url)?.[1];
    if (product) {
      return Promise.resolve(
        JSON.stringify({
          result: {
            releases: [
              { name: '13', eolFrom: '2030-06-30', eoesFrom: null },
              { name: '12', eolFrom: '2028-06-30', eoesFrom: '2033-06-30' },
              { name: 'sid', eolFrom: '2099-01-01' },
            ],
          },
        }),
      );
    }
    if (url.endsWith('/s/sudo/stable_changelog'))
      return Promise.resolve(
        'sudo (1.9.16p2-3+deb13u1) trixie; urgency=high\n\n  * CVE-2025-32463\n',
      );
    const v = { ...world, ...over }[url];
    return Promise.resolve(v === undefined ? undefined : JSON.stringify(v));
  };

describe('the build', () => {
  it('keeps only holes that a package had, with their names', async () => {
    const l = await build(fake());
    expect(l).toMatchObject({
      date: '2026-12-23',
      count: 2,
      names: { 'CVE-2025-32463': 'Sudo Inclusion of Functionality' },
    });
    expect(Object.keys(l.names)).toHaveLength(1);
    expect(l.redhat['rhel:10']!.packages.sudo).toEqual([
      { fixed: '1.9.15-8.p5.el10_0.2', cves: ['CVE-2025-32463'] },
    ]);
    expect(l.debian).toEqual({
      'debian:13': {
        kind: 'deb',
        packages: { sudo: [{ fixed: '1.9.16p2-3+deb13u1', cves: ['CVE-2025-32463'] }] },
      },
    });
    expect(l.lifetimes.debian).toEqual({
      '12': { eol: '2028-06-30', extended: '2033-06-30' },
      '13': { eol: '2030-06-30' },
    });
  });

  it("isn't used when it is small, older, or not made of names and versions", async () => {
    await expect(buildChecked(fake())).rejects.toThrow(
      /the new lists aren't used: the catalog has 2 holes/,
    );
    const good = readLists()!;
    expect(problems(good, good)).toEqual([]);
    const change = (f: (l: Lists) => void) => {
      const l = structuredClone(good);
      f(l);
      return problems(l, good).join('; ');
    };
    expect(change((l) => (l.date = '2020-01-01'))).toContain('older than');
    expect(change((l) => (l.ubuntu = {}))).toContain('ubuntu has 0 fixes');
    expect(change((l) => (l.debian['debian:12']!.packages['a b'] = []))).toContain(
      'has a package "a b"',
    );
    expect(change((l) => (l.debian['debian:12']!.packages.sudo![0]!.fixed = '1;reboot'))).toContain(
      'has a version',
    );
    expect(change((l) => l.redhat['rhel:9']!.packages.kernel![0]!.cves.push('x'))).toContain(
      'has [',
    );
    expect(change((l) => (l.lifetimes = {}))).toContain('the lifetimes');
  });

  it('stops when a source is missing or broken', async () => {
    const api = 'https://api.github.com/repos/canonical/ubuntu-security-notices/git/trees/';
    await expect(build(fake({ [`${api}a`]: { tree: [] } }))).rejects.toThrow('have no cve');
    await expect(build(fake({ [`${api}c`]: { tree: [], truncated: true } }))).rejects.toThrow(
      'is cut',
    );
  });
});

describe('the committed lists', () => {
  it('are whole, checked and about systems people run', () => {
    const l = readLists();
    expect(l).toBeDefined();
    expect(problems(l!)).toEqual([]);
    for (const r of ['ubuntu:22.04', 'ubuntu:24.04'])
      expect(l!.ubuntu[r]!.packages.linux!.length).toBeGreaterThan(3);
    expect(l!.redhat['rhel:9']!.packages.kernel!.length).toBeGreaterThan(3);
    expect(l!.debian['debian:12']!.packages.linux!.length).toBeGreaterThan(3);
    expect(l!.lifetimes.ubuntu!['24.04']!.eol).toBe('2029-05-31');
    // gcc isn't told to have a hole because its documentation carries jQuery.
    expect(l!.redhat['rhel:9']!.packages.gcc).toBeUndefined();
  });
});

describe('reading over the network', () => {
  const answer = (status: number, body = '', url = 'https://x.example/') =>
    Object.defineProperty(new Response(status === 204 ? null : body, { status }), 'url', {
      value: url,
    });
  it('tries three times, tells a missing file from an error, and stays on HTTPS', async () => {
    let n = 0;
    const wait = () => Promise.resolve();
    const flaky = httpGet(
      (() => Promise.resolve(answer(++n < 3 ? 502 : 200, 'ok'))) as typeof fetch,
      wait,
    );
    expect(await flaky('https://x.example/')).toBe('ok');
    expect(n).toBe(3);
    expect(
      await httpGet(
        (() => Promise.resolve(answer(404))) as typeof fetch,
        wait,
      )('https://x.example/'),
    ).toBeUndefined();
    await expect(
      httpGet((() => Promise.resolve(answer(500))) as typeof fetch, wait)('https://x.example/'),
    ).rejects.toThrow('answered 500');
    await expect(
      httpGet(
        (() => Promise.resolve(answer(200, 'x', 'http://x.example/'))) as typeof fetch,
        wait,
      )('https://x.example/'),
    ).rejects.toThrow('led to http://');
  });
});
