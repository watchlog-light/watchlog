// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { refuseCluster } from '../entitlements/limits.js';
import type { Config } from '../../config.js';
import { isUniqueViolation, type Database } from '../../db/index.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import { refuseUnverified } from '../auth/verified.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import {
  dockerComposeSnippet,
  dockerRunCommand,
  serverInstallCommands,
  helmInstallCommand,
  installTarget,
  kubectlApplyCommand,
} from './install.js';
import { issueInstallCode, revokeInstallCodes } from '../onboarding/install-codes.js';
import { recordFunnelEvent } from '../funnel/recorder.js';
import {
  ClusterAgentsSchema,
  ClusterDetailSchema,
  ClusterIdParams,
  ClusterListSchema,
  ClusterName,
  CreateClusterResponseSchema,
  IssueTokenResponseSchema,
  TokenParams,
  ClusterKindInput,
  normalizeKind,
} from './schemas.js';
import {
  CLUSTER_STALE_MS,
  countActiveTokens,
  clusterForOrg,
  insertCluster,
  listClusters,
  listTokens,
  MAX_ACTIVE_TOKENS,
  toClusterView,
  toTokenView,
} from './service.js';
import { issueClusterToken, type IssuedToken } from './tokens.js';
import {
  AGENT_WINDOW_MS,
  clustersWithOldAgents,
  helmUpdateCommand,
  installMethodOf,
  serverUpdateCommands,
  sshLoop,
  updateAvailable,
} from './agent-update.js';
import type { SettingsService } from '../settings/service.js';
import type { VictoriaClient } from '../../lib/victoria.js';
import type { TokenCache } from '../ingest/token-cache.js';
import { ingestFailures } from '../ingest/errors.js';
import { PUBLIC_TAG } from '../../openapi/public.js';

const NOT_FOUND = 'Cluster not found';

