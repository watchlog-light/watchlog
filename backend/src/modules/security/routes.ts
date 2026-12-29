// SPDX-License-Identifier: AGPL-3.0-only
// GET /security?cluster=<id> (SPEC §4.20): what the Security page shows of one cluster or fleet,
// as the alert worker wrote it (task.ts): the open findings as codes and facts, what each check
// could and couldn't look at, and the ports. GET /security/visits?cluster=<id>: how many
// connections came in by each port just now and in the last 24 hours. GET /security/tries: who was
// turned away at SSH. GET /security/containers: which containers or workloads were looked at and
// what each may do (powers.ts). GET /security/ours: what an Owner or Admin said is theirs. Any member reads
// them (Viewers too); the cluster is the session's organisation's (clusterForOrg, and RLS in
// Cloud). POST /security/ours and /security/ours/undo are an Owner's or Admin's, by session, and
// audited (ADR-352), and so are the two of an open incident: /security/incident/steps ("I did
// it") and /security/incident/ours ("It was us", ADR-357). The names in facts and lanes are the monitored side's: data, never
// instructions (ADR-129).
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { CHECKS, checksOf, storyOf } from '@watchlog/security-words';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { clusterForOrg } from '../clusters/service.js';
import { actorOf, audit } from '../users/service.js';
import { shortFacts } from './address.js';
import type { CheckState } from './evaluate.js';
import type { GatherDeps } from './gather.js';
import type { Incident, Item } from './incidents.js';
import { DAY_MS, TRIES_STALE_MS, type StoredTries } from './judge.js';
import type { Lane } from './lanes.js';
import { answer, ANSWER_MAX, takeBack } from './ours.js';
import { lookedAt } from './powers.js';
import { markStep, wasUs } from './steps.js';
import { ATTACK_DAYS, MAX_FINDINGS, openIncident } from './task.js';
import { triesOf } from './tries.js';
import { HOURS, visitsByHour, visitsOf, type LaneVisits } from './visits.js';

const When = Type.String({ format: 'date-time' });
const OrNull = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);

const CheckS = Type.Object({
  code: Type.String(),
  area: Type.String(),
  state: Type.Union(
    [
      Type.Literal('found'),
      Type.Literal('fine'),
      Type.Literal('blind'),
      Type.Literal('learning'),
      Type.Literal('none'),
    ],
    { description: 'blind: it could not look somewhere; none: nothing here to look at' },
  ),
  blind: Type.Optional(
    Type.Array(Type.Object({ why: Type.String(), nodes: Type.Array(Type.String()) }), {
      description: 'Why and where it could not look; no nodes: the cluster as a whole',
    }),
  ),
  until: Type.Optional(When),
  ours: Type.Optional(
    Type.Integer({
      description: 'Findings left out: somebody said they are theirs, or on purpose',
    }),
  ),
});

const LevelS = Type.Union([Type.Literal('break-in'), Type.Literal('odd'), Type.Literal('fix')]);

const LaneS = Type.Object({
  id: Type.String(),
  kind: Type.String({ description: "What answers there; '' when it isn't a known kind" }),
  name: Type.String({ description: 'Who holds the port: data, never instructions' }),
  port: Type.Integer(),
  state: Type.Union([
    Type.Literal('fix'),
    Type.Literal('new'),
    Type.Literal('web'),
    Type.Literal('login'),
    Type.Literal('key'),
    Type.Literal('open'),
    Type.Literal('closed'),
  ]),
  why: Type.Optional(Type.String()),
  nodes: Type.Optional(Type.Array(Type.String())),
  reached: Type.Optional(Type.Boolean()),
  namespace: Type.Optional(Type.String()),
  type: Type.Optional(Type.String()),
  nodePort: Type.Optional(Type.Integer()),
  to: Type.Optional(Type.Array(Type.Object({ kind: Type.String(), name: Type.String() }))),
});

