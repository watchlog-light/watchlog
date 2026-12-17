// SPDX-License-Identifier: AGPL-3.0-only
// Measurements in the Cloud admin (ADR-296): staff start one, copy or open its private
// report's link, change its address (once, before it is sent: ADR-303), mark it as sent (once)
// and stop it. Each action is kept in the
// measurement's own log (measurement_events) here, and in the admin panel's audit log there.
// The rules are the service's (measurements/service.ts), not the panel's.
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { sendProblem } from '../../lib/problem.js';
import { ProblemSchema } from '../auth/schemas.js';
import { MeasurementError, type MeasurementsService } from '../measurements/service.js';

type InternalApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;

const Iso = Type.String({ format: 'date-time' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);
const Params = Type.Object({ id: Type.String({ maxLength: 64 }) });

export const AdminMeasurement = Type.Object({
  id: Type.String(),
  company: Type.String(),
  domain: Type.String(),
  target: Type.String(),
  promised: Nullable(Type.Number()),
  promiseUrl: Nullable(Type.String()),
  contact: Nullable(
    Type.Object({
      name: Nullable(Type.String()),
      role: Nullable(Type.String()),
      email: Nullable(Type.String()),
    }),
  ),
  state: Type.Union([
    Type.Literal('measuring'),
    Type.Literal('sent'),
    Type.Literal('claimed'),
    Type.Literal('stopped'),
    Type.Literal('ended'),
  ]),
  endReason: Nullable(Type.Union([Type.Literal('unclaimed'), Type.Literal('staff')])),
  startedAt: Iso,
  /** When its address was changed; null while it still can be (before it is sent). */
  addressChangedAt: Nullable(Iso),
  sentAt: Nullable(Iso),
  endsAt: Nullable(Iso),
  endedAt: Nullable(Iso),
  days: Type.Integer(),
  early: Type.Boolean(),
  checks: Nullable(Type.Integer()),
  measured: Nullable(Type.Number()),
  claimedOrgId: Nullable(Type.String()),
  createdBy: Type.String(),
});

const List = Type.Object({
  measurements: Type.Array(AdminMeasurement),
  active: Type.Integer(),
  max: Type.Integer(),
});

const refuse = (reply: FastifyReply, err: unknown) => {
  if (!(err instanceof MeasurementError)) throw err;
  return sendProblem(reply, err.status, err.message);
};

export function adminMeasurementRoutes(
  app: InternalApp,
  { measurements }: { measurements: MeasurementsService },
): void {
  const errors = {
    400: ProblemSchema,
    401: ProblemSchema,
    404: ProblemSchema,
    409: ProblemSchema,
    503: ProblemSchema,
  };

  app.get(
    '/internal/admin/measurements',
    {
      schema: {
        summary: 'Every measurement, newest first, with its figures while it runs',
        response: { 200: List, 401: ProblemSchema },
      },
    },
    async () => {
      const all = await measurements.list();
      return {
        measurements: all,
        active: all.filter((m) => m.state === 'measuring' || m.state === 'sent').length,
        max: measurements.max,
      };
    },
  );

  app.post(
    '/internal/admin/measurements',
    {
      schema: {
        summary:
          "Start measuring a company's public address: the company and the address required, the rest optional",
        body: Type.Object(
          {
            company: Type.String({ minLength: 1, maxLength: 100 }),
            target: Type.String({ minLength: 1, maxLength: 2048 }),
            promised: Type.Optional(Nullable(Type.Number({ minimum: 90, exclusiveMaximum: 100 }))),
            promiseUrl: Type.Optional(Nullable(Type.String({ maxLength: 2048 }))),
            contactName: Type.Optional(Nullable(Type.String({ maxLength: 100 }))),
            contactRole: Type.Optional(Nullable(Type.String({ maxLength: 100 }))),
            contactEmail: Type.Optional(Nullable(Type.String({ maxLength: 254 }))),
          },
          { additionalProperties: false },
        ),
        response: { 201: AdminMeasurement, ...errors },
      },
    },
    async (request, reply) => {
      try {
        const m = await measurements.create(request.body, request.staffEmail!);
        request.log.info({ measurement: m.id, staff: request.staffEmail }, 'measurement started');
        return reply.code(201).send(m);
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.get(
    '/internal/admin/measurements/:id',
    {
      schema: {
        summary: 'One measurement',
        params: Params,
        response: { 200: AdminMeasurement, 401: ProblemSchema, 404: ProblemSchema },
      },
    },
    async (request, reply) => {
      const m = await measurements.view(request.params.id);
      if (!m) return sendProblem(reply, 404, 'No such measurement');
      return m;
    },
  );

  app.post(
    '/internal/admin/measurements/:id/address',
    {
      schema: {
        summary:
          'Change the address it checks: once, before it is marked as sent, within the same registrable domain; its data so far goes and its period starts again',
        params: Params,
        body: Type.Object(
          { target: Type.String({ minLength: 1, maxLength: 2048 }) },
          { additionalProperties: false },
        ),
        response: { 200: AdminMeasurement, ...errors },
      },
    },
    async (request, reply) => {
      try {
        const m = await measurements.changeAddress(
          request.params.id,
          request.body.target,
          request.staffEmail!,
        );
        request.log.info(
          { measurement: m.id, staff: request.staffEmail },
          'measurement address changed',
        );
        return m;
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/internal/admin/measurements/:id/sent',
    {
      schema: {
        summary: 'Mark as sent: once; its 45 days start now',
        params: Params,
        response: { 200: AdminMeasurement, ...errors },
      },
    },
    async (request, reply) => {
      try {
        return await measurements.markSent(request.params.id, request.staffEmail!);
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/internal/admin/measurements/:id/stop',
    {
      schema: {
        summary: 'Stop it at once; its domain goes on the never-again list',
        params: Params,
        response: { 200: AdminMeasurement, ...errors },
      },
    },
    async (request, reply) => {
      try {
        return await measurements.stopByStaff(request.params.id, request.staffEmail!);
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );

  app.post(
    '/internal/admin/measurements/:id/link',
    {
      schema: {
        summary: "The private report's link, for Copy link or Open report (recorded)",
        params: Params,
        body: Type.Object(
          { why: Type.Union([Type.Literal('copy'), Type.Literal('open')]) },
          { additionalProperties: false },
        ),
        response: { 200: Type.Object({ url: Type.String() }), ...errors },
      },
    },
    async (request, reply) => {
      try {
        return {
          url: await measurements.link(request.params.id, request.staffEmail!, request.body.why),
        };
      } catch (err) {
        return refuse(reply, err);
      }
    },
  );
}