export const clusterRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  config: Config;
  tokens: TokenCache;
  settings: SettingsService;
  /** Cloud: a deleted cluster's series go with it (SR-15). */
  victoria?: VictoriaClient | null;
}> = async (app, { db, config, tokens, settings, victoria }) => {
  const signedIn = requireUser();
  const canManage = [signedIn, requireRole('owner', 'admin')];
  const { image, version, endpointFor } = installTarget(config, settings);

  /**
   * The new token and its install commands. Cloud adds the Compose snippet, and the kubectl
   * command with an install code for this token (ADR-176); Community's are as in 0.5.0.
   */
  async function issuedTokenBody(
    request: FastifyRequest,
    token: IssuedToken,
    cluster: { id: string; org_id: string; kind: string },
    trx: Database = db,
  ) {
    const endpoint = await endpointFor(request);
    const cloud = config.edition === 'cloud';
    const code =
      cloud && cluster.kind === 'kubernetes'
        ? await issueInstallCode(trx, {
            orgId: cluster.org_id,
            clusterId: cluster.id,
            tokenId: token.id,
            token: token.value,
          })
        : null;
    return {
      token: { ...token, createdAt: token.createdAt.toISOString() },
      install:
        cluster.kind === 'kubernetes'
          ? {
              helm: helmInstallCommand({ token: token.value, endpoint, version }),
              ...(code
                ? {
                    kubectl: kubectlApplyCommand({ endpoint, code: code.code }),
                    installCodeExpiresAt: code.expiresAt.toISOString(),
                  }
                : {}),
            }
          : {
              ...serverInstallCommands({ token: token.value, endpoint, version }),
              dockerRun: dockerRunCommand({ token: token.value, endpoint, image }),
              ...(cloud
                ? { compose: dockerComposeSnippet({ token: token.value, endpoint, image }) }
                : {}),
            },
    };
  }

  app.get(
    '/clusters',
    {
      preHandler: signedIn,
      schema: {
        summary: "List the org's clusters and Docker fleets",
        tags: ['clusters', PUBLIC_TAG],
        response: { 200: ClusterListSchema, 401: ProblemSchema },
      },
    },
    async (request) => {
      const rows = await listClusters(db, request.user!.org.id);
      const ids = rows.map((r) => r.id);
      const [failing, old] = await Promise.all([
        ingestFailures(db, ids),
        clustersWithOldAgents(db, ids, version),
      ]);
      return {
        clusters: rows.map((r) => toClusterView(r, failing.get(r.id) ?? null, old.has(r.id))),
      };
    },
  );

  app.post(
    '/clusters',
    {
      preHandler: canManage,
      schema: {
        summary:
          'Create a Server fleet or Kubernetes cluster; returns its first token (shown once) and the install command. `kind: docker` is an alias of `server`.',
        tags: ['clusters'],
        body: Type.Object({
          name: ClusterName,
          kind: ClusterKindInput,
        }),
        response: {
          201: CreateClusterResponseSchema,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const { org } = request.user!;
      // Cloud: a verified address before the first cluster or fleet, as before the first
      // monitor (ADR-311).
      if (refuseUnverified(reply, request.user!, config.edition)) return reply;
      // Cloud: a cluster or fleet over the plan answers 409 plan-limit (ADR-177).
      const entitlements = request.server.entitlements;
      if (entitlements && (await refuseCluster(db, entitlements, org.id, reply))) return reply;
      try {
        const { cluster, body } = await db.transaction().execute(async (trx) => {
          const cluster = await insertCluster(
            trx,
            org.id,
            request.body.name,
            normalizeKind(request.body.kind),
          );
          const token = await issueClusterToken(trx, cluster.id);
          return { cluster, body: await issuedTokenBody(request, token, cluster, trx) };
        });
        request.log.info(
          { clusterId: cluster.id, tokenPrefix: body.token.prefix },
          'cluster created',
        );
        if (config.edition === 'cloud') {
          await recordFunnelEvent(request.server, {
            name: 'cluster_created',
            userId: request.user!.id,
            orgId: org.id,
            props: { kind: cluster.kind },
          });
          const { n } = await db
            .selectFrom('clusters')
            .select((eb) => eb.fn.countAll<string>().as('n'))
            .where('org_id', '=', org.id)
            .executeTakeFirstOrThrow();
          if (Number(n) >= 2) {
            await recordFunnelEvent(request.server, {
              name: 'second_cluster_added',
              userId: request.user!.id,
              orgId: org.id,
              props: { kind: cluster.kind },
            });
          }
        }
        return reply.code(201).send({ cluster: toClusterView(cluster), ...body });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return sendProblem(
            reply,
            409,
            `A cluster named "${request.body.name}" already exists`,
            ProblemType.nameTaken,
          );
        }
        throw err;
      }
    },
  );

  app.get(
    '/clusters/:id',
    {
      preHandler: signedIn,
      schema: {
        summary: 'A cluster and its tokens (prefixes only)',
        tags: ['clusters', PUBLIC_TAG],
        params: ClusterIdParams,
        response: { 200: ClusterDetailSchema, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, NOT_FOUND);
      // Read-only demo (ADR-122) and API tokens (ADR-125): not even token prefixes.
      const tokens = config.demoMode || request.apiToken ? [] : await listTokens(db, cluster.id);
      const [failing, old] = await Promise.all([
        ingestFailures(db, [cluster.id]),
        clustersWithOldAgents(db, [cluster.id], version),
      ]);
      return {
        cluster: toClusterView(cluster, failing.get(cluster.id) ?? null, old.has(cluster.id)),
        tokens: tokens.map(toTokenView),
      };
    },
  );

  // The agents of a cluster or fleet and the command that updates them (ADR-227): the update
  // dialog, the banners and the settings' Agents section. No token: the script and the
  // packages keep the server's configuration, and the Docker command reads the token from
  // the running container.
  app.get(
    '/clusters/:id/agents',
    {
      preHandler: signedIn,
      schema: {
        summary: "A cluster's or fleet's agents, their versions and the update command (ADR-227)",
        description:
          "Each node or server agent seen in the last 7 days: its version, how it was installed (servers, from 0.11.1) and whether it is older than this WatchLog (`updateAvailable`; an unknown version counts as older). The update command filled in with this WatchLog's address and version: for a fleet one per install method (`script`, `deb`, `rpm`, `docker`), `method` when every out-of-date server reported the same one, and `loop`, an SSH loop over the out-of-date servers; for Kubernetes, `helm upgrade` of the chart the cluster runs, `known` false when the release and namespace are the defaults, not the cluster's own.",
        tags: ['clusters', PUBLIC_TAG],
        params: ClusterIdParams,
        response: { 200: ClusterAgentsSchema, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, NOT_FOUND);
      const now = Date.now();
      const rows = await db
        .selectFrom('agent_instances')
        .select(['node', 'mode', 'agent_version', 'capabilities', 'last_seen_at'])
        .where('cluster_id', '=', cluster.id)
        .where('last_seen_at', '>=', new Date(now - AGENT_WINDOW_MS))
        .orderBy('node')
        .execute();
      const hosts = rows.filter((r) => r.mode === 'node' || r.mode === 'docker');
      const agents = hosts.map((r) => ({
        host: r.node,
        version: r.agent_version,
        method: cluster.kind === 'server' ? installMethodOf(r.capabilities) : null,
        updateAvailable: updateAvailable(r.agent_version, version),
        active: now - r.last_seen_at.getTime() <= CLUSTER_STALE_MS,
        lastSeenAt: r.last_seen_at.toISOString(),
      }));
      const old = agents.filter((a) => a.updateAvailable);
      const base = {
        latest: version.replace(/^v/, ''),
        kind: cluster.kind as 'kubernetes' | 'server',
        agents,
        outOfDate: old.length,
      };
      if (cluster.kind === 'kubernetes') {
        // The chart's release, from any of its agents (the cluster-agent reports it too).
        const caps = rows
          .map((r) => r.capabilities as { helm_release?: string; helm_chart?: string } | null)
          .find((c) => c?.helm_release || c?.helm_chart);
        const chart: 'watchlog' | 'watchlog-agent' | null =
          caps?.helm_chart === 'watchlog' || caps?.helm_chart === 'watchlog-agent'
            ? caps.helm_chart
            : config.edition === 'cloud'
              ? 'watchlog-agent'
              : null;
        const helm = helmUpdateCommand({ version, release: caps?.helm_release, chart });
        return { ...base, helm: { ...helm, chart: chart ?? 'watchlog-agent' }, server: null };
      }
      const endpoint = await endpointFor(request);
      const methods = serverUpdateCommands({ endpoint, version, image });
      const reported = [...new Set(old.map((a) => a.method))];
      const method = reported.length === 1 && reported[0] ? reported[0] : null;
      const loopWith = methods[method ?? 'script']!;
      return {
        ...base,
        helm: null,
        server: {
          commands: methods,
          method,
          loop:
            old.length > 1
              ? sshLoop(
                  old.map((a) => a.host),
                  loopWith,
                )
              : null,
        },
      };
    },
  );

  app.patch(
    '/clusters/:id',
    {
      preHandler: canManage,
      schema: {
        summary: 'Rename a cluster',
        tags: ['clusters'],
        params: ClusterIdParams,
        body: Type.Object({ name: ClusterName }),
        response: {
          200: Type.Object({ cluster: ClusterDetailSchema.properties.cluster }),
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      try {
        const row = await db
          .updateTable('clusters')
          .set({ name: request.body.name })
          .where('org_id', '=', request.user!.org.id)
          .where('id', '=', request.params.id)
          .returningAll()
          .executeTakeFirst();
        if (!row) return sendProblem(reply, 404, NOT_FOUND);
        return { cluster: toClusterView(row) };
      } catch (err) {
        if (isUniqueViolation(err)) {
          return sendProblem(
            reply,
            409,
            `A cluster named "${request.body.name}" already exists`,
            ProblemType.nameTaken,
          );
        }
        throw err;
      }
    },
  );

  app.delete(
    '/clusters/:id',
    {
      // Deleting a cluster and its data is the Owner's (ADR-140).
      preHandler: [signedIn, requireRole('owner')],
      schema: {
        summary: 'Delete a cluster and revoke all its tokens',
        tags: ['clusters'],
        params: ClusterIdParams,
        response: { 204: Type.Null(), 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      // Cloud: the cluster's scope, to delete its series after its rows (SR-15).
      const found =
        config.edition === 'cloud' && victoria
          ? await clusterForOrg(db, request.user!.org.id, request.params.id)
          : null;
      // Token hashes outlive the cluster so the Helm bootstrap cannot recreate it (ADR-069).
      const result = await db.transaction().execute(async (trx) => {
        const cluster = await trx
          .selectFrom('clusters')
          .select('id')
          .where('org_id', '=', request.user!.org.id)
          .where('id', '=', request.params.id)
          .forUpdate()
          .executeTakeFirst();
        if (!cluster) return null;
        await trx
          .insertInto('retired_cluster_tokens')
          .columns(['token_hash'])
          .expression((eb) =>
            eb
              .selectFrom('cluster_tokens')
              .select('token_hash')
              .where('cluster_id', '=', cluster.id),
          )
          .onConflict((oc) => oc.doNothing())
          .execute();
        // Whose the key was, for as long as the organization is there (ADR-372): an agent still
        // running with it is refused, and its owner can be told.
        await trx
          .insertInto('retired_key_owners')
          .columns(['token_hash', 'org_id', 'prefix', 'made_at'])
          .expression((eb) =>
            eb
              .selectFrom('cluster_tokens')
              .select(['token_hash', 'org_id', 'prefix', 'created_at'])
              .where('cluster_id', '=', cluster.id),
          )
          .onConflict((oc) => oc.doNothing())
          .execute();
        return trx.deleteFrom('clusters').where('id', '=', cluster.id).executeTakeFirst();
      });
      if (!result || result.numDeletedRows === 0n) return sendProblem(reply, 404, NOT_FOUND);
      tokens.invalidateCluster(request.params.id);
      request.log.info({ clusterId: request.params.id }, 'cluster deleted');
      // Cloud: its metrics go too, in both tiers, so an org's later deletion leaves none
      // behind (ADR-181). In the background: the answer doesn't wait for VictoriaMetrics.
      if (found && victoria) {
        void victoria
          .deleteSeries(found.scope)
          .then((n) =>
            request.log.info({ clusterId: found.id, series: n }, 'cluster series deleted'),
          )
          .catch((err: Error) =>
            request.log.warn(
              { err: err.message, clusterId: found.id },
              'cluster series not deleted',
            ),
          );
      }
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/clusters/:id/tokens',
    {
      preHandler: canManage,
      schema: {
        summary:
          'Issue an additional token (rotation: issue, update agents, then revoke the old one)',
        tags: ['clusters'],
        params: ClusterIdParams,
        response: {
          201: IssueTokenResponseSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, NOT_FOUND);
      if ((await countActiveTokens(db, cluster.id)) >= MAX_ACTIVE_TOKENS) {
        return sendProblem(
          reply,
          409,
          `A cluster can have at most ${MAX_ACTIVE_TOKENS} active tokens. Revoke one first.`,
          ProblemType.tokenLimit,
        );
      }
      // A rotation: the install codes of the old token go (ADR-176).
      await revokeInstallCodes(db, cluster.id);
      const token = await issueClusterToken(db, cluster.id);
      request.log.info(
        { clusterId: cluster.id, tokenPrefix: token.prefix },
        'cluster token issued',
      );
      return reply.code(201).send(await issuedTokenBody(request, token, cluster));
    },
  );

  app.delete(
    '/clusters/:id/tokens/:tokenId',
    {
      preHandler: canManage,
      schema: {
        summary: 'Revoke a token; agents using it are rejected from then on',
        tags: ['clusters'],
        params: TokenParams,
        response: { 204: Type.Null(), 401: ProblemSchema, 403: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const cluster = await clusterForOrg(db, request.user!.org.id, request.params.id);
      if (!cluster) return sendProblem(reply, 404, NOT_FOUND);
      const token = await db
        .selectFrom('cluster_tokens')
        .select(['id', 'prefix', 'revoked_at'])
        .where('cluster_id', '=', cluster.id)
        .where('id', '=', request.params.tokenId)
        .executeTakeFirst();
      if (!token) return sendProblem(reply, 404, 'Token not found');
      if (!token.revoked_at) {
        await db
          .updateTable('cluster_tokens')
          .set({ revoked_at: new Date() })
          .where('id', '=', token.id)
          .execute();
        await revokeInstallCodes(db, cluster.id);
        tokens.invalidateToken(token.id);
        request.log.info(
          { clusterId: cluster.id, tokenPrefix: token.prefix },
          'cluster token revoked',
        );
      }
      return reply.code(204).send(null);
    },
  );
};
