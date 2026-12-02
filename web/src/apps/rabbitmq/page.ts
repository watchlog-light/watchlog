// SPDX-License-Identifier: AGPL-3.0-only
// RabbitMQ's page on one scroll (1.7), as a definition on the shared shell: 01 the message flow
// in three columns (publishers → queues → consumers, as ranked lists: RabbitMQ doesn't say who
// publishes to or consumes which queue), 02 the queues worst first beside 03 why it backs up,
// then the cards (Nodes, Alarms, Connections and churn, Dead letters). Its words are in
// ./en.json; its data is the backend's tab `page` (backend/src/modules/integrations/pages/
// rabbitmq-page.ts).
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from '@/lib/panels';
import { definePage, type Translate } from '../types';

const N = 'appPage.rabbitmq';

/**
 * The line under a drawer's title: a queue's "3,400 ready · 0 consumers", a client's
 * connections, a node's version and connections.
 */
function drawerSub(panels: Panel[], t: Translate): string {
  const parts: string[] = [];
  const tiles = (panels.find((p) => p.kind === 'stat') as PanelOf<'stat'> | undefined)?.tiles;
  if (tiles) {
    const v = (id: string) => tiles.find((x) => x.id === id)?.value;
    const ready = v('ready');
    if (typeof ready === 'number')
      parts.push(t(`${N}.drawer.ready`, { n: ready.toLocaleString('en') }));
    const unacked = v('unacked');
    if (typeof unacked === 'number' && unacked > 0)
      parts.push(t(`${N}.drawer.unacked`, { n: unacked.toLocaleString('en') }));
    const c = v('consumers');
    if (typeof c === 'number') parts.push(t(`${N}.drawer.consumers`, { n: c }, c));
    return parts.join(' · ');
  }
  const node = (panels.find((p) => p.kind === 'nodes') as PanelOf<'nodes'> | undefined)?.items[0];
  if (node) {
    if (node.version) parts.push(t(`${N}.drawer.version`, { v: node.version }));
    if (node.connections !== null)
      parts.push(t(`${N}.drawer.connections`, { n: node.connections.toLocaleString('en') }));
    return parts.join(' · ');
  }
  const card = (panels.find((p) => p.kind === 'cards') as PanelOf<'cards'> | undefined)?.items[0];
  const opened = card?.rows.find((r) => r.labelKey.endsWith('.opened'))?.value;
  if (typeof opened === 'number') parts.push(t(`${N}.drawer.opened`, { n: opened }, opened));
  return parts.join(' · ');
}

/** A queue's drawer id is its name, or "vhost\u0000queue" outside the default vhost. */
const queueTitle = (id: string) => id.split('\u0000').join('/');

export default definePage({
  type: 'rabbitmq',
  sections: [
    {
      kind: 'flow',
      id: 'flow',
      titleKey: `${N}.flow`,
      subKey: `${N}.flowSub`,
      hintKey: `${N}.flowHint`,
      columns: { left: `${N}.flowLeft`, middle: `${N}.flowMiddle`, right: `${N}.flowRight` },
      open: { left: 'client', middle: 'queue', right: 'client' },
      ariaKey: `${N}.flowAria`,
    },
    {
      pair: [
        {
          kind: 'rows',
          id: 'queues',
          titleKey: `${N}.queues`,
          subKey: `${N}.queuesSub`,
          item: 'queue',
          all: 'queues',
          noneKey: `${N}.queuesNone`,
        },
        { kind: 'causes', id: 'causes', titleKey: `${N}.causes`, subKey: `${N}.causesSub` },
      ],
    },
    { kind: 'cards', id: 'cards', titleKey: `${N}.else`, subKey: 'appPage.elseSub' },
  ],
  jump: [
    { id: 'sec-flow', labelKey: `${N}.flow` },
    { id: 'sec-queues', labelKey: `${N}.queues` },
    { id: 'sec-causes', labelKey: `${N}.causes` },
    { id: 'card-nodes', labelKey: `${N}.nodes` },
    { id: 'card-alarms', labelKey: `${N}.alarms` },
    { id: 'card-dead', labelKey: `${N}.dead` },
  ],
  items: {
    queue: { eyebrowKey: 'integrations.rabbitmq.item.queue', title: queueTitle },
    client: { eyebrowKey: 'integrations.rabbitmq.item.client' },
    node: { eyebrowKey: 'integrations.rabbitmq.item.node' },
  },
  drawerSub,
});
