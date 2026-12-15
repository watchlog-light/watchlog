// SPDX-License-Identifier: AGPL-3.0-only
// The public snapshot of a status page (ADR-290, slice 3): the only thing the status host
// ever reads. One function builds it, from an allow-list of columns (the monitors' state and
// creation time, their down and slow periods, the gaps), under the page's own org; a schema
// with `additionalProperties: false` at every level checks it before it is used, so a field
// added by mistake fails loudly instead of reaching the page. Addresses, kinds, intervals,
// errors, causes, checkers, clusters, servers, people and ids never enter it.
import { Type, type Static } from 'typebox';
import Value from 'typebox/value';
import type { Database } from '../../db/index.js';
import { withOrg } from '../../db/org-context.js';
import type { CloudPlan } from '../entitlements/plans.js';
import { uptimePlan } from '../entitlements/plans.js';
import type { UptimeEngine } from './engine.js';
import { strip, uptimeOver } from './history.js';
import { histories } from './service.js';

/** 3-40 lowercase letters, digits and hyphens, not at either end (as the table's check). */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

const strict = { additionalProperties: false } as const;
const N = Type.Union([Type.Number(), Type.Null()]);
const PublicState = Type.Union([
  Type.Literal('operational'),
  Type.Literal('slow'),
  Type.Literal('down'),
  /** Paused, not checked (its checker silent or cut off), or no result yet. */
  Type.Literal('unknown'),
]);
const PublicBar = Type.Union([
  Type.Literal('none'),
  Type.Literal('unchecked'),
  Type.Literal('up'),
  Type.Literal('slow'),
  Type.Literal('down'),
]);

export const PublicSnapshotS = Type.Object(
  {
    /** The page's name, plain text. */
    name: Type.String({ minLength: 1, maxLength: 80 }),
    slug: Type.String({ pattern: SLUG_RE.source }),
    /** The logo's version (when it was set, ms), for its URL; null without one. */
    logo: N,
    /** When this snapshot was made (ms): the page's script compares it with the clock. */
    generatedAt: Type.Number(),
    overall: Type.Object(
      {
        state: PublicState,
        /** When the oldest current problem began (ms); null when there is none. */
        since: N,
      },
      strict,
    ),
    monitors: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 60 }),
          state: PublicState,
          /** Down or slow: since when (ms); null otherwise. */
          since: N,
          /** 0..1 over the last 90 days; null when nothing was checked. */
          uptime90d: N,
          /** 90 days, oldest first. */
          days: Type.Array(PublicBar, { maxItems: 90 }),
        },
        strict,
      ),
      { maxItems: 100 },
    ),
    /** Past outages of the shown monitors, the last 90 days, newest first. */
    outages: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 60 }),
          startedAt: Type.Number(),
          endedAt: Type.Number(),
        },
        strict,
      ),
      { maxItems: 20 },
    ),
    noindex: Type.Boolean(),
    /** "Status page by WatchLog · Get your own, free". */
    watchlogLine: Type.Boolean(),
  },
  strict,
);
export type PublicSnapshot = Static<typeof PublicSnapshotS>;
export type PublicState = PublicSnapshot['overall']['state'];

export class SnapshotSchemaError extends Error {}

/** Throws unless the snapshot is exactly the allow-listed shape. */
export function checkSnapshot(s: unknown): PublicSnapshot {
  if (!Value.Check(PublicSnapshotS, s)) {
    const first = [...Value.Errors(PublicSnapshotS, s)][0];
    throw new SnapshotSchemaError(
      `The public snapshot has a field it may not have: ${first ? JSON.stringify(first) : 'unknown'}`,
    );
  }
  return s;
}

/** A page as the status host finds it (by slug or as the root's), never its logo bytes. */
export interface PageRow {
  org_id: string;
  slug: string;
  name: string;
  noindex: boolean;
  watchlog_line: boolean;
  logo_updated_at: Date | null;
  updated_at: Date;
}

export interface SnapshotDeps {
  /** The org-scoped pool: every read runs under the page's org (Row-Level Security). */
  db: Database;
  /** The owner's connection, for the prober's gaps only (the installation's, no org's rows). */
  systemDb: Database;
  engine: UptimeEngine;
  planOf: (orgId: string) => Promise<CloudPlan | null>;
  now?: () => number;
}

const DAY = 86_400_000;
const OUTAGES = 20;

