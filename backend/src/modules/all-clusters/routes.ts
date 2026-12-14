// SPDX-License-Identifier: AGPL-3.0-only
// GET /overview/all (ADR-226): every cluster and fleet of the org on one page, and (1.14.0)
// GET /overview/all/replay: its problems' last 24 hours for Vitals' replay. Pro only, through
// the shared gate: Cloud orgs without `pro_features` get 403 `pro-feature`; Community answers
// 404, as if the route weren't there (as What changed, ADR-202).
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Config } from '../../config.js';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import { PUBLIC_TAG } from '../../openapi/public.js';
import { requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { causeReader, causeSummary, wantsCause, type CausesService } from '../causes/likely.js';
import { proAccess, sendProRefusal } from '../license/pro.js';
import { maxRangeOf } from './gate.js';
import { buildReplay } from './replay.js';
import { AllClustersReplaySchema, AllClustersSchema } from './schemas.js';
import { buildSummary, filterKind, RANGES, type Kind } from './service.js';

export const allClustersRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  victoria?: VictoriaQueryClient;
  config: Pick<Config, 'edition' | 'demoMode' | 'version'>;
  causes?: CausesService;
  /** Test hook: the clock. */
  now?: () => number;
}> = async (app, { db, victoria, config, causes, now = Date.now }) => {
  app.get(
    '/overview/all',
    {
      preHandler: requireUser(),
      schema: {
        summary: 'All clusters and fleets: what needs attention anywhere (ADR-226)',
        description:
          "Every Kubernetes cluster and Server fleet of the org in one answer: each one's status, reporting agents, CPU over the range and memory now, open problems, What changed in the last 24 hours and alerts sent; every open problem in one list (1.9.0: a problem is one or more firing, unsilenced alerts with the same likely cause, or the same alert rule on the same cluster or fleet; `alerts` lists them, and `totals` counts alerts and problems), critical first, then the newest; What changed's top rows across all of them; and housekeeping (old agents, failing alert channels, clusters with no channel, eBPF off). `range` in seconds: 3600, 21600, 86400 (default), 604800 or 2592000, within the org's retention. `kind`: all (default), kubernetes or server. Pro: 403 `pro-feature` for Cloud orgs without it; a self-hosted Community install answers 404.",
        tags: ['overview', PUBLIC_TAG],
        querystring: Type.Object({
          range: Type.Optional(
            Type.Union(
              RANGES.map((r) => Type.Literal(r)),
              { description: 'Seconds: 1 h, 6 h, 24 h, 7 d or 30 d' },
            ),
          ),
          kind: Type.Optional(
            Type.Union([Type.Literal('all'), Type.Literal('kubernetes'), Type.Literal('server')]),
          ),
        }),
        response: {
          200: AllClustersSchema,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const access = await proAccess(config, app.license, orgId, app.entitlements);
      if (!access.ok) return sendProRefusal(reply, access, 'All clusters and fleets');
      const range = Number(request.query.range ?? 86_400);
      const maxRange = await maxRangeOf(config, app.entitlements, orgId);
      if (range > maxRange) {
        return sendProblem(reply, 400, `The range is beyond this plan's retention`);
      }
      const kind = (request.query.kind ?? 'all') as Kind;
      const summary = await buildSummary({
        db,
        victoria,
        orgId,
        range,
        kind,
        nowMs: now(),
        version: config.version,
        maxRange,
        log: request.log,
        demo: config.demoMode,
        // Problems are joined by their likely cause (1.9.0): the heads' causes come first.
        ...(causes && wantsCause(request)
          ? {
              explain: async (jobs) => {
                const answers = await causes.answers(causeReader(app, request), orgId, jobs);
                return answers.map((a) => {
                  if (!a) return undefined;
                  const top =
                    a.state === 'likely'
                      ? a.causes.find((c) => c.strength === 'likely')
                      : undefined;
                  return { ...causeSummary(a), steps: top ? top.chain.map((s) => s.object) : [] };
                });
              },
            }
          : {}),
      });
      const answer = filterKind(summary, kind);
      return answer;
    },
  );

  app.get(
    '/overview/all/replay',
    {
      preHandler: requireUser(),
      schema: {
        summary: "Vitals' replay: the last 24 hours of problems, from the alerts' history",
        description:
          "Every alert that was firing at some time in the last 24 hours, the newest first: its cluster or fleet, what it was about as /overview/all's tiles name it, its severity and title, when it fired and when it resolved (null: still firing). It is the history WatchLog keeps of alerts; a problem with no alert has no past here, and silenced or held-back alerts are left out as on /overview/all. At most 1000 (`truncated`). `kind`: all (default), kubernetes or server. Pro: 403 `pro-feature` for Cloud orgs without it; a self-hosted Community install answers 404.",
        // Not in the public API: the replay is built but not shipped (ADR-288), and its
        // redesign may change this answer. Sessions only; API tokens get 403.
        tags: ['overview'],
        querystring: Type.Object({
          kind: Type.Optional(
            Type.Union([Type.Literal('all'), Type.Literal('kubernetes'), Type.Literal('server')]),
          ),
        }),
        response: {
          200: AllClustersReplaySchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const access = await proAccess(config, app.license, orgId, app.entitlements);
      if (!access.ok) return sendProRefusal(reply, access, 'All clusters and fleets');
      return buildReplay({
        db,
        orgId,
        kind: (request.query.kind ?? 'all') as Kind,
        nowMs: now(),
      });
    },
  );
};
