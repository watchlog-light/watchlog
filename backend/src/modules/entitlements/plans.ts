// SPDX-License-Identifier: AGPL-3.0-only
// What each Cloud plan allows (ADR-177, SPEC §3.2), and the arithmetic the limits and the
// bill share. Community has no plan here: it never reads an entitlement (ADR-151).

export type CloudPlan = 'free' | 'pro' | 'enterprise';
export const CLOUD_PLANS: readonly CloudPlan[] = ['free', 'pro', 'enterprise'];
export type EntitlementSource = 'signup' | 'beta' | 'billing' | 'staff';
export const ENTITLEMENT_SOURCES: readonly EntitlementSource[] = [
  'signup',
  'beta',
  'billing',
  'staff',
];
export type LimitKind = 'nodes' | 'clusters' | 'users';

/** An org's entitlements. `null` limits are unlimited. */
export interface Entitlement {
  orgId: string;
  plan: CloudPlan;
  source: EntitlementSource;
  clusters: number | null;
  nodes: number | null;
  users: number | null;
  retentionDays: number;
  proFeatures: boolean;
  betaUntil: Date | null;
  /** After a downgrade: what already sends keeps sending until then (14 days). */
  graceUntil: Date | null;
  /** The retention (tier) before the last change, and when it changed. */
  previousRetentionDays: number | null;
  retentionChangedAt: Date | null;
  /** False for an org without a row (made outside signup): Free's defaults apply. */
  stored: boolean;
}

export type PlanLimits = Pick<
  Entitlement,
  'clusters' | 'nodes' | 'users' | 'retentionDays' | 'proFeatures'
>;

/**
 * Whether a plan has the Pro features (ADR-205): Pro and Enterprise yes, Free no. The
 * entitlement's `proFeatures` always equals this (a database CHECK holds it), so the plan's
 * name in the sidebar and every feature gated on `proFeatures` (What changed, ADR-195) agree.
 */
export const planHasProFeatures = (plan: CloudPlan): boolean => plan !== 'free';

/** The defaults (ADR-177): Free 1 cluster or fleet, 5 nodes, 3 days, 1 user; Pro unlimited, 30 days, 10 users. */
export const PLAN_DEFAULTS: Record<CloudPlan, PlanLimits> = {
  free: { clusters: 1, nodes: 5, users: 1, retentionDays: 3, proFeatures: false },
  pro: { clusters: null, nodes: null, users: 10, retentionDays: 30, proFeatures: true },
  // Enterprise in Cloud is a staff-set contract; its limits come with the row.
  enterprise: { clusters: null, nodes: null, users: null, retentionDays: 30, proFeatures: true },
};

/**
 * Applications (SPEC §4.12) an org may monitor (ADR-262): 10 on Cloud Free, no limit on any
 * other plan. It guards the shared service against one free org monitoring dozens of
 * databases; it is not a price: monitoring an application is in every plan and never billed.
 * The number follows the plan, so the entitlement has no column for it.
 */
export const FREE_APPLICATIONS = 10;
export const applicationsLimit = (plan: CloudPlan): number | null =>
  plan === 'free' ? FREE_APPLICATIONS : null;

/**
 * Uptime (ADR-290), WatchLog Cloud only: what each plan may check, and how long its history
 * is kept. The owner's starting numbers, kept here so they change in one place. Raw checks
 * follow the org's metrics tier (3 or 30 days); these are the summaries and incidents.
 */
export interface UptimePlan {
  monitors: number;
  /** The shortest interval between two checks of one monitor, in seconds. */
  minIntervalS: number;
  statusPages: number;
  /** Whether the status page may drop "Status page by WatchLog · Get your own, free". */
  removeWatchlogLine: boolean;
  /** Days and incidents are kept this many days. */
  historyDays: number;
}

export const UPTIME_PLANS: Record<CloudPlan, UptimePlan> = {
  free: {
    monitors: 5,
    minIntervalS: 300,
    statusPages: 1,
    removeWatchlogLine: false,
    historyDays: 90,
  },
  pro: {
    monitors: 50,
    minIntervalS: 60,
    statusPages: 1,
    removeWatchlogLine: true,
    historyDays: 395,
  },
  enterprise: {
    monitors: 50,
    minIntervalS: 60,
    statusPages: 1,
    removeWatchlogLine: true,
    historyDays: 395,
  },
};

