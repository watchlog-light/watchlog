// SPDX-License-Identifier: AGPL-3.0-only
// Redis's and Valkey's page on one scroll (1.7; the design AppRedis), as a definition on the
// shared shell: 01 who uses what (the busiest clients and the heaviest commands, as two lists),
// 02 what fills the memory (key prefixes, worst first) beside 03 why it is slow or full, then
// the cards (Persistence, Replication, Clients and buffers, Streams). Its words are in
// ./en.json; its data is the backend's tab `page` (backend/src/modules/integrations/pages/
// redis-page.ts).
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from '@/lib/panels';
import { definePage, type Translate } from '../types';

const N = 'appPage.redis';

/** A facts row's value by the end of its label key. */
function fact(panels: Panel[], key: string): string | number | null | undefined {
  const f = panels.find((p) => p.kind === 'facts') as PanelOf<'facts'> | undefined;
  return f?.rows.find((r) => r.labelKey.endsWith(`.${key}`))?.value;
}
const pct = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) : null);
const num = (v: number) =>
  v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : v >= 1e4 ? `${Math.round(v / 1e3)} k` : String(v);
const time = (s: number) =>
  s >= 1
    ? `${+s.toFixed(1)} s`
    : s >= 0.001
      ? `${+(s * 1000).toFixed(1)} ms`
      : `${Math.round(s * 1e6)} µs`;

/**
 * The line under a drawer's title, from the item's own facts: "58% of the memory · 4.1 M keys ·
 * 8% with a TTL", "2,140 calls a second · 0.2 ms each", "3,400 waiting · 0 of 2 consumers".
 */
function drawerSub(panels: Panel[], t: Translate): string {
  const parts: string[] = [];
  const share = pct(fact(panels, 'share'));
  if (share !== null) {
    parts.push(t(`${N}.drawer.share`, { pct: share }));
    const keys = fact(panels, 'keys');
    if (typeof keys === 'number') parts.push(t(`${N}.drawer.keys`, { n: num(keys) }));
    const ttl = pct(fact(panels, 'withTtl'));
    if (ttl !== null) parts.push(t(`${N}.drawer.ttl`, { pct: ttl }));
    return parts.join(' · ');
  }
  const calls = fact(panels, 'callsPerSecond');
  if (typeof calls === 'number') {
    parts.push(
      t(`${N}.drawer.calls`, {
        n: calls >= 10 ? Math.round(calls).toLocaleString('en') : +calls.toFixed(1),
      }),
    );
    const mean = fact(panels, 'mean');
    if (typeof mean === 'number') parts.push(t(`${N}.drawer.mean`, { v: time(mean) }));
    return parts.join(' · ');
  }
  const lag = fact(panels, 'lag');
  if (typeof lag === 'number') {
    parts.push(t(`${N}.drawer.waiting`, { n: lag.toLocaleString('en') }));
    const c = fact(panels, 'consumers');
    if (typeof c === 'string') parts.push(t(`${N}.drawer.consumers`, { v: c }));
    return parts.join(' · ');
  }
  const card = (panels.find((p) => p.kind === 'cards') as PanelOf<'cards'> | undefined)?.items[0];
  if (card) {
    const opened = card.rows.find((r) => r.labelKey.endsWith('.opened'))?.value;
    if (typeof opened === 'number') parts.push(t(`${N}.drawer.opened`, { n: opened }, opened));
  }
  return parts.join(' · ');
}

export default definePage({
  type: 'redis',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, right: `${N}.flowRight` },
      open: { left: 'client', right: 'command' },
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'prefixes',
          titleKey: `${N}.prefixes`,
          subKey: `${N}.prefixesSub`,
          item: 'prefix',
          all: 'memory',
          noneKey: `${N}.prefixesNone`,
        },
        { kind: 'causes', id: 'causes', titleKey: `${N}.causes`, subKey: `${N}.causesSub` },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else`, subKey: 'appPage.elseSub' },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-prefixes', labelKey: `${N}.prefixes` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-persistence', labelKey: `${N}.persistence` },
    { id: 'card-replication', labelKey: `${N}.replication` },
    { id: 'card-clients', labelKey: `${N}.clients` },
  ],
  items: {
    prefix: {
      eyebrowKey: 'integrations.redis.item.prefix',
      title: (id) => (id === '(no prefix)' ? id : `${id}*`),
    },
    command: {
      eyebrowKey: 'integrations.redis.item.command',
      title: (id) => id.toUpperCase(),
    },
    client: { eyebrowKey: 'integrations.redis.item.client' },
    group: {
      eyebrowKey: 'integrations.redis.item.group',
      // "orders → billing": the stream and its group.
      title: (id) => id.split('\u0000').join(' → '),
    },
  },
  drawerSub,
});
