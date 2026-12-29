// SPDX-License-Identifier: AGPL-3.0-only
// The alert worker's Security task (SPEC §4.20): once a minute, each cluster whose agents sent
// something new (and every cluster now and then) is judged, and what the checks found is
// written: a finding opens, stays and ends as a fact with its times. Community and Cloud alike,
// inside each organisation. No message is sent from here.
import { isDeepStrictEqual } from 'node:util';
import { sql, type Transaction } from 'kysely';
import type { DB } from '../../db/types.js';
import type { Database } from '../../db/index.js';
import { withOrg } from '../../db/org-context.js';
import {
  judge,
  type CheckState,
  type Found,
  type Judged,
  type Look,
  type SeenKind,
} from './evaluate.js';
import { gather, given, GONE_MS, type ClusterRow, type GatherDeps } from './gather.js';
import type { PlaceFacts } from '@watchlog/security-words';
import { follow, settled, type Around, type Incident, type Item } from './incidents.js';
import { DAY_MS, partial, runsNow, type OpenFinding } from './judge.js';
import { lanesOf } from './lanes.js';

export const SECURITY_EVERY_MS = 60_000;
/** A cluster whose agents sent nothing new is judged again after this long: one went silent. */
const AGAIN_MS = 5 * 60_000;
/** How often the time a finding was last seen is written while nothing else changes. */
const TOUCH_MS = 5 * 60_000;
/** One that comes back within a day is the same finding. */
const SAME_MS = DAY_MS;
/** Findings that ended are kept this long, or for the plan's days if they are fewer (Cloud). */
export const ENDED_DAYS = 30;
/** An attack that is over is kept this long, for every plan. */
export const ATTACK_DAYS = 30;
/** Something known that wasn't seen for this long is new again: a port or an image of a job that
 * runs once a month isn't. The names of people go sooner, and what an attack left. */
const FORGET_DAYS = 90;
const FORGET_SHORT_DAYS = 30;
/** What is remembered of a cluster or fleet at most: whoever starts programs chooses their names. */
export const SEEN_MAX = 20_000;
const SEEN_PER_MACHINE = 500;
const SHORT: SeenKind[] = ['admin', 'login', 'way', 'root', 'settled'];
/** Who was turned away on a machine is kept this long after it last said so: addresses of people
 * who are nobody's customers. */
const FORGET_TRIES_MS = DAY_MS;
/** An answer about one past event, not about what is to come, goes with it. */
const PAST = ['guessed %', 'bad %', 'wiped %', 'guard %', 'past %', 'not %'];
const TIDY_EVERY_MS = 3_600_000;
/** More than this in one cluster isn't a list anybody reads; the most urgent levels stay. */
export const MAX_FINDINGS = 2000;

export interface SecurityDeps extends GatherDeps {
  /** The organisations this worker looks after. */
  orgs: () => Promise<string[]>;
  log: { warn(obj: object, msg: string): void };
}

export interface SecurityRun {
  clusters: number;
  opened: number;
  ended: number;
  errors: number;
}

/** What a finding of a passing silence stays open for: only a look can end it. */
const PASSING = new Set([
  'silent',
  'waiting',
  'denied',
  'format',
  'list-missing',
  'no-network-list',
  'no-systemd',
  'no-ebpf',
]);

/**
 * Whether a finding that wasn't found again may be over. Not while its check couldn't look
 * where it was: a server that went silent has not been fixed.
 */
export function mayEnd(facts: Record<string, unknown>, check: CheckState | undefined): boolean {
  const blind = (check?.blind ?? []).filter((b) => PASSING.has(b.why));
  const node = facts.node;
  return typeof node === 'string' ? !blind.some((b) => b.nodes.includes(node)) : blind.length === 0;
}

let tidied = -Infinity;