/**
 * Limits per target across every organisation (ADR-290), so WatchLog Cloud can't be pointed
 * at one victim: monitors of one host name, and the checks a minute they add up to, checked
 * when a monitor is saved; the prober's own bucket per destination address holds at run time.
 */
export const UPTIME_TARGET_LIMITS = {
  monitorsPerHost: 20,
  checksPerMinutePerHost: 60,
  /** "Try it" on the add page: tries a minute per organisation. */
  trialsPerMinutePerOrg: 10,
} as const;

export const uptimePlan = (plan: CloudPlan): UptimePlan => UPTIME_PLANS[plan];

export const LIMIT_FIELDS = ['clusters', 'nodes', 'users', 'retentionDays'] as const;
export type LimitField = (typeof LIMIT_FIELDS)[number];

/** Which of an entitlement's limits differ from its plan's defaults (a contract's own numbers). */
export function customLimits(
  e: Pick<Entitlement, 'plan' | LimitField>,
): Record<LimitField, boolean> {
  const d = PLAN_DEFAULTS[e.plan];
  return {
    clusters: e.clusters !== d.clusters,
    nodes: e.nodes !== d.nodes,
    users: e.users !== d.users,
    retentionDays: e.retentionDays !== d.retentionDays,
  };
}

/**
 * The limits a plan change carries (ADR-177, amended in 0.9.6). A limit sent with the change
 * that is exactly the *old* plan's default was never a number of the org's own: it is the old
 * plan showing through (an admin form that fills in what the org has now), and keeping it
 * would leave Pro with Free's 3 days and 1 user, or Free with Pro's 30 days. Those are
 * dropped, so the new plan's default applies. Any other number is the org's own and stays.
 * Without a plan change, every limit sent is taken as it is.
 */
export function limitsForPlanChange<T extends Partial<Record<LimitField, number | null>>>(
  before: Pick<Entitlement, 'plan'>,
  plan: CloudPlan,
  sent: T,
): T {
  if (before.plan === plan) return sent;
  const old = PLAN_DEFAULTS[before.plan];
  const out = { ...sent };
  for (const k of LIMIT_FIELDS) {
    if (out[k] !== undefined && out[k] === old[k]) delete out[k];
  }
  return out;
}

/**
 * Pro's price (SPEC §3.3, ADR-215, which amends ADR-177 and ADR-178), in whole US dollars:
 * $3 per node (or server) a month with a $15 minimum, which covers the first 5 nodes,
 * billed on the 95th percentile of hourly nodes; annual is $30 per node a year (ten months'
 * price) for at least 5 nodes. The billing service's Stripe prices are made to match; the
 * pages show these numbers (the plan page, the plan strip, the upgrade page, ADR-201)
 * instead of writing them into their copy.
 */
export const PRO_PRICE = {
  currency: 'USD',
  perNodeMonth: 3,
  minimumMonth: 15,
  annualPerNode: 30,
  annualMinimumNodes: 5,
} as const;
export type ProPrice = typeof PRO_PRICE;

/** Nodes and clusters already sending keep sending this long after a downgrade (ADR-177). */
export const DOWNGRADE_GRACE_MS = 14 * 86_400_000;
/** An agent instance the org saw within this window is "already sending" (ADR-177). */
export const SEEN_WINDOW_MS = 24 * 3_600_000;

/** Free's defaults for an org without a row. */
export function defaultEntitlement(orgId: string): Entitlement {
  return {
    orgId,
    plan: 'free',
    source: 'signup',
    ...PLAN_DEFAULTS.free,
    betaUntil: null,
    graceUntil: null,
    previousRetentionDays: null,
    retentionChangedAt: null,
    stored: false,
  };
}

/** Over the limit when one more would pass it; `null` never is. */
export function atLimit(limit: number | null, used: number): boolean {
  return limit !== null && used >= limit;
}

/**
 * The 95th percentile by nearest rank: the smallest count that at least 95 % of the hours
 * are at or below. 10 nodes for 696 hours and 40 for one day (24 hours, 3.3 %) gives 10.
 * Hours without a row count as 0; an empty period is 0.
 */
export function percentile95(counts: number[]): number {
  if (counts.length === 0) return 0;
  const sorted = [...counts].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)]!;
}

/** Whole days left until `until` (rounded up, never below 0). */
export function daysLeft(until: Date, now: Date): number {
  return Math.max(0, Math.ceil((until.getTime() - now.getTime()) / 86_400_000));
}
