// SPDX-License-Identifier: AGPL-3.0-only
// What Redis's, RabbitMQ's and Kafka's one-scroll pages share (1.7, docs/dev/application-page.md):
// a client's drawer (a workload or container whose network flows reach the service: how it
// ended when it did, the bytes each way, the connections it opened), and the change events
// and rollouts about the service's clients drawn on the chart. A client is a workload
// ("namespace/Kind/name") or a container ("host/name" or its name), as the clients' links say.
import { escapeLabelValue } from '../../query/catalog.js';
import { destination } from './connected.js';
import { clientRows } from './rabbitmq-clients.js';
import { endedOf } from './rabbitmq.js';
import { ago } from './owners.js';
import { pointsOf, range, windowOf } from './query.js';
import { CHANGE_LOOKBACK_S, type Marker } from './changes.js';
import type {
  ChartPanel,
  ClientsPanel,
  Link,
  PageContext,
  Panel,
  Point,
  Severity,
  Text,
} from './types.js';

export type ClientRow = ClientsPanel['rows'][number];

/** A client's id as its drawer reads it: its link's id, else its name. */
export const clientId = (c: Pick<ClientRow, 'name' | 'link'>): string =>
  c.link && (c.link.kind === 'workload' || c.link.kind === 'container') ? c.link.id : c.name;

/** The flows' source matcher for a client id. */
export function sourceOf(id: string): string | null {
  const parts = id.split('/');
  if (parts.length >= 3)
    return `namespace="${escapeLabelValue(parts[0]!)}",workload="${escapeLabelValue(parts.slice(2).join('/'))}"`;
  const name = parts[parts.length - 1];
  return name ? `container="${escapeLabelValue(name)}"` : null;
}

/** The workload or container link of a client id. */
export function linkOf(id: string): Link {
  const parts = id.split('/');
  if (parts.length >= 3) return { kind: 'workload', id, name: parts.slice(2).join('/') };
  return { kind: 'container', id, name: parts[parts.length - 1] ?? id };
}

/** A client's state words with its end as "12 min ago" (drawers write no clock times). */
export function stateValues(c: Pick<ClientRow, 'state'>, now: number): Record<string, string> {
  const v = c.state.values ?? {};
  const at = typeof v.at === 'number' ? v.at : null;
  return { how: String(v.how ?? ''), ago: at ? ago(at, now) : '–' };
}

/** "billing-worker (shop)", as a client is named in sentences. */
export const shortName = (c: Pick<ClientRow, 'name'>) => c.name.split('/').pop() ?? c.name;

/**
 * One client's drawer: the cause first when it ended (OOM-killed, crash-looping, gone), its
 * card (the workload's green button), the bytes each way and the connections it opened, then
 * the application's own panels about it.
 */
