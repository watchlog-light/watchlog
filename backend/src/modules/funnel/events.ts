// SPDX-License-Identifier: AGPL-3.0-only
// The funnel's events (SPEC §10.4, ADR-179) and how often each may happen. A one-time event
// is unique in the database (funnel_events.once_key): once per org, per user or per cluster.

/**
 * How often an event may be recorded: once per org, user or cluster, once per user and UTC
 * day, or every time.
 */
export type FunnelOnce = 'org' | 'user' | 'cluster' | 'day' | 'many';

/** Recorded by the server where they happen. */
export const SERVER_FUNNEL_EVENTS = {
  signup_completed: 'user',
  email_verified: 'user',
  cluster_created: 'many',
  second_cluster_added: 'org',
  agent_first_heartbeat: 'cluster',
  first_metrics_received: 'cluster',
  alert_channel_connected: 'org',
  first_alert_sent: 'org',
  day7_active: 'cluster',
  teammate_invited: 'org',
  application_connected: 'org',
  mcp_first_call: 'org',
  pro_started: 'org',
  // Going to Pro (ADR-363): the page's own two are among the client events.
  /** Stripe's payment page opened (props: from billing or welcome, interval). */
  checkout_opened: 'many',
  /** The first payment succeeded: Pro came from billing. */
  pro_paid: 'org',
  first_week_channel: 'user',
  first_week_teammate: 'user',
  first_week_application: 'user',
  first_week_mcp: 'user',
  first_week_problem: 'user',
  first_week_dismissed: 'user',
  // Activation (ADR-311). The activation path's other steps keep their names above:
  // signed up is signup_completed, agent connected agent_first_heartbeat, an alert
  // destination added alert_channel_connected.
  /** A monitor added (props: kind, never the address). */
  monitor_created: 'many',
  /** A monitor's first check came back (props: result up, slow or down). */
  first_check_result: 'many',
  /** The install steps emailed (props: kind, to self or other; never the address). */
  steps_emailed: 'many',
  /** "Remind me tomorrow" (props: kind). */
  reminder_requested: 'many',
  /** A signed-in visit on a later day than the sign-up, once a day. */
  returned: 'day',
  /** An email to the user or a teammate (props: which). */
  email_sent: 'many',
} as const satisfies Record<string, FunnelOnce>;

/** Sent by the pages through POST /api/v1/funnel (the allow-list): what the server can't see. */
export const CLIENT_FUNNEL_EVENTS = {
  install_command_copied: 'many',
  sample_opened: 'user',
  dashboard_first_view: 'user',
  onboarding_dashboard_opened: 'many',
  onboarding_help_opened: 'many',
  onboarding_troubleshooting_shown: 'many',
  // Activation (ADR-311): what only the page sees.
  welcome_seen: 'user',
  /** props: start (website, kubernetes, servers, later, demo). */
  start_picked: 'many',
  /** props: kind. */
  install_page_seen: 'many',
  script_link_opened: 'many',
  /** The install page's amber box after 2 minutes without a connection (props: kind). */
  not_connected_shown: 'many',
  get_started_seen: 'user',
  /** "How many servers do you have?", the step after "Start with Pro" (ADR-363). */
  pro_step_seen: 'user',
  /** Its "Not now, start free". */
  pro_not_now: 'user',
  /** A signed-in page opened from a link in our email (props: which, the link's marker). */
  email_link_followed: 'many',
} as const satisfies Record<string, FunnelOnce>;

export type ServerFunnelEvent = keyof typeof SERVER_FUNNEL_EVENTS;
export type ClientFunnelEvent = keyof typeof CLIENT_FUNNEL_EVENTS;
export type FunnelEventName = ServerFunnelEvent | ClientFunnelEvent;

export const CLIENT_FUNNEL_EVENT_NAMES = Object.keys(CLIENT_FUNNEL_EVENTS) as ClientFunnelEvent[];

export function onceOf(name: FunnelEventName): FunnelOnce {
  return (
    (SERVER_FUNNEL_EVENTS as Record<string, FunnelOnce>)[name] ??
    (CLIENT_FUNNEL_EVENTS as Record<string, FunnelOnce>)[name] ??
    'many'
  );
}

/**
 * The funnel's steps for the weekly conversion (the Cloud admin), in order. Each counts the
 * orgs that reached it, among the orgs whose first signup fell in that week.
 */
export const FUNNEL_STEPS = [
  'signup_completed',
  'cluster_created',
  'agent_first_heartbeat',
  'first_metrics_received',
  'dashboard_first_view',
  'alert_channel_connected',
  'first_alert_sent',
  'day7_active',
  'pro_started',
] as const satisfies readonly FunnelEventName[];

/** The starts a new account can pick (ADR-311): start_picked's `start`. */
export const START_PICKS = ['website', 'kubernetes', 'servers', 'later', 'demo'] as const;
export type StartPick = (typeof START_PICKS)[number];

/**
 * The markers our emails' links carry, `?from=<marker>` (ADR-311): email_link_followed's
 * `which`, and email_sent's. No tracking pixel: a followed link is seen only when a signed-in
 * page opens with it.
 */
export const EMAIL_MARKERS = [
  'welcome-email',
  'nothing-yet-email',
  'reminder-email',
  'steps-email',
] as const;
export type EmailMarker = (typeof EMAIL_MARKERS)[number];