/** One round over the worker's organisations. Never throws for one cluster's sake. */
export async function runSecurity(deps: SecurityDeps, nowMs: number): Promise<SecurityRun> {
  const run: SecurityRun = { clusters: 0, opened: 0, ended: 0, errors: 0 };
  const now = new Date(nowMs);
  const tidy = nowMs - tidied >= TIDY_EVERY_MS;
  if (tidy) tidied = nowMs;
  for (const orgId of await deps.orgs()) {
    await withOrg(orgId, async () => {
      for (const cluster of await due(deps.db, orgId, now)) {
        try {
          const done = await judgeCluster(deps, cluster, now);
          run.clusters++;
          run.opened += done.opened;
          run.ended += done.ended;
        } catch (err) {
          run.errors++;
          deps.log.warn(
            { cluster: cluster.id, err: (err as Error).message.slice(0, 300) },
            'Security checks failed for a cluster',
          );
        }
      }
      if (tidy) await forget(deps.db, orgId, now);
    });
  }
  return run;
}

/**
 * The clusters of an organisation whose turn it is. One whose agents are gone is looked at for two
 * days more: an attack there is over a day after its last machine was given up.
 */
async function due(db: Database, orgId: string, now: Date): Promise<ClusterRow[]> {
  const { rows } = await sql<ClusterRow>`
    SELECT c.id, c.org_id, c.kind
      FROM clusters c
      LEFT JOIN security_state s ON s.cluster_id = c.id
     WHERE c.org_id = ${orgId}
       AND c.last_seen_at > ${new Date(now.getTime() - GONE_MS - 2 * DAY_MS)}
       AND (s.looked_at IS NULL OR s.looked_at <= ${new Date(now.getTime() - AGAIN_MS)}
            OR EXISTS (SELECT 1 FROM security_reports r
                        WHERE r.cluster_id = c.id AND r.received_at > s.looked_at))
     ORDER BY c.id`.execute(db);
  return rows;
}

/**
 * Looks at one cluster and writes what the checks say. `change` is what somebody does to its
 * findings (ours.ts): done first, in the same transaction and one at a time with the worker's
 * looks, so that the page is right when the answer is back. It returns the findings that may be
 * open again.
 */
