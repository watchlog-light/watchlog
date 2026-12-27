// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page's words, charts and steps (ADR-334), without the page: every likely cause's
// headline and every default rule has a plain sentence with each value filled in, the step it
// gives is a whole command with the real names, and each chart is drawn from its data.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAppI18n } from '@/i18n';
import {
  drawLine,
  drawStrip,
  fitMarks,
  lastOn,
  stripEnd,
  lifeUsed,
  type LineChart,
  type StripChart,
} from '@/lib/problem-chart';
import { lastErrorLine, logsPath, problemFix } from '@/lib/problem-fix';
import {
  groupOf,
  groupRows,
  headerLines,
  problemRows,
  type ProblemsItem,
} from '@/lib/problem-groups';
import {
  CAUSE_CODES,
  causeStateOf,
  mergedWords,
  plainName,
  problemWords,
  subWords,
  whenWords,
  type Speak,
} from '@/lib/problem-words';
import { say } from '@/lib/causes';
import { HEADLINES } from './fixtures/cause-headlines';
import { problemItem } from './problem-fixture';

const { global: i18n } = createAppI18n();
const s: Speak = {
  t: (key, values, plural) =>
    plural === undefined ? i18n.t(key, values ?? {}) : i18n.t(key, values ?? {}, plural),
  has: (key) => i18n.te(key),
};
const NOW = Date.UTC(2026, 11, 25, 12);
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const BROKEN_TEXT = /\{\w+\}|\bnull\b|\bundefined\b|\bNaN\b|problems\.|\[\[|\]\]| {2}|\s%| \.| ,/;

/** Every text the row and the card would show. */
function texts(p: ProblemsItem, solved = false) {
  const w = problemWords(s, p, NOW, solved);
  const fix = solved ? null : problemFix(s, p, w);
  return {
    w,
    fix,
    all: [
      w.short,
      w.title,
      w.line,
      w.tiles?.from.name,
      w.tiles?.from.words,
      w.tiles?.to.name,
      w.tiles?.to.words,
      fix?.title,
      fix?.why,
      // A command's own spacing is right as it is, and so are a Go template's braces.
      fix?.command?.replace(/\{\{[^}]*\}\}/g, '').replace(/\s+/g, ' '),
    ].filter((x): x is string => typeof x === 'string'),
  };
}

/** The class table's rule keys, read from the server's file: one table, in one place. */
const classes = readFileSync('../backend/src/modules/overview/classes.ts', 'utf8').replace(
  /\r/g,
  '',
);
const table = classes.slice(classes.indexOf('const byClass'), classes.indexOf('/** Every known'));
const RULES = Object.fromEntries(
  ['broken', 'slower', 'soon', 'question'].map((c) => {
    const from = table.indexOf(`  ${c}: [`);
    return [
      c,
      [...table.slice(from, table.indexOf(']', from)).matchAll(/^\s*'([\w.]+)',$/gm)].map(
        (m) => m[1]!,
      ),
    ];
  }),
) as Record<ProblemsItem['class'], string[]>;

