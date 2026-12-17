// SPDX-License-Identifier: AGPL-3.0-only
// Uptime (ADR-290): the pages' shapes and words. Its routes are Cloud's and the demo's only, so
// they are not in the generated API types; these follow backend/src/modules/uptime/routes.ts.
// Pure functions: an answer in, keys, values and token classes out.
import type { Causes } from '@watchlog/api-types';
import { headlineLine, say } from './causes';

export type MonitorKind = 'http' | 'keyword' | 'tcp' | 'ping';
export type MonitorState = 'waiting' | 'up' | 'slow' | 'down' | 'paused' | 'not_checked';
export type Bar = 'none' | 'unchecked' | 'up' | 'slow' | 'down';
export type ServedByKind =
  'workload' | 'service' | 'unit' | 'process' | 'container' | 'application';

export interface ServedBy {
  kind: ServedByKind;
  clusterId: string;
  clusterName: string;
  clusterKind: string;
  namespace?: string;
  workloadKind?: string;
  /** What to show: `shop/checkout-api`, `nginx.service`, an application's name. */
  name: string;
  host?: string;
  id?: string;
  source?: 'ingress' | 'traefik' | 'nginx';
  gone: boolean;
}

type Facts = Record<string, string | number | null>;

export interface UptimeWhy {
  state: 'likely' | 'possible';
  /** In English, times in UTC (the messages'); the pages word `headline`. */
  text: string;
  headline: { code: string; facts: Facts };
  /** GET /causes's subject, in `clusterId`. */
  subject: string;
  clusterId: string;
  chain: { code: string; facts: Facts; name: string; kind: string }[];
  at: number;
}

export interface Monitor {
  id: string;
  name: string;
  kind: MonitorKind;
  target: string;
  host: string;
  intervalS: number;
  timeoutS: number;
  downAfter: number;
  expectMin: number;
  expectMax: number;
  keyword: string | null;
  checker:
    | { kind: 'cloud' }
    | {
        kind: 'agent';
        clusterId: string | null;
        clusterName: string | null;
        clusterKind: string | null;
        host: string;
      };
  channelIds: string[];
  paused: { at: number; reason: 'person' | 'plan' | 'blocked' } | null;
  state: MonitorState;
  stateSince: number;
  error: { kind: string; text: string | null } | null;
  lastCheck: { at: number; ok: boolean; ms: number | null; status: number | null } | null;
  uptime30d: number | null;
  /** 48 half-hours, oldest first. */
  last24h: Bar[];
  usual: { p25: number; p50: number; p75: number } | null;
  certificate: {
    notAfter: number;
    daysLeft: number;
    issuer: string;
    names: string[];
    chain: string;
    nameMismatch: boolean;
  } | null;
  createdAt: number;
  servedBy: ServedBy | null;
  why: UptimeWhy | null;
}

export interface MonitorList {
  monitors: Monitor[];
  limits: { monitors: number; minIntervalS: number } | null;
  cloudChecks: { ok: boolean; since: number | null; reason: 'network' | 'silent' | null };
  downgrade: { dueAt: number; monitorIds: string[] } | null;
  summary: {
    uptime30d: number | null;
    typicalMs: number | null;
    incidentsThisMonth: number;
    downNow: number;
    downSince: number | null;
  };
}

export interface Incident {
  id: string;
  kind: 'down' | 'slow';
  startedAt: number;
  endedAt: number | null;
  error: { kind: string; text: string | null } | null;
  why: UptimeWhy | null;
}

export interface Incidents {
  incidents: Incident[];
  last90d: Bar[];
  uptime90d: number | null;
}

export interface Checks {
  /**
   * [unix ms, ms or null]: null where a check got no answer. The response time leaves the
   * checker's own DNS lookup out (ADR-305).
   */
  points: (number | null)[][];
  /** The lookups on the same steps, worst of each; empty when the target has no name. */
  dns?: (number | null)[][];
  stepS: number;
}

/** What a try found (the check's own result). */
export interface TrialResult {
  ok: boolean;
  error_kind?: string;
  error?: string;
  status?: number;
  total_ms?: number;
  /** The response time the monitor's pages show: without the lookup (ADR-305). */
  response_ms?: number;
  dns_ms?: number;
  connect_ms?: number;
  tls_ms?: number;
  first_byte_ms?: number;
  keyword_found?: boolean;
  cert?: { notAfter?: number; names?: string[]; issuerOrg?: string; issuer?: string };
}

