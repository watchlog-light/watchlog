// SPDX-License-Identifier: AGPL-3.0-only
// Alert messages (ADR-081, ADR-095): what, why, where, since when and a link, readable
// on a phone, with the same words as the web. One renderer builds the parts; each
// channel lays them out.
import { counted } from '@watchlog/cause-words';
import { MAX_ITEMS, type MessageItem, type MessagePayload } from './outbox.js';
import { alertText, egressMembers, membersLine } from './text.js';
import { ANOMALY_RULE_KEY } from '../anomaly/exclusion.js';
import { BREAK_IN_RULE } from '../security/alerts.js';

export interface RenderedItem {
  /** "payments-api is crash-looping" */
  title: string;
  /** "last exit: Error (code 1) · 9 restarts" */
  why: string | null;
  /** Names from outside in the title and why (an egress destination): code in the channels. */
  code?: string[];
  /** "wl-test/web (Deployment)", "node worker-1", "host-1/redis". */
  where: string;
  /** "wl-test/web (Deployment) · cluster prod · since 12:04 UTC (5 min)" */
  context: string;
  /**
   * The likely cause it had when it fired (ADR-157): "Likely cause: web fails because api was
   * scaled to 0: nothing answers its calls." on a firing message, "Was likely: …" on the
   * resolve; null without one.
   */
  cause: string | null;
  link: string | null;
  /** The button's words when it opens `link` and not the alert's page: "Open Security". */
  opens?: string;
  /** The alert's own page: "Open the alert" (quiet alerts), with `m=`. */
  alertLink: string | null;
  /** `/alerts/<id>?expected=1&m=…` when an expectation is possible, else null. */
  expectedLink: string | null;
  /** An egress alert's destination: "203.0.113.0/24, port 80 · no DNS name behind it". */
  destination: string | null;
  /** "Expected? Mark it once, and this rule stays quiet for these process groups and …". */
  expectedNote: string | null;
  /** The chat's place line: "acme-fleet · since 22:03 UTC", after the thing when the title lacks it. */
  place: string;
}

export interface RenderedMessage {
  /** "🔴 CRITICAL · payments-api is crash-looping"; a batch names the rule and the count. */
  title: string;
  /**
   * "[Critical] payments-api is crash-looping in prod" (ADR-220): the tag, then the thing and
   * the place; a resolve keeps the stem ("[Resolved] …"), so its email threads under it.
   */
  subject: string;
  /** True when the message is about one alert, whose title is then the headline. */
  single: boolean;
  items: RenderedItem[];
  /** "and 3 more" when the message lists only the first MAX_ITEMS. */
  more: string | null;
  /** The alerts page for this rule and cluster (the "and N more" link). */
  alertsLink: string | null;
  /** Plain text: title, lines, links. */
  text: string;
  /** "Warning · firing", "Warning · still firing · only reminder", "Resolved". */
  badge: string;
  /** What happens next (quiet alerts): the email's box; null without a reminder policy. */
  next: string | null;
  /** The chat's short line: "Next: one reminder in 24 hours, then the weekly summary." */
  nextShort: string | null;
  /** A quiet-alerts message (its payload has a reminder policy): the chat's new layout. */
  quiet: boolean;
}

export interface RenderOptions {
  /** The notification row's id: every link carries it as `m=` (opened from a message). */
  m?: string;
}

/** Adds `m=<notification id>` to a dashboard link. */
export function withM(url: string | null, m: string | undefined): string | null {
  if (!url || !m) return url;
  const hash = url.indexOf('#');
  const head = hash >= 0 ? url.slice(0, hash) : url;
  const tail = hash >= 0 ? url.slice(hash) : '';
  return `${head}${head.includes('?') ? '&' : '?'}m=${encodeURIComponent(m)}${tail}`;
}

/** A sentence's first letter, big, unless a name begins it: "deploy on web-1", never "Deploy". */
export const begin = (s: string, code: string[] = []): string =>
  !s || code.some((c) => c !== '' && s.startsWith(c)) ? s : s[0]!.toUpperCase() + s.slice(1);

const trimBase = (b: string) => b.replace(/\/+$/, '');

/** "4 hours", "24 hours", "1 hour", "30 minutes". */
export function everyWords(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  if (min % 60 !== 0) return `${min} minutes`;
  const h = min / 60;
  return counted(h, 'hour');
}

