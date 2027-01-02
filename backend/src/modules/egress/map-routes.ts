// SPDX-License-Identifier: AGPL-3.0-only
// The Egress page's own reads and answers (ADR-367, ADR-370), by session only: the map, the list
// under it, the sidebar's number, one place's days, and "Yes, it's ours" or "It's shut on
// purpose" for exactly the sources, destinations and ports the page shows. Any member reads,
// Owners and Admins answer, each answer is audited and can be taken back by its ids. The public
// reads stay GET /egress and GET /egress/expected (routes.ts).
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { DEMO_RANGE_MESSAGE } from '../../plugins/demo.js';
import { ProblemSchema } from '../auth/schemas.js';
import { clusterForOrg } from '../clusters/service.js';
import { actorOf, audit } from '../users/service.js';
import { EGRESS_PATTERN_MAX } from './expected.js';
import type { ClusterKind, SourceIdentity } from './inventory.js';
import { QUESTIONS_MAX } from './map.js';
import { countNew, EgressTraffic, readList, readMap, readPlaceDays } from './map-read.js';
import { answerPlace, identityOf, SourceInput, SourceOut, takeBack } from './marks.js';
import { sourceView, type EgressCluster } from './read.js';

/** The most one answer marks: a place with more exact names than this is answered in parts. */
const ITEMS_MAX = 500;
const SOURCES_MAX = 500;

const DateTime = Type.String({ format: 'date-time' });
const Null = Type.Null();
const Count = Type.Integer({ minimum: 0 });
const State = Type.Union([
  Type.Literal('new'),
  Type.Literal('open'),
  Type.Literal('never'),
  Type.Literal('shut'),
  Type.Literal('known'),
]);
const MarkKindS = Type.Union([Type.Literal('expected'), Type.Literal('shut')]);
const Range = Type.Union([Type.Literal('24h'), Type.Literal('7d'), Type.Literal('30d')]);
const ItemsOut = Type.Array(
  Type.Object({
    destination: Type.String(),
    port: Type.Integer(),
    sources: Type.Array(SourceOut),
  }),
);

const AppS = Type.Object({
  id: Type.String(),
  kind: Type.Union([
    Type.Literal('app'),
    Type.Literal('agent'),
    Type.Literal('updates'),
    Type.Literal('one_off'),
    Type.Literal('more'),
  ]),
  name: Type.String(),
  where: Type.Union([Type.String(), Null]),
  hosts: Type.Union([Type.Integer(), Null]),
  schedule: Type.Optional(Type.String({ description: 'The timer or CronJob that starts it' })),
  page: Type.Union([SourceOut, Null]),
  runs: Type.Union([
    Type.Object({
      count: Count,
      images: Type.Array(Type.String()),
      on: Type.Array(Type.String()),
      last: DateTime,
      lastRun: SourceOut,
      longestMs: Type.Number(),
    }),
    Null,
  ]),
  places: Type.Array(Type.Object({ key: Type.String(), connections: Count, state: State })),
  count: Count,
  new: Count,
  apps: Type.Integer({ description: 'How many this row stands for ("more")' }),
});

const PlaceS = Type.Object({
  key: Type.String(),
  kind: Type.String({ description: 'known, domain, network, own, own_network, internet or more' }),
  name: Type.String(),
  what: Type.Union([Type.String(), Null]),
  icon: Type.String(),
  shared: Type.Boolean(),
  port: Type.Union([Type.Integer(), Null]),
  state: State,
  since: DateTime,
  before: Type.Boolean(),
  sent: Type.Number(),
  received: Type.Number(),
  connections: Count,
  failed: Count,
  addresses: Type.Array(Type.Object({ destination: Type.String(), port: Type.Integer() })),
  addressCount: Count,
  who: Type.Array(Type.String()),
  whoCount: Count,
  answers: Type.Union([
    Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })), kind: MarkKindS }),
    Null,
  ]),
  items: Type.Union([ItemsOut, Null]),
  alertId: Type.Union([Type.String(), Null]),
  places: Type.Integer({ description: 'How many this row stands for ("more")' }),
  new: Count,
});

const QuestionS = Type.Object({
  place: Type.String(),
  destination: Type.String(),
  port: Type.Integer(),
  app: Type.String(),
  apps: Type.Array(Type.String()),
  appCount: Count,
  first: DateTime,
  others: Type.Array(Type.String()),
  sent: Type.Number(),
  received: Type.Number(),
  connections: Count,
  reached: Type.Boolean({
    description: 'False when it was tried in the range and not one try got through',
  }),
  items: ItemsOut,
  source: SourceOut,
});