/** The body of POST and PATCH /uptime/monitors. */
export interface MonitorBody {
  name?: string;
  kind: MonitorKind;
  target: string;
  intervalS: number;
  downAfter?: number;
  keyword?: string;
  checker: { kind: 'cloud' } | { kind: 'agent'; clusterId: string; host: string };
  channelIds?: string[];
  servedBy?: ServedByBody | null;
}

export type ServedByBody = Pick<
  ServedBy,
  'kind' | 'clusterId' | 'namespace' | 'workloadKind' | 'host' | 'id' | 'source'
> & { name?: string };

export const INTERVALS = [60, 300, 900] as const;
export const DOWN_AFTER = [2, 3, 5] as const;
export const KINDS: MonitorKind[] = ['http', 'tcp', 'ping', 'keyword'];

/** A key and its values, for `t(key, values)`. */
export interface Words {
  key: string;
  values?: Record<string, unknown>;
}

export type Tone = 'ok' | 'warn' | 'crit' | 'muted';

export const STATE_TONE: Record<MonitorState, Tone> = {
  up: 'ok',
  slow: 'warn',
  down: 'crit',
  waiting: 'muted',
  paused: 'muted',
  not_checked: 'muted',
};

/** Text colour per tone (design tokens through Tailwind). */
export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-ok-text',
  warn: 'text-warning-text',
  crit: 'text-critical-text',
  muted: 'text-text-muted',
};

/** The round state mark's ring and fill. */
export const TONE_MARK: Record<Tone, string> = {
  ok: 'bg-ok/15 text-ok-text',
  warn: 'bg-warning/15 text-warning-text',
  crit: 'bg-critical/15 text-critical-text',
  muted: 'bg-surface-2 text-text-muted',
};

/** One bar of a strip. */
export const BAR_CLASS: Record<Bar, string> = {
  up: 'bg-ok',
  slow: 'bg-warning',
  down: 'bg-critical',
  unchecked: 'bg-border-strong',
  none: 'bg-surface-2',
};

/** "99.71%", "100%"; an em dash before anything was checked. */
export function percent(u: number | null): string {
  if (u === null) return '—';
  if (u >= 1) return '100%';
  // Never round a down period up to 100%.
  const p = Math.floor(u * 10_000) / 100;
  return `${p.toFixed(2)}%`;
}

/** "212 ms", "1.4 s". */
export function ms(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  if (v < 1000) return `${Math.round(v)} ms`;
  return `${(v / 1000).toFixed(v < 10_000 ? 1 : 0)} s`;
}

/** A length of time in its largest unit: "45 s", "6 min", "2 h 5 min", "3 d". */
export function duration(msLength: number): Words {
  const s = Math.max(0, Math.round(msLength / 1000));
  if (s < 60) return { key: 'uptime.duration.s', values: { n: s } };
  const m = Math.floor(s / 60);
  if (m < 60) return { key: 'uptime.duration.min', values: { n: m } };
  const h = Math.floor(m / 60);
  if (h < 48) return { key: 'uptime.duration.h', values: { h, m: m % 60 } };
  return { key: 'uptime.duration.d', values: { n: Math.floor(h / 24) } };
}

/** "HTTPS", "HTTP", "TCP port", "Ping", "Keyword". */
export function kindWords(m: Pick<Monitor, 'kind' | 'target'>): Words {
  if (m.kind === 'http') {
    return { key: m.target.startsWith('http://') ? 'uptime.kind.httpPlain' : 'uptime.kind.https' };
  }
  return { key: `uptime.kind.${m.kind}` };
}

/** "every 1 min", "every 5 min", "every 15 min". */
export const every = (s: number): Words => ({
  key: 'uptime.every',
  values: { n: Math.round(s / 60) },
});

/** What checks it: WatchLog Cloud, an agent on a server, an agent in a cluster. */
export function checkerWords(m: Pick<Monitor, 'checker'>): Words {
  const c = m.checker;
  if (c.kind === 'cloud') return { key: 'uptime.checker.cloud' };
  if (c.host) return { key: 'uptime.checker.onHost', values: { host: c.host } };
  return { key: 'uptime.checker.inCluster', values: { cluster: c.clusterName ?? '—' } };
}

