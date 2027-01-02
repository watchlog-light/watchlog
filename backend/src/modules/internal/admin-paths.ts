// SPDX-License-Identifier: AGPL-3.0-only
// The internal admin API's Paths (ADR-311): how far each new Cloud account got and where it
// stopped, read by the Cloud admin's Paths page. Staff only, like the rest of /internal/admin
// (the admin token and X-WatchLog-Staff). Across orgs, on the owner's connection. Read from
// the account, its org's funnel events and the emails sent; nothing here is sent anywhere.
// "Stopped at" is a plain sentence derived from the events. Accounts made before the release
// that started recording the path (the activation migration) show "No path recorded".
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { sql } from 'kysely';
import { Type, type Static } from 'typebox';
import type { Database } from '../../db/index.js';
import { sendProblem } from '../../lib/problem.js';
import { BUILTIN_DISPOSABLE_DOMAINS, emailDomain } from '../accounts/checks.js';
import { isFlaggedDisposable } from '../accounts/source.js';
import { ProblemSchema } from '../auth/schemas.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;
const Iso = Type.String({ format: 'date-time' });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(t: T) =>
  Type.Union([t, Type.Null()]);
/** The migration that started recording the path: accounts before it have none. */
export const PATHS_MIGRATION = '1799200000000_activation';
/** Addresses that can't be a customer's: reserved names (RFC 2606, RFC 6761). */
const TEST_DOMAIN = /(^|\.)(example\.(com|org|net)|test|example|invalid|localhost)$/;

export type Stage =
  | 'signed_up'
  | 'verified'
  | 'picked'
  | 'install_page'
  | 'copied'
  | 'first_monitor'
  | 'first_result'
  | 'agent_connected';
const STAGE_ORDER: Stage[] = [
  'signed_up',
  'verified',
  'picked',
  'install_page',
  'copied',
  'first_monitor',
  'first_result',
  'agent_connected',
];

const GotTo = Type.Object({
  stage: Type.String(),
  label: Type.String(),
  /** done: a first result; going: on the install page; none: before that. */
  tone: Type.Union([Type.Literal('done'), Type.Literal('going'), Type.Literal('none')]),
});

const PathRow = Type.Object({
  userId: Type.String(),
  orgId: Type.String(),
  email: Type.String(),
  plan: Type.String(),
  createdAt: Iso,
  /** "Show HN", "GitHub README", "search", "watchlog.io/pricing", "direct". */
  source: Type.String(),
  gotTo: GotTo,
  /** A plain sentence; null when nothing stopped it (a first result and a return). */
  stoppedAt: Nullable(Type.String()),
  lastSeenAt: Nullable(Iso),
  emails: Type.Integer(),
  /** Test or throwaway-address account: hidden unless asked for. */
  hidden: Type.Boolean(),
  recorded: Type.Boolean(),
});
export type PathRow = Static<typeof PathRow>;

const Counters = Type.Object({
  signedUp: Type.Integer(),
  verified: Type.Integer(),
  picked: Type.Integer(),
  firstResult: Type.Integer(),
  cameBack: Type.Integer(),
  /** The way to Pro (ADR-363): the step seen, Stripe's page opened, paid, "Not now". */
  proStep: Type.Integer(),
  proOpened: Type.Integer(),
  proPaid: Type.Integer(),
  proNotNow: Type.Integer(),
});

const TimelineEntry = Type.Object({
  at: Nullable(Iso),
  label: Type.String(),
  detail: Nullable(Type.String()),
  /** strong: a step forward; warn: a sign of trouble; bad: it ended there. */
  tone: Type.Union([
    Type.Literal('plain'),
    Type.Literal('strong'),
    Type.Literal('warn'),
    Type.Literal('bad'),
  ]),
});

// ------------------------------------------------------------------ the derivation

export interface PathEvent {
  name: string;
  props: Record<string, string>;
  ts: Date;
  userId: string | null;
}

export interface PathAccount {
  userId: string;
  orgId: string;
  email: string;
  plan: string;
  createdAt: Date;
  emailVerifiedAt: Date | null;
  signupSource: Record<string, string> | null;
  disposable: boolean;
  testAccount: boolean;
  lastSeenAt: Date | null;
}

