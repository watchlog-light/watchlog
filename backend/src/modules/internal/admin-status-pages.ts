// SPDX-License-Identifier: AGPL-3.0-only
// The Cloud admin's take-down switch for public status pages (ADR-290, slice 3). A report to
// abuse@watchlog.io names a page by its address, so staff find it by its slug; taking it down
// makes the status host answer 404 for it at once (the host reads the flag on every request),
// whatever the org then does with its settings, which never touch these columns. Restoring
// clears the flag. Who did it, when and why are kept on the page's row. Across orgs, so on
// the owner's connection, like the rest of /internal/admin.
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import { ProblemSchema } from '../auth/schemas.js';

type InternalApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;

const SlugParams = Type.Object({ slug: Type.String({ maxLength: 64 }) });
const Iso = Type.String({ format: 'date-time' });

export const AdminStatusPage = Type.Object({
  orgId: Type.String(),
  orgName: Type.String(),
  slug: Type.String(),
  name: Type.String(),
  enabled: Type.Boolean(),
  takenDown: Type.Union([
    Type.Object({ at: Iso, by: Type.String(), reason: Type.String() }),
    Type.Null(),
  ]),
});

export function adminStatusPageRoutes(
  app: InternalApp,
  { systemDb, now }: { systemDb: Database; now: () => Date },
): void {
  const find = (slug: string) =>
    systemDb
      .selectFrom('status_pages as p')
      .innerJoin('orgs as o', 'o.id', 'p.org_id')
      .select([
        'p.org_id',
        'o.name as org_name',
        'p.slug',
        'p.name',
        'p.enabled',
        'p.taken_down_at',
        'p.taken_down_by',
        'p.taken_down_reason',
      ])
      .where('p.slug', '=', slug.trim().toLowerCase())
      .executeTakeFirst();
  const view = (r: NonNullable<Awaited<ReturnType<typeof find>>>) => ({
    orgId: r.org_id,
    orgName: r.org_name,
    slug: r.slug,
    name: r.name,
    enabled: r.enabled,
    takenDown: r.taken_down_at
      ? {
          at: r.taken_down_at.toISOString(),
          by: r.taken_down_by ?? '',
          reason: r.taken_down_reason ?? '',
        }
      : null,
  });

  app.get(
    '/internal/admin/status-pages/:slug',
    {
      schema: {
        summary: 'A public status page by its slug: its org and whether it is taken down',
        params: SlugParams,
        response: { 200: AdminStatusPage, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const row = await find(request.params.slug);
      if (!row) return sendProblem(reply, 404, 'No status page has this address');
      return view(row);
    },
  );

  app.post(
    '/internal/admin/status-pages/:slug/take-down',
    {
      schema: {
        summary: 'Take a public status page down (it answers 404 until restored)',
        params: SlugParams,
        body: Type.Object(
          { reason: Type.String({ minLength: 1, maxLength: 500 }) },
          { additionalProperties: false },
        ),
        response: {
          200: AdminStatusPage,
          400: ProblemSchema,
          401: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const row = await find(request.params.slug);
      if (!row) return sendProblem(reply, 404, 'No status page has this address');
      await systemDb
        .updateTable('status_pages')
        .set({
          taken_down_at: now(),
          taken_down_by: request.staffEmail!.slice(0, 200),
          taken_down_reason: request.body.reason.trim().slice(0, 500),
        })
        .where('org_id', '=', row.org_id)
        .execute();
      request.log.info(
        { orgId: row.org_id, slug: row.slug, staff: request.staffEmail },
        'status page taken down by staff',
      );
      return view((await find(row.slug))!);
    },
  );

  app.post(
    '/internal/admin/status-pages/:slug/restore',
    {
      schema: {
        summary: 'Restore a status page that was taken down',
        params: SlugParams,
        response: { 200: AdminStatusPage, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const row = await find(request.params.slug);
      if (!row) return sendProblem(reply, 404, 'No status page has this address');
      await systemDb
        .updateTable('status_pages')
        .set({ taken_down_at: null, taken_down_by: null, taken_down_reason: null })
        .where('org_id', '=', row.org_id)
        .execute();
      request.log.info(
        { orgId: row.org_id, slug: row.slug, staff: request.staffEmail },
        'status page restored by staff',
      );
      return view((await find(row.slug))!);
    },
  );
}
