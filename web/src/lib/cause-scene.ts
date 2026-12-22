// SPDX-License-Identifier: AGPL-3.0-only
// The alert page's scene (ADR-328): what it draws and says for a likely cause that has one,
// from the answer alone, and what its earlier episodes and the recorded changes say about how
// it ends. Pure; CauseScene.vue, CauseRemedy.vue and CauseEnding.vue only show it. A fact the
// answer doesn't have is left out.
import type {
  Alert,
  Causes,
  CauseObject,
  CauseScene,
  ChangeMarker,
  ScenePlace,
} from '@watchlog/api-types';
import { objectLink, type Line } from './causes';
import { placeName } from './remedy';
import { queueRoute } from './service-links';
import type { RouteLocationRaw } from 'vue-router';

/** The likely cause's scene, or null: possible and unclear answers keep the chain of circles. */
export function sceneOf(a: Causes | null): CauseScene | null {
  return a?.state === 'likely' ? (a.causes[0]?.scene ?? null) : null;
}

/** One envelope is a round number of messages, the smallest that fits the slots. */
export function envelopeScale(ready: number, slots: number): { each: number; filled: number } {
  let each = 1;
  for (let p = 1; ready > each * slots; p *= 10)
    for (const m of [1, 2, 5, 10]) {
      each = m * p;
      if (ready <= each * slots) break;
    }
  return { each, filled: ready > 0 ? Math.max(1, Math.round(ready / each)) : 0 };
}

/** What is under one of the scene's three drawings. */
export interface Caption {
  id: 'left' | 'middle' | 'root';
  /** An object's own name, or words. */
  name: string | Line;
  lines: Line[];
  at?: { key: 'causes.panel.at' | 'causes.panel.since'; iso: string };
  open?: { key: string; to: RouteLocationRaw };
}
export interface SceneView {
  kind: CauseScene['kind'];
  captions: Caption[];
  /** RabbitMQ: messages waiting; null when the answer doesn't say. */
  ready: number | null;
  /** RabbitMQ: something is coming in, so the publisher is drawn. */
  incoming: boolean;
}

/** "2,307". */
export const count = (n: number) => n.toLocaleString('en');
const shortName = (o: Pick<CauseObject, 'name'>) => o.name.split('/').pop()!;
const openOf = (o: CauseObject | null | undefined, clusterId: string) => {
  const to = o ? objectLink(o, clusterId) : undefined;
  return o && to ? { open: { key: `causes.panel.open.${o.kind}`, to } } : {};
};

function queueView(a: Causes, s: CauseScene, clusterId: string): SceneView {
  const chain = a.causes[0]!.chain;
  const first = chain[0]!;
  const root = chain[chain.length - 1]!;
  const queue = String(first.facts.queue ?? '');
  const ready = typeof first.facts.ready === 'number' ? first.facts.ready : null;
  const perMin = typeof first.facts.perMin === 'number' ? first.facts.perMin : 0;
  const incoming = perMin > 0;
  const limit = a.headline.facts.limitBytes;
  const n = root.facts.n;
  const captions: Caption[] = [];
  if (incoming)
    captions.push({
      id: 'left',
      name: s.publisher ? shortName(s.publisher) : { key: 'causes.scene.publishers', values: {} },
      lines: [
        {
          key: s.publisher ? 'causes.scene.publishes' : 'causes.scene.comesIn',
          values: { n: count(perMin) },
        },
      ],
      ...openOf(s.publisher, clusterId),
    });
  captions.push({
    id: 'middle',
    name: queue,
    lines: [
      ready === null
        ? { key: 'causes.scene.noConsumers', values: {} }
        : { key: 'causes.scene.waiting', values: { n: count(ready), count: ready }, plural: ready },
    ],
    ...(first.since ? { at: { key: 'causes.panel.since' as const, iso: first.since } } : {}),
    open: {
      key: 'causes.scene.openQueue',
      // "vhost/queue" is how a queue outside "/" is named; its page takes them apart.
      to: queueRoute(first.object.ref, s.vhost ?? '/', bareQueue(queue, s.vhost)),
    },
  });
  captions.push({
    id: 'root',
    name: s.root ? placeName(s.root) : shortName(root.object),
    lines: [
      ...(typeof limit === 'number'
        ? [{ key: 'causes.scene.oomKilled', values: { limit: memory(limit) } }]
        : []),
      ...(root.code === 'oom_killed_restarts' && typeof n === 'number'
        ? [{ key: 'causes.scene.restarts', values: { n }, plural: n }]
        : []),
    ],
    ...(root.at ? { at: { key: 'causes.panel.at' as const, iso: root.at } } : {}),
    ...openOf(root.object, clusterId),
  });
  return { kind: s.kind, captions, ready, incoming };
}

