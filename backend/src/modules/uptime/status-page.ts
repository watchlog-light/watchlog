// SPDX-License-Identifier: AGPL-3.0-only
// A status page's settings (ADR-290, slice 3): `GET` and `PUT /uptime/status-page`, and the
// logo at `PUT` and `DELETE /uptime/status-page/logo`. One page per organisation; Viewers
// read, Owners and Admins change. Every read and write is on the request's connection, under
// the org (RLS); the monitors it names must be the org's own (the table's foreign key carries
// the org too). Registered with the rest of Uptime, so Community answers 404.
import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import { requireRole, requireUser } from '../../plugins/auth.js';
import { ProblemSchema } from '../auth/schemas.js';
import { sendPlanLimit } from '../entitlements/limits.js';
import { uptimePlan, type CloudPlan } from '../entitlements/plans.js';
import { LOGO_MAX_BYTES, LogoError, processLogo } from './status-logo.js';
import { SLUG_RE } from './status-snapshot.js';

/**
 * Words no page may take as its slug: the app's own words, the status host's paths and words
 * that would read as WatchLog's or as an official page. WATCHLOG_STATUS_ROOT_ORG's page may.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // The app, its hosts and its paths.
  'api',
  'app',
  'www',
  'web',
  'admin',
  'administrator',
  'root',
  'status',
  'statuses',
  'login',
  'logout',
  'signin',
  'signup',
  'register',
  'auth',
  'oauth',
  'sso',
  'account',
  'accounts',
  'settings',
  'dashboard',
  'console',
  'ingest',
  'install',
  'internal',
  'mcp',
  'metrics',
  'health',
  'assets',
  'static',
  'public',
  'cdn',
  'mail',
  'email',
  'smtp',
  'robots',
  'favicon',
  'sitemap',
  'well-known',
  'logo',
  'uptime',
  'monitor',
  'monitors',
  'demo',
  'cloud',
  'docs',
  'blog',
  'pricing',
  'billing',
  'help',
  'support',
  'abuse',
  'security',
  'privacy',
  'terms',
  'legal',
  'contact',
  'about',
  'team',
  'staff',
  'official',
  'test',
  'example',
  'null',
  'undefined',
  // WatchLog's own names (and every slug starting with "watchlog", below).
  'watchlog',
  'watch-log',
]);

/** Why a slug can't be used, or null. `privileged`: WatchLog's own page. */
export function slugRefusal(slug: string, privileged = false): string | null {
  if (!SLUG_RE.test(slug)) {
    return 'The address is 3 to 40 lowercase letters, digits and hyphens, starting and ending with a letter or digit';
  }
  if (!privileged && (RESERVED_SLUGS.has(slug) || slug.startsWith('watchlog'))) {
    return `“${slug}” is reserved: choose another address`;
  }
  return null;
}

/**
 * A service's public id on the status host (ADR-291): `<slug>/<id>`, and `/<id>` on the root
 * page. Eight lowercase letters and digits: random, never the monitor's id or anything of its
 * address, and never a word the status host uses.
 */
export const SERVICE_ID_RE = /^[a-z0-9]{8}$/;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A fresh service id: not reserved, not `watchlog…`, and none of `avoid`. */
export function newServiceId(
  avoid: ReadonlySet<string>,
  random: (n: number) => Uint8Array = randomBytes,
): string {
  for (;;) {
    let id = '';
    for (const b of random(8)) id += ID_ALPHABET[b % ID_ALPHABET.length];
    if (!avoid.has(id) && !RESERVED_SLUGS.has(id) && !id.startsWith('watchlog')) return id;
  }
}

/** Control, zero-width and direction characters: never in a name. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

/** Plain text on one line: no control characters, spaces collapsed. */
const plain = (s: string) => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