/** Security's rule (ADR-352): it never reminds, it tells what is new. */
export const onlyNews = (p: { rule: { key: string | null } }) => p.rule.key === BREAK_IN_RULE;

/**
 * What happens next (quiet alerts), by the rule's effective reminder policy: the email's box
 * and the chat's short line. Null on a resolve, a flap, a test or without a policy.
 */
export function nextWords(
  p: MessagePayload,
  expectable: boolean,
): { text: string; short: string } | null {
  const r = p.reminder;
  if (!r || (p.kind !== 'firing' && p.kind !== 'escalated' && p.kind !== 'renotify')) return null;
  if (onlyNews(p)) {
    return {
      text: 'No reminders. You get one more message if something new is found, and one when it is over.',
      short: 'Next: a message only if something new is found, and one when it is over.',
    };
  }
  const every = everyWords(r.everySeconds);
  const resolves = 'You get one message when it resolves.';
  if (p.kind === 'renotify') {
    if (p.onlyReminder || r.policy !== 'repeat') {
      return {
        text: expectable
          ? 'No more messages about this alert. It stays in your weekly summary until it resolves or you mark it expected. If it gets worse (a new destination, or a critical rule), you are told at once.'
          : 'No more messages about this alert. It stays in your weekly summary until it resolves. If it turns critical, you are told at once.',
        short: 'Next: no more reminders; it stays in the weekly summary.',
      };
    }
    return {
      text: `Another reminder in ${every} if it is still firing. ${resolves}`,
      short: `Next: another reminder in ${every} until it resolves.`,
    };
  }
  if (r.policy === 'once') {
    return {
      text: `One reminder in ${every} if it is still firing. After that it is listed in your weekly summary, with no more messages of its own. ${resolves}`,
      short: `Next: one reminder in ${every}, then the weekly summary.`,
    };
  }
  if (r.policy === 'never') {
    return {
      text: `No reminders. While it is firing it is listed in your weekly summary, with no messages of its own. ${resolves}`,
      short: 'Next: no reminders; it is listed in the weekly summary.',
    };
  }
  return {
    text: `${p.severity === 'critical' ? 'A critical alert is never held for the weekly summary: a' : 'A'} reminder every ${every} while it is still firing. ${resolves}`,
    short: `Next: a reminder every ${every} until it resolves.`,
  };
}

/** "Warning · firing" and the others: the email's badge, the chat's first line. */
export function badgeWords(p: {
  kind: string;
  severity: string;
  onlyReminder?: true;
  rule: { key: string | null };
}): string {
  const sev = p.severity === 'critical' ? 'Critical' : 'Warning';
  if (p.kind === 'renotify' && onlyNews(p)) return `${sev} · something new`;
  switch (p.kind) {
    case 'firing':
      return `${sev} · firing`;
    case 'escalated':
      return `${sev} · escalated`;
    case 'renotify':
      return p.onlyReminder ? `${sev} · still firing · only reminder` : `${sev} · still firing`;
    case 'flapping':
      return `${sev} · flapping`;
    case 'resolved':
      return 'Resolved';
    case 'summary':
      return 'Weekly summary';
    default:
      return 'Test';
  }
}

/** A singular noun for one egress source: "process group", "service", "workload". */
function sourceNoun(l: Record<string, string>): string {
  return egressMembers({ members: [{ labels: l }], memberCount: 1 }).noun;
}

const HEADER: Record<MessagePayload['kind'], (sev: string) => string> = {
  firing: (s) => `${s === 'critical' ? '🔴' : '🟠'} ${s.toUpperCase()}`,
  escalated: (s) => `${s === 'critical' ? '🔴' : '🟠'} ${s.toUpperCase()} (escalated)`,
  renotify: (s) => `${s === 'critical' ? '🔴' : '🟠'} STILL ${s.toUpperCase()}`,
  flapping: () => '⚠️ FLAPPING',
  resolved: () => '✅ RESOLVED',
  test: () => '🧪 TEST',
};

const header = (p: MessagePayload): string =>
  p.kind === 'renotify' && onlyNews(p)
    ? `${p.severity === 'critical' ? '🔴' : '🟠'} SOMETHING NEW`
    : HEADER[p.kind](p.severity);

