// SPDX-License-Identifier: AGPL-3.0-only
// What the Security page says and tells people to run (packages/security-words): every sentence
// has its template and its values, and a name the attacker chose never gets into a command
// unless it is a plain one, in quotes.
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '@watchlog/cause-words';
import {
  AREAS,
  CHECKS,
  checkName,
  checksOf,
  isPlain,
  rowsOf,
  sayLine,
  sayPhrase,
  SECURITY_WORDS,
  templateOf,
  type SecurityCode,
  type SecurityFinding,
  type SecuritySide,
} from '@watchlog/security-words';

const dates = { at: (iso: string) => `<${iso}>`, date: (iso: string) => `<${iso}>` };
const render = (key: string, values: Record<string, unknown>) => {
  const template = templateOf(key);
  if (template === undefined) throw new Error(`no words for ${key}`);
  const used = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  for (const name of used)
    if (values[name] === undefined) throw new Error(`${key} has no value for {${name}}`);
  return renderTemplate(template, values as Record<string, string | number>);
};

/** Findings with every fact a check can have, one of each kind it makes, on a side. */
function samples(side: SecuritySide, name: string): SecurityFinding[] {
  const node = side === 'servers' ? name : 'node-1';
  const door = { namespace: name, name, type: 'NodePort', port: 6379, nodePort: 30379, public: '' };
  const on = (code: SecurityCode, facts: Record<string, unknown>): SecurityFinding => ({
    code,
    level: CHECKS[code].level,
    facts,
  });
  const port = { node, port: 6379, inside: 6379, grade: 'open', by: 'container', name };
  const since = '2026-12-28T09:12:00.000Z';
  const thing =
    side === 'servers'
      ? { node, name, project: name }
      : { namespace: name, kind: 'Deployment', name };
  const all = [
    ...(['docker_api_open', 'redis_open', 'mysql_open', 'mongodb_open'] as const).flatMap((c) => [
      on(c, port),
      on(c, { ...port, by: 'service', grade: 'reached', name: `${name}.service` }),
    ]),
    on('postgres_open', port),
    on('postgres_open', { ...port, login: 'none' }),
    on('postgres_open', { ...port, login: 'none', by: 'service', name: `${name}.service` }),
    on('postgres_open', { ...port, by: 'service', name: `${name}.service` }),
    on('kafka_es_open', { ...port, what: 'kafka' }),
    on('kafka_es_open', { ...port, what: 'elasticsearch' }),
    ...(['ssh_password', 'ssh_root'] as const).flatMap((c) =>
      [
        { some: false, include: true, os: 'ubuntu' },
        { some: true, include: true, os: 'rocky' },
        { some: false, include: false, os: 'x' },
      ].map((x) => on(c, { node, port: 22, grade: 'open', ...x })),
    ),
    on('admin_page_open', { ...port, app: 'admin:portainer' }),
    on('admin_page_open', { ...door, app: 'admin:kibana', grade: 'open' }),
    on('kube_api_open', { node, anonymous: true, readOnly: false }),
    ...['LoadBalancer', 'NodePort', 'HostPort', 'ExternalIP', 'Ingress'].map((type) =>
      on('service_db_public', { ...door, type, db: 'redis' }),
    ),
    on('port_new', { ...port, since }),
    on('port_new', { ...door, since }),
    on('firewall_off', {
      node,
      os: 'debian',
      tool: '',
      keep: [22],
      closes: [1, 2, 3, 4, 5, 6],
      docker: true,
    }),
    on('firewall_off', {
      node,
      os: 'rocky',
      tool: 'firewalld',
      keep: [22],
      closes: [5432],
      docker: false,
    }),
    on('firewall_off', { node, os: 'arch', tool: '', keep: [], closes: [], docker: false }),
    on('container_privileged', { ...thing, containers: [name] }),
    on('container_docker_socket', { ...thing, runtime: 'docker' }),
    on('container_host_disk', { ...thing, folders: ['/etc'] }),
    on('container_root', {
      ...(side === 'servers' ? { node, project: name } : { namespace: name }),
      n: 2,
      workloads: [
        { kind: 'Deployment', name },
        { kind: 'Pod', name: `${name}2` },
      ],
    }),
    on('cluster_admin_new', {
      binding: name,
      subjects: [{ kind: 'User', name }],
      createdAt: since,
    }),
    on('cluster_admin_new', {
      binding: name,
      namespace: name,
      subjects: [{ kind: 'User', name }],
      createdAt: since,
    }),
    on('cluster_admin_new', {
      binding: name,
      anyone: 'login',
      subjects: [{ kind: 'Group', name }],
      createdAt: since,
    }),
    ...['Deployment', 'DaemonSet', 'CronJob', 'Pod', 'Rollout'].map((kind) =>
      on('image_unknown_source', { ...thing, kind, source: name, since }),
    ),
    on('pod_host_network', thing),
    ...['ubuntu', 'rocky', 'x'].flatMap((os) => [
      on('kernel_exploited', {
        node,
        os,
        package: 'linux',
        names: [],
        installed: '1',
        fixed: '2',
        cves: ['CVE-2026-1'],
        pro: os === 'ubuntu',
      }),
      on('package_exploited', {
        node,
        os,
        package: 'openssl',
        names: ['libssl3'],
        installed: '1',
        fixed: '2',
        cves: ['CVE-2026-1', 'CVE-2026-2'],
        pro: false,
      }),
    ]),
    on('reboot_pending', { node, reason: 'kernel', os: 'ubuntu' }),
    on('os_end_of_life', { node, id: 'ubuntu', name: 'Ubuntu 20.04', ended: '2025-05-31' }),
    on('os_end_of_life', { node, id: 'rhel', name: 'Red Hat 7', ended: '2024-06-30', paid: true }),
  ];
  return all.filter((f) => CHECKS[f.code as SecurityCode].sides.includes(side));
}