/** Builds the public snapshot of one page. The only reader of an org's data for the status host. */
export async function buildSnapshot(deps: SnapshotDeps, page: PageRow): Promise<PublicSnapshot> {
  const t = (deps.now ?? Date.now)();
  const from90 = t - 90 * DAY;
  return withOrg(page.org_id, async () => {
    const { db } = deps;
    // The allow-list: no target, host, kind, interval, error, checker cluster or link.
    const rows = await db
      .selectFrom('status_page_monitors as s')
      .innerJoin('uptime_monitors as m', (j) =>
        j.onRef('m.id', '=', 's.monitor_id').onRef('m.org_id', '=', 's.org_id'),
      )
      .select([
        'm.id',
        'm.checker',
        'm.checker_cluster_id',
        'm.created_at',
        'm.state',
        'm.state_since',
        'm.paused_at',
        's.public_name',
      ])
      .where('s.org_id', '=', page.org_id)
      .orderBy('s.position')
      .orderBy('s.public_name')
      .limit(100)
      .execute();
    const ids = rows.map((r) => r.id);
    const [hist, openGaps, outages, plan] = await Promise.all([
      histories(db, deps.systemDb, rows, from90, t),
      ids.length
        ? db
            .selectFrom('uptime_gaps')
            .select('monitor_id')
            .where('monitor_id', 'in', ids)
            .where('ended_at', 'is', null)
            .where('reason', '=', 'not_checked')
            .execute()
        : Promise.resolve([]),
      ids.length
        ? db
            .selectFrom('uptime_incidents')
            .select(['monitor_id', 'started_at', 'ended_at'])
            .where('monitor_id', 'in', ids)
            .where('kind', '=', 'down')
            .where('ended_at', 'is not', null)
            .where('started_at', '>=', new Date(from90))
            .orderBy('started_at', 'desc')
            .limit(OUTAGES)
            .execute()
        : Promise.resolve([]),
      deps.planOf(page.org_id),
    ]);
    const prober = deps.engine.proberStatus();
    const notChecked = new Set(openGaps.map((g) => g.monitor_id));
    const nameOf = new Map(rows.map((r) => [r.id, r.public_name]));

    const monitors = rows.map((r) => {
      const h = hist.get(r.id)!;
      const cutOff =
        (r.checker === 'cloud' && !prober.ok) ||
        (r.checker === 'agent' && (notChecked.has(r.id) || !r.checker_cluster_id));
      const state: PublicState =
        r.paused_at || cutOff
          ? 'unknown'
          : r.state === 'up'
            ? 'operational'
            : r.state === 'slow'
              ? 'slow'
              : r.state === 'down'
                ? 'down'
                : 'unknown';
      return {
        name: r.public_name,
        state,
        since: state === 'down' || state === 'slow' ? r.state_since.getTime() : null,
        uptime90d: uptimeOver(h, from90, t).uptime,
        days: strip(h, from90, t, 90, 15 * 60_000),
      };
    });

    const worst = monitors.some((m) => m.state === 'down')
      ? 'down'
      : monitors.some((m) => m.state === 'slow')
        ? 'slow'
        : monitors.some((m) => m.state === 'operational')
          ? 'operational'
          : 'unknown';
    const problemSince = monitors
      .filter((m) => m.state === worst && m.since !== null)
      .map((m) => m.since!);
    const removable = plan ? uptimePlan(plan).removeWatchlogLine : false;

    return checkSnapshot({
      name: page.name,
      slug: page.slug,
      logo: page.logo_updated_at ? page.logo_updated_at.getTime() : null,
      generatedAt: t,
      overall: {
        state: worst,
        since: problemSince.length ? Math.min(...problemSince) : null,
      },
      monitors,
      outages: outages.map((o) => ({
        name: nameOf.get(o.monitor_id)!,
        startedAt: o.started_at.getTime(),
        endedAt: o.ended_at!.getTime(),
      })),
      noindex: page.noindex,
      watchlogLine: removable ? page.watchlog_line : true,
    });
  });
}

/** How long a snapshot is served before it is built again. */
export const SNAPSHOT_TTL_MS = 30_000;
const MAX_CACHED = 5_000;

/**
 * Snapshots per page, rebuilt at most every 30 s (and when the page's settings change). One
 * build at a time per page: visitors arriving together share it.
 */
export class StatusSnapshots {
  private cache = new Map<string, { at: number; key: string; snap: Promise<PublicSnapshot> }>();

  constructor(private deps: SnapshotDeps) {}

  get(page: PageRow): Promise<PublicSnapshot> {
    const now = (this.deps.now ?? Date.now)();
    const key = `${page.slug}|${page.updated_at.getTime()}`;
    const hit = this.cache.get(page.org_id);
    if (hit && hit.key === key && now - hit.at < SNAPSHOT_TTL_MS) return hit.snap;
    const snap = buildSnapshot(this.deps, page);
    // A failed build isn't kept: the next visitor tries again.
    snap.catch(() => {
      if (this.cache.get(page.org_id)?.snap === snap) this.cache.delete(page.org_id);
    });
    this.cache.delete(page.org_id);
    this.cache.set(page.org_id, { at: now, key, snap });
    if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
    return snap;
  }
}
