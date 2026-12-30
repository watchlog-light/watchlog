// SPDX-License-Identifier: AGPL-3.0-only
// The Cloud accounts API (ADR-175). These routes exist only with WATCHLOG_EDITION=cloud, and
// packages/api-types is generated in Community mode, so they are typed here by hand from the
// backend's schemas (backend/src/modules/accounts/routes.ts). Community answers 404 for each.
import type { CurrentUser } from '@watchlog/api-types';
import { api, ApiError } from './client';

export type Provider = 'github' | 'google';
export const PROVIDERS: readonly Provider[] = ['github', 'google'];

/** GET /auth/config: what the sign-up and sign-in pages offer. */
export interface CloudConfig {
  signup: boolean;
  /**
   * How Cloud opens (ADR-173): `invite` (the default) needs a signup invite from a wave;
   * `public` lets anyone sign up.
   */
  signupMode: 'invite' | 'public';
  providers: Record<Provider, boolean>;
  /** Load Cloudflare's Turnstile widget only when this is set. */
  turnstileSiteKey: string | null;
  passwordMinLength: number;
  verifyGraceDays: number;
  /** Onboarding (ADR-176): "Get help installing" writes here. */
  supportEmail: string;
  /** The read-only live demo: "Look around a sample organisation". */
  sampleUrl: string;
}

/** The overview's first-week card (ADR-176): each step from the org's real state. */
export type FirstWeekStepId = 'channel' | 'teammate' | 'application' | 'mcp' | 'problem';
export interface FirstWeek {
  dismissed: boolean;
  steps: { id: FirstWeekStepId; done: boolean; blocked: 'plan-limit' | null }[];
}

/** GET /plan (ADR-177): the org's plan, its limits and what it uses now. */
export type CloudPlan = 'free' | 'pro' | 'enterprise';
export interface PlanInfo {
  plan: CloudPlan;
  source: string;
  betaUntil: string | null;
  proFeatures: boolean;
  /** null: unlimited. */
  limits: {
    clusters: number | null;
    nodes: number | null;
    users: number | null;
    retentionDays: number;
    /** Applications the plan monitors (ADR-262): 10 on Free, null for no limit. */
    applications?: number | null;
  };
  usage: {
    clusters: number;
    /** Kubernetes nodes and Docker hosts seen in the last 24 hours (what the limit counts). */
    nodes: number;
    kubernetesNodes: number;
    dockerHosts: number;
    users: number;
    /** Applications monitored now. */
    applications?: number;
    /** What Pro would be billed for now, network devices three to one (from 1.37.0). */
    billable?: number;
  };
  /** This calendar month so far: the bill's 95th percentile and the peak hour. */
  period: { from: string; to: string; p95: number; peak: number };
  /** Nodes refused (402) in the last 24 hours. */
  refusedNodes: number;
  /** Pro's price from the plans config (SPEC §3.3), whole US dollars; the upgrade page quotes it. */
  price?: {
    currency: string;
    perNodeMonth: number;
    annualPerNode: number;
    annualMinimumNodes: number;
    /** Network devices that count as one node or server (ADR-362). */
    devicesPerNode: number;
  };
  downgrade: {
    graceUntil: string;
    daysLeft: number;
    ended: boolean;
    nodesOver: number;
    clustersOver: number;
  } | null;
}

/** Funnel events only the page sees (POST /funnel; SPEC §10.4). */
export type ClientFunnelEvent =
  | 'install_command_copied'
  | 'sample_opened'
  | 'dashboard_first_view'
  | 'onboarding_dashboard_opened'
  | 'onboarding_help_opened'
  | 'onboarding_troubleshooting_shown'
  // Activation (ADR-311): the welcome page, the install page and the Get started tab.
  | 'welcome_seen'
  | 'start_picked'
  | 'install_page_seen'
  | 'script_link_opened'
  | 'not_connected_shown'
  | 'get_started_seen'
  | 'email_link_followed'
  // Going to Pro (ADR-363): "How many servers do you have?" and its "Not now".
  | 'pro_step_seen'
  | 'pro_not_now';

/** What the welcome page offers first (ADR-311). */
export type StartPick = 'website' | 'kubernetes' | 'servers' | 'later' | 'demo';
/** The `?from=` marker on our emails' links (ADR-311). */
export const EMAIL_MARKERS = [
  'welcome-email',
  'nothing-yet-email',
  'reminder-email',
  'steps-email',
] as const;
export type EmailMarker = (typeof EMAIL_MARKERS)[number];
export type InstallKind = 'kubernetes' | 'server';