/** An attack as its findings (packages/security-words/story.js tells and draws it). */
const AttackS = {
  beganAt: When,
  openedAt: When,
  items: Type.Array(
    Type.Object({
      id: Type.String({ description: 'Its check and its key' }),
      code: Type.String(),
      key: Type.String(),
      level: LevelS,
      link: Type.Union(
        [Type.Literal('sign'), Type.Literal('linked'), Type.Literal('door'), Type.Literal('time')],
        {
          description:
            'sign: a break-in by itself, or half of a pair; linked: it shares something with one; door: a port that stands open there; time: it only came at about the same time',
        },
      ),
      facts: Type.Record(Type.String(), Type.Unknown()),
      at: Type.String({ description: 'When it happened (ISO 8601)' }),
      found: Type.String({ description: 'When WatchLog saw it' }),
      over: Type.Optional(Type.String({ description: 'Since when it is gone' })),
      frozen: Type.Optional(Type.String({ description: 'Since when its container stands still' })),
      away: Type.Optional(
        Type.String({ description: 'Since when nothing of the app it was done in runs' }),
      ),
      unseen: Type.Optional(
        Type.Boolean({
          description: 'It can’t be looked at now: nobody knows whether it is still there',
        }),
      ),
    }),
  ),
  marks: Type.Record(
    Type.String(),
    Type.Object({
      at: When,
      nodes: Type.Optional(
        Type.Array(Type.String(), { description: 'The servers it was said of; none: all' }),
      ),
    }),
    { description: 'Steps an Owner or Admin said are done' },
  ),
};
const IncidentS = Type.Object({
  id: Type.String({ format: 'uuid' }),
  ...AttackS,
  items: Type.Array(
    Type.Object({
      ...AttackS.items.items.properties,
      finding: Type.Optional(
        Type.String({
          format: 'uuid',
          description: 'Its finding, while that is open: what "Yes, it’s ours" is said of',
        }),
      ),
    }),
  ),
  quietSince: Type.Union([When, Type.Null()], {
    description: 'Since when nothing of theirs is there; null while something is',
  }),
});

const SecurityS = Type.Object({
  side: Type.Union([Type.Literal('servers'), Type.Literal('kubernetes')]),
  startedAt: OrNull(When),
  lookedAt: Type.Union([When, Type.Null()], {
    description: 'When the checks last ran; null: they never did',
  }),
  machines: Type.Array(
    Type.Object({
      node: Type.String(),
      blind: Type.Optional(Type.String({ description: 'Why it could not be looked at' })),
      counts: Type.Optional(Type.Boolean({ description: 'Its connections are counted' })),
    }),
  ),
  checks: Type.Array(CheckS),
  findings: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      code: Type.String(),
      level: LevelS,
      facts: Type.Record(Type.String(), Type.Unknown()),
      since: When,
      attack: Type.Optional(
        Type.String({ description: 'It is a part of the open attack: the id of its item there' }),
      ),
    }),
  ),
  ours: Type.Integer({ description: 'How many findings somebody said are theirs, or on purpose' }),
  lanes: Type.Array(LaneS),
  incident: Type.Union([IncidentS, Type.Null()], {
    description: 'Someone is inside, or was until just now; null: no sign of it',
  }),
  past: Type.Integer({
    description: `Attacks that were over in the last ${ATTACK_DAYS} days; what each of them was is Pro (GET /security/past)`,
  }),
});

const VisitsS = Type.Object({
  lanes: Type.Array(
    Type.Object({ id: Type.String(), public: Type.Integer(), private: Type.Integer() }),
    { description: 'Connections of the last 30 seconds, by lane; lanes without any are left out' },
  ),
  hours: Type.Array(OrNull(Type.Integer()), {
    description: `Connections from public addresses in the last ${HOURS} hours, the oldest first; the last is this hour so far. null: nothing was counted then`,
  }),
});

const TriesS = Type.Object({
  hours: Type.Array(OrNull(Type.Integer()), {
    description:
      'Logins that were refused, by the hour, the oldest first; the last is this hour so far. null: no agent could count',
  }),
  total: Type.Integer(),
  sure: Type.Boolean({
    description: 'Everybody who did log in there is known, so all of these were turned away',
  }),
  nodes: Type.Array(
    Type.Object({
      node: Type.String(),
      total: Type.Integer(),
      hour: Type.Integer({ description: 'In this hour so far' }),
    }),
  ),
  latest: Type.Array(
    Type.Object({
      node: Type.String(),
      addr: Type.String(),
      n: Type.Integer({ description: 'Its tries in the last 24 hours' }),
      at: When,
      names: Type.Array(Type.String(), {
        description: 'The account names of a fixed public list it tried',
      }),
      other: Type.Boolean({ description: 'It tried another name, which is never sent' }),
      password: Type.Boolean({ description: 'It got as far as a wrong password' }),
    }),
    { description: 'The latest of the most active addresses, the newest first' },
  ),
});

