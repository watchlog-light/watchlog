// SPDX-License-Identifier: AGPL-3.0-only
// Every application's "Everything else" cards, with nothing read, 0, 1 and 2, as the dashboard
// shows them: no "1 pools", no "0 no replicas", no unit without its number. And the databases'
// first chart: idle, not read, and normal. Pure: made-up values, no database and no clock.
import { readFileSync } from 'node:fs';
import { renderTemplate } from '@watchlog/cause-words';
import { describe, expect, it } from 'vitest';
import type { QuerySeries } from '../src/lib/victoria.js';
import * as kafka from '../src/modules/integrations/pages/kafka-page.js';
import * as mongodb from '../src/modules/integrations/pages/mongodb-page.js';
import * as mysql from '../src/modules/integrations/pages/mysql-page.js';
import { cardsOf as noLogCards } from '../src/modules/integrations/pages/nginx-nologs.js';
import { summaries as nginxCards } from '../src/modules/integrations/pages/nginx-page.js';
import { summariesOf as fpmCards } from '../src/modules/integrations/pages/php-fpm-page.js';
import * as postgres from '../src/modules/integrations/pages/postgres-page.js';
import * as rabbitmq from '../src/modules/integrations/pages/rabbitmq-page.js';
import * as redis from '../src/modules/integrations/pages/redis-page.js';
import { summariesOf as traefikCards } from '../src/modules/integrations/pages/traefik-page.js';
import type { PageContext, SummariesPanel } from '../src/modules/integrations/pages/types.js';

const NOW = 1_800_000_000;
type V = number | null;
type Card = SummariesPanel['cards'][number];
type Text = Card['words'];

const json = (p: string) =>
  JSON.parse(readFileSync(new URL(`../../web/src/${p}`, import.meta.url), 'utf8')) as object;
const APPS = 'kafka mongodb mysql nginx php-fpm postgres rabbitmq redis traefik'.split(' ');
const merge = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  for (const [k, v] of Object.entries(b))
    if (v && typeof v === 'object' && a[k] && typeof a[k] === 'object')
      merge(a[k] as Record<string, unknown>, v as Record<string, unknown>);
    else a[k] = v;
  return a;
};
const EN = [...APPS.map((a) => `apps/${a}/en.json`)].reduce(
  (all, p) => merge(all, json(p) as Record<string, unknown>),
  json('i18n/en.json') as Record<string, unknown>,
);
const text = (t: Text, more: Record<string, unknown> = {}, value: V = 2) => {
  const template = t.key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], EN);
  expect(template, `${t.key} has a text`).toBeTypeOf('string');
  return renderTemplate(template as string, { ...t.values, ...more }, pluralOf(t.values, value));
};
/** What the dashboard's pluralOf picks a sentence's form by. */
function pluralOf(values: Text['values'], value: V): number {
  const n = Number(values?.n ?? values?.count ?? values?.instances ?? values?.of ?? value ?? 2);
  return Number.isFinite(n) ? n : 2;
}
/** The number and its words, as SummaryCards.vue puts them side by side. */
const shown = (c: Card) => {
  if (c.value === null) return text(c.words);
  const n =
    c.unit === 'ratio' ? `${Math.round(c.value * 100)}%` : Math.round(c.value).toLocaleString('en');
  const words = text(c.words, { value: n }, c.value);
  return words.startsWith(`${n} `) ? words : `${n} ${words}`;
};

const at = (v: V) => (v === null ? [] : ([[NOW, v]] as [number, number][]));
const series = (v: V, ...labels: Record<string, string>[]): QuerySeries[] =>
  v === null
    ? []
    : ((labels.length ? labels : [{}]).map((l) => ({ labels: l, points: at(v) })) as QuerySeries[]);
/** A page's context whose every query answers `v`, once per state it may be grouped by. */
const context = (
  v: V,
  labels: Record<string, string>[] = [{ state: 'used' }, { state: 'total' }],
) =>
  ({
    db: {},
    scope: {},
    row: { id: 'app', target: { kind: 'none' }, status_details: {} },
    range: 3600,
    now: NOW * 1000,
    vm: {
      query: async () => series(v, ...labels),
      queryRange: async () => series(v, ...labels),
    },
  }) as unknown as PageContext;
const times = <T>(v: V, f: (i: number) => T) => Array.from({ length: v ?? 0 }, (_, i) => f(i));
const database = (v: V) => ({
  now: NOW,
  reasons: [],
  owners: new Map(),
  conns: new Map(times(v, (i) => [`api-${i}`, 1] as [string, number])),
  tree: [],
  txns: [],
  waits: { by: {}, total: 0 },
  c: v,
  max: v === null ? null : 2,
});