const PageBodyS = Type.Object(
  {
    slug: Type.String({ minLength: 3, maxLength: 40 }),
    name: Type.String({ minLength: 1, maxLength: 80 }),
    enabled: Type.Boolean(),
    noindex: Type.Boolean(),
    /** "Status page by WatchLog · Get your own, free": only Pro may turn it off. */
    watchlogLine: Type.Boolean(),
    /** "Show response times" (ADR-291): left out, it stays as it is (on for a new page). */
    showResponseTimes: Type.Optional(Type.Boolean()),
    monitors: Type.Array(
      Type.Object(
        {
          id: Type.String({ format: 'uuid' }),
          publicName: Type.String({ minLength: 1, maxLength: 60 }),
        },
        { additionalProperties: false },
      ),
      { maxItems: 100 },
    ),
  },
  { additionalProperties: false },
);

const PageS = Type.Object({
  slug: Type.String(),
  name: Type.String(),
  enabled: Type.Boolean(),
  noindex: Type.Boolean(),
  watchlogLine: Type.Boolean(),
  /** The logo as it is served (the server's PNG), as a data: URL; null without one. */
  logo: Type.Union([
    Type.Object({ dataUrl: Type.String(), updatedAt: Type.Number() }),
    Type.Null(),
  ]),
  /** The list's usual times and each service's response chart (ADR-291). */
  showResponseTimes: Type.Boolean(),
  /** In order; `publicId` is the service's page: `<url>/<publicId>`. */
  monitors: Type.Array(
    Type.Object({ id: Type.String(), publicName: Type.String(), publicId: Type.String() }),
  ),
  /** WatchLog took the page down after a report: it answers 404 until WatchLog restores it. */
  takenDown: Type.Boolean(),
});

const SettingsS = Type.Object({
  /** Null until the page is first saved. */
  page: Type.Union([PageS, Type.Null()]),
  /** The page's public address; null without a status host (or a page). */
  url: Type.Union([Type.String(), Type.Null()]),
  /** The status host's origin, before the slug; null when this install has none. */
  base: Type.Union([Type.String(), Type.Null()]),
  /** Whether this plan may remove the WatchLog line. */
  canRemoveWatchlogLine: Type.Boolean(),
});

export type StatusPageOptions = {
  db: Database;
  /**
   * The owner's connection, to keep the root page's service ids and every page's slug apart
   * (both are a first path segment on the status host). Unset: no root page to keep apart.
   */
  systemDb?: Database;
  planOf: (orgId: string) => Promise<CloudPlan | null>;
  /** WATCHLOG_STATUS_URL's origin; unset: the page has no public address yet. */
  statusUrl?: string;
  /** WATCHLOG_STATUS_ROOT_ORG: WatchLog's own page, which may take a reserved slug. */
  rootOrg?: string;
};

const TAGS = ['uptime'];

