// SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise
// GET /api/v1/security/past?cluster=<id>: the attacks on a cluster or fleet that were over in the
// last 30 days, the newest first, each as the findings it was made of (the words package tells and
// draws it, packages/security-words/story.js). Pro (Cloud's Pro plan, the demo's organisation, a
// licence with `pro`) gets them, and with them the right to replay an open one; Cloud Free gets
// only how many there were; self-hosted without `pro` gets what host.requireFeature answers (404,
// or 403 when the licence ended), as if the route weren't there.
import type {
  EeHost,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from '../../../../backend/src/ee-contract.js';

export const FEATURE = 'pro';
export const DAYS = 30;
/** More than this in a month isn't a list anybody reads. */
export const MAX_ATTACKS = 50;
const DAY_MS = 86_400_000;

type Req = FastifyRequest & { user: { org: { id: string } } | null };

/** RFC 9457, as the core's sendProblem. */
const problem = (reply: FastifyReply, status: number, detail: string) =>
  reply
    .code(status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title: 'Not Found', status, detail, instance: reply.request.url });

const ItemSchema = {
  type: 'object',
  required: ['id', 'code', 'key', 'level', 'link', 'facts', 'at', 'found'],
  properties: {
    id: { type: 'string', description: 'Its check and its key' },
    code: { type: 'string' },
    key: { type: 'string' },
    level: { type: 'string', enum: ['break-in', 'odd', 'fix'] },
    link: { type: 'string', enum: ['sign', 'linked', 'door', 'time'] },
    facts: { type: 'object', additionalProperties: true },
    at: { type: 'string', description: 'When it happened (ISO 8601)' },
    found: { type: 'string', description: 'When WatchLog saw it' },
    over: { type: 'string', description: 'Since when it is gone' },
    frozen: { type: 'string', description: 'Since when its container stood still' },
    away: { type: 'string', description: 'Since when nothing of the app it was done in ran' },
  },
};

const PastSchema = {
  type: 'object',
  required: ['access', 'days', 'count'],
  properties: {
    access: {
      type: 'string',
      enum: ['pro', 'locked'],
      description: 'pro: the attacks are listed; locked (Cloud without Pro): only the count',
    },
    days: { type: 'integer', description: 'The window, in days' },
    count: { type: 'integer', description: 'How many attacks were over in it' },
    attacks: {
      type: 'array',
      description: `Pro only: the newest first, at most ${MAX_ATTACKS}`,
      items: {
        type: 'object',
        required: ['id', 'beganAt', 'openedAt', 'endedAt', 'how', 'items', 'marks'],
        properties: {
          id: { type: 'string' },
          beganAt: { type: 'string', description: 'The first moment that is known of it' },
          openedAt: { type: 'string', description: 'When WatchLog saw it' },
          endedAt: { type: 'string' },
          how: {
            type: 'string',
            enum: ['quiet', 'done'],
            description: 'quiet: nothing of it was there for a day; done: every step was',
          },
          items: { type: 'array', items: ItemSchema },
          marks: {
            type: 'object',
            description: 'Steps an Owner or Admin said are done',
            additionalProperties: {
              type: 'object',
              required: ['at'],
              properties: { at: { type: 'string' } },
            },
          },
        },
      },
    },
  },
};

const ProblemSchema = {
  type: 'object',
  required: ['type', 'title', 'status'],
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    instance: { type: 'string' },
    code: { type: 'string' },
  },
};

interface Row {
  id: string;
  began_at: Date;
  opened_at: Date;
  ended_at: Date;
  how: 'quiet' | 'done';
  items: ({ about?: unknown } & Record<string, unknown>)[];
  marks: Record<string, { at: string }>;
}

export function registerPastAttacks(api: FastifyInstance, host: EeHost): void {
  api.get(
    '/security/past',
    {
      preHandler: [host.requireUser()],
      schema: {
        summary: 'Past attacks of a cluster or fleet',
        description:
          'The break-ins that were over in the last 30 days, each as the findings it was made of. Listed with Pro; in Cloud without it, only how many there were.',
        tags: ['security'],
        querystring: {
          type: 'object',
          required: ['cluster'],
          properties: { cluster: { type: 'string', format: 'uuid' } },
        },
        response: {
          200: PastSchema,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = (request as Req).user!.org.id;
      let pro = await host.hasFeature(orgId, FEATURE);
      if (!pro && host.edition !== 'cloud') {
        // The feature gate's own answer; it lets the request on only if a key arrived in between.
        const refused = await host.requireFeature(FEATURE)(request, reply);
        if (refused) return refused;
        pro = true;
      }
      const { cluster } = request.query as { cluster: string };
      const its = await host.db
        .selectFrom('clusters')
        .select('id')
        .where('org_id', '=', orgId)
        .where('id', '=', cluster)
        .executeTakeFirst();
      if (!its) return problem(reply, 404, 'Cluster not found');
      const past = host.db
        .selectFrom('security_incidents')
        .where('org_id', '=', orgId)
        .where('cluster_id', '=', cluster)
        // One that somebody said was them wasn't an attack.
        .where('how', 'in', ['quiet', 'done'])
        .where('ended_at', '>', new Date(host.now() - DAYS * DAY_MS));
      const { n } = await past.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow();
      const count = Number(n);
      // Without Pro, only the count: no name, address or time leaves the server.
      if (!pro) return { access: 'locked', days: DAYS, count };
      const rows = (await past
        .select(['id', 'began_at', 'opened_at', 'ended_at', 'how', 'items', 'marks'])
        .orderBy('ended_at', 'desc')
        .limit(MAX_ATTACKS)
        .execute()) as Row[];
      return {
        access: 'pro',
        days: DAYS,
        count,
        attacks: rows.map((r) => ({
          id: r.id,
          beganAt: new Date(r.began_at).toISOString(),
          openedAt: new Date(r.opened_at).toISOString(),
          endedAt: new Date(r.ended_at).toISOString(),
          how: r.how,
          // What an answer to them would cover is the core's own.
          items: host.shown(r.items.map((item) => ({ ...item, about: undefined }))),
          marks: r.marks,
        })),
      };
    },
  );
}