const CARDS: Record<string, (v: V) => SummariesPanel | Promise<SummariesPanel>> = {
  Kafka: (v) =>
    kafka.cardsOf({
      brokers: times(v, (i) => ({
        id: `${i}`,
        up: true,
        log: v,
        usable: 1,
        total: 2,
        daysLeft: v,
      })),
      topics: times(v, () => ({ partitions: 2, offline: 0, under: v, underMin: 0 })),
      groups: [],
      moves: { leader: v ?? 0, isr: v ?? 0, controller: v ?? 0 },
      latency: { produce: v, fetch: v },
      quorum: v === null ? null : { leader: 1, voters: v, observers: v },
      controller: null,
      version: null,
      reasons: [],
      now: NOW,
    } as unknown as kafka.KafkaData),
  RabbitMQ: (v) =>
    rabbitmq.cardsOf({
      nodes: { up: v ?? 0, of: v ?? 0, versions: [], alarms: times(v, () => 'memory') },
      rows: times(v, (i) => ({ queue: `orders-${i}.dlq`, ready: v, unacked: 0 })),
      connections: at(v),
      channels: at(v),
      opened: at(v),
      memRatio: v,
      diskHead: v,
      deadLettered: v,
      closedPerMin: v,
      reasons: [],
      clients: [],
      now: NOW,
    } as unknown as rabbitmq.RabbitData),
  'Redis, a primary': (v) => redisCards(v, true),
  'Redis, a replica': (v) => redisCards(v, false),
  PostgreSQL: (v) => postgres.cardsOf(context(v), database(v) as unknown as postgres.PgData),
  'MySQL, a source': (v) => mysql.cardsOf(context(v && 0), database(v) as unknown as mysql.MyData),
  'MySQL, a replica': (v) => mysql.cardsOf(context(v), database(v) as unknown as mysql.MyData),
  MongoDB: (v) =>
    mongodb.cardsOf(context(v), {
      ...database(v),
      cache: { used: v, max: v === null ? null : 2, dirty: v },
      replicaSet: v !== null,
      members: times(v === null ? null : v + 1, (i) => ({
        name: `m${i}`,
        state: i ? 'SECONDARY' : 'PRIMARY',
        up: true,
        health: 1,
        lag: v,
      })),
      sizes: new Map(),
      collTime: new Map(),
    } as unknown as mongodb.MgData),
  Nginx: (v) =>
    nginxCards(
      {
        active: v,
        wc: v === null ? null : 2,
        dropped: v,
        workers: v,
        instances: v ?? 0,
        certDays: v,
        certSite: 'a.io',
      } as never,
      [],
      {
        topClient: series(v, { client: '203.0.113.9' }),
        classes: series(v, { class: 'browser' }),
        cache: true,
        cacheBy: series(v, { status: 'HIT' }),
        cacheSites: series(v, { site: 'a.io' }),
        openFiles: series(v),
        tls: series(v, { protocol: 'TLSv1.3' }),
        own: () => false,
      },
      [],
    ),
  'Nginx without its log': (v) =>
    noLogCards(
      {
        ups: times(v, (i) => ({ name: `up-${i}`, servers: 1, answering: 1 })),
        chart: {
          conns: series(v, { state: 'reading' }, { state: 'writing' }, { state: 'waiting' }),
        },
        conns: v,
        dropped: v,
      } as never,
      { src: { ingress: false } } as never,
    ),
  'PHP-FPM': (v) => fpm(v, 'node="a"'),
  'PHP-FPM without the agent': (v) => fpm(v, null),
  Traefik: (v) => traefik(v, false),
  'Traefik without its log': (v) => traefik(v, true),
};

function redisCards(v: V, primary: boolean) {
  return redis.cardsOf(
    {
      primary,
      lastSave: v === null ? null : NOW - v,
      saveOk: v === null ? null : 1,
      aof: v === null ? 1 : 0,
      aofOk: 1,
      fit: null,
      replicasKnown: v,
      replicasOnline: v,
      replicaLag: v,
      linkUp: v === null ? null : Math.min(v, 1),
      connected: at(v),
      blocked: at(v),
      maxclients: v,
      bufferRatio: v,
      groups: times(v, () => ({
        stream: 's',
        group: 'g',
        lag: v,
        pending: 0,
        consumers: v,
        active: v,
      })),
      clients: [],
      listed: [],
      reasons: [],
    } as unknown as redis.RedisData,
    NOW * 1000,
  );
}
const fpm = (v: V, node: string | null) =>
  fpmCards(
    { memory: v, memoryMax: v, queueMax: v, queueLen: v, started: v ?? 0, events: {} },
    times(v, (i) => ({
      name: `www-${i}`,
      busy: 1,
      idle: 1,
      queue: v,
      reached: v,
      memory: v,
    })) as never,
    { rows: [], ptraceDenied: 0, statusSlow: 0, events: {}, eventsSince: {} },
    { s: 'service="a"', node, status: true } as never,
  );