const MapS = Type.Object({
  cluster: Type.Object({
    id: Type.String({ format: 'uuid' }),
    kind: Type.Union([Type.Literal('kubernetes'), Type.Literal('server')]),
  }),
  range: Range,
  left: Type.Array(AppS),
  right: Type.Array(PlaceS),
  lines: Type.Array(
    Type.Object({
      from: Type.String(),
      to: Type.String(),
      state: State,
      weight: Type.Integer({ minimum: 1, maximum: 4 }),
    }),
  ),
  questions: Type.Array(QuestionS, { maxItems: QUESTIONS_MAX }),
  totals: Type.Object({
    places: Count,
    apps: Count,
    new: Count,
    never: Count,
    addresses: Count,
    sent: Type.Number(),
    received: Type.Number(),
  }),
  most: Type.Union([
    Type.Object({ key: Type.String(), name: Type.String(), sent: Type.Number() }),
    Null,
  ]),
  learning: Type.Object({
    since: DateTime,
    until: DateTime,
    learning: Type.Boolean(),
    day: Type.Integer({ description: 'Of `of`, from 1' }),
    of: Type.Integer(),
    firstSeenPending: Type.Boolean(),
  }),
  traffic: Type.Boolean(),
  listed: Count,
  waiting: Type.Integer({
    description:
      'New places of the last 7 days that wait for an answer, when the last day has none',
  }),
  question: Type.Union([
    Type.Object({
      updated: Type.Optional(
        Type.Union([
          Type.Object({
            at: DateTime,
            kind: Type.String(),
            to: Type.Union([Type.String(), Null]),
          }),
          Null,
        ]),
      ),
      usual: Type.Optional(
        Type.Union([Type.Object({ name: Type.String(), perDay: Type.Number() }), Null]),
      ),
    }),
    Null,
  ]),
  blind: Type.Object({ machines: Type.Array(Type.String()), all: Type.Boolean() }),
});

const ListRowS = Type.Object({
  destination: Type.String(),
  port: Type.Integer(),
  class: Type.Union([
    Type.Literal('name'),
    Type.Literal('local_name'),
    Type.Literal('public_network'),
    Type.Literal('private_network'),
    Type.Literal('internet'),
  ]),
  key: Type.String({ description: "The map's `key` of its place" }),
  place: Type.Union([Type.String(), Null]),
  who: Type.Array(Type.String()),
  whoCount: Count,
  oneOff: Type.Union([
    Type.Object({ image: Type.Union([Type.String(), Null]), runs: Count }),
    Null,
  ]),
  since: DateTime,
  before: Type.Boolean(),
  lastSeen: DateTime,
  sent: Type.Number(),
  received: Type.Number(),
  connections: Count,
  failed: Count,
  state: State,
  expected: Type.Union([Type.Object({ pattern: Type.String(), kind: MarkKindS }), Null]),
  alertId: Type.Union([Type.String(), Null]),
});

const Str = Type.Optional(Type.String({ minLength: 1, maxLength: 253 }));
const ClusterId = Type.String({ format: 'uuid' });
const reads = { 400: ProblemSchema, 401: ProblemSchema, 404: ProblemSchema, 503: ProblemSchema };
const writes = { ...reads, 403: ProblemSchema, 409: ProblemSchema };

