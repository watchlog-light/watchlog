// SPDX-License-Identifier: AGPL-3.0-only
// GET /overview/all (ADR-226): every cluster and fleet of the org on one page, and (1.17.0)
// GET /overview/all/replay?problem=: Vitals' replay, the story of one problem (ADR-310; until
// then its last 24 hours, ADR-288). Pro only, through the shared gate: Cloud orgs without
// `pro_features` get 403 `pro-feature`; Community answers 404, as if the route weren't there
// (as What changed, ADR-202).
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
import { applicationsReader } from '../overview/problems-input.js';
import { proAccess, sendProRefusal } from '../license/pro.js';
import { maxRangeOf } from './gate.js';
import { AllClustersSchema, VitalsStorySchema } from './schemas.js';
import { readStory } from './story-read.js';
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
          "Every Kubernetes cluster and Server fleet of the org in one answer: each one's status, reporting agents, CPU over the range and memory now, open problems, What changed in the last 24 hours and alerts sent; every open problem in one list (1.22.0: a problem is one alert item of a cluster's or fleet's Problems list, one rule on one thing, so two services failing under one rule are two problems; `alerts` lists its alerts; `totals` counts alerts and problems, the problems as GET /problems/all counts them: also findings with no alert and each down monitor once), critical first, then the newest; What changed's top rows across all of them; and housekeeping (old agents, failing alert channels, clusters with no channel, eBPF off). `range` in seconds: 3600, 21600, 86400 (default), 604800 or 2592000, within the org's retention. `kind`: all (default), kubernetes or server. Pro: 403 `pro-feature` for Cloud orgs without it; a self-hosted Community install answers 404.",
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
        applications: applicationsReader(app, request),
        // Problems are joined by their likely cause (1.9.0): the heads' causes come first.
        ...(causes && wantsCause(request)
          ? {
              explain: async (jobs) => {
                const answers = await causes.answers(causeReader(app, request), orgId, jobs, {
                  kept: true,
                });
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
        summary: "Vitals' replay: the story of one problem, where it started and what it reached",
        description:
          "One problem of the org as 2 to 6 steps, from what WatchLog already stores: the change before it (from its probable cause's evidence, else Recent changes), its first alert with the probable cause's headline, each thing whose alert fired after it in its window and is linked to it or to a thing reached before (a service-map call either way, an Nginx or Traefik route, a process group inside a service, the same node or server; the fact in `link`), and now or when it resolved. `problem`: the problem's id on /overview/all (`<cluster id>:alert:<alert id>`); an alert of a problem that has resolved gives its story up to then. 404 for an id that names no problem of the org. Pro: 403 `pro-feature` for Cloud orgs without it; a self-hosted Community install answers 404.",
        // Not in the public API (ADR-288, ADR-310): sessions only, API tokens get 403, so the
        // story's answer can follow the page.
        tags: ['overview'],
        querystring: Type.Object({
          problem: Type.String({ minLength: 1, maxLength: 120 }),
        }),
        response: {
          200: VitalsStorySchema,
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
      const story = await readStory(
        {
          db,
          victoria,
          causes,
          reader: causes ? causeReader(app, request) : undefined,
          orgId,
          nowMs: now(),
          log: request.log,
        },
        request.query.problem,
      );
      if (!story) return sendProblem(reply, 404, 'Problem not found');
      return story;
    },
  );
};