export interface PathEmail {
  at: Date;
  label: string;
}

const START_LABEL: Record<string, string> = {
  website: 'a website or an API',
  kubernetes: 'a Kubernetes cluster',
  servers: 'Linux servers and Docker',
  later: '"I\'ll set it up later"',
  demo: 'the live demo',
};
const START_BADGE: Record<string, string> = {
  website: 'Picked Website',
  kubernetes: 'Picked Kubernetes',
  servers: 'Picked Servers',
  later: 'Picked Later',
  demo: 'Picked Demo',
};

/** Where a sign-up came from, as the table says it. */
export function sourceLabel(src: Record<string, string> | null): string {
  if (!src) return 'direct';
  const utm = src.utmSource;
  if (utm) {
    const u = utm.toLowerCase();
    if (u === 'hn' || u === 'show-hn' || u === 'showhn') return 'Show HN';
    if (u === 'producthunt' || u === 'product-hunt' || u === 'ph') return 'Product Hunt';
    return utm;
  }
  const host = src.refHost;
  if (host) {
    if (host === 'github.com') {
      return src.refPath?.toLowerCase().startsWith('/watchlog-light/watchlog')
        ? 'GitHub README'
        : 'GitHub';
    }
    if (host === 'news.ycombinator.com') return 'Hacker News';
    if (host.endsWith('producthunt.com')) return 'Product Hunt';
    if (host.endsWith('reddit.com')) return 'Reddit';
    if (/(^|\.)(google|bing|duckduckgo|yahoo|ecosia|yandex|baidu|kagi|brave)\./.test(host)) {
      return 'search';
    }
    if (host === 'watchlog.io' || host.endsWith('.watchlog.io')) {
      return src.pagePath || src.refPath
        ? `watchlog.io${src.pagePath ?? src.refPath}`
        : 'watchlog.io';
    }
    return host;
  }
  if (src.pageHost) return `${src.pageHost}${src.pagePath ?? ''}`;
  return 'direct';
}

function fullSource(src: Record<string, string> | null): string | null {
  if (!src) return null;
  const parts: string[] = [];
  if (src.refHost) parts.push(`${src.refHost}${src.refPath ?? ''}`);
  if (src.pageHost) parts.push(`${parts.length ? 'via ' : ''}${src.pageHost}${src.pagePath ?? ''}`);
  if (src.utmSource) parts.push(`(utm_source ${src.utmSource})`);
  return parts.length ? parts.join(' ') : null;
}

const has = (events: PathEvent[], name: string, prop?: [string, string]) =>
  events.some((e) => e.name === name && (!prop || e.props[prop[0]] === prop[1]));
const first = (events: PathEvent[], name: string) => events.find((e) => e.name === name);
const last = (events: PathEvent[], names: string[]) =>
  [...events].reverse().find((e) => names.includes(e.name));

function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? 'a minute' : `${m} minutes`;
  const h = Math.round(m / 60);
  return h === 1 ? 'an hour' : `${h} hours`;
}

