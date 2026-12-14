// SPDX-License-Identifier: AGPL-3.0-only
// RFC 9457 problem details for every error and unknown route (SPEC §8).
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import { STATUS_CODES } from 'node:http';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
}

/** Problem types clients can branch on (RFC 9457 `type`); everything else is about:blank. */
export const ProblemType = {
  nameTaken: 'urn:watchlog:problem:name-taken',
  /** A cluster's 5 active tokens (ADR-040), or a user's 10 active API tokens (ADR-125). */
  tokenLimit: 'urn:watchlog:problem:token-limit',
  /** An API token used outside its scope (ADR-125). */
  tokenScope: 'urn:watchlog:problem:token-scope',
  /** An API token and a session cookie on one request (ADR-125). */
  tokenWithSession: 'urn:watchlog:problem:token-with-session',
  telegramUnreachable: 'urn:watchlog:problem:telegram-unreachable',
  /** Read-only demo mode (ADR-122); the body also has `code: "demo_read_only"`. */
  demoReadOnly: 'urn:watchlog:problem:demo-read-only',
  /** The live demo is over capacity: 503 with Retry-After, retried by the web (ADR-206). */
  demoBusy: 'urn:watchlog:problem:demo-busy',
  /** Cloud: over the plan's clusters, users (409) or nodes (402 at ingest) (ADR-177). */
  planLimit: 'urn:watchlog:problem:plan-limit',
  /** Cloud: staff suspended the org; ingest answers 402 (ADR-179, ADR-181). */
  orgSuspended: 'urn:watchlog:problem:org-suspended',
  /** Cloud: a channel URL that points at an internal address (ADR-181). */
  egressRefused: 'urn:watchlog:problem:egress-refused',
  /** Cloud: the org is scheduled for deletion; ingest answers 402 (ADR-181). */
  orgDeleting: 'urn:watchlog:problem:org-deleting',
  /** Cloud: the deletion's confirmation didn't match the org's name (ADR-181). */
  confirmMismatch: 'urn:watchlog:problem:confirm-mismatch',
  /** Cloud: a Pro feature (What changed, ADR-202) asked for by an org without it. */
  proFeature: 'urn:watchlog:problem:pro-feature',
  /**
   * Self-hosted: a Pro feature whose Enterprise licence ended (after the grace days, ADR-232);
   * the detail says when, and the data is kept for a new key.
   */
  licenseEnded: 'urn:watchlog:problem:license-ended',
  /** Cloud: an action that needs a verified email address first (Uptime monitors, ADR-290). */
  emailUnverified: 'urn:watchlog:problem:email-unverified',
  /**
   * Cloud: an uptime target WatchLog Cloud won't check: an internal address, a blocked port,
   * a host whose owner asked us to stop, or one already checked too often (ADR-290).
   */
  uptimeTarget: 'urn:watchlog:problem:uptime-target',
} as const;
export type ProblemType = (typeof ProblemType)[keyof typeof ProblemType];

export function problem(
  status: number,
  detail?: string,
  instance?: string,
  type: ProblemType | 'about:blank' = 'about:blank',
): Problem {
  return {
    type,
    title: STATUS_CODES[status] ?? 'Error',
    status,
    ...(detail === undefined ? {} : { detail }),
    ...(instance === undefined ? {} : { instance }),
  };
}

/** Sends an RFC 9457 problem response. */
export function sendProblem(
  reply: FastifyReply,
  status: number,
  detail?: string,
  type?: ProblemType,
): FastifyReply {
  return reply
    .code(status)
    .type(PROBLEM_CONTENT_TYPE)
    .send(problem(status, detail, reply.request.url, type));
}

export function registerProblemHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'request failed');
    }
    // Never leak internal error messages on 5xx.
    const detail = status >= 500 ? undefined : error.message;
    // A limit that clears by itself says when to try again (OrgQueriesBusy, SR-9).
    const retryAfter = (error as { retryAfter?: unknown }).retryAfter;
    if (status === 429 && typeof retryAfter === 'number')
      reply.header('retry-after', String(retryAfter));
    return reply
      .code(status)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(status, detail, request.url));
  });

  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .type(PROBLEM_CONTENT_TYPE)
      .send(problem(404, `No route for ${request.method} ${request.url}`, request.url)),
  );
}