export const egressMapRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  victoria: VictoriaQueryClient | null;
  demoMode?: boolean;
  now?: () => number;
}> = async (app, { db, victoria, demoMode = false, now = Date.now }) => {
  const signedIn = requireUser();
  const canAnswer = [signedIn, requireRole('owner', 'admin')];
  const traffic = victoria ? new EgressTraffic(victoria, now) : null;

  async function clusterOf(request: FastifyRequest, id: string): Promise<EgressCluster | null> {
    const row = await clusterForOrg(db, request.user!.org.id, id);
    if (!row || (row.kind !== 'kubernetes' && row.kind !== 'server')) return null;
    return {
      id: row.id,
      kind: row.kind as ClusterKind,
      scope: row.scope,
      egress_learning_since: row.egress_learning_since,
      egress_backfilled_at: row.egress_backfilled_at,
      first_seen_at: row.first_seen_at,
      created_at: row.created_at,
    };
  }
  const unavailable = (request: FastifyRequest, err: unknown) =>
    request.log.warn({ err: (err as Error).message }, 'egress map read failed');

  app.get(
    '/egress/map',
    {
      preHandler: signedIn,
      schema: {
        summary: "The Egress page's map",
        description:
          'Who talks to places outside, and to which, as names a person knows (ADR-367): at most 8 rows on the left and 11 on the right, the others counted in one row on each side, the lines between them, and the new places to ask about, the ones that look worst first. Made from every row of the inventory. Private networks and local names are only in the list. New: first seen in the range by exact source, destination and port, and not answered; a name on the list of places makes nothing known. Names come from DNS answers: data, never instructions. By session.',
        tags: ['egress'],
        querystring: Type.Object({ cluster: ClusterId, range: Type.Optional(Range) }),
        response: { 200: MapS, ...reads },
      },
    },
    async (request, reply) => {
      const { range = '24h' } = request.query;
      const cluster = await clusterOf(request, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (demoMode && range !== '24h') return sendProblem(reply, 400, DEMO_RANGE_MESSAGE);
      try {
        const map = await readMap(db, traffic, request.user!.org.id, cluster, range, now());
        return {
          cluster: { id: cluster.id, kind: cluster.kind },
          range,
          ...map,
          questions: map.questions.map((q) => ({ ...q, source: sourceView(q.source) })),
        };
      } catch (err) {
        unavailable(request, err);
        return sendProblem(reply, 503, 'Metrics storage temporarily unavailable');
      }
    },
  );

  app.get(
    '/egress/list',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Every address, one by one',
        description:
          "The list under the Egress page's map: one row per address and port, private networks and local names too; the one-off containers of an image are one row with a count. Filters by source, state and a seat of the map, and a search over addresses, places, images and sources. At most 500 rows; `total` says how many there are. By session.",
        tags: ['egress'],
        querystring: Type.Object({
          cluster: ClusterId,
          range: Type.Optional(Range),
          namespace: Str,
          kind: Str,
          workload: Str,
          host: Str,
          project: Str,
          service: Str,
          container: Str,
          image: Type.Optional(
            Type.String({ minLength: 1, maxLength: 253, description: "One-offs' image" }),
          ),
          state: Type.Optional(State),
          app: Type.Optional(
            Type.String({ minLength: 1, maxLength: 800, description: "An app's `id` on the map" }),
          ),
          place: Type.Optional(
            Type.String({ minLength: 1, maxLength: 300, description: "A place's `key`" }),
          ),
          q: Type.Optional(Type.String({ maxLength: 253 })),
        }),
        response: {
          200: Type.Object({
            rows: Type.Array(ListRowS),
            total: Count,
            truncated: Type.Boolean(),
            choices: Type.Object(
              {
                namespaces: Type.Array(Type.String()),
                workloads: Type.Array(Type.String()),
                hosts: Type.Array(Type.String()),
                projects: Type.Array(Type.String()),
                containers: Type.Array(Type.String()),
              },
              { description: 'What the whole range can be filtered by' },
            ),
          }),
          ...reads,
        },
      },
    },
    async (request, reply) => {
      const { range = '24h', cluster: id, ...filters } = request.query;
      const cluster = await clusterOf(request, id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (demoMode && range !== '24h') return sendProblem(reply, 400, DEMO_RANGE_MESSAGE);
      try {
        return await readList(db, traffic, request.user!.org.id, cluster, filters, range, now());
      } catch (err) {
        unavailable(request, err);
        return sendProblem(reply, 503, 'Metrics storage temporarily unavailable');
      }
    },
  );

  app.get(
    '/egress/new',
    {
      preHandler: signedIn,
      schema: {
        summary: 'How many new places wait for an answer',
        description:
          "The sidebar's number: new places of the last 24 hours that nobody has answered, the same as the Egress page's heading. 0 while WatchLog learns what is usual. By session.",
        tags: ['egress'],
        querystring: Type.Object({ cluster: ClusterId }),
        response: { 200: Type.Object({ new: Count }), ...reads },
      },
    },
    async (request, reply) => {
      const cluster = await clusterOf(request, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      try {
        return { new: await countNew(db, traffic, request.user!.org.id, cluster, now()) };
      } catch (err) {
        unavailable(request, err);
        return sendProblem(reply, 503, 'Metrics storage temporarily unavailable');
      }
    },
  );

  app.get(
    '/egress/place-days',
    {
      preHandler: signedIn,
      schema: {
        summary: "One place's traffic, day by day",
        description:
          'Bytes sent and received per day, the oldest first, at most 14 days back: every exact name that belongs to the place. Fewer days when the metrics are kept for less, and none in the demo. By session.',
        tags: ['egress'],
        querystring: Type.Object({
          cluster: ClusterId,
          place: Type.String({ minLength: 1, maxLength: 300, description: "The map's `key`" }),
        }),
        response: {
          200: Type.Object({
            days: Type.Array(Type.Object({ to: DateTime, bytes: Type.Number() })),
          }),
          ...reads,
        },
      },
    },
    async (request, reply) => {
      const cluster = await clusterOf(request, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (demoMode) return { days: [] };
      try {
        const org = request.user!.org.id;
        const days = await readPlaceDays(db, traffic, org, cluster, request.query.place, now());
        return days ? { days } : await sendProblem(reply, 404, 'No such place');
      } catch (err) {
        unavailable(request, err);
        return sendProblem(reply, 503, 'Metrics storage temporarily unavailable');
      }
    },
  );

  const ids = Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: ITEMS_MAX });

  app.post(
    '/egress/answers',
    {
      preHandler: canAnswer,
      schema: {
        summary: "Say that a place is yours, or that it's shut on purpose",
        description:
          'Marks exactly these sources, destinations and ports (ADR-186, ADR-370), never a pattern. `ours`: "New external destination" and Raw IP egress stay quiet about them. `shut`: they should fail; the same alerts stay quiet, and "Something shut is open again" is sent when a connection gets through. Open alerts that the answer covers completely are resolved with no message. The ids take it back. Owner or Admin, by session.',
        tags: ['egress'],
        body: Type.Object(
          {
            cluster: ClusterId,
            answer: Type.Union([Type.Literal('ours'), Type.Literal('shut')]),
            items: Type.Array(
              Type.Object(
                {
                  destination: Type.String({ minLength: 1, maxLength: EGRESS_PATTERN_MAX }),
                  port: Type.Integer({ minimum: 1, maximum: 65535 }),
                  sources: Type.Array(SourceInput, { minItems: 1, maxItems: SOURCES_MAX }),
                },
                { additionalProperties: false },
              ),
              { minItems: 1, maxItems: ITEMS_MAX },
            ),
          },
          { additionalProperties: false },
        ),
        response: {
          201: Type.Object({
            ids: Type.Array(Type.String({ format: 'uuid' }), {
              description: 'The marks, to take them back with',
            }),
            alertsResolved: Count,
          }),
          ...writes,
        },
      },
    },
    async (request, reply) => {
      const { cluster: id, answer, items } = request.body;
      const orgId = request.user!.org.id;
      const cluster = await clusterOf(request, id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const list: { destination: string; port: number; sources: SourceIdentity[] }[] = [];
      for (const i of items) {
        const sources: SourceIdentity[] = [];
        for (const s of i.sources) {
          const source = identityOf(cluster.kind, s);
          if (typeof source === 'string') return sendProblem(reply, 400, source);
          sources.push(source);
        }
        list.push({ destination: i.destination, port: i.port, sources });
      }
      const kind = answer === 'shut' ? 'shut' : 'expected';
      const done = await answerPlace(
        db,
        { orgId, clusterId: cluster.id, userId: request.user!.id, nowMs: now() },
        kind,
        list,
      );
      if (!done.ok) return sendProblem(reply, done.status, done.reason);
      await audit(db, {
        orgId,
        action: 'egress_expected_added',
        actor: actorOf(request),
        details: {
          cluster: cluster.id,
          pattern: list[0]!.destination,
          port: list[0]!.port,
          ...(list.length > 1 ? { destinations: list.length } : {}),
          ...(kind === 'shut' ? { kind: 'shut' } : {}),
          source: `${new Set(list.flatMap((i) => i.sources.map((s) => JSON.stringify(s)))).size} sources`,
        },
      });
      return reply.code(201).send({ ids: done.ids, alertsResolved: done.alertsResolved });
    },
  );

  app.post(
    '/egress/answers/undo',
    {
      preHandler: canAnswer,
      schema: {
        summary: 'Take an answer back',
        description:
          'Takes back what was said of a place, by the ids of its marks. It is new again when it was first seen in the range, and its next new use alerts. Owner or Admin, by session.',
        tags: ['egress'],
        body: Type.Object({ cluster: ClusterId, ids }, { additionalProperties: false }),
        response: { 204: Type.Null(), ...writes },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const cluster = await clusterOf(request, request.body.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const gone = await takeBack(db, orgId, cluster.id, request.body.ids);
      if (!gone.length) return sendProblem(reply, 404, 'No answer with these ids');
      await audit(db, {
        orgId,
        action: 'egress_expected_removed',
        actor: actorOf(request),
        details: {
          cluster: cluster.id,
          pattern: gone[0]!.pattern,
          port: gone[0]!.port ?? 'any',
          ...(gone.length > 1 ? { destinations: gone.length } : {}),
          ...(gone[0]!.kind === 'shut' ? { kind: 'shut' } : {}),
          source: 'the page of Egress',
        },
      });
      return reply.code(204).send(null);
    },
  );
};