/** The words in front of the cause's line (ADR-148): when it fires, and on the resolve. */
export const CAUSE_LIKELY = 'Likely cause:';
export const CAUSE_WAS = 'Was likely:';

function hhmm(iso: string): string {
  return `${iso.slice(11, 16)} UTC`;
}

export function duration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

const SERVICE_NAMES: Record<string, string> = {
  redis: 'Redis',
  postgres: 'PostgreSQL',
  nginx: 'Nginx',
  rabbitmq: 'RabbitMQ',
  mysql: 'MySQL',
  mongodb: 'MongoDB',
  traefik: 'Traefik',
  kafka: 'Kafka',
  'php-fpm': 'PHP-FPM',
  elasticsearch: 'Elasticsearch',
};

/**
 * A server's systemd service or process group named the way flow series name it: `workload`
 * with `workload_kind` "Service" or "ProcessGroup" and no namespace (a failed-connections
 * alert's source, ADR-208). Read as `unit` or `group`, so it is never taken for a Kubernetes
 * workload ("undefined/demo-load.service").
 */
export function serverWorkloadLabels(l: Record<string, string>): Record<string, string> {
  if (!l.workload || l.namespace || l.unit || l.group) return l;
  const { workload, workload_kind: kind, ...rest } = l;
  if (kind === 'Service') return { ...rest, unit: workload };
  if (kind === 'ProcessGroup' || kind === 'Process') return { ...rest, group: workload };
  return l;
}

export function where(labels: Record<string, string>, details?: Record<string, unknown>): string {
  // A merged Raw IP egress alert (quiet alerts): the server or namespace and its members.
  const g = details ? egressMembers(details) : null;
  if (g && g.count > 1) {
    const place = labels.namespace
      ? `namespace ${labels.namespace}`
      : (labels.node ?? labels.compose_project ?? '');
    return `${place ? `${place} › ` : ''}${membersLine(g)} (${g.noun})`;
  }
  const l = serverWorkloadLabels(labels);
  // A network device and its port (ADR-233).
  if (l.device_id) return l.port ? `${l.device} · ${l.port}` : (l.device ?? l.device_id);
  if (l.service_name)
    return `${SERVICE_NAMES[l.service_type ?? ''] ?? l.service_type ?? 'service'} ${l.service_name}`;
  if (l.pvc) return `${l.namespace}/${l.pvc} (PVC)`;
  if (l.workload) {
    const base = `${l.namespace}/${l.workload} (${l.workload_kind})`;
    return l.container && !l.pod ? `${base} · ${l.container}` : base;
  }
  // A pod metric's rule: the pod, never "node" (ADR-229).
  if (l.pod && l.namespace) return `${l.namespace}/${l.pod} (Pod)`;
  if (l.agent) return `${l.agent === 'cluster' ? 'cluster-agent' : 'agent'} on ${l.node}`;
  if (l.compose_service) return `${l.compose_project}/${l.compose_service} (Compose service)`;
  // A Docker edge's alert names its container but not the host.
  if (l.container) return l.node ? `${l.node}/${l.container}` : l.container;
  if (l.mount) return `${l.node} ${l.mount}`;
  // A server's systemd service or process group (ADR-208).
  if (l.group && l.node) return `${l.node} › ${l.group} (process group)`;
  if (l.unit && l.node) return `${l.node} › ${l.unit}`;
  // A unit or group whose server isn't known (an alert from before 1.0.0): its name alone.
  if (l.group) return `${l.group} (process group)`;
  if (l.unit) return l.unit;
  if (l.node) return l.condition ? `node ${l.node} (${l.condition})` : `node ${l.node}`;
  if (l.namespace) return `namespace ${l.namespace}`;
  return Object.values(l).join(' ');
}

export type SubjectKind =
  | 'service'
  | 'pvc'
  | 'workload'
  | 'pod'
  | 'agent'
  | 'compose-service'
  | 'container'
  | 'unit'
  | 'process-group'
  | 'node'
  | 'namespace'
  | 'device'
  | 'cluster';

/**
 * What an alert is about, for MCP and the API (ADR-229): its kind, the product of a monitored
 * service ("Traefik"), the workload kind, and a name. Sentences are built by `where`.
 */