/** The list's response cell: the last check's time, or what failed. */
export function responseOf(m: Pick<Monitor, 'state' | 'error' | 'lastCheck'>): string {
  if (m.state === 'down' && m.error) return m.error.kind;
  return m.lastCheck?.ms != null ? ms(m.lastCheck.ms) : '—';
}

/**
 * The page's first sentence in three parts: how many are up, the down ones (shown red), and
 * its end ("and WatchLog knows why" when every down one has its Why).
 */
export function headline(monitors: Monitor[]): {
  count: Words;
  down: Words | null;
  end: Words | null;
} {
  const live = monitors.filter((m) => m.state !== 'paused');
  if (!live.length) return { count: { key: 'uptime.headline.none' }, down: null, end: null };
  const down = live.filter((m) => m.state === 'down');
  const up = live.filter((m) => m.state === 'up' || m.state === 'slow').length;
  if (!down.length) {
    return {
      count:
        up === live.length
          ? { key: 'uptime.headline.allUp', values: { n: live.length } }
          : { key: 'uptime.headline.someUp', values: { up, n: live.length } },
      down: null,
      end: null,
    };
  }
  return {
    count: { key: 'uptime.headline.someUp', values: { up, n: live.length } },
    down:
      down.length === 1
        ? { key: 'uptime.headline.oneDown', values: { name: down[0]!.name } }
        : { key: 'uptime.headline.manyDown', values: { n: down.length } },
    end: { key: down.every((m) => m.why) ? 'uptime.headline.knowsWhy' : 'uptime.headline.end' },
  };
}

/**
 * Whether a monitor belongs to this cluster or fleet: served from it, or checked by its agent.
 * The backend links a down monitor to a cluster's Problems and Alerts by the same rule.
 */
export function linkedTo(m: Pick<Monitor, 'servedBy' | 'checker'>, clusterId: string): boolean {
  return (
    m.servedBy?.clusterId === clusterId ||
    (m.checker.kind === 'agent' && m.checker.clusterId === clusterId)
  );
}

/** "prod › shop/checkout-api", "web-1 › nginx.service". */
export function servedByLine(s: Pick<ServedBy, 'clusterName' | 'name' | 'host' | 'kind'>): string {
  const where = s.host && s.kind !== 'application' ? `${s.clusterName} › ${s.host}` : s.clusterName;
  return `${where} › ${s.name}`;
}

/** A thing as the API takes it back: its display name becomes its own name again. */
export function servedByBody(s: ServedBy): ServedByBody {
  const name =
    s.kind === 'workload' || s.kind === 'service' ? s.name.split('/').slice(1).join('/') : s.name;
  return {
    kind: s.kind,
    clusterId: s.clusterId,
    ...(s.namespace !== undefined ? { namespace: s.namespace } : {}),
    ...(s.workloadKind !== undefined ? { workloadKind: s.workloadKind } : {}),
    ...(s.kind !== 'application' ? { name } : {}),
    ...(s.host !== undefined ? { host: s.host } : {}),
    ...(s.id !== undefined ? { id: s.id } : {}),
    ...(s.source ? { source: s.source } : {}),
  };
}

export const sameThing = (a: ServedBy | null, b: ServedBy | null) =>
  !!a &&
  !!b &&
  a.kind === b.kind &&
  a.clusterId === b.clusterId &&
  a.name === b.name &&
  (a.host ?? '') === (b.host ?? '') &&
  (a.id ?? '') === (b.id ?? '');