/** The queue's own name, without the virtual host the finding puts in front of it. */
export function bareQueue(name: string, vhost: string | null): string {
  return vhost && vhost !== '/' && name.startsWith(`${vhost}/`)
    ? name.slice(vhost.length + 1)
    : name;
}

/** "256 MiB", "1.5 GiB". */
export function memory(bytes: number): string {
  const gi = bytes / 1024 ** 3;
  return gi >= 1
    ? `${Number(gi.toFixed(1))} GiB`
    : `${Number((bytes / 1024 ** 2).toFixed(bytes % 1024 ** 2 ? 1 : 0))} MiB`;
}

function lockView(a: Causes, s: CauseScene, clusterId: string): SceneView {
  const chain = a.causes[0]!.chain;
  const first = chain[0]!;
  const root = chain[chain.length - 1]!;
  const n = typeof first.facts.n === 'number' ? first.facts.n : null;
  const { table, duration } = first.facts;
  const held = root.facts.held;
  const app = objectLink(first.object, clusterId);
  const locks =
    app && typeof app === 'object'
      ? { open: { key: 'causes.scene.openLocks', to: { ...app, query: { tab: 'locks' } } } }
      : {};
  return {
    kind: s.kind,
    ready: null,
    incoming: false,
    captions: [
      {
        id: 'left',
        name: s.waiter
          ? s.waiter.split('/').pop()!
          : { key: 'causes.scene.sessionsWait', values: { n: n ?? 1 }, plural: n ?? 1 },
        lines: [
          ...(s.waiter
            ? [{ key: 'causes.scene.sessionsWaitHere', values: { n: n ?? 1 }, plural: n ?? 1 }]
            : []),
          ...(typeof duration === 'string'
            ? [{ key: 'causes.scene.waitsFor', values: { duration } }]
            : []),
        ],
        ...locks,
      },
      {
        id: 'middle',
        name:
          typeof table === 'string' && table ? table : { key: 'causes.scene.aTable', values: {} },
        lines: [{ key: 'causes.scene.rowLocked', values: {} }],
      },
      {
        id: 'root',
        name: s.root ? placeName(s.root) : shortName(root.object),
        lines: [
          {
            key: s.idle ? 'causes.scene.holdsIdle' : 'causes.scene.holds',
            values: {},
          },
          ...(typeof held === 'string' ? [{ key: 'causes.scene.openFor', values: { held } }] : []),
        ],
        ...openOf(root.object, clusterId),
      },
    ],
  };
}

export function sceneView(a: Causes, clusterId: string): SceneView | null {
  const s = sceneOf(a);
  if (!s || !a.causes[0]!.chain.length) return null;
  return s.kind === 'queue_consumer_oom' ? queueView(a, s, clusterId) : lockView(a, s, clusterId);
}