/** How far the account got and where it stopped, from its events. */
export function pathOf(
  a: Pick<PathAccount, 'createdAt' | 'emailVerifiedAt' | 'lastSeenAt'>,
  events: PathEvent[],
  recordedSince: Date | null,
): {
  stage: Stage;
  label: string;
  tone: 'done' | 'going' | 'none';
  stoppedAt: string | null;
  picked: boolean;
  firstResult: boolean;
  cameBack: boolean;
  recorded: boolean;
} {
  const recorded = !recordedSince || a.createdAt >= recordedSince;
  const pick = last(events, ['start_picked']);
  const monitor = has(events, 'monitor_created');
  const check = last(events, ['first_check_result']);
  const agent = has(events, 'agent_first_heartbeat');
  const installSeen = first(events, 'install_page_seen');
  const copied = has(events, 'install_command_copied');
  const clusterMade = has(events, 'cluster_created');
  const verified = !!a.emailVerifiedAt || has(events, 'email_verified');
  const cameBack = has(events, 'returned');
  const firstResult = agent || !!check;
  const picked = !!pick || monitor || clusterMade || !!installSeen;

  let stage = 'signed_up' as Stage;
  const reach = (s: Stage) => {
    if (STAGE_ORDER.indexOf(s) > STAGE_ORDER.indexOf(stage)) stage = s;
  };
  if (verified) reach('verified');
  if (picked) reach('picked');
  if (installSeen || clusterMade) reach('install_page');
  if (copied) reach('copied');
  if (monitor) reach('first_monitor');
  if (check) reach('first_result');
  if (agent) reach('agent_connected');
  const labels: Record<Stage, string> = {
    signed_up: 'Signed up',
    verified: 'Verified email',
    picked: pick ? (START_BADGE[pick.props.start ?? ''] ?? 'Picked a start') : 'Picked a start',
    install_page: 'Install page',
    copied: 'Copied the command',
    first_monitor: 'First monitor',
    first_result: check?.props.result === 'down' ? 'First check failed' : 'First result',
    agent_connected: 'Agent connected',
  };
  const tone =
    stage === 'agent_connected' || (stage === 'first_result' && check?.props.result !== 'down')
      ? 'done'
      : stage === 'install_page' || stage === 'copied' || stage === 'first_monitor'
        ? 'going'
        : 'none';

  const stoppedAt = ((): string | null => {
    if (!recorded && events.length === 0) return 'No path recorded';
    if (!verified) return "Didn't verify the email";
    if (firstResult) {
      if (check?.props.result === 'down' && !agent) return 'Its first check failed';
      return cameBack ? null : "Got a first result, hasn't been back";
    }
    if (monitor) return 'Added an address, no check came back';
    const start = pick?.props.start;
    if (start === 'website') return "Picked a website, didn't add an address";
    if (start === 'demo') return 'Went to the live demo';
    if (installSeen || clusterMade || start === 'kubernetes' || start === 'servers') {
      if (!installSeen && !clusterMade) return 'Picked a start, never saw the command';
      // How long the page stayed open isn't known (a session's last-seen time is refreshed
      // once an hour): no duration is claimed.
      if (!copied) return "Didn't copy the command";
      if (has(events, 'reminder_requested')) return 'Asked for a reminder, nothing connected';
      if (has(events, 'steps_emailed', ['to', 'other'])) {
        return 'Emailed the steps to someone, nothing connected';
      }
      if (has(events, 'not_connected_shown') || has(events, 'onboarding_troubleshooting_shown')) {
        return 'Waited 2 minutes, nothing connected';
      }
      return 'Copied the command, nothing connected';
    }
    if (start === 'later') return 'Chose to set it up later';
    if (has(events, 'pro_step_seen') && !has(events, 'pro_paid') && !has(events, 'pro_not_now')) {
      return has(events, 'checkout_opened')
        ? "Opened the payment page, didn't pay"
        : 'Chose Pro, stopped at "How many servers?"';
    }
    const seen = first(events, 'welcome_seen') ?? first(events, 'get_started_seen');
    if (seen) {
      // A stay is only told when it is known: the last time the person was there (the
      // session's coarse last-seen, or a later step of their own) well after the page.
      const stayed = lastHere(a, events) - seen.ts.getTime();
      return stayed > 90_000
        ? `Looked around for ${duration(stayed)}, picked nothing`
        : 'Looked around, picked nothing';
    }
    if (!recorded) return 'No path recorded';
    return 'Never saw onboarding';
  })();

  return {
    stage,
    label: labels[stage],
    tone,
    stoppedAt,
    picked,
    firstResult,
    cameBack,
    recorded,
  };
}

const EMAIL_LABEL: Record<string, string> = {
  welcome: 'Welcome',
  no_data: 'Need help installing?',
  nothing_yet: "You haven't added anything yet",
  first_alert: 'Your first alert, explained',
  day3_tips: 'Three things to try',
  near_limit: 'Close to the Free node limit',
  beta_notice: 'Billing starts in 14 days',
  steps: 'The install steps',
  reminder: 'The reminder',
};
const MARKER_LABEL: Record<string, string> = {
  'welcome-email': 'the welcome email',
  'nothing-yet-email': '"You haven\'t added anything yet"',
  'reminder-email': 'the reminder',
  'steps-email': 'the install steps',
};

type Entry = Static<typeof TimelineEntry>;

