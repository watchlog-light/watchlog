// SPDX-License-Identifier: AGPL-3.0-only
// What a RabbitMQ client mostly does, from the direction of its traffic (1.1.0, ADR-243), and
// the one client that publishes, when there is exactly one (ADR-328).
import { destination, isServiceItself, ownComponents, SOURCE } from './connected.js';
import type { ClientsPanel, PageContext } from './types.js';

/** One way at least this many times the other, over the day, names a role. */
export const DOMINANT = 4;
/** Too little traffic over the day to tell anything from its direction (bytes). */
export const ROLE_MIN_BYTES = 64 * 1024;

/**
 * A client's role from 24 hours of bytes each way: it sends far more than it receives
 * (publishes), or the other way round (consumes); null when neither clearly dominates.
 */
export function mostlyOf(sent: number, received: number): ClientsPanel['rows'][number]['mostly'] {
  if (sent + received < ROLE_MIN_BYTES) return null;
  if (sent >= DOMINANT * received) return 'publishes';
  if (received >= DOMINANT * sent) return 'consumes';
  return null;
}

export interface Publisher {
  kind: 'workload' | 'container';
  /** ns/Kind/name, or host/name. */
  ref: string;
  /** "shop/payments-publisher", or the container's name. */
  name: string;
}

/**
 * The broker's one publisher: the only client whose traffic says it publishes. RabbitMQ's
 * metrics don't say which client publishes to which queue, so with two or more, or none, there
 * is no name to give.
 */
export function onePublisher(
  rows: { labels: Record<string, string>; bytes: number }[],
): Publisher | null {
  const by = new Map<string, { p: Publisher; sent: number; received: number }>();
  for (const { labels: l, bytes } of rows) {
    const p: Publisher | null = l.workload
      ? l.namespace && l.workload_kind
        ? {
            kind: 'workload',
            ref: `${l.namespace}/${l.workload_kind}/${l.workload}`,
            name: `${l.namespace}/${l.workload}`,
          }
        : null
      : l.container && l.host
        ? { kind: 'container', ref: `${l.host}/${l.container}`, name: l.container }
        : null;
    if (!p) continue;
    const v = by.get(p.ref) ?? { p, sent: 0, received: 0 };
    if (l.dir === 'sent') v.sent += bytes;
    else if (l.dir === 'received') v.received += bytes;
    by.set(p.ref, v);
  }
  const found = [...by.values()].filter((v) => mostlyOf(v.sent, v.received) === 'publishes');
  return found.length === 1 ? found[0]!.p : null;
}

/** The one client that publishes to this broker, from a day of flows; null when not known. */
export async function publisherOf(ctx: PageContext): Promise<Publisher | null> {
  if (!ctx.vm) return null;
  const dst = await destination(ctx);
  if (!dst) return null;
  const port = 'port' in ctx.row.target ? ctx.row.target.port : null;
  const sel = `${dst}${port ? `,dst_port="${port}"` : ''}`;
  const [day, own] = await Promise.all([
    ctx.vm.query(
      ctx.scope,
      `sum by (${SOURCE}, host, dir) (increase(watchlog_flow_bytes_total{${sel}}[24h]))`,
      Math.floor(ctx.now / 1000),
    ),
    ownComponents(ctx),
  ]);
  return onePublisher(
    day
      .filter(
        ({ labels: l }) =>
          !(l.workload && own.workloads.has(`${l.namespace}/${l.workload}`)) &&
          !(!l.workload && l.container && own.containers.has(l.container)) &&
          !isServiceItself(ctx.row.target, l),
      )
      .map((s) => ({ labels: s.labels, bytes: s.points[0]?.[1] ?? 0 })),
  );
}