const BAD = [
  'x; touch /tmp/pwned',
  '$(id)',
  '`id`',
  "a' || id #",
  'a"b',
  '-rf',
  'a b',
  'a\nb',
  '..',
  'a|b',
  '<img src=x onerror=alert(1)>',
  '{names}',
  'ein-name-mit-ü',
  '',
];

describe.each(['servers', 'kubernetes'] as const)('on %s', (side) => {
  it('every check has words, and every finding a title, a line and a fix', () => {
    const findings = samples(side, 'web-1');
    expect(new Set(findings.map((f) => f.code))).toEqual(new Set(checksOf(side)));
    for (const code of checksOf(side))
      expect(sayPhrase(checkName(code, side), render, dates)).not.toBe('');
    // One by one, two and four together, and all.
    const sets = [
      ...findings.map((f) => [f]),
      findings,
      findings.flatMap((f) => [f, f]),
      samples(side, 'web-2').concat(findings),
    ];
    for (const set of sets) {
      const rows = rowsOf(set, { side, machines: 3 });
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        const text = [
          sayPhrase(r.title, render, dates),
          sayLine(r.line, render, dates),
          ...r.fixes.flatMap((f) => [
            sayPhrase(f.place, render, dates),
            ...f.steps.flatMap((s) => [
              sayPhrase(s.text, render, dates),
              s.where ? sayPhrase(s.where, render, dates) : 'x',
            ]),
          ]),
        ];
        for (const t of text) {
          expect(t, r.id).not.toBe('');
          expect(t, r.id).not.toMatch(/undefined|null|\[object|\[\[|\{|\}| \| /);
        }
        expect(r.fixes.every((f) => f.steps.length > 0)).toBe(true);
      }
    }
  });

  it.each(BAD)('a name like %j never gets into a command', (name) => {
    expect(isPlain(name)).toBe(false);
    for (const f of samples(side, name)) {
      for (const r of rowsOf([f], { side, machines: 1 })) {
        for (const s of r.fixes.flatMap((x) => x.steps)) {
          if (name && s.cmd) expect(s.cmd.includes(name), `${r.id}: ${s.cmd}`).toBe(false);
          // Nothing is left of it either: a command with a gap would do something else.
          if (s.cmd) expect(s.cmd).not.toMatch(/undefined|(?<!\/dev\/)null|''|name= /);
        }
      }
    }
  });

  it('a plain name is always in quotes', () => {
    for (const f of samples(side, 'My.app_1'))
      for (const r of rowsOf([f], { side, machines: 1 }))
        for (const s of r.fixes.flatMap((x) => x.steps))
          for (const m of s.cmd?.matchAll(/(.?)(?:[a-z]+\/)?My\.app_1/g) ?? [])
            expect(["'", '"', '-'], `${s.cmd}`).toContain(m[1]);
  });
});

it('every check belongs to an area, and no template is left without a use of its section', () => {
  for (const [code, c] of Object.entries(CHECKS)) {
    expect(AREAS, code).toContain(c.area);
    expect(c.sides.length, code).toBeGreaterThan(0);
  }
  const flat = (o: object): string[] =>
    Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : flat(v as object)));
  for (const t of flat(SECURITY_WORDS)) {
    expect(t).not.toContain('@');
    expect(t).not.toMatch(/unhackable|complete protection|100 ?%|guarantee/i);
  }
});
