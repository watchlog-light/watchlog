// SPDX-License-Identifier: AGPL-3.0-only
// Activation (ADR-311), Cloud only, under /api/v1: what the welcome page and the Get started
// tab read, and the two emails a user can ask for on the install page.
//   - GET  /onboarding/start: whether to show the welcome page, and the three items (two where
//     Uptime is off) with whether each is done, all from the org's own rows.
//   - POST /onboarding/email-steps: the install steps to the user or a teammate. The email
//     links to the install page, which needs a sign-in, never the command: the key inside it
//     can read more than its own cluster's writes (ADR-311). At most 5 an org a day and one a
//     recipient a day; the recipient is kept only as an HMAC.
//   - POST /onboarding/remind: one email to the user about 24 hours later, sent by the
//     lifecycle job only if that cluster or fleet still never connected.
import { createHmac } from 'node:crypto';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { sql } from 'kysely';
import { Type } from 'typebox';
import { uptimeOn, type Config } from '../../config.js';
import type { Database } from '../../db/index.js';
import { deliver, render } from '../../lib/mail.js';
import { sendProblem } from '../../lib/problem.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { transport } from '../alerts/channels.js';
import { Email, ProblemSchema } from '../auth/schemas.js';
import { refuseUnverified } from '../auth/verified.js';
import { recordFunnelEvent } from '../funnel/recorder.js';
import { senderName } from '../lifecycle/job.js';
import { signerOf, stepsEmail, type InstallKind } from '../lifecycle/start-texts.js';
import type { SettingsService } from '../settings/service.js';
import { baseUrl } from '../users/service.js';

const DAY = 86_400_000;
/** "Email the steps": at most this many an org in 24 hours (ADR-311). */
export const STEPS_PER_ORG_PER_DAY = 5;
/** "Remind me tomorrow": about a day later. */
export const REMIND_AFTER_MS = DAY;

const Item = Type.Object({ done: Type.Boolean() });

const StartSchema = Type.Object({
  /** Show the welcome page: nothing watched yet and this user hasn't seen it. */
  welcome: Type.Boolean(),
  /** A cluster, a fleet with a server that reported, or a monitor. */
  watching: Type.Boolean(),
  uptime: Type.Boolean(),
  items: Type.Object({
    /** Check a website or an API; null where Uptime is off. */
    website: Type.Union([Item, Type.Null()]),
    /** Install the agent: done once an agent reported. */
    agent: Item,
    /** Choose where alerts go: done once a channel other than email exists. `email`: an email
     *  channel exists already (the first monitor makes one), so the item can say so. */
    alerts: Type.Object({ done: Type.Boolean(), email: Type.Boolean() }),
  }),
  done: Type.Integer(),
  total: Type.Integer(),
  /** The user's own address, for "Email the steps" and the alerts item. */
  email: Type.String(),
  verified: Type.Boolean(),
  /** Clusters and fleets made but never connected, newest first: the install to resume. */
  pending: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      kind: Type.Union([Type.Literal('kubernetes'), Type.Literal('server')]),
    }),
  ),
});

/** The recipient as an HMAC (never the address): the one-a-day limit across orgs. */
export function recipientHmac(key: Buffer, address: string): Buffer {
  return createHmac('sha256', key).update(`steps:${address.trim().toLowerCase()}`).digest();
}

const kindOf = (k: string): InstallKind => (k === 'kubernetes' ? 'kubernetes' : 'server');