export const statusPageRoutes: FastifyPluginAsyncTypebox<StatusPageOptions> = async (app, opts) => {
  const { db } = opts;
  const read = [requireUser(), requireRole('owner', 'admin', 'viewer')];
  const write = [requireUser(), requireRole('owner', 'admin')];
  const canRemove = async (orgId: string) => {
    const plan = await opts.planOf(orgId);
    // No plan: the demo, read-only.
    return plan ? uptimePlan(plan).removeWatchlogLine : false;
  };

  async function settings(orgId: string) {
    const [row, monitors, removable] = await Promise.all([
      db.selectFrom('status_pages').selectAll().where('org_id', '=', orgId).executeTakeFirst(),
      db
        .selectFrom('status_page_monitors')
        .select(['monitor_id', 'public_name', 'public_id'])
        .where('org_id', '=', orgId)
        .orderBy('position')
        .execute(),
      canRemove(orgId),
    ]);
    return {
      page: row
        ? {
            slug: row.slug,
            name: row.name,
            enabled: row.enabled,
            noindex: row.noindex,
            watchlogLine: removable ? row.watchlog_line : true,
            showResponseTimes: row.show_response_times,
            logo:
              row.logo && row.logo_updated_at
                ? {
                    dataUrl: `data:image/png;base64,${row.logo.toString('base64')}`,
                    updatedAt: row.logo_updated_at.getTime(),
                  }
                : null,
            monitors: monitors.map((m) => ({
              id: m.monitor_id,
              publicName: m.public_name,
              publicId: m.public_id,
            })),
            takenDown: row.taken_down_at !== null,
          }
        : null,
      url: row && opts.statusUrl ? `${opts.statusUrl}/${row.slug}` : null,
      base: opts.statusUrl ?? null,
      canRemoveWatchlogLine: removable,
    };
  }

  app.get(
    '/uptime/status-page',
    {
      preHandler: read,
      schema: {
        summary: "The organisation's public status page: its settings and address",
        tags: TAGS,
        response: { 200: SettingsS, 401: ProblemSchema, 403: ProblemSchema },
      },
    },
    async (request) => settings(request.user!.org.id),
  );

  app.put(
    '/uptime/status-page',
    {
      preHandler: write,
      schema: {
        summary: 'Set up or change the public status page',
        tags: TAGS,
        body: PageBodyS,
        response: {
          200: SettingsS,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          409: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const b = request.body;
      const slug = b.slug.trim().toLowerCase();
      const isRoot = opts.rootOrg === orgId;
      const refused = slugRefusal(slug, isRoot);
      if (refused) return sendProblem(reply, 400, refused);
      // The root page's services are at /<id>, where a page's slug is: a slug that is one of
      // them is taken, said as any taken slug is.
      if (!isRoot && opts.rootOrg && opts.systemDb && SERVICE_ID_RE.test(slug)) {
        const clash = await opts.systemDb
          .selectFrom('status_page_monitors')
          .select('public_id')
          .where('org_id', '=', opts.rootOrg)
          .where('public_id', '=', slug)
          .executeTakeFirst();
        if (clash) {
          return sendProblem(
            reply,
            409,
            `The address “${slug}” is taken: choose another`,
            ProblemType.nameTaken,
          );
        }
      }
      const name = plain(b.name);
      if (!name) return sendProblem(reply, 400, 'The page needs a name');
      if (!b.watchlogLine && !(await canRemove(orgId))) {
        return sendPlanLimit(
          reply,
          409,
          'status-page-line',
          null,
          'The “Status page by WatchLog” line stays on Free. Upgrade to Pro to remove it.',
        );
      }
      const monitors = b.monitors.map((m) => ({ id: m.id, publicName: plain(m.publicName) }));
      if (monitors.some((m) => !m.publicName)) {
        return sendProblem(reply, 400, 'Each monitor on the page needs a public name');
      }
      const ids = [...new Set(monitors.map((m) => m.id))];
      if (ids.length !== monitors.length) {
        return sendProblem(reply, 400, 'A monitor is listed twice');
      }
      if (ids.length) {
        const own = await db
          .selectFrom('uptime_monitors')
          .select('id')
          .where('org_id', '=', orgId)
          .where('id', 'in', ids)
          .execute();
        if (own.length !== ids.length) {
          return sendProblem(reply, 400, 'A monitor on the page is not one of yours');
        }
      }
      // The root page's new service ids keep clear of every page's slug (/<id> and /<slug>).
      const slugs =
        isRoot && opts.systemDb
          ? new Set(
              (await opts.systemDb.selectFrom('status_pages').select('slug').execute()).map(
                (r) => r.slug,
              ),
            )
          : new Set<string>();
      // The slug is the page's across every org: a taken one is refused without saying whose.
      try {
        await db.transaction().execute(async (tx) => {
          // A monitor that stays on the page keeps its service id, so links to it last.
          const before = new Map(
            (
              await tx
                .selectFrom('status_page_monitors')
                .select(['monitor_id', 'public_id'])
                .where('org_id', '=', orgId)
                .execute()
            ).map((r) => [r.monitor_id, r.public_id]),
          );
          const used = new Set<string>(slugs);
          const idOf = new Map<string, string>();
          for (const m of monitors) {
            const kept = before.get(m.id);
            if (kept && !used.has(kept)) {
              idOf.set(m.id, kept);
              used.add(kept);
            }
          }
          for (const m of monitors) {
            if (idOf.has(m.id)) continue;
            const id = newServiceId(used);
            idOf.set(m.id, id);
            used.add(id);
          }
          await tx
            .insertInto('status_pages')
            .values({
              org_id: orgId,
              slug,
              name,
              enabled: b.enabled,
              noindex: b.noindex,
              watchlog_line: b.watchlogLine,
              show_response_times: b.showResponseTimes ?? true,
            })
            .onConflict((oc) =>
              oc.column('org_id').doUpdateSet({
                slug,
                name,
                enabled: b.enabled,
                noindex: b.noindex,
                watchlog_line: b.watchlogLine,
                ...(b.showResponseTimes === undefined
                  ? {}
                  : { show_response_times: b.showResponseTimes }),
              }),
            )
            .execute();
          await tx.deleteFrom('status_page_monitors').where('org_id', '=', orgId).execute();
          if (monitors.length) {
            await tx
              .insertInto('status_page_monitors')
              .values(
                monitors.map((m, i) => ({
                  org_id: orgId,
                  monitor_id: m.id,
                  public_name: m.publicName,
                  public_id: idOf.get(m.id)!,
                  position: i,
                })),
              )
              .execute();
          }
        });
      } catch (err) {
        const e = err as { code?: string; constraint?: string };
        if (e.code === '23505' && e.constraint === 'status_pages_slug_idx') {
          return sendProblem(
            reply,
            409,
            `The address “${slug}” is taken: choose another`,
            ProblemType.nameTaken,
          );
        }
        throw err;
      }
      return settings(orgId);
    },
  );

  app.put(
    '/uptime/status-page/logo',
    {
      preHandler: write,
      // Base64 of at most 256 KB, with room for the JSON around it.
      bodyLimit: Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 1024,
      schema: {
        summary: "Set the status page's logo: a PNG or JPEG of at most 256 KB, re-encoded",
        tags: TAGS,
        body: Type.Object(
          {
            /** The image's bytes, base64. Its type is read from the bytes, not named here. */
            image: Type.String({
              minLength: 1,
              maxLength: Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 4,
            }),
          },
          { additionalProperties: false },
        ),
        response: {
          200: SettingsS,
          400: ProblemSchema,
          401: ProblemSchema,
          403: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const orgId = request.user!.org.id;
      const exists = await db
        .selectFrom('status_pages')
        .select('org_id')
        .where('org_id', '=', orgId)
        .executeTakeFirst();
      if (!exists) return sendProblem(reply, 404, 'Save the status page first, then add its logo');
      const raw = request.body.image.replace(/^data:[^,]*,/, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
        return sendProblem(reply, 400, 'The image must be sent as base64');
      }
      let png: Buffer;
      try {
        png = processLogo(Buffer.from(raw, 'base64'));
      } catch (err) {
        if (err instanceof LogoError) return sendProblem(reply, 400, err.message);
        throw err;
      }
      await db
        .updateTable('status_pages')
        .set({ logo: png, logo_updated_at: new Date() })
        .where('org_id', '=', orgId)
        .execute();
      return settings(orgId);
    },
  );

  app.delete(
    '/uptime/status-page/logo',
    {
      preHandler: write,
      schema: {
        summary: "Remove the status page's logo",
        tags: TAGS,
        response: { 200: SettingsS, 401: ProblemSchema, 403: ProblemSchema },
      },
    },
    async (request) => {
      const orgId = request.user!.org.id;
      await db
        .updateTable('status_pages')
        .set({ logo: null, logo_updated_at: null })
        .where('org_id', '=', orgId)
        .execute();
      return settings(orgId);
    },
  );
};
