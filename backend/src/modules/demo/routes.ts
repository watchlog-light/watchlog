// SPDX-License-Identifier: AGPL-3.0-only
// POST /demo/session: a read-only session without a password, in demo mode only (ADR-122).
// The session is a signed cookie; nothing is stored per visitor. GET /demo/scenarios: where the
// guide's scenarios last happened (ADR-314), in demo mode only too.
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import { requireUser } from '../../plugins/auth.js';
import { setDemoCookie } from '../../plugins/demo.js';
import { ProblemSchema, UserEnvelope } from '../auth/schemas.js';
import { DEMO_SESSIONS_PER_MINUTE, DEMO_USER_EMAIL } from './constants.js';
import { scenarioOccurrences } from './scenarios.js';
import { ensureDemoUser, findDemoUser, type DemoSessions } from './service.js';

const Occurrence = Type.Object({
  alertId: Type.String({ format: 'uuid' }),
  clusterId: Type.String({ format: 'uuid' }),
  firing: Type.Boolean({ description: 'Firing now; otherwise the last resolved one' }),
  firedAt: Type.String({ format: 'date-time' }),
  resolvedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  labels: Type.Record(Type.String(), Type.String()),
});
const ScenariosSchema = Type.Object({
  scenarios: Type.Array(
    Type.Object({
      id: Type.String(),
      occurrence: Type.Union([Occurrence, Type.Null()], {
        description: 'Null when it has neither fired now nor resolved in the last 7 days',
      }),
    }),
  ),
});

export const demoRoutes: FastifyPluginAsyncTypebox<{
  /** The demo sign-in runs before the org is known: the owner's connection (ADR-174). */
  systemDb: Database;
  /** The signed-in org's connection, for the scenarios. */
  db: Database;
  demoMode: boolean;
  sessions: DemoSessions;
}> = async (app, { systemDb, db, demoMode, sessions }) => {
  app.get(
    '/demo/scenarios',
    {
      preHandler: requireUser(),
      schema: {
        summary: "The demo's scenarios and where each last happened (demo mode only)",
        tags: ['auth'],
        response: { 200: ScenariosSchema, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      if (!demoMode) return sendProblem(reply, 404, 'This server is not a demo');
      return { scenarios: await scenarioOccurrences(db, request.user!.org.id) };
    },
  );

  app.post(
    '/demo/session',
    {
      // Per visitor address; sessions are stateless and cost nothing to keep (ADR-122), so a
      // group behind one address (an office, a conference) can all come in (ADR-206).
      config: { rateLimit: { max: DEMO_SESSIONS_PER_MINUTE, timeWindow: '1 minute' } },
      schema: {
        summary: 'Start a read-only session as the demo viewer (demo mode only)',
        tags: ['auth'],
        response: { 200: UserEnvelope, 404: ProblemSchema, 429: ProblemSchema, 503: ProblemSchema },
      },
    },
    async (request, reply) => {
      if (!demoMode) return sendProblem(reply, 404, 'This server is not a demo');
      // A visitor whose demo cookie is still valid keeps it.
      if (request.user?.email === DEMO_USER_EMAIL) return { user: request.user };
      // Made at start; again here if the database was reset since.
      let user = await findDemoUser(systemDb);
      if (!user) {
        await ensureDemoUser(systemDb);
        user = await findDemoUser(systemDb);
      }
      if (!user) return sendProblem(reply, 503, 'The demo is not ready; try again shortly');
      const { token, expiresAt } = sessions.issue();
      setDemoCookie(request, reply, token, expiresAt);
      return { user };
    },
  );
};