export const activationRoutes: FastifyPluginAsyncTypebox<{
  db: Database;
  systemDb: Database;
  config: Config;
  settings: SettingsService;
}> = async (app, { db, systemDb, config, settings }) => {
  const signedIn = requireUser();
  const canManage = [signedIn, requireRole('owner', 'admin')];
  const uptime = uptimeOn(config);

  app.get(
    '/onboarding/start',
    {
      preHandler: signedIn,
      schema: {
        summary: 'The welcome page and the Get started tab: what to show and what is done',
        tags: ['onboarding'],
        response: { 200: StartSchema, 401: ProblemSchema },
      },
    },
    async (request) => {
      const user = request.user!;
      const orgId = user.org.id;
      const row = await db
        .selectNoFrom([
          sql<boolean>`exists (select 1 from clusters where org_id = ${orgId} and kind = 'kubernetes')`.as(
            'k8s',
          ),
          sql<boolean>`exists (select 1 from clusters where org_id = ${orgId} and first_seen_at is not null)`.as(
            'reported',
          ),
          sql<boolean>`exists (select 1 from uptime_monitors where org_id = ${orgId})`.as(
            'monitor',
          ),
          sql<boolean>`exists (select 1 from alert_channels where org_id = ${orgId} and type <> 'email')`.as(
            'channel',
          ),
          sql<boolean>`exists (select 1 from alert_channels where org_id = ${orgId} and type = 'email')`.as(
            'emailChannel',
          ),
          sql<boolean>`exists (select 1 from funnel_events where org_id = ${orgId}
            and name = 'welcome_seen' and user_id = ${user.id})`.as('seen'),
        ])
        .executeTakeFirstOrThrow();
      const pending = await db
        .selectFrom('clusters')
        .select(['id', 'name', 'kind'])
        .where('org_id', '=', orgId)
        .where('first_seen_at', 'is', null)
        .orderBy('created_at', 'desc')
        .limit(5)
        .execute();
      const website = uptime ? { done: row.monitor } : null;
      const agent = { done: row.reported };
      const alerts = { done: row.channel, email: row.emailChannel };
      const list = [website, agent, alerts].filter((i) => i !== null);
      // Never to an org with a cluster, a fleet with a server, or a monitor (ADR-311).
      const watching = row.k8s || row.reported || (uptime && row.monitor);
      return {
        welcome: !watching && !row.seen,
        watching,
        uptime,
        items: { website, agent, alerts },
        done: list.filter((i) => i.done).length,
        total: list.length,
        email: user.email,
        verified: !!user.account?.emailVerifiedAt,
        pending: pending.map((p) => ({ id: p.id, name: p.name, kind: kindOf(p.kind) })),
      };
    },
  );

  const ClusterBody = Type.Object(
    { clusterId: Type.String({ format: 'uuid' }) },
    { additionalProperties: false },
  );

  app.post(
    '/onboarding/email-steps',
    {
      preHandler: canManage,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        summary:
          "Email a cluster's or fleet's install steps to yourself or a teammate: a link to the install page, never the command",
        tags: ['onboarding'],
        body: Type.Object(
          { clusterId: Type.String({ format: 'uuid' }), to: Email },
          { additionalProperties: false },
        ),
        response: {
          202: Type.Object({ sent: Type.Literal(true) }),
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          429: ProblemSchema,
          502: ProblemSchema,
          503: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.user!;
      if (refuseUnverified(reply, user, config.edition)) return reply;
      const orgId = user.org.id;
      const cluster = await db
        .selectFrom('clusters')
        .select(['id', 'kind'])
        .where('org_id', '=', orgId)
        .where('id', '=', request.body.clusterId)
        .executeTakeFirst();
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      const to = request.body.to.trim().toLowerCase();
      const self = to === user.email.trim().toLowerCase();
      const since = new Date(Date.now() - DAY);
      const sentByOrg = await db
        .selectFrom('onboarding_emails')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('org_id', '=', orgId)
        .where('kind', '=', 'steps')
        .where('created_at', '>', since)
        .executeTakeFirstOrThrow();
      if (sentByOrg.n >= STEPS_PER_ORG_PER_DAY) {
        return sendProblem(
          reply,
          429,
          `The steps can be emailed ${STEPS_PER_ORG_PER_DAY} times a day. Try again tomorrow.`,
        );
      }
      const hmac = recipientHmac(config.secretKey, to);
      // Across orgs: one a recipient a day, whoever asks.
      const toRecipient = await systemDb
        .selectFrom('onboarding_emails')
        .select('id')
        .where('recipient_hmac', '=', hmac)
        .where('created_at', '>', since)
        .executeTakeFirst();
      if (toRecipient) {
        return sendProblem(reply, 429, 'This address already got the steps today.');
      }
      const smtp = (await settings.alerting()).smtp;
      const site = await baseUrl(settings, request);
      if (!smtp || !site) {
        return sendProblem(reply, 503, "Email isn't set up here: copy the command instead.");
      }
      const from = config.lifecycleFrom;
      const email = render(
        stepsEmail({
          site,
          signer: from ? signerOf(senderName(from)) : null,
          kind: kindOf(cluster.kind),
          clusterId: cluster.id,
          orgName: user.org.name,
          senderEmail: self ? null : user.email,
          name: self ? (user.name.trim().split(/\s+/)[0] ?? null) : null,
        }),
        'cloud',
      );
      try {
        await deliver(transport(smtp.transport), smtp, {
          ...(from ? { from, replyTo: config.lifecycleReplyTo ?? from } : {}),
          to,
          email,
        });
      } catch (err) {
        request.log.warn({ err: (err as Error).message.slice(0, 200) }, 'steps email not sent');
        return sendProblem(reply, 502, "The email couldn't be sent. Try again in a minute.");
      }
      await db
        .insertInto('onboarding_emails')
        .values({
          org_id: orgId,
          user_id: user.id,
          cluster_id: cluster.id,
          kind: 'steps',
          recipient_hmac: hmac,
          sent_at: new Date(),
        })
        .execute();
      const kind = kindOf(cluster.kind);
      await recordFunnelEvent(request.server, {
        name: 'steps_emailed',
        userId: user.id,
        orgId,
        props: { kind, to: self ? 'self' : 'other' },
      });
      await recordFunnelEvent(request.server, {
        name: 'email_sent',
        userId: user.id,
        orgId,
        props: { which: 'steps-email' },
      });
      return reply.code(202).send({ sent: true as const });
    },
  );

  app.post(
    '/onboarding/remind',
    {
      preHandler: canManage,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        summary:
          'Remind me tomorrow: one email to you about 24 hours later, if this cluster or fleet still has not connected',
        tags: ['onboarding'],
        body: ClusterBody,
        response: {
          200: Type.Object({ dueAt: Type.String({ format: 'date-time' }) }),
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const user = request.user!;
      if (refuseUnverified(reply, user, config.edition)) return reply;
      const orgId = user.org.id;
      const cluster = await db
        .selectFrom('clusters')
        .select(['id', 'kind', 'first_seen_at'])
        .where('org_id', '=', orgId)
        .where('id', '=', request.body.clusterId)
        .executeTakeFirst();
      if (!cluster) return sendProblem(reply, 404, 'Cluster not found');
      if (cluster.first_seen_at) return sendProblem(reply, 409, 'It is already connected.');
      // One reminder waiting per cluster and user: asking again keeps the first.
      const waiting = await db
        .selectFrom('onboarding_emails')
        .select('due_at')
        .where('org_id', '=', orgId)
        .where('cluster_id', '=', cluster.id)
        .where('user_id', '=', user.id)
        .where('kind', '=', 'reminder')
        .where('sent_at', 'is', null)
        .executeTakeFirst();
      if (waiting) return { dueAt: waiting.due_at.toISOString() };
      const dueAt = new Date(Date.now() + REMIND_AFTER_MS);
      await db
        .insertInto('onboarding_emails')
        .values({
          org_id: orgId,
          user_id: user.id,
          cluster_id: cluster.id,
          kind: 'reminder',
          due_at: dueAt,
        })
        .execute();
      await recordFunnelEvent(request.server, {
        name: 'reminder_requested',
        userId: user.id,
        orgId,
        props: { kind: kindOf(cluster.kind) },
      });
      return { dueAt: dueAt.toISOString() };
    },
  );
};
