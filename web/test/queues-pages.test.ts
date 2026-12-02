// SPDX-License-Identifier: AGPL-3.0-only
// Redis's, RabbitMQ's and Kafka's pages as definitions (1.7, docs/dev/application-page.md):
// every word they name exists, every jump pill names a section or a card, the drawers' titles
// and the line under them read from the item's own panels.
import { describe, expect, it } from 'vitest';
import type { Panel } from '@watchlog/api-types';
import { appPageOf } from '@/apps';
import type { AppPageDef, PageData, SectionDef } from '@/apps/types';
import { createPlugins } from './helpers';

const EMPTY: PageData = { panels: [], panel: () => undefined };
const sections = (d: AppPageDef): SectionDef[] =>
  d.sections.flatMap((x) => ('pair' in x ? x.pair : [x]));

/** Every key a definition names. */
function keysOf(d: AppPageDef): string[] {
  const out: string[] = [];
  for (const s of sections(d)) {
    out.push(s.titleKey, ...[s.subKey, s.hintKey].filter((k): k is string => !!k));
    if (s.kind === 'flow') {
      out.push(s.columns.left, s.columns.right);
      if (s.columns.middle) out.push(s.columns.middle);
      for (const k of [s.ariaKey, s.ribbonKey, s.failedKey]) if (k) out.push(k);
    }
    if (s.kind === 'rows' && s.noneKey) out.push(s.noneKey);
  }
  for (const j of d.jump) out.push(j.labelKey);
  for (const i of Object.values(d.items)) {
    out.push(i.eyebrowKey);
    if (i.alertKey) out.push(i.alertKey);
  }
  return out;
}

describe.each(['redis', 'rabbitmq', 'kafka'])('the %s definition', (type) => {
  const def = appPageOf(type)!;
  it('is found by its file and names only words that exist', async () => {
    expect(def.type).toBe(type);
    const { i18n } = await createPlugins('/');
    const te = i18n.global.te as (k: string) => boolean;
    expect(keysOf(def).filter((k) => !te(k))).toEqual([]);
  });
  it('has a jump pill only for its sections and its cards', () => {
    const ids = new Set(sections(def).map((s) => `sec-${s.id}`));
    for (const j of def.jump) expect(ids.has(j.id) || j.id.startsWith('card-'), j.id).toBe(true);
  });
});

describe('Redis', () => {
  const def = appPageOf('redis')!;
  const t = (k: string, v?: Record<string, unknown>) =>
    `${k.split('.').pop()}${v ? `(${Object.values(v).join(',')})` : ''}`;
  it('titles a prefix with its star, a command in capitals, a stream group as stream → group', () => {
    expect(def.items.prefix!.title!('session:', EMPTY)).toBe('session:*');
    expect(def.items.prefix!.title!('(no prefix)', EMPTY)).toBe('(no prefix)');
    expect(def.items.command!.title!('hgetall', EMPTY)).toBe('HGETALL');
    expect(def.items.group!.title!('orders\u0000billing', EMPTY)).toBe('orders → billing');
  });
  it("says a prefix's share, keys and TTL, and a command's rate and time, under the title", () => {
    const facts = (rows: [string, number | string][]): Panel[] => [
      {
        id: 'facts',
        kind: 'facts',
        title: 'x',
        span: 2,
        state: 'ok',
        rows: rows.map(([k, value]) => ({
          labelKey: `integrations.redis.panels.cols.${k}`,
          value,
        })),
      } as Panel,
    ];
    expect(
      def.drawerSub!(
        facts([
          ['share', 0.58],
          ['keys', 4_100_000],
          ['withTtl', 0.08],
        ]),
        t,
      ),
    ).toBe('share(58) · keys(4.1 M) · ttl(8)');
    expect(
      def.drawerSub!(
        facts([
          ['callsPerSecond', 2140],
          ['mean', 0.0021],
        ]),
        t,
      ),
    ).toBe('calls(2,140) · mean(2.1 ms)');
  });
});

describe('Kafka', () => {
  const def = appPageOf('kafka')!;
  const t = (k: string, v?: Record<string, unknown>) =>
    `${k.split('.').pop()}${v ? `(${Object.values(v).join(',')})` : ''}`;
  const facts = (rows: [string, number | string][]): Panel[] => [
    {
      id: 'facts',
      kind: 'facts',
      title: 'x',
      span: 2,
      state: 'ok',
      rows: rows.map(([k, value]) => ({ labelKey: `integrations.kafka.page.${k}`, value })),
    } as Panel,
  ];
  it("says a group's time behind, lag and members, a topic's rate, a broker's host", () => {
    expect(
      def.drawerSub!(
        facts([
          ['group.state', 'Empty'],
          ['group.members', 0],
          ['group.lag', 6000],
          ['group.behind', '22 min'],
        ]),
        t,
      ),
    ).toBe('behind(22 min) · lag(6,000) · members(0)');
    expect(
      def.drawerSub!(
        facts([
          ['group.members', 2],
          ['group.lag', 0],
          ['group.behind', '< 30 s'],
        ]),
        t,
      ),
    ).toBe('lag(0) · members(2)');
    expect(
      def.drawerSub!(
        facts([
          ['topic.in', '20/s'],
          ['topic.partitions', 3],
        ]),
        t,
      ),
    ).toBe('in(20/s) · partitions(3)');
    expect(
      def.drawerSub!(
        facts([
          ['broker.host', 'kafka-0.kafka'],
          ['broker.controller', '✓'],
        ]),
        t,
      ),
    ).toBe('host(kafka-0.kafka) · controller');
  });
});