export async function clientDrawer(
  ctx: PageContext,
  P: string,
  own: (c: ClientRow | undefined) => Promise<Panel[]> = async () => [],
): Promise<Panel[]> {
  const id = ctx.params?.client ?? '';
  if (!id) return [];
  const [rows, dst] = await Promise.all([clientRows(ctx), destination(ctx)]);
  const row = rows.find((r) => clientId(r) === id);
  const src = sourceOf(id);
  const port = 'port' in ctx.row.target ? ctx.row.target.port : null;
  const sel = dst && src ? `${dst}${port ? `,dst_port="${port}"` : ''},${src}` : null;
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const win = `${Math.max(120, 2 * w.step)}s`;
  const [bytesBy, opened] = sel
    ? await Promise.all([
        range(ctx, `sum by (dir) (rate(watchlog_flow_bytes_total{${sel}}[${win}]))`),
        range(ctx, `sum(rate(watchlog_flow_connections_total{${sel}}[${win}]))`),
      ])
    : [[], []];
  const parts = id.split('/');
  const ended = row?.severity
    ? await endedOf(
        ctx,
        parts.length >= 3
          ? { namespace: parts[0]!, workload: parts.slice(2).join('/'), workload_kind: parts[1] }
          : { container: parts[parts.length - 1]! },
        null,
      )
    : null;
  const link = row?.link ?? linkOf(id);
  const out: Panel[] = [];
  if (ended)
    out.push({
      id: 'cause',
      title: `${P}.client.cause`,
      kind: 'cause',
      span: 2,
      state: 'ok',
      text: {
        key: `${P}.client.ended`,
        values: {
          name: shortName({ name: link.name }),
          how: ended.how,
          ago: ended.at ? ago(ended.at, ctx.now) : '–',
        },
      },
      caveat: { key: `${P}.client.caveat` },
      links: [link],
    });
  const by = (dir: string) => pointsOf(bytesBy.find((s) => s.labels.dir === dir));
  out.push(
    {
      id: 'client',
      title: `${P}.client.card`,
      kind: 'cards',
      span: 2,
      state: row ? 'ok' : 'empty',
      items: row
        ? [
            {
              name: row.name,
              sub: { key: `${P}.client.${row.where.key}`, values: row.where.values },
              link,
              state: {
                key: `${P}.client.state.${row.state.key}`,
                values: stateValues(row, ctx.now),
              },
              ...(row.severity ? { severity: row.severity } : {}),
              // The drawer's card shows the first three rows: the traffic each way and what
              // the client mostly does; the connections opened are in the drawer's own line.
              rows: [
                { labelKey: `${P}.client.sends`, value: row.sends, unit: 'bytes_per_second' },
                {
                  labelKey: `${P}.client.receives`,
                  value: row.receives,
                  unit: 'bytes_per_second',
                },
                {
                  labelKey: `${P}.client.mostly`,
                  value: null,
                  text: { key: `${P}.client.role.${row.mostly ?? 'unknown'}` },
                },
                { labelKey: `${P}.client.opened`, value: row.connections, unit: 'count' },
              ],
            },
          ]
        : [],
    },
    {
      id: 'bytes',
      title: `${P}.client.bytes`,
      kind: 'line',
      span: 1,
      unit: 'bytes_per_second',
      state: bytesBy.length ? 'ok' : 'empty',
      series: [
        { nameKey: `${P}.client.sent`, points: by('sent') },
        { nameKey: `${P}.client.received`, points: by('received') },
      ],
    },
    {
      id: 'opened',
      title: `${P}.client.openedOverTime`,
      kind: 'line',
      span: 1,
      unit: 'per_second',
      state: opened.length ? 'ok' : 'empty',
      series: [{ nameKey: `${P}.client.openedSeries`, points: pointsOf(opened[0]) }],
    },
  );
  out.push(...(await own(row)));
  return out;
}

/**
 * Change events (POST /api/v1/events) and rollouts about the given workloads (and, on a
 * server, about the server itself), as chart markers: every one in the page's window and in
 * the hours before now that a problem's change is looked for (`lastBefore`); the chart draws
 * its own window's (`chartMarkers`). An event is red only when it names one of `sick` (the
 * client at fault).
 */
