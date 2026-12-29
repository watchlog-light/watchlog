// SPDX-License-Identifier: AGPL-3.0-only
// What may be said about somebody having got in when no sign of it is there (SPEC §4.20): one rule
// for the page and MCP. A check that couldn't look is never counted as one that found nothing.

/** The areas whose checks look for somebody who got in, and for what they do and leave behind. */
const HUNTS = new Set(['logins', 'programs', 'network', 'changes']);

/** Whether a check would see a break-in: getting out of a container stands with the containers. */
export const hunts = (check) => HUNTS.has(check.area) || check.code === 'container_escape';

/** A check that saw nothing anywhere: a reason for the whole cluster, or one for each machine. */
export function sawNothing(check, answer) {
  if (check.state !== 'blind') return false;
  const blind = check.blind ?? [];
  return (
    blind.some((b) => !b.nodes.length) ||
    new Set(blind.flatMap((b) => b.nodes)).size >= answer.machines.length
  );
}

/** Whether anything at all could be looked at. */
export const couldLook = (answer) =>
  answer.checks.some((c) => !sawNothing(c, answer)) || answer.findings.length > 0;

/** Whether a sign of a break-in could be seen anywhere: by an agent that looks for them. */
export const canHunt = (answer) =>
  answer.checks.some((c) => hunts(c) && c.state !== 'none' && !sawNothing(c, answer));

/**
 * `nobody`: every check that would see somebody looked everywhere. `learning`: some still learn
 * what is normal. `partly`: some couldn't look somewhere. `unseen`: none of them can look.
 * `blind`: nothing at all could be looked at.
 */
export function quietOf(answer) {
  if (!couldLook(answer)) return 'blind';
  if (!canHunt(answer)) return 'unseen';
  const its = answer.checks.filter(hunts);
  if (its.some((c) => c.blind?.length)) return 'partly';
  return its.some((c) => c.state === 'learning') ? 'learning' : 'nobody';
}
