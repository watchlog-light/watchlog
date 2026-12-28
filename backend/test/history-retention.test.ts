// SPDX-License-Identifier: AGPL-3.0-only
// Cloud's retention of what happened (ADR-346): 3 days on Free, 30 on Pro, one org at a time,
// and a downgrade that deletes nothing at once.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EntitlementsService } from '../src/modules/entitlements/service.js';
import { pastRetention, pruneHistory } from '../src/modules/data-rights/retention.js';
import { newId } from '../src/lib/ids.js';
import { cloudWorld, seedOrg, type CloudWorld, type SeededOrg } from './isolation/cloud.js';

const DAY = 86_400_000;
const log = { warn: () => {} };
let w: CloudWorld;
let free: SeededOrg;
let pro: SeededOrg;
beforeAll(async () => {
  w = await cloudWorld();
  free = await seedOrg(w, 'zzalpha');
  pro = await seedOrg(w, 'zzbeta');
}, 120_000);
afterAll(() => w?.close());

const now = Date.now();
const AGES = [1, 2.9, 3.1, 14, 29, 31];

/** One marker, one gone object and one event of each age. */
async function seed(o: SeededOrg) {
  await w.owner.deleteFrom('change_markers').where('org_id', '=', o.orgId).execute();
  await w.owner.deleteFrom('k8s_events').where('org_id', '=', o.orgId).execute();
  await w.owner.deleteFrom('security_findings').where('org_id', '=', o.orgId).execute();
  await w.owner
    .deleteFrom('objects')
    .where('org_id', '=', o.orgId)
    .where('name', 'like', 'zz-%')
    .execute();
  for (const age of AGES) {
    const at = new Date(now - age * DAY);
    await w.owner
      .insertInto('change_markers')
      .values({
        id: newId(),
        cluster_id: o.k8s.id,
        org_id: o.orgId,
        kind: 'rollout',
        target: `t-${age}`,
        ts: at,
      })
      .execute();
    await w.owner
      .insertInto('objects')
      .values({
        id: newId(),
        cluster_id: o.k8s.id,
        org_id: o.orgId,
        source: 'kubernetes',
        kind: 'Pod',
        name: `zz-${age}`,
        uid: `${o.orgId}-${age}`,
        deleted_at: at,
      })
      .execute();
    await w.owner
      .insertInto('security_findings')
      .values({
        cluster_id: o.k8s.id,
        org_id: o.orgId,
        code: 'port_new',
        level: 'odd',
        key: `zz-${age}`,
        facts: JSON.stringify({}),
        first_seen: new Date(now - 90 * DAY),
        last_seen: at,
        ended_at: at,
      })
      .execute();
  }
  // One that is still there, however old.
  await w.owner
    .insertInto('security_findings')
    .values({
      cluster_id: o.k8s.id,
      org_id: o.orgId,
      code: 'port_new',
      level: 'odd',
      key: 'zz-open',
      facts: JSON.stringify({}),
      first_seen: new Date(now - 90 * DAY),
      last_seen: new Date(now),
    })
    .execute();
  await w.owner
    .insertInto('objects')
    .values({
      id: newId(),
      cluster_id: o.k8s.id,
      org_id: o.orgId,
      source: 'kubernetes',
      kind: 'Pod',
      name: 'zz-alive',
      uid: `${o.orgId}-alive`,
      updated_at: new Date(now - 60 * DAY),
    })
    .execute();
  // Partitions exist for 15 days back.
  for (const age of [1, 2.9, 3.1, 14]) {
    const at = new Date(now - age * DAY);
    const day = at.toISOString().slice(0, 10);
    await sql`CREATE TABLE IF NOT EXISTS ${sql.table(`k8s_events_${day.replaceAll('-', '')}`)}
      PARTITION OF k8s_events FOR VALUES FROM (${sql.lit(day)}) TO
      (${sql.lit(new Date(Date.parse(day) + DAY).toISOString().slice(0, 10))})`
      .execute(w.owner)
      .catch(() => {});
    await w.owner
      .insertInto('k8s_events')
      .values({
        cluster_id: o.k8s.id,
        org_id: o.orgId,
        count: 1,
        day: at,
        first_ts: at,
        last_ts: at,
        involved_key: `zz-${age}`,
        reason: 'BackOff',
        type: 'Warning',
      })
      .execute();
  }
}
const left = async (o: SeededOrg) => ({
  markers: (
    await w.owner
      .selectFrom('change_markers')
      .select('target')
      .where('org_id', '=', o.orgId)
      .execute()
  )
    .map((r) => Number(r.target.slice(2)))
    .sort((a, b) => a - b),
  objects: (
    await w.owner
      .selectFrom('objects')
      .select('name')
      .where('org_id', '=', o.orgId)
      .where('name', 'like', 'zz-%')
      .execute()
  )
    .map((r) => r.name.slice(3))
    .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)),
  findings: (
    await w.owner
      .selectFrom('security_findings')
      .select('key')
      .where('org_id', '=', o.orgId)
      .execute()
  )
    .map((r) => r.key.slice(3))
    .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b)),
  events: (
    await w.owner
      .selectFrom('k8s_events')
      .select('involved_key')
      .where('org_id', '=', o.orgId)
      .execute()
  )
    .map((r) => Number(r.involved_key.slice(3)))
    .sort((a, b) => a - b),
});