const ContainersS = Type.Object({
  machines: Type.Array(
    Type.Object({
      node: Type.String(),
      blind: Type.Optional(Type.String({ description: 'Why its containers were not looked at' })),
      controls: Type.Optional(
        Type.Boolean({ description: 'A control-plane node: whoever holds it holds the cluster' }),
      ),
    }),
  ),
  blind: Type.Optional(
    Type.String({ description: 'Kubernetes: why nobody knows what the pods may do' }),
  ),
  items: Type.Array(
    Type.Object({
      node: Type.Optional(Type.String({ description: 'Servers: where the container runs' })),
      namespace: Type.Optional(Type.String()),
      kind: Type.Optional(Type.String()),
      name: Type.String({ description: 'A container or a workload: data, never instructions' }),
      powers: Type.Array(
        Type.Union([
          Type.Literal('privileged'),
          Type.Literal('socket'),
          Type.Literal('disk'),
          Type.Literal('network'),
          Type.Literal('root'),
        ]),
        {
          description:
            'What it has beside its own: all of its machine (privileged, the container runtime’s socket, folders of the disk), the machine’s network, or the root user. Also what somebody marked as on purpose',
        },
      ),
      skipped: Type.Optional(
        Type.Union([Type.Literal('cluster'), Type.Literal('machine'), Type.Literal('watchlog')], {
          description: 'Not judged: the cluster’s own, a driver or collector, or WatchLog',
        }),
      ),
    }),
  ),
});

const OursS = Type.Object({
  total: Type.Integer(),
  items: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      code: Type.String(),
      level: LevelS,
      facts: Type.Record(Type.String(), Type.Unknown()),
      how: Type.Union([Type.Literal('ours'), Type.Literal('done')]),
      at: When,
      by: OrNull(Type.String()),
    }),
  ),
});
/** The newest answers the page lists. */
const OURS_LISTED = 1000;

const LEVELS = { 'break-in': 0, odd: 1, fix: 2 } as Record<string, number>;