/** The account's timeline: its events with times, and the emails sent. */
/** Steps that happen without the person there: never their "Left". */
const SYSTEM_STEPS = new Set([
  'first_check_result',
  'agent_first_heartbeat',
  'first_metrics_received',
  'first_alert_sent',
  'email_sent',
  'mcp_first_call',
]);

/** When the person was last there: the session's last-seen time or their own last step. */
function lastHere(a: Pick<PathAccount, 'lastSeenAt'>, events: PathEvent[]): number {
  const own = events
    .filter((e) => !SYSTEM_STEPS.has(e.name))
    .reduce((m, e) => Math.max(m, e.ts.getTime()), 0);
  return Math.max(a.lastSeenAt?.getTime() ?? 0, own);
}

export function timelineOf(
  a: PathAccount,
  events: PathEvent[],
  emails: PathEmail[],
  path: ReturnType<typeof pathOf>,
): Entry[] {
  const out: (Entry & { t: number })[] = [];
  const add = (at: Date | null, label: string, detail: string | null, tone: Entry['tone']) =>
    out.push({ at: at?.toISOString() ?? null, label, detail, tone, t: at?.getTime() ?? Infinity });
  const signUp = a.createdAt.getTime();
  add(
    a.createdAt,
    'Signed up',
    (() => {
      const s = fullSource(a.signupSource);
      const how = a.signupSource?.method;
      const by = how === 'github' ? 'with GitHub' : how === 'google' ? 'with Google' : null;
      return [s ? `Came from ${s}` : 'Came directly', by].filter(Boolean).join(', ');
    })(),
    'plain',
  );
  for (const e of events) {
    switch (e.name) {
      case 'email_verified':
        add(e.ts, 'Verified email', null, 'plain');
        break;
      case 'welcome_seen':
        add(e.ts, 'Saw onboarding', null, 'plain');
        break;
      case 'pro_step_seen':
        add(e.ts, 'Chose Pro: saw "How many servers?"', null, 'plain');
        break;
      case 'checkout_opened':
        add(
          e.ts,
          'Opened the payment page',
          e.props.interval === 'annual' ? 'Yearly' : 'Monthly',
          'strong',
        );
        break;
      case 'pro_paid':
        add(e.ts, 'Paid: Pro is on', null, 'strong');
        break;
      case 'pro_not_now':
        add(e.ts, 'Said "Not now, start free"', null, 'plain');
        break;
      case 'get_started_seen':
        add(e.ts, 'Opened Get started', null, 'plain');
        break;
      case 'start_picked':
        add(
          e.ts,
          `Picked ${START_LABEL[e.props.start ?? ''] ?? 'a start'}`,
          `${duration(e.ts.getTime() - signUp)} after signing up`,
          'plain',
        );
        break;
      case 'install_page_seen':
        add(
          e.ts,
          'Saw the install page',
          e.props.kind === 'kubernetes' ? 'Kubernetes' : 'Linux servers',
          'plain',
        );
        break;
      case 'cluster_created':
        add(e.ts, e.props.kind === 'kubernetes' ? 'Made a cluster' : 'Made a fleet', null, 'plain');
        break;
      case 'install_command_copied':
        add(e.ts, 'Copied the install command', e.props.method ?? null, 'strong');
        break;
      case 'script_link_opened':
        add(e.ts, 'Opened the install script', null, 'plain');
        break;
      case 'not_connected_shown':
      case 'onboarding_troubleshooting_shown':
        add(
          e.ts,
          '"Not connected after 2 minutes" shown',
          path.firstResult ? null : 'No agent ever reported',
          'warn',
        );
        break;
      case 'steps_emailed':
        add(
          e.ts,
          e.props.to === 'other'
            ? 'Emailed the steps to someone'
            : 'Emailed the steps to themselves',
          null,
          'plain',
        );
        break;
      case 'reminder_requested':
        add(e.ts, 'Asked for a reminder tomorrow', null, 'plain');
        break;
      case 'monitor_created':
        add(e.ts, 'Added a website or an API', e.props.kind ?? null, 'strong');
        break;
      case 'first_check_result':
        add(
          e.ts,
          e.props.result === 'down' ? 'First check: not answering' : 'First check: up',
          null,
          e.props.result === 'down' ? 'warn' : 'strong',
        );
        break;
      case 'agent_first_heartbeat':
        add(e.ts, 'Agent connected', null, 'strong');
        break;
      case 'alert_channel_connected':
        add(e.ts, 'Added an alert destination', null, 'plain');
        break;
      case 'email_link_followed':
        add(
          e.ts,
          `Followed the link in ${MARKER_LABEL[e.props.which ?? ''] ?? 'an email'}`,
          null,
          'plain',
        );
        break;
      case 'returned':
        add(e.ts, 'Came back', null, 'strong');
        break;
      default:
        break;
    }
  }
  // Left: when the person was last there. A session's last-seen time is only refreshed now and
  // then, so their own last step can be later: whichever is last (never a system step such as
  // a check's result or an agent connecting, which happen without them).
  const leftAt = lastHere(a, events);
  if (leftAt && !path.cameBack) add(new Date(leftAt), 'Left', null, 'plain');
  for (const m of emails) add(m.at, `Email sent: ${m.label}`, null, 'plain');
  out.sort((x, y) => x.t - y.t);
  if (!path.cameBack)
    out.push({ at: null, label: "Hasn't been back", detail: null, tone: 'bad', t: Infinity });
  return out.map((e) => ({ at: e.at, label: e.label, detail: e.detail, tone: e.tone }));
}