export function alertSubject(labels: Record<string, string>): {
  kind: SubjectKind;
  name: string;
  type?: string;
} {
  const l = serverWorkloadLabels(labels);
  if (l.device_id) {
    return { kind: 'device', name: l.port ? `${l.device}/${l.port}` : (l.device ?? '') };
  }
  if (l.service_name) {
    return {
      kind: 'service',
      name: l.service_name,
      type: SERVICE_NAMES[l.service_type ?? ''] ?? l.service_type,
    };
  }
  if (l.pvc) return { kind: 'pvc', name: `${l.namespace}/${l.pvc}` };
  if (l.workload)
    return { kind: 'workload', name: `${l.namespace}/${l.workload}`, type: l.workload_kind };
  if (l.pod && l.namespace) return { kind: 'pod', name: `${l.namespace}/${l.pod}` };
  if (l.agent) return { kind: 'agent', name: l.node ?? l.agent };
  if (l.compose_service)
    return { kind: 'compose-service', name: `${l.compose_project}/${l.compose_service}` };
  if (l.container)
    return { kind: 'container', name: l.node ? `${l.node}/${l.container}` : l.container };
  if (l.group) return { kind: 'process-group', name: l.node ? `${l.node}/${l.group}` : l.group };
  if (l.unit) return { kind: 'unit', name: l.node ? `${l.node}/${l.unit}` : l.unit };
  if (l.node) return { kind: 'node', name: l.node };
  if (l.namespace) return { kind: 'namespace', name: l.namespace };
  return { kind: 'cluster', name: '' };
}

function link(
  base: string | undefined,
  item: MessageItem,
  cluster: MessagePayload['cluster'],
  ruleKey: string | null = null,
): string | null {
  if (!base) return null;
  const l = item.labels;
  // An anomaly alert: its own page, the series against its usual band (ADR-200).
  if (ruleKey === ANOMALY_RULE_KEY && item.alertId) {
    return `${base.replace(/\/+$/, '')}/alerts/${encodeURIComponent(item.alertId)}`;
  }
  // Security's (ADR-352): the Security page, which has every sign and what helps.
  if (ruleKey === BREAK_IN_RULE && cluster.id !== null) {
    return `${base.replace(/\/+$/, '')}/security?cluster=${encodeURIComponent(cluster.id)}`;
  }
  // An uptime monitor's alert (ADR-290): the monitor's page. It has no cluster.
  if (l.monitor_id) return `${base.replace(/\/+$/, '')}/uptime/${encodeURIComponent(l.monitor_id)}`;
  if (cluster.id === null) return `${base.replace(/\/+$/, '')}/alerts`;
  const q = `?cluster=${encodeURIComponent(cluster.id)}`;
  const e = encodeURIComponent;
  let path: string;
  // An egress alert: the Egress page, filtered to its source and destination (ADR-187).
  if (l.destination) return egressLink(base, l, cluster.id);
  // A network device's alert: its page (ADR-233).
  if (l.device_id) return `${base.replace(/\/+$/, '')}/network/devices/${e(l.device_id)}`;
  // Certificates and scheduled jobs have their own pages since 0.13.0, searched by name.
  if (ruleKey?.startsWith('cert.') || ruleKey?.startsWith('job.')) {
    const page = ruleKey.startsWith('cert.') ? 'certificates' : 'scheduled-jobs';
    const name = l.certificate ?? l.workload ?? l.job ?? '';
    return `${base.replace(/\/+$/, '')}/${page}${q}${name ? `&q=${e(name)}` : ''}`;
  }
  if (l.service) path = `/applications/${e(l.service)}`;
  else if (l.pod) path = `/pods/${e(l.namespace!)}/${e(l.pod)}`;
  else if (l.workload || l.pvc) path = `/workloads${q}&ns=${e(l.namespace!)}`;
  else if (cluster.kind === 'server' && l.container)
    path = l.node ? `/docker/hosts/${e(l.node)}/containers/${e(l.container)}` : '/containers';
  else if (cluster.kind === 'server' && l.node) path = `/docker/hosts/${e(l.node)}`;
  else if (l.node && l.agent !== 'cluster') path = `/nodes/${e(l.node)}`;
  else path = '/';
  return `${base.replace(/\/+$/, '')}${path}${path.includes('?') ? '' : q}`;
}