/** GET /onboarding/start (ADR-311): the welcome page and the Get started tab. */
export interface StartState {
  /** Land on the welcome page: nothing watched yet and this user hasn't seen it. */
  welcome: boolean;
  watching: boolean;
  uptime: boolean;
  items: {
    website: { done: boolean } | null;
    agent: { done: boolean };
    alerts: { done: boolean; email: boolean };
  };
  done: number;
  total: number;
  email: string;
  verified: boolean;
  /** Made but never connected, newest first. */
  pending: { id: string; name: string; kind: InstallKind }[];
}

/** GET /support/current: the support session this browser is in (ADR-179). */
export interface SupportCurrent {
  sessionId: string;
  staffEmail: string;
  reason: string;
  expiresAt: string;
  org: { id: string; name: string };
}

/** GET /support-sessions: WatchLog staff's sessions in the org (Owners, Settings › Security). */
export interface SupportSession {
  id: string;
  staffEmail: string;
  reason: string;
  startedAt: string;
  expiresAt: string;
  enteredAt: string | null;
  endedAt: string | null;
  opened: { path: string; count: number; at: string }[];
}

export type Restriction = 'mfa-setup-required' | 'email-verification-required';

/** GET /auth/account. */
export interface Account {
  email: string;
  emailVerified: boolean;
  /** When an unverified account stops working until it is verified. */
  verifyBy: string | null;
  restriction: Restriction | null;
  /** The account has a password (GitHub and Google accounts may not). */
  password: boolean;
  mfa: { enabled: boolean; required: boolean; recoveryCodesLeft: number };
  identities: { provider: Provider; email: string | null; linkedAt: string }[];
}

export interface AccountSession {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  mfa: boolean;
}

export interface OrgMembership {
  id: string;
  name: string;
  slug: string;
  role: CurrentUser['role'];
  current: boolean;
}

/**
 * The edition: Cloud's config, or null for Community (the route answers 404 there). Any
 * other failure counts as Community too, so a Community install never depends on it.
 */
export async function fetchCloudConfig(): Promise<CloudConfig | null> {
  try {
    return await api<CloudConfig>('/auth/config');
  } catch {
    return null;
  }
}