export async function changeMarkers(
  ctx: PageContext,
  workloads: { id: string }[],
  P: string,
  sick: string[] = [],
  /** "Right now"'s own now (ms), when the chart shows a period dragged in the past. */
  at?: number,
): Promise<Marker[]> {
  const w = windowOf(ctx.range, ctx.now, ctx.step);
  const now = Math.floor((at ?? ctx.now) / 1000);
  const targets = new Map<string, string>();
  for (const x of workloads) {
    const [ns, kind, ...rest] = x.id.split('/');
    if (ns !== undefined && kind && rest.length)
      targets.set(`${kind}/${ns}/${rest.join('/')}`, x.id);
  }
  const t = ctx.row.target as { kind?: string; host?: string; namespace?: string };
  // The service's own workload, and the server it runs on.
  const self = ctx.row.target;
  if (self.kind === 'workload')
    targets.set(
      `${self.workload_kind}/${self.namespace}/${self.workload}`,
      `${self.namespace}/${self.workload_kind}/${self.workload}`,
    );
  if (t.kind === 'native' && t.host) targets.set(`Node/${t.host}`, t.host);
  if (!targets.size) return [];
  const rows = await ctx.db
    .selectFrom('change_markers')
    .select(['kind', 'target', 'ts', 'details'])
    .where('cluster_id', '=', ctx.row.cluster_id)
    .where('kind', 'in', ['external', 'rollout'])
    .where('target', 'in', [...targets.keys()])
    .where('ts', '>=', new Date(Math.min(w.start, now - CHANGE_LOOKBACK_S) * 1000))
    .where('ts', '<=', new Date(Math.max(w.end + w.step, now) * 1000))
    .orderBy('ts', 'desc')
    .limit(200)
    .execute();
  const words = sick.map((s) => s.toLowerCase()).filter((s) => s.length > 1);
  const out: Marker[] = [];
  for (const r of rows) {
    const d = (typeof r.details === 'string' ? JSON.parse(r.details) : r.details) as {
      title?: string;
    } | null;
    const at = Math.floor(new Date(r.ts).getTime() / 1000);
    const id = targets.get(r.target) ?? r.target;
    const name = id.split('/').pop() ?? id;
    const title = d?.title ?? '';
    const isSick = words.some((x) => title.toLowerCase().includes(x) || x.endsWith(name));
    const text: Text =
      r.kind === 'external'
        ? { key: `${P}.marker.event`, values: { title, at } }
        : { key: `${P}.marker.rollout`, values: { name, at } };
    out.push({
      at,
      kind: r.kind === 'external' ? 'event' : 'rollout',
      text,
      severity: (isSick ? 'critical' : 'info') as Severity,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The earlier of the moments a client was lost at (its end, its last connection). */
export const firstOf = (...at: (number | null | undefined)[]): number | null =>
  at.filter((t): t is number => t !== null && t !== undefined).sort((a, b) => a - b)[0] ?? null;

/**
 * When a queue lost its consumers or a group its members: the first point at 0 after the last
 * point above 0, so the page dates the loss when it was first seen (the drawers' timeline
 * says the same). The last point above 0 when none follows; null when there was none.
 */
export function lostAtOf(points: Point[]): number | null {
  let last: number | null = null;
  for (let i = points.length - 1; i >= 0; i--) {
    const [t, v] = points[i]!;
    if (v === null) continue;
    if (v > 0) return last ?? t;
    last = t;
  }
  return null;
}

/** A client's end and the loss within this many seconds read as one moment. */
export const ONE_MOMENT = 90;

/**
 * The hero's line on the client that ended and the loss, each dated by its own event: one
 * sentence when they are one moment (dated by the end), else the loss and the end apart (a
 * crash-looping pod keeps only its last end, so that end comes after the loss). The keys are
 * the application's `hero.lost`, `hero.lostThenEnded` and `hero.endedThenLost`.
 */
export function lostLine(
  P: string,
  lostAt: number,
  e: { name: string; how: string; at: number },
): Text {
  const values = { name: e.name, how: e.how, at: e.at, lostAt };
  if (Math.abs(e.at - lostAt) <= ONE_MOMENT) return { key: `${P}.hero.lost`, values };
  return {
    key: e.at > lostAt ? `${P}.hero.lostThenEnded` : `${P}.hero.endedThenLost`,
    values,
  };
}

/**
 * The loss as a chart marker, unless the end of the client that caused it already marks that
 * moment: the hero's two times are then both on the chart. It is calm ('info'): the loss
 * follows its cause, so when pills meet, the red change that explains it (a rollout) and the
 * client's end keep their words, and the loss is its line alone.
 */
export function lostMarker(
  P: string,
  lostAt: number | null,
  endedAt: number | null,
  from: number,
  values: Record<string, string>,
): ChartPanel['markers'] {
  if (lostAt === null || lostAt < from) return [];
  if (endedAt !== null && Math.abs(endedAt - lostAt) <= ONE_MOMENT) return [];
  return [
    { at: lostAt, kind: 'event', text: { key: `${P}.marker.lost`, values }, severity: 'info' },
  ];
}