const traefik = (v: V, clientsOff: boolean) =>
  traefikCards(
    {
      certDays: v,
      certCn: 'a.io',
      certs: v ?? 0,
      certsSoon: v ?? 0,
      limited: v ?? 0,
      retries: v ?? 0,
      answered: v ?? 0,
      memory: v,
      cpu: v,
      started: v,
      restarts: v ?? 0,
      reloads: v ?? 0,
      reloadFailed: null,
      lastReload: null,
      clients: clientsOff ? null : v,
      topClient: clientsOff ? null : v,
      clientsOff,
      requests: v ?? 0,
    },
    { s: 'service="a"', metrics: true } as never,
  );

/** "1 pools", "1 consumer groups": a plural after exactly 1; verbs in -s are fine. */
const VERBS = /^(is|was|has|this|follows|waits|holds|needs|ms|s)$/;
const plurals = (t: string) =>
  [...t.matchAll(/(?<![\w.,:/-])1 ([a-z]+)(?: ([a-z]+))?/g)]
    .filter((m) => {
      const noun = [m[1], m[2]].findIndex((w) => !!w && /[^s]s$/.test(w));
      return noun === 0
        ? !VERBS.test(m[1]!)
        : noun === 1 && !VERBS.test(m[2]!) && !/^(of|in|on)$/.test(m[1]!);
    })
    .map((m) => m[0]);

describe('every card, with nothing read, 0, 1 and 2', () => {
  it('the check itself knows a wrong plural from a verb', () => {
    expect(plurals('1 pools')).toEqual(['1 pools']);
    expect(plurals('1 consumer groups')).toEqual(['1 consumer groups']);
    expect(plurals('1 pool, 11 pools, 1 follows, 0 requests')).toEqual([]);
  });

  it.each(Object.entries(CARDS))('%s', async (_app, build) => {
    const numbered = new Map<string, Set<string>>();
    const empty: Card[] = [];
    for (const v of [null, 0, 1, 2]) {
      const { cards } = await build(v);
      expect(cards.length).toBeGreaterThan(0);
      for (const c of cards) {
        const where = `${c.id} at ${v}`;
        const all = [
          shown(c),
          ...[c.text, ...c.legend.map((l) => l.text)].map((t) => t && text(t)),
        ];
        for (const t of all) {
          if (!t) continue;
          expect(plurals(t), `${where}: ${t}`).toEqual([]);
          expect(t, where).not.toMatch(/(^|[^\d.,])0 no\b/);
          // A value the text asks for and nobody gave.
          expect(t, where).not.toMatch(/[{}]|undefined|null|NaN|\[\[| [.,;]|^ /);
        }
        if (c.value === null) empty.push(c);
        else {
          // A noun that says "no ..." has no number at all, 0 or other.
          expect(text(c.words, { value: '' }), where).not.toMatch(/^\s*(no|none|not)\b/);
          numbered.set(c.id, (numbered.get(c.id) ?? new Set()).add(c.words.key));
        }
      }
    }
    // Without a value the words are others than the ones a number stands before.
    for (const c of empty)
      expect([...(numbered.get(c.id) ?? [])], `${c.id}: "${shown(c)}" stands alone`).not.toContain(
        c.words.key,
      );
  });
});

describe('the first chart of a database', () => {
  const WAITS = ['cpu', 'io', 'lock', 'client', 'other', 'running', 'ticket', 'flow_control'];
  const FIRST = { PostgreSQL: postgres.chartOf, MySQL: mysql.chartOf, MongoDB: mongodb.chartOf };
  const read = (points: (readonly [number, V])[]) => points.filter((p) => p[1] !== null);
  it.each(Object.entries(FIRST))(
    '%s: idle is a line at zero, not "no data"',
    async (_n, chartOf) => {
      const busy = async (v: V) =>
        (
          await chartOf(
            context(
              v,
              WAITS.map((wait) => ({ wait })),
            ),
            [],
          )
        ).views[0]!;
      for (const v of [0, 3]) {
        const own = (await busy(v)).series.filter((s) => s.stacked);
        expect(own.length).toBeGreaterThan(3);
        for (const s of own) expect(read(s.points).map((p) => p[1])).toEqual([v]);
      }
      const none = await busy(null);
      expect(none.series.flatMap((s) => read(s.points))).toEqual([]);
      expect(text({ key: none.emptyKey! })).toMatch(/none has been read in this range yet/);
    },
  );
});