// ------------------------------------------------------------------ the routes

type InternalApp = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  TypeBoxTypeProvider
>;

export interface AdminPathsDeps {
  systemDb: Database;
  now: () => Date;
  staffEmails?: string[];
}

const REFUSING = new Set(BUILTIN_DISPOSABLE_DOMAINS);

/** What Paths and the Overview page read of the accounts (ADR-311, ADR-372). */
export function pathsReader({ systemDb, staffEmails }: Omit<AdminPathsDeps, 'now'>) {
  const staffDomains = new Set((staffEmails ?? []).map((e) => emailDomain(e)));
  const hiddenOf = (a: PathAccount) => {
    const domain = emailDomain(a.email);
    return (
      a.testAccount ||
      a.disposable ||
      isFlaggedDisposable(REFUSING, a.email) ||
      TEST_DOMAIN.test(domain) ||
      staffDomains.has(domain)
    );
  };

  const recordedSince = async (): Promise<Date | null> => {
    const r = await sql<{ run_on: Date }>`
      SELECT run_on FROM pgmigrations WHERE name = ${PATHS_MIGRATION}`.execute(systemDb);
    return r.rows[0]?.run_on ?? null;
  };

  /** New accounts: each Owner's first org, made in the window (or one user). */
  async function accounts(since: Date | null, userId?: string): Promise<PathAccount[]> {
    const r = await sql<{
      user_id: string;
      org_id: string;
      email: string;
      plan: string;
      created_at: Date;
      email_verified_at: Date | null;
      signup_source: Record<string, string> | null;
      disposable: boolean;
      test_account: boolean;
      last_seen_at: Date | null;
    }>`
      SELECT u.id AS user_id, m.org_id, u.email, o.plan, u.created_at, u.email_verified_at,
             u.signup_source, u.disposable, u.test_account,
             greatest(u.last_sign_in_at,
                      (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id)) AS last_seen_at
        FROM users u
        JOIN LATERAL (
          SELECT mm.org_id FROM memberships mm
           WHERE mm.user_id = u.id AND mm.role = 'owner'
           ORDER BY mm.created_at LIMIT 1
        ) m ON true
        JOIN orgs o ON o.id = m.org_id
       WHERE ${since ? sql`u.created_at >= ${since}` : sql`true`}
         AND ${userId ? sql`u.id = ${userId}` : sql`true`}
       ORDER BY u.created_at DESC
       LIMIT 1000`.execute(systemDb);
    return r.rows.map((x) => ({
      userId: x.user_id,
      orgId: x.org_id,
      email: x.email,
      plan: x.plan,
      createdAt: x.created_at,
      emailVerifiedAt: x.email_verified_at,
      signupSource: x.signup_source,
      disposable: x.disposable,
      testAccount: x.test_account,
      lastSeenAt: x.last_seen_at,
    }));
  }

  async function eventsOf(orgIds: string[]): Promise<Map<string, PathEvent[]>> {
    const by = new Map<string, PathEvent[]>();
    if (!orgIds.length) return by;
    const rows = await systemDb
      .selectFrom('funnel_events')
      .select(['org_id', 'user_id', 'name', 'props', 'ts'])
      .where('org_id', 'in', orgIds)
      .orderBy('ts')
      .execute();
    for (const r of rows) {
      const list = by.get(r.org_id) ?? [];
      list.push({
        name: r.name,
        props: (r.props ?? {}) as Record<string, string>,
        ts: r.ts,
        userId: r.user_id,
      });
      by.set(r.org_id, list);
    }
    return by;
  }

  async function emailsOf(userIds: string[]): Promise<Map<string, PathEmail[]>> {
    const by = new Map<string, PathEmail[]>();
    if (!userIds.length) return by;
    const [life, onboarding] = await Promise.all([
      systemDb
        .selectFrom('lifecycle_emails')
        .select(['user_id', 'kind', 'sent_at'])
        .where('user_id', 'in', userIds)
        .execute(),
      systemDb
        .selectFrom('onboarding_emails')
        .select(['user_id', 'kind', 'sent_at'])
        .where('user_id', 'in', userIds)
        .where('sent_at', 'is not', null)
        .execute(),
    ]);
    for (const r of [...life, ...onboarding]) {
      if (!r.user_id || !r.sent_at) continue;
      const list = by.get(r.user_id) ?? [];
      list.push({ at: r.sent_at, label: EMAIL_LABEL[r.kind] ?? r.kind });
      by.set(r.user_id, list);
    }
    return by;
  }

  return { accounts, eventsOf, emailsOf, hiddenOf, recordedSince };
}

