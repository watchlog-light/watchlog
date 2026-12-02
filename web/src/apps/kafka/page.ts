// SPDX-License-Identifier: AGPL-3.0-only
// Kafka's page on one scroll (1.7), as a definition on the shared shell: 01 producers → topics
// → consumer groups (ribbons from topics to the groups that read them; producers as a ranked
// list, since Kafka doesn't say which client writes which topic), 02 the consumer groups worst
// first beside 03 why it lags, then the cards (Brokers, Partitions, Disk, Controller). Its
// words are in ./en.json; its data is the backend's tab `page` (backend/src/modules/
// integrations/pages/kafka-page.ts).
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from '@/lib/panels';
import { definePage, type Translate } from '../types';

const N = 'appPage.kafka';

/**
 * The line under a drawer's title: a group's "22 min behind · lag 6,000 · 0 members", a topic's
 * rate and partitions, a broker's host, a client's connections.
 */
function drawerSub(panels: Panel[], t: Translate): string {
  const parts: string[] = [];
  const facts = (panels.find((p) => p.kind === 'facts') as PanelOf<'facts'> | undefined)?.rows;
  if (facts) {
    const v = (k: string) => facts.find((r) => r.labelKey.endsWith(`.${k}`))?.value;
    if (facts.some((r) => r.labelKey.includes('.group.'))) {
      const behind = v('behind');
      // "< 30 s" is keeping up: not said under the title.
      if (typeof behind === 'string' && behind !== '–' && !behind.startsWith('<'))
        parts.push(t(`${N}.drawer.behind`, { t: behind }));
      const lag = v('lag');
      if (typeof lag === 'number')
        parts.push(t(`${N}.drawer.lag`, { n: lag.toLocaleString('en') }));
      const m = v('members');
      if (typeof m === 'number') parts.push(t(`${N}.drawer.members`, { n: m }, m));
    } else if (facts.some((r) => r.labelKey.includes('.topic.'))) {
      const i = v('in');
      if (typeof i === 'string') parts.push(t(`${N}.drawer.in`, { v: i }));
      const n = v('partitions');
      if (typeof n === 'number') parts.push(t(`${N}.drawer.partitions`, { n }));
    } else {
      const h = v('host');
      if (typeof h === 'string') parts.push(t(`${N}.drawer.host`, { h }));
      if (v('controller') === '✓') parts.push(t(`${N}.drawer.controller`));
    }
    return parts.join(' · ');
  }
  const card = (panels.find((p) => p.kind === 'cards') as PanelOf<'cards'> | undefined)?.items[0];
  const opened = card?.rows.find((r) => r.labelKey.endsWith('.opened'))?.value;
  if (typeof opened === 'number') parts.push(t(`${N}.drawer.opened`, { n: opened }, opened));
  return parts.join(' · ');
}

export default definePage({
  type: 'kafka',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, middle: `${N}.flowMiddle`, right: `${N}.flowRight` },
      open: { left: 'client', middle: 'topic', right: 'group' },
      ribbonKey: `${N}.flowRibbon`,
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'groups',
          titleKey: `${N}.groups`,
          subKey: `${N}.groupsSub`,
          item: 'group',
          all: 'consumer_groups',
          noneKey: `${N}.groupsNone`,
        },
        { kind: 'causes', id: 'causes', titleKey: `${N}.causes`, subKey: `${N}.causesSub` },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else`, subKey: 'appPage.elseSub' },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-groups', labelKey: `${N}.groups` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-brokers', labelKey: `${N}.brokers` },
    { id: 'card-partitions', labelKey: `${N}.partitions` },
    { id: 'card-disk', labelKey: `${N}.disk` },
  ],
  items: {
    group: { eyebrowKey: 'integrations.kafka.item.group' },
    topic: { eyebrowKey: 'integrations.kafka.item.topic' },
    broker: { eyebrowKey: 'integrations.kafka.item.broker' },
    client: { eyebrowKey: 'integrations.kafka.item.client' },
  },
  drawerSub,
});
