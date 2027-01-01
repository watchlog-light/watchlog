// SPDX-License-Identifier: AGPL-3.0-only
// What the Security page says and tells people to run (packages/security-words): every sentence
// has its template and its values, and a name the attacker chose never gets into a command
// unless it is a plain one, in quotes.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '@watchlog/cause-words';
import {
  AREAS,
  CHECKS,
  checkName,
  checksOf,
  isPlain,
  lockOut,
  rowsOf,
  sayLine,
  sayPhrase,
  SECURITY_WORDS,
  strangerSteps,
  templateOf,
  type Stranger,
} from '@watchlog/security-words';
import { samples } from '../../packages/security-words/test/samples.js';

const dates = { at: (iso: string) => `<${iso}>`, date: (iso: string) => `<${iso}>` };
const render = (key: string, values: Record<string, unknown>) => {
  const template = templateOf(key);
  if (template === undefined) throw new Error(`no words for ${key}`);
  const used = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  for (const name of used)
    if (values[name] === undefined) throw new Error(`${key} has no value for {${name}}`);
  return renderTemplate(template, values as Record<string, string | number>);
};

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
    /** The quote that is open at a place of a command. */
    const openAt = (cmd: string, at: number) => {
      let quote = '';
      for (const c of cmd.slice(0, at)) {
        if (quote) quote = c === quote ? '' : quote;
        else if (c === "'" || c === '"') quote = c;
      }
      return quote;
    };
    for (const f of samples(side, 'My.app_1'))
      for (const r of rowsOf([f], { side, machines: 1 }))
        for (const s of r.fixes.flatMap((x) => x.steps))
          for (const m of s.cmd?.matchAll(/My\.app_1/g) ?? [])
            // Inside "$(…)" quoting begins anew: there the name has its own quotes around it.
            expect(s.cmd!.at(m.index - 1) === "'" || openAt(s.cmd!, m.index) === "'", s.cmd).toBe(
              true,
            );
  });
});

it('a program whose file is gone is looked for by its process, not its file', () => {
  const first = (facts: Record<string, unknown>) =>
    rowsOf(
      [
        {
          id: '1',
          code: 'run_deleted',
          level: 'odd',
          found: '2026-12-29T00:00:00Z',
          facts: { node: 'web-1', kind: 'service', name: 'shop.service', gone: true, ...facts },
        },
      ],
      { side: 'servers', machines: 1 },
    )[0]!.fixes[0]!.steps[0]!;
  const look = (file: string) =>
    `sudo find /proc -maxdepth 2 -name exe -lname '${file} (deleted)' | cut -d/ -f3 | paste -sd, - | xargs -r ps -o user,lstart,args -p`;
  expect(first({ path: '/tmp/.x' }).cmd).toBe(look('/tmp/.x'));
  // Somebody's name was left out of the path: any name fits there.
  expect(first({ path: '/home/***/.x' }).cmd).toBe(look('/home/*/.x'));
  expect(first({ path: "/tmp/a' b" }).cmd).toBeUndefined();
  expect(first({ path: '/tmp/.x', gone: undefined }).cmd).toBe(
    "sudo ls -l --time-style=full-iso '/tmp/.x'",
  );
});

it('locks out only a plain account, and never root', () => {
  const locked = (user: string, more: Record<string, unknown> = {}) =>
    lockOut({ user, node: 'web-1', ...more });
  expect(locked('deploy').cmd).toBe("sudo usermod -e 1 'deploy' && sudo pkill -KILL -u 'deploy'");
  for (const user of ['root', ...BAD])
    for (const way of ['password', 'key', undefined]) {
      const { cmd, text } = locked(user, { way, key: 'SHA256:abc' });
      expect(cmd ?? '', user).not.toMatch(/usermod|pkill/);
      expect(render(text.key, text.values ?? {}).length).toBeGreaterThan(10);
    }
});

