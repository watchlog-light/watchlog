// SPDX-License-Identifier: AGPL-3.0-only
// The claim page's API (ADR-296), WatchLog Cloud only: `/api/v1/claims/:token…`. The token is
// the private report's; a wrong or ended one answers 404 like any unknown page. Proving the
// domain and "Stop measuring this address" need no account; completing the claim needs an
// Owner or Admin of the org it goes to, with a verified email (as adding a monitor does).
import { Type, type FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyReply } from 'fastify';
import { ProblemSchema } from '../auth/schemas.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { sendPlanLimit } from '../entitlements/limits.js';
import type { SettingsService } from '../settings/service.js';
import { baseUrl } from '../users/service.js';
import type { ClaimService } from './claim.js';
import { MeasurementError, type MeasurementsService } from './service.js';

export interface ClaimRouteOptions extends Record<string, unknown> {
  claims: ClaimService;
  measurements: MeasurementsService;
  settings: SettingsService;
}

const TAGS = ['measurements'];
const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });
const TokenParams = Type.Object({ token: Type.String({ minLength: 1, maxLength: 64 }) });
const Code = Type.String({ minLength: 1, maxLength: 200 });

const ClaimInfoS = Type.Object({
  domain: Type.String(),
  company: Type.String(),
  txtName: Type.String(),
  txtValue: Type.String(),
  historyDays: Type.Integer(),
  freeMonitors: Type.Integer(),
});
const DnsS = Type.Object({
  found: Type.Boolean(),
  why: Type.Optional(
    Type.Union([Type.Literal('missing'), Type.Literal('other'), Type.Literal('no-answer')]),
  ),
  proof: Type.Optional(Type.String()),
  checkedAt: Type.String({ format: 'date-time' }),
});
const DoneS = Type.Object({
  monitorId: Type.String(),
  page: Type.Object({ slug: Type.String(), created: Type.Boolean(), added: Type.Boolean() }),
});

/** A refusal in the API's problem format; anything else is the app's 500. */
function refuse(reply: FastifyReply, err: unknown): FastifyReply {
  if (!(err instanceof MeasurementError)) throw err;
  if (err.code === 'plan-limit') {
    return sendPlanLimit(reply, 409, 'monitors', err.max ?? null, err.message);
  }
  if (err.status === 404) return sendProblem(reply, 404, 'Not found');
  return sendProblem(reply, err.status, err.message);
}

export const claimRoutes: FastifyPluginAsyncTypebox<ClaimRouteOptions> = async (app, opts) => {
  const { claims, measurements, settings } = opts;
  const common = { tags: TAGS, params: TokenParams };

  app.get(
    '/claims/:token',
    {
      config: limit(60),
      schema: {
        ...common,
        summary: "A measurement's claim page: its domain and the TXT record that proves it",
        response: { 200: ClaimInfoS, 404: ProblemSchema, 429: ProblemSchema },
      },
    },
    async (request, reply) => {
      try {
        return await claims.info(request.params.token);
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/claims/:token/dns',
    {
      config: limit(10),
      schema: {
        ...common,
        summary: 'Look the TXT record up at public resolvers; a proof when it is there',
        response: { 200: DnsS, 404: ProblemSchema, 429: ProblemSchema },
      },
    },
    async (request, reply) => {
      try {
        return await claims.checkDns(request.params.token);
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/claims/:token/email',
    {
      config: limit(5),
      schema: {
        ...common,
        summary: 'Send one link, valid 30 minutes, to an address at the same domain',
        body: Type.Object(
          { email: Type.String({ minLength: 3, maxLength: 254 }) },
          { additionalProperties: false },
        ),
        response: {
          202: Type.Object({ sent: Type.Literal(true) }),
          400: ProblemSchema,
          404: ProblemSchema,
          429: ProblemSchema,
          503: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      try {
        const site = await baseUrl(settings, request);
        if (!site) return sendProblem(reply, 503, 'Set the public address first');
        await claims.sendEmail(request.params.token, request.body.email, site);
        return reply.code(202).send({ sent: true as const });
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/claims/:token/email/confirm',
    {
      config: limit(10),
      schema: {
        ...common,
        summary: "The emailed link, opened: a proof of this measurement's domain",
        body: Type.Object({ code: Code }, { additionalProperties: false }),
        response: {
          200: Type.Object({ proof: Type.String() }),
          400: ProblemSchema,
          404: ProblemSchema,
          410: ProblemSchema,
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      try {
        return { proof: await claims.confirmEmail(request.params.token, request.body.code) };
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/claims/:token/stop',
    {
      config: limit(10),
      schema: {
        ...common,
        summary:
          'Stop measuring this address, without an account: at once, and never again for its domain',
        response: { 204: Type.Null(), 404: ProblemSchema, 429: ProblemSchema },
      },
    },
    async (request, reply) => {
      const stopped = await measurements.stopByCompany(request.params.token);
      if (!stopped) return sendProblem(reply, 404, 'Not found');
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/claims/:token/complete',
    {
      config: limit(10),
      preHandler: [requireUser(), requireRole('owner', 'admin')],
      schema: {
        ...common,
        summary:
          'Make it yours: the monitor and its history move into this org, with a private status page',
        body: Type.Object({ proof: Code }, { additionalProperties: false }),
        response: {
          200: DoneS,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
          429: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.user!;
      if (user.account && !user.account.emailVerifiedAt) {
        return sendProblem(
          reply,
          403,
          'Verify your email address first: open the link we sent you, or send it again from your profile.',
          ProblemType.emailUnverified,
        );
      }
      try {
        return await claims.complete(request.params.token, request.body.proof, {
          userId: user.id,
          orgId: user.org.id,
        });
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );
};