export async function judgeCluster(
  deps: GatherDeps,
  cluster: ClusterRow,
  now: Date,
  change?: (trx: Transaction<DB>) => Promise<OpenFinding[]>,
): Promise<{ opened: number; ended: number }> {
  const before = await given(deps, cluster);
  return deps.db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('watchlog:security'), hashtext(${cluster.id}))`.execute(
      trx,
    );
    const again = ((await change?.(trx)) ?? []).map((f) => [`${f.code} ${f.key}`, f] as const);
    const stored = await gather(trx, before, cluster, now);
    if (!stored) return { opened: 0, ended: 0 };
    const look: Look = { ...stored, open: new Map([...again, ...stored.open]) };
    const judged = judge(look);
    const { open, ...done } = await writeFindings(trx, cluster, look, judged, now);
    await writeIncident(trx, cluster, look, judged, open);
    await writeSeen(trx, cluster, look, judged, now);
    await writeState(trx, cluster, look, judged, now);
    return done;
  });
}

const LEVELS = ['break-in', 'odd', 'fix'];

/** Each finding once, the most serious first, never more than a list can hold. */
function distinct(findings: Found[]): Map<string, Found> {
  const out = new Map<string, Found>();
  for (const f of [...findings].sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level))) {
    const key = `${f.code} ${f.key}`;
    if (!out.has(key) && out.size < MAX_FINDINGS) out.set(key, f);
  }
  return out;
}

async function writeFindings(
  trx: Transaction<DB>,
  cluster: ClusterRow,
  look: Look,
  judged: Judged,
  now: Date,
): Promise<{ opened: number; ended: number; open: (OpenFinding & { id?: string })[] }> {
  const rows = await trx
    .selectFrom('security_findings')
    .select(['id', 'code', 'key', 'level', 'facts', 'about', 'first_seen', 'last_seen', 'ended_at'])
    .where('cluster_id', '=', cluster.id)
    .where((eb) =>
      eb.or([eb('ended_at', 'is', null), eb('ended_at', '>', new Date(now.getTime() - SAME_MS))]),
    )
    .orderBy('ended_at', (o) => o.asc().nullsLast())
    .execute();
  // The open one of a key, else the one that ended last.
  const known = new Map(rows.map((r) => [`${r.code} ${r.key}`, r]));
  const found = distinct(judged.findings);
  const touch: string[] = [];
  const fresh: Found[] = [];
  for (const [key, f] of found) {
    const row = known.get(key);
    if (!row) {
      fresh.push(f);
      continue;
    }
    const facts = JSON.parse(JSON.stringify(f.facts)) as Record<string, unknown>;
    const same =
      row.level === f.level &&
      isDeepStrictEqual(row.facts, facts) &&
      isDeepStrictEqual(row.about, f.about);
    if (same && row.ended_at === null) {
      if (now.getTime() - row.last_seen.getTime() >= TOUCH_MS) touch.push(row.id);
      continue;
    }
    await trx
      .updateTable('security_findings')
      .set({
        level: f.level,
        facts: JSON.stringify(facts),
        about: f.about,
        last_seen: now,
        ended_at: null,
      })
      .where('id', '=', row.id)
      .execute();
  }
  if (touch.length > 0)
    await trx
      .updateTable('security_findings')
      .set({ last_seen: now })
      .where('id', 'in', touch)
      .execute();
  for (let i = 0; i < fresh.length; i += 200)
    await trx
      .insertInto('security_findings')
      .values(
        fresh.slice(i, i + 200).map((f) => ({
          org_id: cluster.org_id,
          cluster_id: cluster.id,
          code: f.code,
          level: f.level,
          key: f.key,
          facts: JSON.stringify(f.facts),
          about: f.about,
          first_seen: look.open.get(`${f.code} ${f.key}`)?.firstSeen ?? now,
          last_seen: now,
        })),
      )
      .execute();
  const over = [...known.values()].filter(
    (r) =>
      r.ended_at === null &&
      !found.has(`${r.code} ${r.key}`) &&
      mayEnd(r.facts as Record<string, unknown>, judged.checks[r.code]),
  );
  if (over.length > 0)
    await trx
      .updateTable('security_findings')
      .set({ ended_at: now })
      .where(
        'id',
        'in',
        over.map((r) => r.id),
      )
      .execute();
  // What is open now: what was found, and what couldn't be looked at.
  const ended = new Set(over);
  const open = [
    ...[...found].map(([key, f]) => ({
      ...f,
      id: known.get(key)?.id,
      firstSeen: known.get(key)?.first_seen ?? look.open.get(key)?.firstSeen ?? now,
    })),
    ...[...known]
      .filter(([key, r]) => r.ended_at === null && !found.has(key) && !ended.has(r))
      .map(([, r]) => ({
        id: r.id,
        code: r.code as OpenFinding['code'],
        level: r.level as OpenFinding['level'],
        key: r.key,
        facts: r.facts as Record<string, unknown>,
        about: r.about,
        firstSeen: r.first_seen,
        unseen: true,
      })),
  ];
  return { opened: fresh.length, ended: over.length, open };
}

/** The open incident of a cluster, as it is stored; none while nobody is inside. */
export async function openIncident(
  db: Database | Transaction<DB>,
  clusterId: string,
): Promise<(Incident & { id: string }) | null> {
  const row = await db
    .selectFrom('security_incidents')
    .select(['id', 'began_at', 'opened_at', 'changed_at', 'quiet_since', 'items', 'marks'])
    .where('cluster_id', '=', clusterId)
    .where('ended_at', 'is', null)
    .executeTakeFirst();
  return row
    ? {
        id: row.id,
        beganAt: row.began_at,
        openedAt: row.opened_at,
        changedAt: row.changed_at,
        quietSince: row.quiet_since,
        items: row.items as unknown as Item[],
        marks: row.marks as Incident['marks'],
      }
    : null;
}

/** What the look says about whoever is inside: a new incident, the one that goes on, its end. */
async function writeIncident(
  trx: Transaction<DB>,
  cluster: ClusterRow,
  look: Look,
  judged: Judged,
  open: (OpenFinding & { id?: string })[],
): Promise<void> {
  const before = await openIncident(trx, cluster.id);
  const after = follow(before, open, aroundOf(look, judged.checks));
  if (!after) return;
  const row = {
    began_at: after.beganAt,
    opened_at: after.openedAt,
    changed_at: after.changedAt,
    quiet_since: after.quietSince,
    ended_at: after.end ? look.now : null,
    how: after.end,
    items: JSON.stringify(after.items),
  };
  if (!before)
    await trx
      .insertInto('security_incidents')
      .values({ org_id: cluster.org_id, cluster_id: cluster.id, ...row })
      .execute();
  else if (after.end || !same(before, after))
    await trx.updateTable('security_incidents').set(row).where('id', '=', before.id).execute();
  if (!after.end || after.end === 'ours') return;
  // What has passed goes with it, also with a server that somebody has left; what is still there
  // stays on the page.
  const its = new Map(after.items.filter((i) => PARTS.has(i.link)).map((i) => [i.id, i]));
  const past = open.filter((f) => {
    const i = its.get(`${f.code} ${f.key}`);
    return i && (i.over || settled(f, look.now));
  });
  if (past.length > 0)
    await trx
      .updateTable('security_findings')
      .set({ ended_at: look.now })
      .where('cluster_id', '=', cluster.id)
      .where('ended_at', 'is', null)
      .where((eb) =>
        eb.or(past.map((f) => eb.and([eb('code', '=', f.code), eb('key', '=', f.key)]))),
      )
      .execute();
}

/** The links of what belongs to an attack, not of what only came at the same time. */
const PARTS = new Set(['sign', 'linked']);
const same = (a: Incident, b: Incident) =>
  isDeepStrictEqual(a.items, JSON.parse(JSON.stringify(b.items))) &&
  a.changedAt.getTime() === b.changedAt.getTime() &&
  a.quietSince?.getTime() === b.quietSince?.getTime();

/** What an incident has to know of the look besides the findings. */
export function aroundOf(look: Look, checks: Record<string, CheckState>): Around {
  const machines = new Map(look.machines.map((m) => [m.node, m]));
  const ends = [...look.over.values()].map((d) => d.getTime());
  const gone = (node: string) => !machines.has(node);
  return {
    side: look.side,
    now: look.now,
    after: ends.length > 0 ? new Date(Math.max(...ends)) : null,
    expected: look.expected,
    silent: (node) => {
      const m = machines.get(node);
      return !m || m.blind === 'silent';
    },
    gone,
    unseen: ({ code, facts: { node } }) => {
      const blind = (checks[code]?.blind ?? []).filter((b) => !partial(b.why));
      if (typeof node !== 'string') return blind.length > 0;
      // A cluster says when a node was deleted; a server is only never heard of again.
      const nobody = look.side === 'servers' ? gone(node) : machines.size === 0;
      return nobody || blind.some((b) => b.nodes.includes(node));
    },
    runs: (node, where: PlaceFacts) => runsNow(look, node, where),
  };
}

/** What is known as normal: a new thing with its first time, a known one with its last. */
async function writeSeen(
  trx: Transaction<DB>,
  cluster: ClusterRow,
  look: Look,
  judged: Judged,
  now: Date,
): Promise<void> {
  const seen = new Map(judged.seen.map((s) => [`${s.kind} ${s.key}`, s]));
  const changed = [...seen.values()].filter((s) => {
    const before = look.seen.get(`${s.kind} ${s.key}`);
    return !before || (s.known && !before.known);
  });
  // What doesn't fit stays new until the old goes.
  const most = Math.max(SEEN_MAX, look.machines.length * SEEN_PER_MACHINE);
  let room = Math.max(0, most - look.seen.size);
  const rows = changed.filter((s) => look.seen.has(`${s.kind} ${s.key}`) || room-- > 0);
  for (let i = 0; i < rows.length; i += 200)
    await trx
      .insertInto('security_seen')
      .values(
        rows.slice(i, i + 200).map((s) => ({
          org_id: cluster.org_id,
          cluster_id: cluster.id,
          kind: s.kind,
          key: s.key,
          first_seen: now,
          last_seen: now,
          known_at: s.known ? now : null,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['cluster_id', 'kind', 'key']).doUpdateSet((eb) => ({
          last_seen: eb.ref('excluded.last_seen'),
          known_at: sql<Date | null>`COALESCE(security_seen.known_at, excluded.known_at)`,
        })),
      )
      .execute();
  // When they were last there, a few times a day: only what is gone for months is forgotten.
  const keys = [...seen.keys()];
  if (keys.length > 0)
    await sql`UPDATE security_seen SET last_seen = ${now}
               WHERE cluster_id = ${cluster.id} AND last_seen < ${new Date(now.getTime() - DAY_MS / 4)}
                 AND kind || ' ' || key = ANY(${keys}::text[])`.execute(trx);
}

async function writeState(
  trx: Transaction<DB>,
  cluster: ClusterRow,
  look: Look,
  judged: Judged,
  now: Date,
): Promise<void> {
  const machines = look.machines.map((m) => ({
    node: m.node,
    ...(m.blind || m.report?.off ? { blind: m.blind ?? 'off' } : {}),
    ...(m.report?.looked?.visits === 'ok' ? { counts: true } : {}),
    ...(judged.sure.includes(m.node) ? { sure: true } : {}),
  }));
  const row = {
    started_at: look.startedAt,
    logins_at: look.loginsAt,
    changes_at: look.changesAt,
    programs_at: look.programsAt,
    looked_at: now,
    checks: JSON.stringify(judged.checks),
    machines: JSON.stringify(machines),
    lanes: JSON.stringify(lanesOf(look, judged.findings)),
  };
  await trx
    .insertInto('security_state')
    .values({ org_id: cluster.org_id, cluster_id: cluster.id, ...row })
    .onConflict((oc) => oc.column('cluster_id').doUpdateSet(row))
    .execute();
}

/** What is past its time: ended findings, old habits, the reports of machines that are gone. */
export async function forget(db: Database, orgId: string, now: Date): Promise<void> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
  await db
    .deleteFrom('security_incidents')
    .where('org_id', '=', orgId)
    .where('ended_at', '<', before(ATTACK_DAYS))
    .execute();
  await db
    .deleteFrom('security_findings')
    .where('org_id', '=', orgId)
    .where('ended_at', '<', before(ENDED_DAYS))
    .execute();
  await db
    .deleteFrom('security_seen')
    .where('org_id', '=', orgId)
    .where((eb) =>
      eb.or([
        eb('last_seen', '<', before(FORGET_DAYS)),
        eb.and([eb('kind', 'in', SHORT), eb('last_seen', '<', before(FORGET_SHORT_DAYS))]),
      ]),
    )
    .execute();
  await db
    .deleteFrom('security_reports')
    .where('org_id', '=', orgId)
    .where('received_at', '<', new Date(now.getTime() - GONE_MS))
    .execute();
  await db
    .deleteFrom('security_tries')
    .where('org_id', '=', orgId)
    .where('received_at', '<', new Date(now.getTime() - FORGET_TRIES_MS))
    .execute();
  await sql`DELETE FROM security_expected
             WHERE org_id = ${orgId} AND created_at < ${before(ENDED_DAYS)}
               AND NOT EXISTS (SELECT 1 FROM unnest(about) a
                                WHERE a NOT LIKE ALL(${PAST}::text[]))`.execute(db);
  // Nobody looks there any more: when somebody does again, learning starts anew.
  await sql`UPDATE security_state s SET started_at = NULL, logins_at = NULL, changes_at = NULL,
                                       programs_at = NULL
             WHERE s.org_id = ${orgId} AND s.started_at IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM security_reports r WHERE r.cluster_id = s.cluster_id)`.execute(
    db,
  );
}