/** The Egress page for one source and destination, in the page's own query words. */
export function egressLink(base: string, l: Record<string, string>, clusterId: string): string {
  const q = new URLSearchParams({ cluster: clusterId });
  if (l.workload) {
    q.set('namespace', l.namespace ?? '');
    q.set('kind', l.workload_kind ?? '');
    q.set('workload', l.workload);
  } else if (l.compose_service) {
    q.set('project', l.compose_project ?? '');
    q.set('service', l.compose_service);
  } else if (l.image) {
    // One-off containers or Jobs, joined by their image (ADR-368).
    if (l.namespace) q.set('namespace', l.namespace);
    q.set('image', l.image);
  } else {
    if (l.node) q.set('host', l.node);
    if (l.container) q.set('container', l.container);
  }
  q.set('q', l.destination ?? '');
  return `${base.replace(/\/+$/, '')}/egress?${q.toString()}`;
}

export function renderMessage(
  p: MessagePayload,
  publicUrl?: string,
  opts: RenderOptions = {},
): RenderedMessage {
  const at = Date.parse(p.at);
  const m = opts.m;
  const items = p.items.map((it): RenderedItem => {
    const text = alertText({
      ruleKey: p.rule.key,
      ruleName: p.rule.name,
      metric: p.rule.metric ?? null,
      labels: it.labels,
      details: it.details,
      cluster: p.cluster,
      now: at,
    });
    const w = where(it.labels, it.details);
    const when =
      p.kind === 'resolved' && it.resolvedAt
        ? `after ${duration(Date.parse(it.resolvedAt) - Date.parse(it.firedAt ?? it.startedAt))}`
        : `since ${hhmm(it.startedAt)} (${duration(at - Date.parse(it.startedAt))})`;
    const lc = it.likelyCause?.text;
    return {
      ...text,
      cause:
        lc && p.kind !== 'flapping' && p.kind !== 'test'
          ? `${p.kind === 'resolved' ? CAUSE_WAS : CAUSE_LIKELY} ${lc}`
          : null,
      where: w,
      // An organisation's own alert (Uptime, ADR-290) has no cluster: "Uptime".
      context: [w, p.cluster.id === null ? p.cluster.name : `cluster ${p.cluster.name}`, when]
        .filter(Boolean)
        .join(' · '),
      link: withM(link(publicUrl, it, p.cluster, p.rule.key), m),
      ...(onlyNews(p) ? { opens: 'Open Security' } : {}),
      ...quietParts(p, it, publicUrl, m),
      place: [
        egressMembers(it.details).count > 1 ? null : w,
        p.cluster.name,
        p.kind === 'resolved' && it.resolvedAt ? when : `since ${hhmm(it.startedAt)}`,
      ]
        .filter(Boolean)
        .join(' · '),
    };
  });
  const single = p.total === 1 && items.length === 1;
  const headline = single ? items[0]!.title : `${p.rule.name} (${p.total})`;
  const title = `${header(p)} · ${headline}`;
  const rest = p.total - Math.min(p.items.length, MAX_ITEMS);
  const more = rest > 0 ? `and ${rest} more` : null;
  const alertsLink = publicUrl
    ? withM(
        `${trimBase(publicUrl)}/alerts?rule=${encodeURIComponent(p.rule.id)}${p.cluster.id === null ? '' : `&cluster=${encodeURIComponent(p.cluster.id)}`}`,
        m,
      )
    : null;
  const subject = `[${subjectTag(p)}] ${subjectStem(p, single ? items[0]!.title : null)}`;
  const lines = [title];
  for (const it of items) {
    lines.push('');
    if (!single) lines.push(it.title);
    if (it.why) lines.push(it.why);
    lines.push(it.context);
    if (it.cause) lines.push(it.cause);
    if (it.link) lines.push(it.link);
  }
  if (more) lines.push('', alertsLink ? `${more}: ${alertsLink}` : more);
  const next = single ? nextWords(p, items[0]!.expectedLink !== null) : null;
  if (next) lines.push('', next.short);
  return {
    title,
    subject,
    single,
    items,
    more,
    alertsLink,
    text: lines.join('\n'),
    badge: badgeWords(p),
    next: next?.text ?? null,
    nextShort: next?.short ?? null,
    quiet: !!p.reminder,
  };
}

