// SPDX-License-Identifier: AGPL-3.0-only
// "Yes, it's ours" (SPEC §4.20, ADR-352): what an Owner or Admin says of findings. The finding
// goes, and what it was about is expected from then on: an account from a network, a key, a
// service, one open door in the state it is in. It is a note about what is normal, not a switch
// for a check, and it can be taken back, which opens the finding again as it was.
import type { Transaction } from 'kysely';
import { canBeDone, type SecurityCode, type SecurityLevel } from '@watchlog/security-words';
import type { DB } from '../../db/types.js';
import type { ClusterRow, GatherDeps } from './gather.js';
import type { OpenFinding } from './judge.js';
import { judgeCluster } from './task.js';

/** What one press may answer: everything one row of the page holds. */
export const ANSWER_MAX = 1000;
/** Answers a cluster or fleet can hold. */
export const OURS_MAX = 5000;

/** `ours`: it is theirs, or on purpose. `done`: it wasn't, and it has been dealt with. */
export type How = 'ours' | 'done';

/** What is about one event only: a login, or what a program did, at its time. */
const ONCE = /^(guessed|past) /;

/**
 * What an answer covers. What wasn't ours and has been dealt with is answered by itself: nothing
 * about it becomes normal. Of a login that got in by guessing, what that stranger did before the
 * answer is part of it.
 */
const covers = (about: string[], how: How) =>
  how === 'ours'
    ? about
    : about.map((a) =>
        ONCE.test(a) ? a : /^login /.test(a) ? a.replace(/^login /, 'bad ') : `not ${a}`,
      );
const uncovered = (about: string[], how: string) =>
  how === 'ours' ? about : about.map((a) => a.replace(/^bad /, 'login ').replace(/^not /, ''));

export type Answered =
  { answers: { id: string; code: string }[] } | { refused: 'full' | 'how' | 'updates' };

/** Answers findings of one cluster; the ones that are gone by now are left out. */
export async function answer(
  deps: GatherDeps,
  cluster: ClusterRow,
  ask: { findings: string[]; how: How; by: string },
  now: Date,
): Promise<Answered> {
  let done: Answered = { answers: [] };
  await judgeCluster(deps, cluster, now, async (trx) => {
    const rows = await trx
      .selectFrom('security_findings')
      .select(['id', 'code', 'level', 'key', 'facts', 'about', 'first_seen'])
      .where('cluster_id', '=', cluster.id)
      .where('id', 'in', ask.findings)
      .where('ended_at', 'is', null)
      .execute();
    if (rows.length === 0) return [];
    if (rows.some((r) => r.about.length === 0)) done = { refused: 'updates' };
    else if (ask.how === 'done' && rows.some((r) => !canBeDone(r.code))) done = { refused: 'how' };
    else if ((await held(trx, cluster.id)) + rows.length > OURS_MAX) done = { refused: 'full' };
    if ('refused' in done) return [];
    const answers = await trx
      .insertInto('security_expected')
      .values(
        rows.map((r) => ({
          org_id: cluster.org_id,
          cluster_id: cluster.id,
          code: r.code,
          level: r.level,
          key: r.key,
          facts: JSON.stringify(r.facts),
          first_seen: r.first_seen,
          about: covers(r.about, ask.how),
          how: ask.how,
          created_by: ask.by,
          created_at: now,
        })),
      )
      .returning(['id', 'code'])
      .execute();
    await trx
      .deleteFrom('security_findings')
      .where(
        'id',
        'in',
        rows.map((r) => r.id),
      )
      .execute();
    done = { answers };
    return [];
  });
  return done;
}

const held = async (trx: Transaction<DB>, clusterId: string) =>
  Number(
    (
      await trx
        .selectFrom('security_expected')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('cluster_id', '=', clusterId)
        .executeTakeFirstOrThrow()
    ).n,
  );

/** Takes answers back: what still holds is open again, with the time it was first seen. */
export async function takeBack(
  deps: GatherDeps,
  cluster: ClusterRow,
  ids: string[],
  now: Date,
): Promise<{ code: string }[]> {
  let gone: { code: string }[] = [];
  await judgeCluster(deps, cluster, now, async (trx) => {
    const rows = await trx
      .deleteFrom('security_expected')
      .where('cluster_id', '=', cluster.id)
      .where('id', 'in', ids)
      .returning(['code', 'level', 'key', 'facts', 'about', 'first_seen', 'how'])
      .execute();
    gone = rows.map((r) => ({ code: r.code }));
    return rows.map((r): OpenFinding => ({
      code: r.code as SecurityCode,
      level: r.level as SecurityLevel,
      key: r.key,
      facts: r.facts as Record<string, unknown>,
      about: uncovered(r.about, r.how),
      firstSeen: r.first_seen,
    }));
  });
  return gone;
}