/** The host an address names, for the suggestions; '' when it names none yet. */
export function hostOf(kind: MonitorKind, target: string): string {
  const t = target.trim();
  if (!t) return '';
  if (kind === 'http' || kind === 'keyword') {
    try {
      return new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  if (kind === 'tcp') return t.replace(/^\[|\]?:\d+$/g, '').toLowerCase();
  return t.toLowerCase();
}

/** When a monitor could be checked: what `chartOf` needs to tell "no answer" from "no check". */
export interface ChartLife {
  /** When it was added (ms). */
  createdAt: number;
  /** How often it is checked (s): its first check comes within one interval. */
  intervalS: number;
  /** Paused since (ms); null while it runs. */
  pausedAt: number | null;
}

/**
 * The response-time chart's series: seconds, and the stretches with no answer. The chart
 * starts where the monitor does (nothing before it existed), and an empty point is "no
 * answer" only while it could be checked: not before its first check was due, not while
 * paused (1.15.0 drew a red hour before a new monitor existed).
 */
export function chartOf(
  c: Checks,
  life?: ChartLife,
): {
  points: (number | null)[][];
  gaps: { from: number; to: number }[];
} {
  const born = life ? life.createdAt / 1000 : -Infinity;
  // Each point closes its step: keep the one whose step holds the creation.
  const points = c.points
    .map(([t, v]) => [Math.round(t! / 1000), v === null ? null : v! / 1000])
    .filter(([t]) => t! > born);
  const firstDue = life ? born + life.intervalS : -Infinity;
  // Paused: nothing from the start of the step that holds the pause.
  let until = Infinity;
  if (life?.pausedAt != null) {
    const p = life.pausedAt / 1000;
    const holder = points.find(([t]) => t! >= p);
    until = holder ? holder[0]! - c.stepS : p;
  }
  const gaps: { from: number; to: number }[] = [];
  const push = (from: number, to: number) => {
    const a = Math.max(from, firstDue);
    const b = Math.min(to, until);
    if (b > a) gaps.push({ from: a, to: b });
  };
  let from: number | null = null;
  for (const [t, v] of points) {
    if (v === null && from === null) from = t! - c.stepS;
    if (v !== null && from !== null) {
      push(from, t! - c.stepS);
      from = null;
    }
  }
  if (from !== null && points.length) push(from, points[points.length - 1]![0]!);
  return { points, gaps };
}

/** Whether a monitor's form may be saved: an address, and an agent's cluster when checked there. */
export function canSave(b: MonitorBody): boolean {
  if (!b.target.trim()) return false;
  if (b.kind === 'keyword' && !b.keyword?.trim()) return false;
  if (b.checker.kind === 'agent' && !b.checker.clusterId) return false;
  return true;
}

type Translate = (key: string, values?: Record<string, unknown>, plural?: number) => string;

/**
 * A Why's headline, worded as Probable cause words it (causes.headline.<code>); the stored
 * sentence for a code this build has no words for (`has` is i18n's `te`).
 */
export function whyLine(
  w: Pick<UptimeWhy, 'headline' | 'text'>,
  t: Translate,
  has: (key: string) => boolean,
): string {
  const line = headlineLine({ headline: w.headline } as Pick<Causes, 'headline'>);
  if (line.key && !has(line.key)) return w.text;
  return say(t, line);
}

/** The public status page's settings (ADR-290, slice 3): GET /uptime/status-page. */
export interface StatusPageMonitor {
  id: string;
  publicName: string;
  /** The service's id in its public address (ADR-291); the API gives it, a save never sends it. */
  publicId?: string;
}
export interface StatusPage {
  slug: string;
  name: string;
  enabled: boolean;
  noindex: boolean;
  watchlogLine: boolean;
  /** Milliseconds on the list, the service pages and the JSON (ADR-291). */
  showResponseTimes: boolean;
  logo: { dataUrl: string; updatedAt: number } | null;
  monitors: StatusPageMonitor[];
  takenDown: boolean;
}
export interface StatusPageSettings {
  page: StatusPage | null;
  url: string | null;
  base: string | null;
  canRemoveWatchlogLine: boolean;
}
export type StatusPageBody = Omit<StatusPage, 'logo' | 'takenDown'>;

/** The slug's rule, as the API checks it (reserved words are the API's to refuse). */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** A slug suggested from a name: lowercase letters, digits and single hyphens. */
export function slugFrom(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** Moves the item at `from` by `by` places (−1 up, +1 down), within the list. */
export function moved<T>(list: readonly T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (to < 0 || to >= list.length) return [...list];
  const out = [...list];
  [out[from], out[to]] = [out[to]!, out[from]!];
  return out;
}

/** Why the form can't be saved yet, as an i18n key, or null. */
export function statusPageProblem(b: StatusPageBody): string | null {
  if (!b.name.trim()) return 'uptime.statusPage.problem.name';
  if (!SLUG_RE.test(b.slug)) return 'uptime.statusPage.problem.slug';
  if (b.monitors.some((m) => !m.publicName.trim())) return 'uptime.statusPage.problem.publicName';
  return null;
}