describe('history past its plan’s days', () => {
  it('goes after 3 days on Free and 30 on Pro; what exists now stays', async () => {
    const entitlements = new EntitlementsService(w.owner);
    await entitlements.put(free.orgId, { plan: 'free', source: 'staff' });
    await entitlements.put(pro.orgId, { plan: 'pro', source: 'staff' });
    // Not a change of plan: what is stored was written with these days.
    await w.owner
      .updateTable('entitlements')
      .set({ previous_retention_days: null, retention_changed_at: null })
      .where('org_id', 'in', [free.orgId, pro.orgId])
      .execute();
    entitlements.invalidate(free.orgId);
    entitlements.invalidate(pro.orgId);
    await seed(free);
    await seed(pro);
    await pruneHistory({ systemDb: w.owner, entitlements, log }, now);
    const f = await left(free);
    expect(f.markers).toEqual([1, 2.9]);
    expect(f.events).toEqual([1, 2.9]);
    expect(f.objects.sort()).toEqual(['1', '2.9', 'alive']);
    expect(f.findings.sort()).toEqual(['1', '2.9', 'open']);
    const p = await left(pro);
    expect(p.markers).toEqual([1, 2.9, 3.1, 14, 29]);
    expect(p.events).toEqual([1, 2.9, 3.1, 14]);
    expect(p.objects).toHaveLength(6);
    expect(p.findings).toHaveLength(6);
    // A second run finds nothing.
    expect(await pruneHistory({ systemDb: w.owner, entitlements, log }, now)).toEqual({});
  });

  it('after a downgrade, what was written before keeps its 30 days', async () => {
    const changed = new Date(now - 10 * DAY);
    const e = { retentionDays: 3, previousRetentionDays: 30, retentionChangedAt: changed };
    expect(pastRetention(e, now)).toEqual({
      before: new Date(now - 3 * DAY),
      since: changed,
      orBefore: new Date(now - 30 * DAY),
    });
    await seed(free);
    const stub = { get: async () => ({ ...e }) as never };
    await pruneHistory({ systemDb: w.owner, entitlements: stub, log }, now);
    // 3.1 days old was written on Free; 14 and 29 on Pro.
    expect((await left(free)).markers).toEqual([1, 2.9, 14, 29]);
  });

  it('an upgrade keeps everything from then on', () => {
    const e = { retentionDays: 30, previousRetentionDays: 3, retentionChangedAt: new Date(now) };
    expect(pastRetention(e, now)).toEqual({
      before: new Date(now - 30 * DAY),
      since: null,
      orBefore: null,
    });
  });
});