export function adminPathRoutes(app: InternalApp, deps: AdminPathsDeps): void {
  const { systemDb, now } = deps;
  const { accounts, eventsOf, emailsOf, hiddenOf, recordedSince } = pathsReader(deps);

  app.get(
    '/internal/admin/paths',
    {
      schema: {
        summary:
          'Paths (ADR-311): how far each new account got and where it stopped, with five counters',
        querystring: Type.Object({
          days: Type.Optional(Type.Integer({ minimum: 1, maximum: 180, default: 30 })),
          /** Include test and throwaway-address accounts. */
          all: Type.Optional(Type.Boolean({ default: false })),
        }),
        response: {
          200: Type.Object({
            days: Type.Integer(),
            counters: Counters,
            /** Test and throwaway-address accounts in the window, hidden unless `all`. */
            hidden: Type.Integer(),
            /** When the path started being recorded (the release); null: unknown. */
            recordedSince: Nullable(Iso),
            rows: Type.Array(PathRow),
          }),
          400: ProblemSchema,
          401: ProblemSchema,
        },
      },
    },
    async (request) => {
      const days = request.query.days ?? 30;
      const all = request.query.all ?? false;
      const since = new Date(now().getTime() - days * DAY);
      const [list, recorded] = await Promise.all([accounts(since), recordedSince()]);
      const [events, emails] = await Promise.all([
        eventsOf([...new Set(list.map((a) => a.orgId))]),
        emailsOf(list.map((a) => a.userId)),
      ]);
      const counters = {
        signedUp: 0,
        verified: 0,
        picked: 0,
        firstResult: 0,
        cameBack: 0,
        proStep: 0,
        proOpened: 0,
        proPaid: 0,
        proNotNow: 0,
      };
      let hidden = 0;
      const rows: PathRow[] = [];
      for (const a of list) {
        const h = hiddenOf(a);
        if (h) hidden++;
        if (h && !all) continue;
        const ev = events.get(a.orgId) ?? [];
        const p = pathOf(a, ev, recorded);
        counters.signedUp++;
        if (a.emailVerifiedAt) counters.verified++;
        if (p.picked) counters.picked++;
        if (p.firstResult) counters.firstResult++;
        if (p.cameBack) counters.cameBack++;
        if (has(ev, 'pro_step_seen')) counters.proStep++;
        if (has(ev, 'checkout_opened')) counters.proOpened++;
        if (has(ev, 'pro_paid')) counters.proPaid++;
        if (has(ev, 'pro_not_now')) counters.proNotNow++;
        rows.push({
          userId: a.userId,
          orgId: a.orgId,
          email: a.email,
          plan: a.plan,
          createdAt: a.createdAt.toISOString(),
          source: sourceLabel(a.signupSource),
          gotTo: { stage: p.stage, label: p.label, tone: p.tone },
          stoppedAt: p.stoppedAt,
          lastSeenAt: a.lastSeenAt?.toISOString() ?? null,
          emails: emails.get(a.userId)?.length ?? 0,
          hidden: h,
          recorded: p.recorded,
        });
      }
      return {
        days,
        counters,
        hidden,
        recordedSince: recorded?.toISOString() ?? null,
        rows,
      };
    },
  );

  const Params = Type.Object({ id: Type.String({ maxLength: 64 }) });

  app.get(
    '/internal/admin/paths/:id',
    {
      schema: {
        summary: "Paths (ADR-311): one account's timeline, with the emails sent",
        params: Params,
        response: {
          200: Type.Object({
            row: PathRow,
            clusters: Type.Integer(),
            fleets: Type.Integer(),
            servers: Type.Integer(),
            monitors: Type.Integer(),
            disposable: Type.Boolean(),
            testAccount: Type.Boolean(),
            timeline: Type.Array(TimelineEntry),
          }),
          400: ProblemSchema,
          401: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id;
      if (!UUID.test(id)) return sendProblem(reply, 404, 'No such account');
      const [found] = await accounts(null, id);
      if (!found) return sendProblem(reply, 404, 'No such account');
      const recorded = await recordedSince();
      const ev = (await eventsOf([found.orgId])).get(found.orgId) ?? [];
      const mails = (await emailsOf([found.userId])).get(found.userId) ?? [];
      const p = pathOf(found, ev, recorded);
      const counts = await sql<{
        clusters: number;
        fleets: number;
        servers: number;
        monitors: number;
      }>`
        SELECT
          (SELECT count(*)::int FROM clusters WHERE org_id = ${found.orgId} AND kind = 'kubernetes') AS clusters,
          (SELECT count(*)::int FROM clusters WHERE org_id = ${found.orgId} AND kind <> 'kubernetes') AS fleets,
          (SELECT count(DISTINCT (a.cluster_id, a.node))::int FROM agent_instances a
             JOIN clusters c ON c.id = a.cluster_id
            WHERE a.org_id = ${found.orgId} AND c.kind <> 'kubernetes') AS servers,
          (SELECT count(*)::int FROM uptime_monitors WHERE org_id = ${found.orgId}) AS monitors
      `.execute(systemDb);
      const c = counts.rows[0]!;
      return {
        row: {
          userId: found.userId,
          orgId: found.orgId,
          email: found.email,
          plan: found.plan,
          createdAt: found.createdAt.toISOString(),
          source: sourceLabel(found.signupSource),
          gotTo: { stage: p.stage, label: p.label, tone: p.tone },
          stoppedAt: p.stoppedAt,
          lastSeenAt: found.lastSeenAt?.toISOString() ?? null,
          emails: mails.length,
          hidden: hiddenOf(found),
          recorded: p.recorded,
        },
        clusters: c.clusters,
        fleets: c.fleets,
        servers: c.servers,
        monitors: c.monitors,
        disposable: found.disposable || isFlaggedDisposable(REFUSING, found.email),
        testAccount: found.testAccount,
        timeline: timelineOf(found, ev, mails, p),
      };
    },
  );

  app.post(
    '/internal/admin/paths/:id/test-account',
    {
      schema: {
        summary: 'Paths (ADR-311): mark an account as a test account (hidden by default), or not',
        params: Params,
        body: Type.Object({ test: Type.Boolean() }, { additionalProperties: false }),
        response: {
          200: Type.Object({ testAccount: Type.Boolean() }),
          400: ProblemSchema,
          401: ProblemSchema,
          404: ProblemSchema,
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id;
      if (!UUID.test(id)) return sendProblem(reply, 404, 'No such account');
      const r = await systemDb
        .updateTable('users')
        .set({ test_account: request.body.test })
        .where('id', '=', id)
        .returning('test_account')
        .executeTakeFirst();
      if (!r) return sendProblem(reply, 404, 'No such account');
      request.log.info(
        { staff: request.staffEmail, userId: id, test: r.test_account },
        'paths: test account set',
      );
      return { testAccount: r.test_account };
    },
  );
}