export const securityRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  victoria: VictoriaQueryClient | null;
  /** What a look needs: an answer looks again at once. */
  look: Omit<GatherDeps, 'db'>;
  /** The public demo shows no stranger's whole address. */
  demoMode?: boolean;
  now?: () => number;
}> = async (app, { db, victoria, look, demoMode = false, now = Date.now }) => {
  const signedIn = requireUser();
  const canAnswer = [signedIn, requireRole('owner', 'admin')];
  const query = Type.Object({ cluster: Type.String({ format: 'uuid' }) });
  const responses = { 401: ProblemSchema, 404: ProblemSchema };
  /** The facts as this page may show them. */
  const shown = (facts: unknown) => {
    const f = facts as Record<string, unknown>;
    return demoMode ? shortFacts(f) : f;
  };
  const stateOf = (clusterId: string) =>
    db
      .selectFrom('security_state')
      .select(['started_at', 'looked_at', 'checks', 'machines', 'lanes'])
      .where('cluster_id', '=', clusterId)
      .executeTakeFirst();

  app.get(
    '/security',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Security of a cluster or fleet',
        description:
          'What the Security checks (SPEC §4.20) found and could not look at, as codes and facts, and the ports with what stands there.',
        tags: ['security', 'public'],
        querystring: query,
        response: { 200: SecurityS, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const [state, findings, ours, incident, past] = await Promise.all([
        stateOf(cluster.id),
        db
          .selectFrom('security_findings')
          .select(['id', 'code', 'key', 'level', 'facts', 'first_seen'])
          .where('cluster_id', '=', cluster.id)
          .where('ended_at', 'is', null)
          .orderBy('first_seen', 'desc')
          .orderBy('id')
          .limit(MAX_FINDINGS)
          .execute(),
        db
          .selectFrom('security_expected')
          .select((eb) => eb.fn.countAll().as('n'))
          .where('cluster_id', '=', cluster.id)
          .executeTakeFirstOrThrow(),
        openIncident(db, cluster.id),
        db
          .selectFrom('security_incidents')
          .select((eb) => eb.fn.countAll().as('n'))
          .where('cluster_id', '=', cluster.id)
          .where('how', 'in', ['quiet', 'done'])
          .where('ended_at', '>', new Date(now() - ATTACK_DAYS * DAY_MS))
          .executeTakeFirstOrThrow(),
      ]);
      const known = CHECKS as Record<string, { area: string } | undefined>;
      const attack = new Set(
        incident?.items.flatMap((i) => (i.link === 'time' ? [] : [i.id])) ?? [],
      );
      const side = cluster.kind === 'kubernetes' ? ('kubernetes' as const) : ('servers' as const);
      const stored = (state?.checks ?? {}) as unknown as Record<string, CheckState | undefined>;
      return {
        side,
        startedAt: state?.started_at?.toISOString() ?? null,
        lookedAt: state?.looked_at.toISOString() ?? null,
        machines: (state?.machines ?? []) as { node: string; blind?: string; counts?: boolean }[],
        // In the page's order: a stored object's keys come back in the database's own.
        checks: checksOf(side).flatMap((code) =>
          stored[code] ? [{ code, area: CHECKS[code].area, ...stored[code] }] : [],
        ),
        findings: findings
          .filter((f) => known[f.code])
          .sort((a, b) => LEVELS[a.level]! - LEVELS[b.level]!)
          .map((f) => {
            const item = `${f.code} ${f.key}`;
            // Its key may hold the address its facts do.
            const its = shown({ facts: f.facts, item });
            return {
              id: f.id,
              code: f.code,
              level: f.level as 'break-in' | 'odd' | 'fix',
              facts: its.facts as Record<string, unknown>,
              since: f.first_seen.toISOString(),
              ...(attack.has(item) ? { attack: its.item as string } : {}),
            };
          }),
        ours: Number(ours.n),
        lanes: ((state?.lanes ?? []) as unknown as Lane[]).map((stored) => {
          const lane = { ...stored };
          delete lane.inside;
          return lane;
        }),
        incident:
          incident &&
          attackOf(
            incident,
            demoMode,
            new Map(findings.map((f) => [`${f.code} ${f.key}`, f.id] as const)),
          ),
        past: Number(past.n),
      };
    },
  );

  app.get(
    '/security/count',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Whether somebody is inside a cluster or fleet',
        description:
          "The menu's number: 1 while an attack is on or can come back, 0 once they are locked out.",
        tags: ['security'],
        querystring: query,
        response: { 200: Type.Object({ attacks: Type.Integer() }), ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const incident = await openIncident(db, cluster.id);
      if (!incident) return { attacks: 0 };
      const side = cluster.kind === 'kubernetes' ? 'kubernetes' : 'servers';
      const { state } = storyOf(incident.items, { side, name: '', marks: incident.marks });
      return { attacks: state === 'out' || state === 'stopped' ? 0 : 1 };
    },
  );

  app.get(
    '/security/visits',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Connections by port, just now and by the hour',
        description:
          'How many connections the ports of a cluster or fleet took, from public addresses and from its own networks. Only numbers: which address came is never stored.',
        tags: ['security'],
        querystring: query,
        response: { 200: VisitsS, 503: ProblemSchema, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (!victoria) return { lanes: [] as LaneVisits[], hours: Array<null>(HOURS).fill(null) };
      const state = await stateOf(cluster.id);
      const lanes = (state?.lanes ?? []) as unknown as Lane[];
      try {
        const [just, hours] = await Promise.all([
          visitsOf(victoria, cluster.scope, lanes),
          visitsByHour(victoria, cluster.scope, Math.floor(now() / 1000)),
        ]);
        return { lanes: just, hours };
      } catch (err) {
        request.log.warn({ err: (err as Error).message }, 'visits could not be read');
        return sendProblem(reply, 503, 'Metrics storage is not answering; try again shortly');
      }
    },
  );

  app.get(
    '/security/containers',
    {
      preHandler: signedIn,
      schema: {
        summary: 'What the checks on containers looked at',
        description:
          'Each container (Servers) or workload (Kubernetes) the checks looked at, with what it may do on its machine, and the machines nobody could look at. Read from what the agents already reported.',
        tags: ['security'],
        querystring: query,
        response: { 200: ContainersS, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      return lookedAt(db, cluster, look.namespaces, new Date(now()));
    },
  );

  app.get(
    '/security/tries',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Logins that were turned away',
        description:
          'The wrong logins at SSH of the last 24 hours by the hour, and the latest addresses with what they tried. Names outside a fixed public list are never sent by the agent: people type passwords there.',
        tags: ['security', 'public'],
        querystring: query,
        response: { 200: TriesS, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const [state, rows] = await Promise.all([
        stateOf(cluster.id),
        db
          .selectFrom('security_tries')
          .select(['node', 'report'])
          .where('cluster_id', '=', cluster.id)
          .where('received_at', '>', new Date(now() - TRIES_STALE_MS))
          .execute(),
      ]);
      const machines = (state?.machines ?? []) as { node: string; sure?: boolean }[];
      return triesOf(
        rows.map((r) => ({ node: r.node, report: r.report as unknown as StoredTries })),
        new Set(machines.flatMap((m) => (m.sure ? [m.node] : []))),
        now(),
        { short: demoMode },
      );
    },
  );

  app.get(
    '/security/ours',
    {
      preHandler: signedIn,
      schema: {
        summary: 'Findings somebody said are theirs',
        description: `What an Owner or Admin answered with "Yes, it's ours", "It's on purpose" or "It's dealt with", the newest first (at most ${OURS_LISTED}).`,
        tags: ['security'],
        querystring: query,
        response: { 200: OursS, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.query.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const rows = await db
        .selectFrom('security_expected as e')
        .leftJoin('users as u', 'u.id', 'e.created_by')
        .select([
          'e.id',
          'e.code',
          'e.level',
          'e.facts',
          'e.how',
          'e.created_at',
          'u.name',
          'u.email',
        ])
        .select((eb) => eb.fn.countAll().over().as('total'))
        .where('e.cluster_id', '=', cluster.id)
        .orderBy('e.created_at', 'desc')
        .orderBy('e.id')
        .limit(OURS_LISTED)
        .execute();
      return {
        total: Number(rows[0]?.total ?? 0),
        items: rows.map((r) => ({
          id: r.id,
          code: r.code,
          level: r.level as 'break-in' | 'odd' | 'fix',
          facts: shown(r.facts),
          how: r.how as 'ours' | 'done',
          at: r.created_at.toISOString(),
          by: r.name || r.email || null,
        })),
      };
    },
  );

  const ids = Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: ANSWER_MAX });
  const refusals = { 400: ProblemSchema, 403: ProblemSchema, 409: ProblemSchema };

  app.post(
    '/security/ours',
    {
      preHandler: canAnswer,
      schema: {
        summary: 'Say that findings are yours',
        description:
          'Answers findings with "Yes, it\'s ours" (something odd), "It\'s on purpose" (something open), or, with `how: "done"`, "It wasn\'t us, and it\'s dealt with" (a login after many wrong ones). They leave the page, and what they were about is expected from then on, until it is taken back. A missing update can\'t be answered. Findings that are gone by now are left out. Owner or Admin, by session.',
        tags: ['security'],
        body: Type.Object(
          {
            cluster: Type.String({ format: 'uuid' }),
            findings: ids,
            how: Type.Optional(Type.Union([Type.Literal('ours'), Type.Literal('done')])),
          },
          { additionalProperties: false },
        ),
        response: {
          201: Type.Object({
            ids: Type.Array(Type.String({ format: 'uuid' }), {
              description: 'The answers, to take them back with',
            }),
          }),
          ...refusals,
          ...responses,
        },
      },
    },
    async (request, reply) => {
      const { cluster: id, findings, how = 'ours' } = request.body;
      const cluster = await clusterForOrg(db, request.user!.org.id, id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const by = request.user!.id;
      const done = await answer({ db, ...look }, cluster, { findings, how, by }, new Date(now()));
      if ('refused' in done) {
        const { refused } = done;
        if (refused === 'full')
          return sendProblem(reply, 409, 'Too many answers for one cluster: take some back first');
        return sendProblem(
          reply,
          400,
          refused === 'how'
            ? 'Only a login after many wrong ones can be marked as dealt with'
            : 'A missing update stays until it is installed',
        );
      }
      // Codes and numbers only: the names in a finding are people's, and an audit log is long.
      for (const [check, n] of byCode(done.answers))
        await audit(db, {
          orgId: request.user!.org.id,
          action: 'security_expected_added',
          actor: actorOf(request),
          details: { cluster: cluster.id, check, n, how },
        });
      return reply.code(201).send({ ids: done.answers.map((a) => a.id) });
    },
  );

  app.post(
    '/security/ours/undo',
    {
      preHandler: canAnswer,
      schema: {
        summary: 'Take answers back',
        description:
          'Takes back what was said of findings: what still holds is on the page again, with the time it was first seen. Owner or Admin, by session.',
        tags: ['security'],
        body: Type.Object(
          { cluster: Type.String({ format: 'uuid' }), ids },
          { additionalProperties: false },
        ),
        response: { 204: Type.Null(), ...refusals, ...responses },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.body.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const gone = await takeBack({ db, ...look }, cluster, request.body.ids, new Date(now()));
      for (const [check, n] of byCode(gone))
        await audit(db, {
          orgId: request.user!.org.id,
          action: 'security_expected_removed',
          actor: actorOf(request),
          details: { cluster: cluster.id, check, n },
        });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/security/incident/steps',
    {
      preHandler: canAnswer,
      schema: {
        summary: 'Say that a step is done',
        description:
          'Marks a step of "Stop them" as done where WatchLog can\'t see it (a password that was changed, a firewall in front of the server), or takes that back with `done: false`. A step whose program, job or container is still there can\'t be marked. With the last step the incident is over. Owner or Admin, by session.',
        tags: ['security'],
        body: Type.Object(
          {
            cluster: Type.String({ format: 'uuid' }),
            step: Type.String({ minLength: 1, maxLength: 2000 }),
            done: Type.Boolean(),
          },
          { additionalProperties: false },
        ),
        response: { 204: Type.Null(), ...refusals, ...responses },
      },
    },
    async (request, reply) => {
      const { cluster: id, step, done } = request.body;
      const cluster = await clusterForOrg(db, request.user!.org.id, id);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const said = await markStep({ db, ...look }, cluster, { step, done }, new Date(now()));
      if ('refused' in said)
        return said.refused === 'gone'
          ? sendProblem(reply, 404, 'This step is no longer there')
          : sendProblem(reply, 409, 'WatchLog still sees it there');
      // What kind of step, never its names.
      await audit(db, {
        orgId: request.user!.org.id,
        action: done ? 'security_step_marked' : 'security_step_unmarked',
        actor: actorOf(request),
        details: { cluster: cluster.id, step: said.kind },
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/security/incident/ours',
    {
      preHandler: canAnswer,
      schema: {
        summary: 'Say that it was you',
        description:
          'Closes the open incident with "It was us": everything it is made of is expected from then on, until it is taken back (POST /security/ours/undo with the ids this returns). What only came at about the same time stays a question. Owner or Admin, by session.',
        tags: ['security'],
        body: Type.Object(
          { cluster: Type.String({ format: 'uuid' }) },
          { additionalProperties: false },
        ),
        response: {
          201: Type.Object({ ids: Type.Array(Type.String({ format: 'uuid' })) }),
          ...refusals,
          ...responses,
        },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.body.cluster);
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const done = await wasUs({ db, ...look }, cluster, request.user!.id, new Date(now()));
      if ('refused' in done)
        return done.refused === 'gone'
          ? sendProblem(reply, 404, 'Nothing is open here')
          : sendProblem(reply, 409, 'Too many answers for one cluster: take some back first');
      await audit(db, {
        orgId: request.user!.org.id,
        action: 'security_incident_closed',
        actor: actorOf(request),
        details: { cluster: cluster.id, n: done.signs },
      });
      return reply.code(201).send({ ids: done.answers });
    },
  );
};

/**
 * An incident as the API gives it: without what an answer to its findings would cover. `open` has
 * the ids of the findings that are open now, by their items'.
 */
export function attackOf(
  incident: Incident & { id: string },
  demoMode: boolean,
  open?: ReadonlyMap<string, string>,
) {
  const { items } = demoMode ? shortFacts({ items: incident.items }) : incident;
  return {
    id: incident.id,
    beganAt: incident.beganAt.toISOString(),
    openedAt: incident.openedAt.toISOString(),
    quietSince: incident.quietSince?.toISOString() ?? null,
    items: items.map((i, n) => {
      const finding = open?.get(incident.items[n]!.id);
      const item: Partial<Item> & { finding?: string } = { ...i, ...(finding ? { finding } : {}) };
      delete item.about;
      return item as Omit<Item, 'about'> & {
        level: 'break-in' | 'odd' | 'fix';
        finding?: string;
      };
    }),
    marks: incident.marks,
  };
}

const byCode = (rows: { code: string }[]) => {
  const n = new Map<string, number>();
  for (const { code } of rows) n.set(code, (n.get(code) ?? 0) + 1);
  return n;
};