/** The quiet-alerts parts of one item: its page, "It's expected", the destination. */
function quietParts(
  p: MessagePayload,
  it: MessageItem,
  publicUrl: string | undefined,
  m: string | undefined,
): Pick<RenderedItem, 'alertLink' | 'expectedLink' | 'destination' | 'expectedNote'> {
  const real = p.kind !== 'test' && it.alertId && it.alertId !== 'test';
  const page =
    publicUrl && real ? `${trimBase(publicUrl)}/alerts/${encodeURIComponent(it.alertId)}` : null;
  const expectable = !!it.expectable && p.kind !== 'resolved' && page !== null;
  const d = it.details;
  const dest =
    typeof d.destination === 'string' && d.destination ? d.destination : it.labels.destination;
  const port = typeof d.port === 'number' ? d.port : it.labels.port ? Number(it.labels.port) : null;
  let destination: string | null = null;
  if (dest && p.rule.key?.startsWith('egress.')) {
    destination = [
      port ? `${dest}, port ${port}` : dest,
      p.rule.key === 'egress.raw_ip' ? 'no DNS name behind it' : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  let expectedNote: string | null = null;
  if (expectable) {
    const g = egressMembers(d);
    const these = g.count > 1 ? `these ${g.noun}` : `this ${sourceNoun(it.labels)}`;
    expectedNote = `Expected? Mark it once, and this rule stays quiet for ${these} and this destination.`;
  }
  return {
    alertLink: withM(page, m),
    expectedLink: expectable ? withM(`${page}?expected=1`, m) : null,
    destination,
    expectedNote,
  };
}

/** "in prod" for a cluster, "on app-1" for a server's alert, "in acme-servers" otherwise. */
export function placeOf(item: MessageItem, cluster: MessagePayload['cluster'], title: string) {
  const node = item.labels.node;
  if (cluster.kind === 'server' && node && !title.includes(node)) return `on ${node}`;
  // An uptime monitor's alert: its title names the monitor; "in Uptime" adds nothing.
  if (cluster.id === null) return '';
  return `in ${cluster.name}`;
}

/** The subject's stem, the same for every message about one alert (so they thread). */
export function subjectStem(p: MessagePayload, singleTitle: string | null): string {
  if (p.kind === 'test') return `WatchLog alert channel for ${p.cluster.name}`;
  if (singleTitle === null) return `${p.rule.name}: ${p.total} alerts in ${p.cluster.name}`;
  return `${singleTitle} ${placeOf(p.items[0]!, p.cluster, singleTitle)}`.trimEnd();
}

/** [Critical], [Warning], [Resolved], [Flapping], [Test]. */
export function subjectTag(p: MessagePayload): string {
  if (p.kind === 'resolved') return 'Resolved';
  if (p.kind === 'test') return 'Test';
  if (p.kind === 'flapping') return 'Flapping';
  return p.severity === 'critical' ? 'Critical' : 'Warning';
}

/** The payload of a "send test" message (ADR-080). */
export function testPayload(
  cluster = { id: 'test', name: 'test', kind: 'kubernetes' },
): MessagePayload {
  const now = new Date().toISOString();
  return {
    version: 1,
    kind: 'test',
    severity: 'warning',
    rule: { id: 'test', key: null, name: 'WatchLog test message' },
    cluster,
    items: [
      {
        alertId: 'test',
        severity: 'warning',
        labels: { node: 'example' },
        details: { summary: 'This channel is connected. No action needed.' },
        startedAt: now,
        firedAt: now,
        resolvedAt: null,
      },
    ],
    total: 1,
    at: now,
  };
}

// ---------------------------------------------------------------- Weekly summary

/** The weekly summary's payload (quiet alerts; `notifications.kind = 'summary'`). */
export interface SummaryPayload {
  version: 1;
  kind: 'summary';
  org: { id: string; name: string };
  from: string;
  to: string;
  timeZone: string;
  fired: number;
  resolved: number;
  messagesSent: number;
  open: {
    alertId: string;
    title: string;
    why: string | null;
    severity: 'warning' | 'critical';
    firedAt: string;
    rule: { id: string; key: string | null; name: string };
    cluster: { id: string; name: string; kind: string };
    expectable?: boolean;
  }[];
  resolvedThisWeek: {
    alertId: string;
    title: string;
    firedAt: string;
    resolvedAt: string;
    cluster?: { id: string; name: string; kind: string } | null;
  }[];
}

export interface RenderedSummaryItem {
  alertId: string;
  severity: 'warning' | 'critical';
  title: string;
  why: string | null;
  /** "open 18 days" */
  age: string;
  link: string | null;
  /** "It's expected" (expectable) or "Silence": the second link. */
  second: { label: string; url: string } | null;
}

export interface RenderedSummary {
  subject: string;
  /** "2 alerts are still open in acme-fleet" */
  title: string;
  /** "30 Nov to 6 Dec: 3 alerts fired, 1 resolved, 2 are still open. You got 5 messages about them." */
  intro: string;
  open: RenderedSummaryItem[];
  /** "Disk on web-01 above 85%: fired on Tuesday, resolved after 3 hours." */
  resolved: string[];
  /** The Alerts page, with `m=`. */
  alertsLink: string | null;
  /** "Sent on Mondays at 09:00 (UTC) while a warning stays open. …" */
  footer: string;
  text: string;
}

const DAY_MONTH = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });

function days(ms: number): string {
  const d = Math.max(0, Math.floor(ms / 86_400_000));
  if (d >= 1) return counted(d, 'day');
  const h = Math.max(1, Math.round(ms / 3_600_000));
  return counted(h, 'hour');
}

/** The weekly summary's words (quiet alerts): what is still open, what resolved, the links. */
export function renderSummary(
  p: SummaryPayload,
  publicUrl?: string,
  opts: RenderOptions = {},
): RenderedSummary {
  const base = publicUrl ? trimBase(publicUrl) : null;
  const to = Date.parse(p.to);
  const n = p.open.length;
  const title =
    n === 0
      ? `No alerts are open in ${p.org.name}`
      : `${counted(n, 'alert is', 'alerts are')} still open in ${p.org.name}`;
  // "to" is the end of the week (exclusive): the last day shown is the day before.
  const lastDay = new Date(to - 1);
  const intro = `${DAY_MONTH.format(new Date(p.from))} to ${DAY_MONTH.format(lastDay)}: ${counted(p.fired, 'alert')} fired, ${p.resolved} resolved, ${counted(n, 'is', 'are')} still open. You got ${counted(p.messagesSent, 'message')} about them.`;
  const open = p.open.map((o): RenderedSummaryItem => {
    const page = base ? `${base}/alerts/${encodeURIComponent(o.alertId)}` : null;
    return {
      alertId: o.alertId,
      severity: o.severity,
      title: o.title,
      why: o.why,
      age: `open ${days(to - Date.parse(o.firedAt))}`,
      link: withM(page, opts.m),
      second: page
        ? o.expectable
          ? { label: 'It’s expected', url: withM(`${page}?expected=1`, opts.m)! }
          : { label: 'Silence', url: withM(`${page}?silence=1`, opts.m)! }
        : null,
    };
  });
  const resolved = p.resolvedThisWeek.map(
    (r) =>
      `${r.title}: fired on ${WEEKDAY.format(new Date(r.firedAt))}, resolved after ${days(Date.parse(r.resolvedAt) - Date.parse(r.firedAt))}.`,
  );
  const alertsLink = base ? withM(`${base}/alerts`, opts.m) : null;
  const footer = `Sent on Mondays at 09:00 (${p.timeZone}) while a warning stays open. Critical alerts are never held for this summary.`;
  const subject = `[Weekly summary] ${title}`;
  const lines = [`📋 WEEKLY SUMMARY · ${title}`, '', intro];
  if (open.length) {
    lines.push('', 'Still open:');
    for (const o of open) {
      lines.push(`- ${o.severity === 'critical' ? 'CRITICAL' : 'WARNING'} · ${o.age} · ${o.title}`);
      if (o.why) lines.push(`  ${o.why}`);
      if (o.link) lines.push(`  ${o.link}`);
    }
  }
  if (resolved.length) lines.push('', 'Resolved this week:', ...resolved.map((r) => `- ${r}`));
  if (alertsLink) lines.push('', alertsLink);
  return { subject, title, intro, open, resolved, alertsLink, footer, text: lines.join('\n') };
}