/** GET /plan/billing (ADR-178): the billing service's view of the org, through the product. */
export interface BillingState {
  /** False: no billing service, or it can't be reached now. */
  available: boolean;
  /** The live switch: false = the beta's free Pro; true = Checkout and the portal. */
  live: boolean;
  customer: boolean;
  subscription: {
    interval: BillingInterval;
    status: string;
    committedNodes: number | null;
    /** Monthly: the nodes the current month is paid for, in advance (ADR-362). */
    paidNodes?: number | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  /** Dollars of credit from earlier months, taken off a new subscription's first payment. */
  credit?: number;
  beta: { startedAt: string; betaUntil: string | null } | null;
  dunning: { since: string; downgradeAt: string; downgraded: boolean } | null;
}
export type BillingInterval = 'monthly' | 'annual';

/** GET /org/status (ADR-181): deletion pending, suspension, inactivity warning. */
export interface OrgStatus {
  deletion: { requestedAt: string; dueAt: string; requestedBy: string | null } | null;
  suspension: { at: string; kind: 'staff' | 'inactive'; reason: string | null } | null;
  inactivity: { warnedAt: string; suspendsAt: string } | null;
  lastDataAt: string | null;
}

/** Downloads are plain links (the session cookie goes along): the export routes' URLs. */
export const exportUrls = {
  config: () => '/api/v1/org/export',
  metrics: (clusterId: string, from: number, to: number) =>
    `/api/v1/clusters/${encodeURIComponent(clusterId)}/export?from=${from}&to=${to}`,
};

export const cloudApi = {
  orgStatus: () => api<OrgStatus>('/org/status'),
  requestDeletion: (confirm: string) =>
    api<OrgStatus>('/org/deletion', { method: 'POST', body: { confirm } }),
  undoDeletion: () => api<OrgStatus>('/org/deletion', { method: 'DELETE' }),
  reactivate: () => api<OrgStatus>('/org/reactivate', { method: 'POST' }),
  supportCurrent: () => api<SupportCurrent>('/support/current'),
  leaveSupport: () => api<void>('/support/session', { method: 'DELETE' }),
  supportSessions: () => api<{ sessions: SupportSession[] }>('/support-sessions'),
  /** Leaked-password hash endings for 5 hash characters (lib/password.ts); throws when down. */
  passwordRange: async (prefix: string) =>
    (await api<{ range: string }>(`/auth/password-range/${prefix}`)).range,
  signup: (body: {
    email: string;
    password: string;
    name?: string;
    turnstileToken?: string;
    invite?: string;
    /** Where the sign-up came from (ADR-311): hosts and paths are all the server keeps. */
    source?: { ref?: string; page?: string; utm?: string };
  }) =>
    api<{ accepted: true; verificationSent: boolean }>('/auth/signup', { method: 'POST', body }),
  /** A wave's signup invite: the address it is for (404 `invite-invalid` when not usable). */
  signupInvite: (invite: string) =>
    api<{ email: string; expiresAt: string }>('/auth/signup-invite', {
      method: 'POST',
      body: { invite },
    }),
  verifyEmail: (token: string) =>
    api<{ verified: true }>('/auth/verify-email', { method: 'POST', body: { token } }),
  verifyCode: (code: string) =>
    api<{ verified: true }>('/auth/verify-email/code', { method: 'POST', body: { code } }),
  resendVerification: (turnstileToken?: string) =>
    api<{ emailed: boolean }>('/auth/verify-email/resend', {
      method: 'POST',
      body: turnstileToken ? { turnstileToken } : {},
    }),
  verifyMfa: (code: string) =>
    api<{ user: CurrentUser }>('/auth/2fa/verify', { method: 'POST', body: { code } }),
  account: () => api<Account>('/auth/account'),
  setupMfa: () => api<{ secret: string; uri: string }>('/auth/2fa/setup', { method: 'POST' }),
  enableMfa: (code: string) =>
    api<{ recoveryCodes: string[] }>('/auth/2fa/enable', { method: 'POST', body: { code } }),
  disableMfa: (code: string) => api<void>('/auth/2fa/disable', { method: 'POST', body: { code } }),
  newRecoveryCodes: (code: string) =>
    api<{ recoveryCodes: string[] }>('/auth/2fa/recovery-codes', {
      method: 'POST',
      body: { code },
    }),
  sessions: () => api<{ sessions: AccountSession[] }>('/auth/sessions'),
  revokeSession: (id: string) =>
    api<void>(`/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  revokeOtherSessions: () => api<{ revoked: number }>('/auth/sessions', { method: 'DELETE' }),
  orgs: () => api<{ orgs: OrgMembership[] }>('/orgs'),
  switchOrg: (id: string) =>
    api<{ org: unknown }>(`/orgs/${encodeURIComponent(id)}/switch`, { method: 'POST' }),
  joinInvite: (token: string) =>
    api<{ org: unknown }>(`/invites/${encodeURIComponent(token)}/join`, { method: 'POST' }),
  unlink: (provider: Provider) => api<void>(`/auth/identities/${provider}`, { method: 'DELETE' }),
  firstWeek: () => api<FirstWeek>('/onboarding/first-week'),
  start: () => api<StartState>('/onboarding/start'),
  emailSteps: (clusterId: string, to: string) =>
    api<{ sent: true }>('/onboarding/email-steps', { method: 'POST', body: { clusterId, to } }),
  remind: (clusterId: string) =>
    api<{ dueAt: string }>('/onboarding/remind', { method: 'POST', body: { clusterId } }),
  dismissFirstWeek: () => api<void>('/onboarding/first-week/dismiss', { method: 'POST' }),
  plan: () => api<PlanInfo>('/plan'),
  billing: () => api<BillingState>('/plan/billing'),
  startBeta: () => api<BillingState>('/plan/beta', { method: 'POST' }),
  /** `returnTo` names the page Stripe goes back to (ADR-363): Plan & billing, or the welcome step. */
  checkout: (interval: BillingInterval, nodes?: number, returnTo?: 'billing' | 'welcome') =>
    api<{ url: string }>('/plan/checkout', {
      method: 'POST',
      body: { interval, ...(nodes ? { nodes } : {}), ...(returnTo ? { returnTo } : {}) },
    }),
  portal: () => api<{ url: string }>('/plan/portal', { method: 'POST' }),
};

/** Checkout and the portal are Stripe's pages: the browser leaves for them. */
export function leaveFor(url: string): void {
  window.location.assign(url);
}

/**
 * Records a funnel event; never fails the page (a lost event is only a lost count).
 * Cloud only: Community has no funnel, so nothing is sent there.
 */
export function funnel(
  name: ClientFunnelEvent,
  props?: { method?: string; kind?: InstallKind; start?: StartPick; which?: EmailMarker },
): void {
  void api<void>('/funnel', { method: 'POST', body: props ? { name, props } : { name } }).catch(
    () => {},
  );
}

/** The browser navigates here to sign in, sign up or link with GitHub or Google. */
export function oauthStartUrl(
  provider: Provider,
  intent: 'signin' | 'link',
  next?: string,
  /** A signup invite from a wave's link (ADR-173): a new account needs it in invite mode. */
  invite?: string,
  /** Where a new account came from (ADR-311), kept in the sealed state until the callback. */
  source?: { ref?: string; page?: string; utm?: string },
): string {
  const q = new URLSearchParams({ intent });
  if (next && next.startsWith('/') && !next.startsWith('//')) q.set('next', next);
  if (invite && intent === 'signin') q.set('invite', invite);
  if (intent === 'signin') {
    if (source?.ref) q.set('ref', source.ref);
    if (source?.page) q.set('page', source.page);
    if (source?.utm) q.set('utm', source.utm);
  }
  return `/api/v1/auth/oauth/${provider}/start?${q.toString()}`;
}

/**
 * Every code the Cloud account routes answer with (RFC 9457 `code`), and the OAuth
 * callback's `?error=`. Each has a plain message under `cloud.errors.<code>` in en.json.
 */
export const CLOUD_ERROR_CODES = [
  'turnstile-failed',
  'email-disposable',
  'password-breached',
  'rate-limited',
  'invalid-credentials',
  'mfa-invalid',
  'invalid-token',
  'token-expired',
  'code-invalid',
  'code-expired',
  'already-verified',
  'mfa-already-enabled',
  'mfa-not-enabled',
  'mfa-required',
  'mfa-setup-required',
  'email-verification-required',
  'not-found',
  'invite-other-email',
  'already-member',
  'last-sign-in-method',
  'identity-taken',
  'account-exists',
  'plan-limit',
  'oauth-state',
  'oauth-cancelled',
  'oauth-failed',
  'oauth-email-unverified',
  'oauth-disabled',
  'account-disabled',
  'billing-unavailable',
  'billing-live',
  'billing-not-live',
  'already-pro',
  'already-subscribed',
  'no-billing-customer',
  'support-read-only',
  'confirm-mismatch',
  'invite-required',
  'invite-email-mismatch',
  'invite-invalid',
] as const;
export type CloudErrorCode = (typeof CLOUD_ERROR_CODES)[number];

export function isCloudErrorCode(code: unknown): code is CloudErrorCode {
  return typeof code === 'string' && (CLOUD_ERROR_CODES as readonly string[]).includes(code);
}

/** The problem's code: `code`, else the end of `type` (`urn:watchlog:problem:<code>`). */
export function problemCode(err: unknown): string | null {
  if (!(err instanceof ApiError) || !err.problem) return null;
  if (err.problem.code) return err.problem.code;
  const m = /^urn:watchlog:problem:(.+)$/.exec(err.problem.type ?? '');
  return m?.[1] ?? null;
}

/**
 * The i18n key of a plain message for a failed account call: the code's own message, else
 * one by status. Never the server's English text, so every string stays in en.json.
 */
export function cloudErrorKey(err: unknown): string {
  const code = problemCode(err);
  if (isCloudErrorCode(code)) return `cloud.errors.${code}`;
  if (!(err instanceof ApiError)) return 'auth.errors.generic';
  if (err.status === 0 || err.status >= 500) return 'auth.errors.unavailable';
  if (err.status === 429) return 'cloud.errors.rate-limited';
  if (err.status === 400) return 'auth.errors.invalidInput';
  return 'auth.errors.generic';
}

/** Which gate a 403 names, if any. */
export function restrictionOf(err: unknown): Restriction | null {
  const code = problemCode(err);
  return err instanceof ApiError &&
    err.status === 403 &&
    (code === 'mfa-setup-required' || code === 'email-verification-required')
    ? code
    : null;
}

/** Which limit a 409/402 `plan-limit` problem names (ADR-177), or null for any other error. */
export type PlanLimitKind = 'clusters' | 'users' | 'nodes' | 'applications' | 'other';
export function planLimitKind(err: unknown): PlanLimitKind | null {
  if (problemCode(err) !== 'plan-limit') return null;
  const limit = (err as ApiError).problem?.limit;
  return limit === 'clusters' || limit === 'users' || limit === 'nodes' || limit === 'applications'
    ? limit
    : 'other';
}