it('a container of a Compose file: what to change there, then the command that makes it so', () => {
  const of = (code: string, facts: Record<string, unknown>) =>
    rowsOf(
      [
        {
          id: '1',
          code,
          level: 'fix',
          found: '2026-12-29T00:00:00Z',
          facts: { node: 'web-2', workload: 'shop-1', folders: ['/etc'], ...facts },
        },
      ],
      { side: 'servers', machines: 3 },
    )[0]!.fixes[0]!.steps[0]!;
  const CODES = [
    'container_privileged',
    'container_docker_socket',
    'container_host_disk',
    'pod_host_network',
    'container_root',
  ];
  for (const code of CODES) {
    const step = of(code, { service: 'shop' });
    expect(step.cmd, code).toBe("sudo docker compose up -d 'shop'");
    expect(sayPhrase(step.where!, render, dates)).toBe(
      'Run this on web-2, in the folder of its Compose file',
    );
    // The command alone changes nothing: what to change in the file comes first.
    expect(sayPhrase(step.text, render, dates), code).toMatch(/Compose file first/);
    // Not of a Compose file, or a name that isn't plain: in words, without a command.
    for (const service of [undefined, ...BAD]) {
      const { cmd, text } = of(code, { service });
      expect(cmd, `${code} ${service}`).toBeUndefined();
      expect(sayPhrase(text, render, dates).length).toBeGreaterThan(20);
    }
  }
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

it('there are words for every reason an agent gives for what it couldn’t look at', () => {
  const root = new URL('../../agent/internal/security/', import.meta.url);
  const code = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'))
    .map((f) => readFileSync(new URL(f, root), 'utf8'))
    .join('\n');
  const reasons = new Set(
    [...code.matchAll(/^\s*(?:[Ww]hy|state)[A-Z]\w*\s*=\s*"([a-z-]+)"/gm)].map((m) => m[1]!),
  );
  // Nothing is there to look at, or the agent looks and counts another way: the page never says it.
  for (const quiet of ['ok', 'absent', 'swept', 'sampled']) reasons.delete(quiet);
  expect(reasons.size).toBeGreaterThan(14);
  for (const why of reasons)
    for (const key of [`blind.${why}`, `blind.${why}_fix`])
      expect(templateOf(key), key).toBeTypeOf('string');
});

describe('what stops a stranger (Egress, ADR-367)', () => {
  const SOURCES: Record<string, Stranger> = {
    container: { kind: 'container', name: 'backup' },
    compose: { kind: 'compose', name: 'api', project: 'storefront' },
    service: { kind: 'service', name: 'orders.service' },
    group: { kind: 'group', name: 'kworkerds' },
    image: { kind: 'image', name: 'ghcr.io/example/seed' },
    'image on Kubernetes': { kind: 'image', name: 'bash', namespace: 'shop' },
    ...Object.fromEntries(
      ['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'Pod'].map((workloadKind) => [
        workloadKind,
        { kind: 'workload', name: 'api', namespace: 'shop', workloadKind },
      ]),
    ),
  };
  const commands = (s: Stranger) => strangerSteps(s).map((x) => x.cmd ?? null);

  it.each(Object.entries(SOURCES))('%s: three steps, each with words', (_, source) => {
    const steps = strangerSteps(source);
    expect(steps).toHaveLength(3);
    for (const s of steps) expect(sayPhrase(s.text, render, dates)).toMatch(/^[A-Z].{5,}$/);
    expect(new Set(steps.map((s) => s.text.key)).size).toBe(3);
  });

  it('the commands, by what it is', () => {
    expect(commands(SOURCES.container!)).toEqual([
      "sudo docker logs --tail 50 'backup'",
      "sudo docker pause 'backup'",
      "sudo docker inspect 'backup'",
    ]);
    expect(commands(SOURCES.compose!)).toEqual([
      "sudo docker compose -p 'storefront' logs --tail 50 'api'",
      "sudo docker compose -p 'storefront' pause 'api'",
      "sudo docker compose -p 'storefront' ps -q 'api' | xargs -r sudo docker inspect",
    ]);
    expect(commands(SOURCES.service!)).toEqual([
      "sudo journalctl -u 'orders.service' -n 50",
      "sudo systemctl stop 'orders.service'",
      "systemctl cat 'orders.service'",
    ]);
    // A group's name is no process: nothing is stopped by it.
    expect(commands(SOURCES.group!)).toEqual([
      "ps -eo pid,user,lstart,args | grep -F 'kworkerds'",
      null,
      null,
    ]);
    expect(commands(SOURCES.Deployment!)[1]).toBe(
      "kubectl -n 'shop' scale 'deployment/api' --replicas=0",
    );
    expect(commands(SOURCES.CronJob!)[1]).toBe(
      `kubectl -n 'shop' patch 'cronjob/api' -p '{"spec":{"suspend":true}}'`,
    );
    // Deleted last: a pod that is gone no longer says what it read.
    expect(commands(SOURCES.Pod!)).toEqual([
      "kubectl -n 'shop' logs 'pod/api' --all-containers --tail=50",
      "kubectl -n 'shop' describe 'pod/api'",
      "kubectl -n 'shop' delete 'pod/api'",
    ]);
    // An image has no tag here, and its runs are gone: `ancestor=` would find none of them.
    expect(commands(SOURCES.image!)[0]).toBe(
      "(sudo docker ps -a; sudo docker events --since 24h --until 0s --filter event=start) | grep -F 'ghcr.io/example/seed'",
    );
  });

  it.each(BAD)('a name that isn’t plain is never put into a command: %j', (bad) => {
    for (const source of Object.values(SOURCES)) {
      for (const key of ['name', 'project', 'namespace'] as const) {
        if (!(key in source)) continue;
        // No namespace makes it a server's image.
        if (key === 'namespace' && bad === '') continue;
        const steps = strangerSteps({ ...source, [key]: bad } as Stranger);
        expect(steps).toHaveLength(3);
        for (const s of steps) if (s.cmd && bad) expect(s.cmd).not.toContain(bad);
        for (const s of steps) expect(s.cmd ?? '').not.toMatch(/null|undefined|''/);
      }
    }
  });
});