/** What shows that the steps worked, with today's value while the answer is of now. */
export function sceneChecks(a: Causes, live: boolean): { title: Line; value?: Line }[] {
  const s = sceneOf(a);
  if (!s) return [];
  const chain = a.causes[0]!.chain;
  const f = chain[0]!.facts;
  const name = s.root ? placeName(s.root) : shortName(chain[chain.length - 1]!.object);
  if (s.kind === 'queue_consumer_oom') {
    const { ready, perMin } = f;
    return [
      {
        title: { key: 'causes.fix.check.staysUp', values: { name } },
        value: { key: 'causes.fix.check.noOom', values: {} },
      },
      {
        title: { key: 'causes.fix.check.consumer', values: { queue: f.queue } },
        ...(live ? { value: { key: 'causes.fix.check.consumerNow', values: {} } } : {}),
      },
      {
        title: { key: 'causes.fix.check.goesDown', values: {} },
        ...(live && typeof ready === 'number'
          ? {
              value:
                typeof perMin === 'number' && perMin > 0
                  ? {
                      key: 'causes.fix.check.readyGrowing',
                      values: { n: count(ready), perMin: count(perMin) },
                    }
                  : { key: 'causes.fix.check.readyNow', values: { n: count(ready) } },
            }
          : {}),
      },
    ];
  }
  const { n } = f;
  const held = chain[chain.length - 1]!.facts.held;
  return [
    {
      title: { key: 'causes.fix.check.goesThrough', values: {} },
      ...(live && typeof n === 'number'
        ? { value: { key: 'causes.fix.check.waitingNow', values: { n }, plural: n } }
        : {}),
    },
    {
      title: { key: 'causes.fix.check.notOpen', values: { name } },
      ...(live && typeof held === 'string'
        ? { value: { key: 'causes.fix.check.openNow', values: { held } } }
        : {}),
    },
  ];
}

/** The change markers' target for the object a cause starts at; null when it has none. */
export function changeTarget(p: ScenePlace | null): string | null {
  if (p?.runtime === 'kubernetes') return `${p.kind}/${p.namespace}/${p.name}`;
  if (p?.runtime === 'docker' && p.container) return `Container/${p.host}/${p.container}`;
  return null;
}

type Episode = Pick<Alert, 'firedAt' | 'resolvedAt'>;
/** GET /alerts/:id lists at most this many other episodes. */
export const EPISODES_MAX = 10;

/** How this alert ended before, and how it ended now, from its episodes and the changes. */
export interface Ending {
  /** Earlier episodes that fired and ended. */
  before: number;
  /** There may be more than the ones listed. */
  atLeast: boolean;
  /** Of those, how many ended with no recorded change to the object; null when not known. */
  unchanged: number | null;
  /** Resolved: the changes between firing and ending, the last one first; null: not known. */
  changes: ChangeMarker[] | null;
  /** When it fired again after this episode; null when it hasn't. */
  againAt: string | null;
}

const between = (m: ChangeMarker, e: Episode) =>
  !!e.firedAt &&
  !!e.resolvedAt &&
  Date.parse(m.ts) >= Date.parse(e.firedAt) &&
  Date.parse(m.ts) <= Date.parse(e.resolvedAt);

export function endingOf(
  alert: Episode,
  history: Episode[],
  markers: ChangeMarker[] | null,
): Ending {
  const t = Date.parse(alert.firedAt ?? '');
  const fired = history.filter((h) => h.firedAt);
  const before = fired.filter((h) => h.resolvedAt && Date.parse(h.firedAt!) < t);
  const again = fired
    .filter((h) => Date.parse(h.firedAt!) > t)
    .sort((x, y) => Date.parse(x.firedAt!) - Date.parse(y.firedAt!))[0];
  return {
    before: before.length,
    atLeast: history.length >= EPISODES_MAX,
    unchanged: markers ? before.filter((e) => !markers.some((m) => between(m, e))).length : null,
    changes:
      markers && alert.resolvedAt
        ? markers
            .filter((m) => between(m, alert))
            .sort((x, y) => Date.parse(y.ts) - Date.parse(x.ts))
        : null,
    againAt: alert.resolvedAt ? (again?.firedAt ?? null) : null,
  };
}

/** The markers' range for these episodes (unix seconds), within the API's 31 days. */
export function markersRange(alert: Episode, history: Episode[], now: number): [number, number] {
  const starts = [alert, ...history].flatMap((e) => (e.firedAt ? [Date.parse(e.firedAt)] : []));
  const to = alert.resolvedAt ? Date.parse(alert.resolvedAt) : now;
  const from = Math.max(Math.min(to - 60_000, ...starts), to - 30 * 86_400_000);
  return [Math.floor(from / 1000), Math.ceil(to / 1000)];
}
