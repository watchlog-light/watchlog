// SPDX-License-Identifier: AGPL-3.0-only
// Kafka's flow: every column in messages a second. Producers are paired to a topic only when
// exactly one topic is written to; otherwise the columns are ranked lists, with no ribbons.
import { describe, expect, it } from 'vitest';
import { flowOf, type KafkaData } from '../src/modules/integrations/pages/kafka-page.js';
import type { ClientRow } from '../src/modules/integrations/pages/queue-clients.js';

const client = (name: string, sends: number): ClientRow =>
  ({
    name,
    sends,
    receives: 0,
    mostly: 'publishes',
    state: { key: 'x' },
  }) as unknown as ClientRow;
const topic = (name: string, rate: number) => ({
  topic: name,
  in: rate,
  size: null,
  retention: null,
  partitions: 3,
  offline: 0,
  under: 0,
  underMin: 0,
  growth: null,
});
const data = (topics: ReturnType<typeof topic>[]): KafkaData =>
  ({
    groups: [{ group: 'audit', topics: ['orders'], members: 0, lag: 10, consumed: 0 }],
    topics,
    pairs: [{ group: 'audit', topic: 'orders', lag: 10, consumed: 0 }],
    clients: [client('checkout', 9000), client('refunds', 1000)],
    owners: new Map(),
    now: 1000,
  }) as unknown as KafkaData;

describe('Kafka flow', () => {
  it('pairs producers to the one topic written, in its messages, shared by bytes', () => {
    const f = flowOf(data([topic('orders', 20), topic('ledger', 0)]));
    expect(f.pairs).toBe(true);
    expect(f.note?.key).toBe('integrations.kafka.page.flow.noteOne');
    expect(f.left.map((n) => n.value)).toEqual([18, 2]);
    const sends = f.links.filter((l) => l.to === 'orders');
    expect(sends.map((l) => l.value)).toEqual([18, 2]);
    // The left column adds up to the topic's messages: one unit across the columns.
    expect(f.left.reduce((a, n) => a + n.value, 0)).toBe(
      f.middle!.find((m) => m.id === 'orders')!.value,
    );
  });

  it('draws ranked lists when the producers could write any of several topics', () => {
    const f = flowOf(data([topic('orders', 20), topic('ledger', 5)]));
    expect(f.pairs).toBe(false);
    expect(f.note?.key).toBe('integrations.kafka.page.flow.note');
  });
});
