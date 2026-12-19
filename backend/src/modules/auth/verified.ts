// SPDX-License-Identifier: AGPL-3.0-only
// A verified address before Cloud's first cluster, fleet or monitor (ADR-290, ADR-311).
// Cloud only: a self-hosted account has no verification step (its address is never marked
// verified), and an API token or the demo has no account.
import type { FastifyReply } from 'fastify';
import type { Edition } from '../../config.js';
import { ProblemType, sendProblem } from '../../lib/problem.js';
import type { CurrentUser } from './sessions.js';

export const VERIFY_FIRST =
  'Verify your email address first: open the link we sent you, or send it again from your profile.';

export function mustVerify(user: CurrentUser, edition: Edition): boolean {
  return edition === 'cloud' && !!user.account && !user.account.emailVerifiedAt;
}

/** Answers 403 email-unverified and returns true when the user must verify first. */
export function refuseUnverified(
  reply: FastifyReply,
  user: CurrentUser,
  edition: Edition,
): boolean {
  if (!mustVerify(user, edition)) return false;
  sendProblem(reply, 403, VERIFY_FIRST, ProblemType.emailUnverified);
  return true;
}
