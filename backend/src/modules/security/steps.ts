// SPDX-License-Identifier: AGPL-3.0-only
// What an Owner or Admin says of the open incident of a cluster or fleet (SPEC §4.20, ADR-357):
// that a step is done where WatchLog can't see it, or that all of it was them. Both are looked at
// again at once, in the same transaction, so that the page is right when the answer is back.
import { storyOf, type SecuritySide } from '@watchlog/security-words';
import { covers } from './covers.js';
import type { ClusterRow, GatherDeps } from './gather.js';
import { held, OURS_MAX } from './ours.js';
import { judgeCluster, openIncident } from './task.js';

const sideOf = (cluster: ClusterRow): SecuritySide =>
  cluster.kind === 'kubernetes' ? 'kubernetes' : 'servers';

/** `gone`: there is no such step any more. `there`: WatchLog still sees what it should end. */
export type Marked = { kind: string } | { refused: 'gone' | 'there' };

/** Says that a step is done, or that it isn't after all. */
export async function markStep(
  deps: GatherDeps,
  cluster: ClusterRow,
  ask: { step: string; done: boolean },
  now: Date,
): Promise<Marked> {
  let result: Marked = { refused: 'gone' };
  await judgeCluster(deps, cluster, now, async (trx) => {
    const incident = await openIncident(trx, cluster.id);
    if (!incident) return [];
    const { items, marks } = incident;
    const step = storyOf(items, { side: sideOf(cluster), name: '', marks }).steps.find(
      (s) => s.id === ask.step,
    );
    if (!step || (!ask.done && !Object.hasOwn(marks, step.id))) return [];
    if (ask.done && !step.mark) {
      result = { refused: 'there' };
      return [];
    }
    const next = { ...marks };
    if (ask.done)
      next[step.id] = { at: now.toISOString(), ...(step.nodes ? { nodes: step.nodes } : {}) };
    else delete next[step.id];
    await trx
      .updateTable('security_incidents')
      .set({ marks: JSON.stringify(next) })
      .where('id', '=', incident.id)
      .execute();
    result = { kind: step.kind };
    return [];
  });
  return result;
}

export type Closed = { answers: string[]; signs: number } | { refused: 'gone' | 'full' };

/**
 * "It was us": everything the incident is made of is answered as theirs, also what is gone by
 * now, so that none of it is a sign again. What only came at the same time stays a question.
 */
export async function wasUs(
  deps: GatherDeps,
  cluster: ClusterRow,
  by: string,
  now: Date,
): Promise<Closed> {
  let result: Closed = { refused: 'gone' };
  await judgeCluster(deps, cluster, now, async (trx) => {
    const incident = await openIncident(trx, cluster.id);
    if (!incident) return [];
    const its = incident.items.filter(
      (i) => (i.link === 'sign' || i.link === 'linked') && i.about.length > 0,
    );
    if (its.length === 0) return [];
    if ((await held(trx, cluster.id)) + its.length > OURS_MAX) {
      result = { refused: 'full' };
      return [];
    }
    const answers = await trx
      .insertInto('security_expected')
      .values(
        its.map((i) => ({
          org_id: cluster.org_id,
          cluster_id: cluster.id,
          code: i.code,
          level: i.level,
          key: i.key,
          facts: JSON.stringify(i.facts),
          first_seen: new Date(i.found),
          about: covers(i.about, 'ours'),
          how: 'ours',
          created_by: by,
          created_at: now,
        })),
      )
      .returning('id')
      .execute();
    await trx
      .deleteFrom('security_findings')
      .where('cluster_id', '=', cluster.id)
      .where('ended_at', 'is', null)
      .where((eb) =>
        eb.or(its.map((i) => eb.and([eb('code', '=', i.code), eb('key', '=', i.key)]))),
      )
      .execute();
    result = { answers: answers.map((a) => a.id), signs: its.length };
    return [];
  });
  return result;
}