describe('words', () => {
  it('says every likely cause in a plain sentence, open and solved, with every value', () => {
    const bad: string[] = [];
    const root = {
      kind: 'workload',
      ref: 'shop/Deployment/api',
      name: 'api',
      platform: 'kubernetes',
    };
    const own = {
      kind: 'pod',
      ref: 'shop/web-1',
      name: 'shop/web-1',
      platform: 'kubernetes',
      workload: 'web',
      workloadKind: 'Deployment',
    };
    for (const [code, facts] of HEADLINES.filter(
      ([c]) => CAUSE_CODES.includes(c) || c.startsWith('image_pull'),
    ))
      for (const solved of [false, true]) {
        const headline = { code, facts };
        const p = problemItem({
          since: ago(17),
          labels: { namespace: 'shop', workload: 'web', workload_kind: 'Deployment' },
          causeState: 'likely',
          causeHeadline: headline,
          likelyCause: {
            rule: 'x',
            code,
            facts: {},
            since: null,
            headline,
            subject: 'pod:shop/web-1',
          },
          causeChain: [
            { object: own, code: 'crash', at: null, facts: {} },
            { object: root, code: 'root', at: ago(18), facts: {} },
          ],
        } as never);
        const { w, all } = texts(p, solved);
        if (w.topic === 'own') bad.push(`${code}: no words for ${JSON.stringify(facts)}`);
        if (!w.tiles) bad.push(`${code}: no tiles`);
        for (const x of all)
          if (BROKEN_TEXT.test(x)) bad.push(`${code}${solved ? ' (solved)' : ''}: "${x}"`);
      }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it('words every default rule of the class table', () => {
    const bad: string[] = [];
    const facts: Record<string, Record<string, unknown>> = {
      'cert.expiring': { notAfter: new Date(NOW + 11 * 86_400_000).toISOString() },
      'uptime.cert_expiring': { notAfter: new Date(NOW + 11 * 86_400_000).toISOString() },
      'job.missed': { missed: 1, expectedAt: ago(95) },
      'job.slow': { seconds: 5400, usualSeconds: 600 },
      'uptime.down': { error: { text: 'Connection refused' }, target: 'https://shop.example' },
      unreachable: { reason: 'Connection refused' },
      'docker.container.exited': { exitCode: 1 },
      'docker.container.unhealthy': { output: 'connection refused' },
      'k8s.deployment.unavailable': { ready: 0, desired: 2 },
    };
    // Enterprise's network rules and "unusual for this hour" keep the alert's own words.
    for (const key of [...RULES.broken, ...RULES.slower, ...RULES.soon].filter(
      (k) => !k.startsWith('network.') || k === 'network.connections.failed',
    )) {
      const cls = (Object.keys(RULES) as ProblemsItem['class'][]).find((c) =>
        RULES[c].includes(key),
      )!;
      const p = problemItem({
        class: cls,
        since: ago(180),
        rule: { id: 'r', key, name: 'A rule' },
        labels: { node: 'web-1', target: 'shop' },
        facts: { summary: '91% of its limit', value: 0.91, ...facts[key] },
      });
      const { w, all } = texts(p);
      if (w.topic === 'own' && key !== 'anomaly.unusual') bad.push(`${key}: no words`);
      for (const x of all) if (BROKEN_TEXT.test(x)) bad.push(`${key}: "${x}"`);
    }
    expect(bad, bad.join('\n')).toEqual([]);
  });

  it("says a service rule's number in its unit", () => {
    const title = (key: string, value: number, unit: string, part: 'title' | 'line' = 'title') =>
      texts(
        problemItem({
          class: 'slower',
          rule: { id: 'r', key, name: '' },
          about: { name: 'db', where: null, id: null, type: null },
          facts: { value, unit, summary: 'raw' },
        }),
      ).w[part];
    expect(title('mongodb_collscan_rate', 149.7, 'count')).toBe(
      'db searches whole collections, 150 times a minute',
    );
    expect(title('postgres_long_query', 1020, 'seconds')).toBe(
      'A query in db has run for 17 minutes',
    );
    expect(title('postgres_connections_high', 0.914, 'ratio', 'line')).toMatch(/^91% are in use/);
    expect(title('postgres_statement_slower', 4.11, 'count', 'line')).toBe(
      'It takes 4.1 times as long as usual.',
    );
    expect(title('nginx_latency_vs_usual', 2.74, 'ratio', 'line')).toBe(
      'It takes 2.7 times as long as usual.',
    );
  });

  it("keeps the alert's own words for a rule people wrote", () => {
    const { w, fix } = texts(
      problemItem({
        title: 'Queue is long',
        why: 'above 100',
        rule: { id: 'r', key: null, name: 'Queue' },
      }),
    );
    expect(w).toMatchObject({
      topic: 'own',
      title: 'Queue is long',
      line: 'web · Above 100',
      tiles: null,
    });
    expect(fix).toBeNull();
    // Its words may not say what it is about: the row does.
    const node = problemItem({
      kind: 'node',
      about: { name: 'worker-1', where: null, id: null, type: null },
      title: 'Node memory above 75%',
      why: '76.4 %',
      since: ago(14),
      rule: { id: 'r', key: null, name: 'Node memory above 75%' },
    });
    expect(problemWords(s, node, NOW).line).toBe('worker-1 · 76.4 %');
    const row = problemRows([node], NOW)[0]!;
    expect(subWords(s, row, problemWords(s, node, NOW), NOW)).toBe('14 min · worker-1');
    const [unseen] = problemRows([{ ...node, class: 'broken', since: null }], NOW);
    expect(subWords(s, unseen!, problemWords(s, unseen!.head, NOW), NOW)).toBe(
      'start unknown · worker-1',
    );
  });

  it('names an application without its place, and says what the application says of itself', () => {
    const redis = problemItem({
      class: 'slower',
      kind: 'application',
      about: { name: 'shop/redis', where: null, id: 'a1', type: 'redis' },
      rule: { id: 'r', key: 'redis_evicting', name: 'Redis evicting keys' },
      since: ago(2),
      causeState: 'possible',
      possibleCauses: [
        {
          rule: 'application_finding',
          code: 'application_finding',
          facts: { name: 'shop/redis', finding: 'memory_near_max' },
          since: null,
          where: {
            code: 'app_finding',
            facts: { pct: 100, member: 'redis-0', finding: 'memory_near_max', type: 'redis' },
            name: 'shop/redis',
            kind: 'application',
          },
        },
      ],
    } as never);
    const w = problemWords(s, redis, NOW);
    expect(w.title).toBe('redis is full, so it throws keys away');
    expect(w.tiles?.from).toMatchObject({
      name: 'Its own numbers',
      words: 'Memory is at 100% of maxmemory',
    });
    expect(w.tiles?.to.name).toBe('redis');
    expect(subWords(s, problemRows([redis], NOW)[0]!, w, NOW)).toBe('2 min · shop');
    expect(plainName('web-1/pool www')).toBe('pool www');
    expect(plainName('https://shop.example/pay')).toBe('https://shop.example/pay');
    expect(plainName('registry.io/team/api')).toBe('registry.io/team/api');
  });

  it('shows no lead beside a certificate that runs out: its date is the reason', () => {
    const cert = problemItem({
      class: 'soon',
      kind: 'application',
      about: { name: 'web-1/nginx.service', where: null, id: 'a1', type: 'nginx' },
      rule: { id: 'r', key: 'nginx_certificate_expiring', name: '' },
      facts: { value: 10 * 86_400, unit: 'seconds' },
      causeState: 'possible',
      possibleCauses: [
        { rule: 'application_finding', code: 'application_finding', facts: {}, since: null },
      ],
    } as never);
    expect(causeStateOf(cert)).toBeNull();
    const { w, fix } = texts(cert);
    expect(w.title).toBe('A certificate of nginx.service ends in 10 days');
    expect(w.tiles).toBeNull();
    expect(fix?.why).toContain('web-1');
  });

  it('counts alerts as alerts, and things without one as problems', () => {
    const one = problemItem();
    const app = problemItem({ id: 'object:Application:a1', alertId: null });
    expect(mergedWords(s, { head: one, others: [one] })).toBe('2 alerts, one cause');
    expect(mergedWords(s, { head: app, others: [one, app] })).toBe('3 problems, one cause');
  });

  it('a run killed for memory says so in its lead', () => {
    const job = problemItem({
      kind: 'job',
      about: { name: 'report', where: 'shop', id: 'j', type: null },
      rule: { id: 'r', key: 'job.failed', name: '' },
      facts: { failedRuns: 5 },
      causeState: 'possible',
      possibleCauses: [
        {
          rule: 'job_failed',
          code: 'job_failed',
          facts: {},
          since: null,
          where: {
            code: 'job_pod_exit',
            facts: { exitCode: 137, reason: 'OOMKilled' },
            name: 'report-1-x',
            kind: 'pod',
            workload: 'report',
          },
        },
      ],
    } as never);
    expect(problemWords(s, job, NOW).tiles?.from.words).toBe('ran out of memory');
  });

  it('a version that came after the problem began gets no time', () => {
    const crash = (since: string) =>
      problemItem({
        kind: 'service',
        about: { name: 'pay.service', where: 'web-1', id: null, type: null },
        rule: { id: 'r', key: 'server.unit.failed', name: '' },
        since,
        causeState: 'likely',
        causeHeadline: { code: 'bad_change_crash', facts: { name: 'pay.service', exitCode: 1 } },
        causeChain: [
          { code: 'unit_failed', object: { kind: 'host', name: 'pay.service' }, facts: {} },
          {
            code: 'change',
            object: { kind: 'change', ref: 'Service/web-1/pay.service', name: 'pay.service' },
            facts: {},
            at: ago(20),
          },
        ],
      } as never);
    expect(problemWords(s, crash(ago(18)), NOW).tiles?.from.words).toMatch(/^went live \d\d:\d\d$/);
    expect(problemWords(s, crash(ago(30_000)), NOW).tiles?.from.words).toBe('changed');
  });

  it('says when: now, a moment, a day, or how long is left', () => {
    const when = (over: Partial<ProblemsItem>) =>
      whenWords(s, problemRows([problemItem(over)], NOW)[0]!, NOW);
    const rule = (key: string) => ({ id: 'r', key, name: '' });
    expect(when({ since: ago(17) })).toBe('Now, for 17 minutes');
    expect(when({ since: ago(8), rule: rule('k8s.container.oomkilled') })).toBe(
      'Killed 8 minutes ago',
    );
    expect(when({ since: '2026-11-07T10:00:00Z' })).toBe('Since 7 November');
    expect(
      when({
        class: 'soon',
        since: ago(8000),
        rule: rule('cert.expiring'),
        facts: { notAfter: new Date(NOW + 11 * 86_400_000).toISOString() },
      }),
    ).toBe('In 11 days');
    expect(when({ since: null })).toBe("Broken now. WatchLog didn't see it start.");
    expect(when({ since: null, class: 'slower' })).toBe('Now');
  });
});

describe('groups', () => {
  const item = (id: string, over: Partial<ProblemsItem>) => problemItem({ id, row: id, ...over });
  const mixed = [
    item('question', { class: 'question', since: ago(5) }),
    item('days', { since: ago(60 * 24 * 4) }),
    item('soon', { class: 'soon', since: ago(5) }),
    item('slower', { class: 'slower', since: ago(5) }),
    item('unknown', { since: null }),
    item('today', { since: ago(60 * 5) }),
    item('hour-old', { since: ago(59), causeState: 'likely' }),
    item('hour-new', { since: ago(2), causeState: 'likely' }),
  ];
  it('orders by what to do first, the newest first in each, and hides the empty ones', () => {
    expect(groupRows(problemRows(mixed, NOW)).map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual(
      [
        ['hour', ['hour-new', 'hour-old']],
        ['today', ['today']],
        ['unknown', ['unknown']],
        ['slower', ['slower']],
        ['soon', ['soon']],
        ['days', ['days']],
        ['question', ['question']],
      ],
    );
    expect(groupRows(problemRows([mixed[2]!], NOW)).map((g) => g.key)).toEqual(['soon']);
  });
  it('cuts at one hour and at one day; an unknown start claims no day', () => {
    const at = (m: number) => groupOf({ class: 'broken', since: ago(m) }, NOW);
    expect([at(59.9), at(60), at(24 * 60), at(24 * 60 + 1)]).toEqual([
      'hour',
      'today',
      'today',
      'days',
    ]);
    expect(groupOf({ class: 'broken', since: null }, NOW)).toBe('unknown');
    expect(groupOf({ class: 'slower', since: null }, NOW)).toBe('slower');
  });
  it('makes one row of the items with one cause', () => {
    const rows = problemRows(
      [
        item('a', { since: ago(3) }),
        item('b', { since: ago(2), row: 'a' }),
        item('c', { since: ago(1) }),
      ],
      NOW,
    );
    expect(rows.map((r) => [r.id, r.head.id, r.others.map((o) => o.id)])).toEqual([
      ['c', 'c', []],
      ['a', 'a', ['b']],
    ]);
  });
  it('says the header in one line, without a sentence that would say 0', () => {
    const line = (items: ProblemsItem[]) =>
      headerLines(problemRows(items, NOW))
        .map((l) => say(s.t, l))
        .join(' ');
    expect(line(mixed)).toBe(
      '8 open. WatchLog knows why for 2. Start with the 2 that broke in the last hour.',
    );
    expect(line([mixed[3]!, mixed[2]!])).toBe('2 open. Start with the one that works, but slower.');
    const unseen = item('unseen', { since: null });
    expect(line([unseen, mixed[3]!])).toBe('2 open. Start with the one that is broken now.');
    expect(line([mixed[0]!])).toBe('Nothing open. One question for you.');
    expect(line([])).toBe('Nothing open.');
  });
});

describe('what to do', () => {
  const step = (over: object) => texts(problemItem(over as never)).fix;
  const rule = (key: string) => ({ id: 'r', key, name: '' });
  it('builds the command from the real place and names', () => {
    const kube = {
      namespace: 'shop',
      workload: 'web',
      workload_kind: 'Deployment',
      container: 'app',
    };
    const limit = { code: 'oom_limit', facts: { name: 'web', limitBytes: 268435456, n: 3 } };
    const chain = (object: object, facts = {}) => ({
      causeState: 'likely',
      causeChain: [{ object, code: 'oom_killed', at: ago(5), facts }],
    });
    const pod = {
      kind: 'pod',
      ref: 'shop/web-1',
      name: 'web-1',
      platform: 'kubernetes',
      workload: 'web',
      workloadKind: 'Deployment',
    };
    expect(step({ labels: kube, causeHeadline: limit, ...chain(pod) })?.command).toContain(
      'kubectl set resources deployment/web -n shop \\\n    -c app --limits=memory=512Mi',
    );
    const container = {
      kind: 'container',
      ref: 'web-1/billing',
      name: 'billing',
      platform: 'docker',
    };
    expect(
      step({
        kind: 'container',
        labels: { node: 'web-1', container: 'billing' },
        causeHeadline: limit,
        ...chain(container),
      })?.command,
    ).toMatch(/^docker update [\s\S]*billing$/);
    const release = { code: 'bad_change_crash', facts: { name: 'web', exitCode: 1 } };
    expect(step({ labels: kube, causeHeadline: release, ...chain(pod) })?.command).toBe(
      'kubectl -n shop rollout undo deployment/web',
    );
  });
  it('falls back per kind: a crash or a failed unit or job reads its lines, a certificate is renewed', () => {
    const cases: [object, string | null][] = [
      [
        { rule: rule('server.unit.failed'), labels: { node: 'web-1', unit: 'mail.service' } },
        'journalctl -u mail.service -n 50',
      ],
      [
        {
          rule: rule('docker.container.restarting'),
          labels: { node: 'web-1', container: 'billing' },
        },
        'docker logs --tail 50 billing',
      ],
      [
        {
          rule: rule('k8s.pod.crashloop'),
          labels: { namespace: 'shop', pod: 'web-1', container: 'app' },
        },
        'kubectl -n shop logs web-1 -c app --previous --tail=50',
      ],
      [
        {
          kind: 'job',
          rule: rule('job.failed'),
          about: { name: 'backup.timer', where: 'web-1', id: null, type: null },
          labels: { node: 'web-1', job: 'backup.timer' },
          facts: { jobKind: 'timer', exitCode: 1 },
        },
        'journalctl -u backup.service -n 50',
      ],
      [
        {
          kind: 'job',
          rule: rule('job.failed'),
          labels: { namespace: 'shop', workload: 'nightly', workload_kind: 'CronJob' },
        },
        'kubectl -n shop describe cronjob nightly',
      ],
      [
        {
          kind: 'certificate',
          rule: rule('cert.expiring'),
          facts: { renewedBy: 'certbot.timer', notAfter: ago(60) },
        },
        'sudo certbot renew',
      ],
      [
        {
          kind: 'certificate',
          rule: rule('cert.expiring'),
          labels: { node: 'web-1' },
          facts: { notAfter: ago(60) },
        },
        null,
      ],
      [
        {
          kind: 'server',
          rule: rule('agent.not_reporting'),
          labels: { node: 'web-1', agent: 'docker' },
        },
        'systemctl status watchlog-agent',
      ],
    ];
    for (const [over, command] of cases) {
      const f = step(over);
      expect(f?.title, JSON.stringify(over)).toBeTruthy();
      expect(f?.command ?? null).toBe(command);
    }
  });
  it('quotes a name the shell would read otherwise, and gives no command without a name', () => {
    expect(
      step({
        rule: rule('docker.container.restarting'),
        labels: { node: 'web-1', container: 'a b;rm' },
      })?.command,
    ).toBe("docker logs --tail 50 'a b;rm'");
    expect(step({ rule: rule('server.unit.failed'), labels: {} })).toBeNull();
    expect(step({ class: 'question', rule: rule('egress.raw_ip') })).toBeNull();
  });
  it('reads the last error line of what crashed, on servers and in clusters', () => {
    const p = (over: object) => problemItem(over as never);
    expect(
      logsPath(
        p({ rule: rule('server.unit.failed'), labels: { node: 'web-1', unit: 'mail.service' } }),
        'c1',
      ),
    ).toBe('/clusters/c1/servers/web-1/workloads/service%3Amail.service/logs?lines=50');
    expect(
      logsPath(
        p({ rule: rule('k8s.pod.crashloop'), labels: { namespace: 'shop', pod: 'web-1' } }),
        'c1',
      ),
    ).toBe('/clusters/c1/pods/shop/web-1/logs?lines=50&previous=true');
    expect(
      logsPath(p({ rule: rule('node.cpu.high'), labels: { node: 'web-1' } }), 'c1'),
    ).toBeNull();
    const lines = ['starting', '2026-12-25T11:59:58Z ERROR: config not found', 'bye'].map(
      (text) => ({ text }),
    );
    expect(lastErrorLine(lines)).toBe('config not found');
    expect(lastErrorLine([{ text: 'all good' }])).toBeNull();
  });
});

describe('charts', () => {
  it('names the number behind every service rule in plain words', () => {
    const defaults = readFileSync('../backend/src/modules/integrations/alert-defaults.ts', 'utf8');
    const metrics = [...defaults.matchAll(/^\s*metric: '([^']+)'/gm)].map((m) => m[1]!);
    expect(metrics.length).toBeGreaterThan(50);
    const dates = /(certificate\.expiry)$/; // drawn as the certificate's life
    expect(
      metrics.filter((m) => !dates.test(m) && !s.has(`problems.metric.${m.replaceAll('.', '_')}`)),
    ).toEqual([]);
  });
  it('steps its axis in round numbers of its unit', () => {
    const ticks = (unit: string, max: number) =>
      drawLine({
        kind: 'line',
        from: 0,
        to: 10,
        metric: 'x',
        unit,
        points: [
          [0, 0],
          [10, max],
        ],
        bad: null,
        limit: null,
      } as unknown as LineChart).ticks.map((k) => k.value);
    expect(ticks('seconds', 1180)).toEqual([0, 600, 1200]);
    expect(ticks('bytes', 250 * 2 ** 20)).toEqual([0, 128 * 2 ** 20, 256 * 2 ** 20]);
    expect(ticks('ratio', 0.91)).toEqual([0, 0.5, 1]);
    expect(ticks('count', 165)).toEqual([0, 100, 200]);
  });
  const line: LineChart = {
    kind: 'line',
    from: 0,
    to: 100,
    metric: 'x',
    unit: 'ratio',
    points: [
      [0, 0.2],
      [50, 0.6],
      [100, 1],
    ],
    bad: { op: '>', value: 0.8 },
    limit: 0.8,
  } as unknown as LineChart;
  it('draws a line orange only from where it crosses its threshold', () => {
    const d = drawLine(line);
    expect(d.fine).toMatch(/^M0 /);
    expect(d.bad).toMatch(/^M75 .*L100 /);
    expect(d.wash).toMatch(/Z$/);
    expect(drawLine({ ...line, bad: null } as LineChart).bad).toBe('');
  });
  it('shows a crash of a few seconds on a day-long strip, also at its very end', () => {
    const strip = {
      kind: 'strip',
      from: 0,
      to: 86_400,
      words: 'running',
      segments: [{ from: 0, to: 86_400, on: true }],
      crashes: [43_200, 86_400],
    } as unknown as StripChart;
    for (const small of [true, false]) {
      const widths = [...drawStrip(strip, { small }).off.matchAll(/M([\d.]+) \d+H([\d.]+)/g)].map(
        (m) => Number(m[2]) - Number(m[1]),
      );
      expect(widths).toHaveLength(2);
      for (const w of widths) expect(w).toBeGreaterThanOrEqual(small ? 3.39 : 0.49);
    }
    // Forty short crashes in a day: seen, and still mostly green.
    const many = { ...strip, crashes: Array.from({ length: 40 }, (_, i) => i * 2160 + 60) };
    const total = [...drawStrip(many, { small: true }).off.matchAll(/M([\d.]+) \d+H([\d.]+)/g)]
      .map((m) => Number(m[2]) - Number(m[1]))
      .reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(20);
    expect(total).toBeLessThan(50);
    expect(lastOn(strip)).toBe(true);
    expect(stripEnd(strip)).toBe(Math.max(...strip.segments.map((x) => x.to)));
  });
  it('keeps the newest marks when two would overlap, and says how much of a life is used', () => {
    const marks = [10, 85, 90].map((ts) => ({ ts, label: `${ts}` }));
    expect(fitMarks(marks, 0, 100).map((m) => m.ts)).toEqual([10, 90]);
    expect(lifeUsed({ kind: 'validity', from: 0, to: 100, now: 88 } as never)).toBeCloseTo(0.88);
  });
});
