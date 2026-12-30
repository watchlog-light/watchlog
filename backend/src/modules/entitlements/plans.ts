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
  /**
   * What Free means for this org when it isn't PLAN_DEFAULTS.free: accounts from before 1.37.0
   * keep the 5 nodes Free had then (ADR-362). Null for everyone else. It survives a stay on Pro,
   * so the org comes back to its 5, and it never limits Pro.
   */
  freeNodes: number | null;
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

/**
 * The defaults (ADR-177, Free's nodes by ADR-362): Free 1 cluster or fleet, 3 nodes, 3 days,
 * 1 user; Pro unlimited, 30 days, 10 users.
 */
export const PLAN_DEFAULTS: Record<CloudPlan, PlanLimits> = {
  free: { clusters: 1, nodes: 3, users: 1, retentionDays: 3, proFeatures: false },
  pro: { clusters: null, nodes: null, users: 10, retentionDays: 30, proFeatures: true },
  // Enterprise in Cloud is a staff-set contract; its limits come with the row.
  enterprise: { clusters: null, nodes: null, users: null, retentionDays: 30, proFeatures: true },
};

/**
 * A plan's limits for one org: the plan's defaults, with Free's nodes as many as the org kept
 * from before 1.37.0 (ADR-362). Everything that asks "what does this plan give this org" asks
 * here, so an org that kept 5 has 5 on Free, no limit on Pro, and 5 again back on Free.
 */
export function planLimitsFor(plan: CloudPlan, org: Pick<Entitlement, 'freeNodes'>): PlanLimits {
  const d = PLAN_DEFAULTS[plan];
  return plan === 'free' && org.freeNodes !== null ? { ...d, nodes: org.freeNodes } : d;
}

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

/**
 * Which of an entitlement's limits differ from what its plan gives it (a contract's own
 * numbers). The 5 nodes an org kept on Free are its plan's (planLimitsFor), not a contract's.
 */
export function customLimits(
  e: Pick<Entitlement, 'plan' | 'freeNodes' | LimitField>,
): Record<LimitField, boolean> {
  const d = planLimitsFor(e.plan, e);
  return {
    clusters: e.clusters !== d.clusters,
    nodes: e.nodes !== d.nodes,
    users: e.users !== d.users,
    retentionDays: e.retentionDays !== d.retentionDays,
  };
}

/**
 * The limits a plan change carries (ADR-177, amended in 0.9.6). A limit sent with the change
 * that is exactly what the *old* plan gave the org was never a number of its own: it is the old
 * plan showing through (an admin form that fills in what the org has now), and keeping it
 * would leave Pro with Free's 3 days and 1 user, or Free with Pro's 30 days. Those are
 * dropped, so the new plan's default applies. The 5 nodes an org kept on Free count as the old
 * plan's too (ADR-362): kept, they would hold a paying org at 5. Any other number is the org's
 * own and stays. Without a plan change, every limit sent is taken as it is.
 */
export function limitsForPlanChange<T extends Partial<Record<LimitField, number | null>>>(
  before: Pick<Entitlement, 'plan' | 'freeNodes'>,
  plan: CloudPlan,
  sent: T,
): T {
  if (before.plan === plan) return sent;
  const old = planLimitsFor(before.plan, before);
  const out = { ...sent };
  for (const k of LIMIT_FIELDS) {
    if (out[k] !== undefined && out[k] === old[k]) delete out[k];
  }
  return out;
}

/**
 * Pro's price (SPEC §3.3, ADR-362, which amends ADR-215, ADR-177 and ADR-233), in whole US
 * dollars: $5 a month for each node or server, or $50 a year for each (ten months' price). No
 * minimum: whoever runs one server pays for one. A month is paid in advance: the first for the
 * nodes running then, each later one for the 95th percentile of the month before, with that
 * month's difference settled on the same invoice (the billing service does both).
 * Three network devices count as one server (`devicesPerNode`, deviceUnits below). The billing
 * service's Stripe prices are made to match; the pages show these numbers (the plan page, the
 * plan strip, the upgrade pages, ADR-201) instead of writing them into their copy.
 */
export const PRO_PRICE = {
  currency: 'USD',
  perNodeMonth: 5,
  annualPerNode: 50,
  /** The smallest yearly commitment. */
  annualMinimumNodes: 1,
  /** Network devices that count as one node or server. */
  devicesPerNode: 3,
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
    freeNodes: null,
    stored: false,
  };
}

/** Over the limit when one more would pass it; `null` never is. */
export function atLimit(limit: number | null, used: number): boolean {
  return limit !== null && used >= limit;
}

/**
 * How many nodes or servers a number of network devices counts as (ADR-362): three switches or
 * routers are one, rounded up over the whole organization, so 1 to 3 devices are 1 and 4 are 2.
 * Access points a controller manages are never in the number (ADR-233).
 */
export function deviceUnits(devices: number): number {
  return Math.ceil(Math.max(0, devices) / PRO_PRICE.devicesPerNode);
}

/**
 * What is billed for one count of an org's nodes, servers and network devices. The one sum:
 * the usage API's hourly totals and their p95 (so the bill), the plan page, the staff pages and
 * an Enterprise licence's units all come from here.
 */
export function billedUnits(c: { nodes: number; dockerHosts: number; devices: number }): number {
  return c.nodes + c.dockerHosts + deviceUnits(c.devices);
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
