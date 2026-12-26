// SPDX-License-Identifier: AGPL-3.0-only
// "Is this right?" (ADR-334): an egress alert is no breakage but a question about one source.
// Its row holds every alert about that source; this file reads the destinations out of them,
// names the well-known public resolvers, and says what "Yes, that's right" sends to the
// existing "mark expected" (ADR-186).
import { formatBytes } from '@watchlog/cause-words';
import type { ProblemRowView, ProblemsItem } from './problem-groups';
import { rowItems } from './problem-groups';
import { plainName, type ProblemKind, type Speak } from './problem-words';
import { expectationSource } from './quiet-alerts';

/** Public resolvers people know by name, by the network an alert without a DNS name shows. */
const RESOLVERS: Record<string, string> = {
  '8.8.8.0/24': 'Google DNS',
  '8.8.4.0/24': 'Google DNS',
  '2001:4860:4860::/48': 'Google DNS',
  '9.9.9.0/24': 'Quad9',
  '149.112.112.0/24': 'Quad9',
  '2620:fe::/48': 'Quad9',
  '1.1.1.0/24': 'Cloudflare DNS',
  '1.0.0.0/24': 'Cloudflare DNS',
  '2606:4700:4700::/48': 'Cloudflare DNS',
};
export const resolverName = (destination: string): string | null => RESOLVERS[destination] ?? null;

export interface Destination {
  /** The network or name as the alert has it. */
  destination: string;
  port: number | null;
  /** "Google DNS" for a known resolver, else the destination itself. */
  name: string;
  /** The alert it came from. */
  alertId: string | null;
}

export interface Question {
  kind: 'raw' | 'new' | 'large';
  source: string;
  sourceKind: ProblemKind;
  /** How many sources share the question (process groups of one server), when more than one. */
  members: number;
  destinations: Destination[];
  /** All of them: an alert lists only its newest. */
  count: number;
  /** Connections a minute from it, when counted. */
  perMinute: number | null;
  sentBytes: number | null;
  since: string | null;
  items: ProblemsItem[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function destinationsOf(p: ProblemsItem): Destination[] {
  const f = p.facts;
  const one = (destination: unknown, port: unknown): Destination[] =>
    typeof destination === 'string' && destination
      ? [
          {
            destination,
            port: num(Number(port)) || null,
            name: resolverName(destination) ?? destination,
            alertId: p.alertId,
          },
        ]
      : [];
  if (Array.isArray(f.destinations)) {
    const list = (f.destinations as { destination?: unknown; port?: unknown }[]).flatMap((d) =>
      one(d.destination, d.port),
    );
    if (list.length) return list;
  }
  return one(f.destination ?? p.labels.destination, f.port ?? p.labels.port);
}

export function questionOf(r: ProblemRowView): Question {
  const items = rowItems(r);
  const p = r.head;
  const key = p.rule?.key ?? '';
  const seen = new Set<string>();
  const destinations = items.flatMap(destinationsOf).filter((d) => {
    const k = `${d.destination}:${d.port ?? ''}`;
    return !seen.has(k) && !!seen.add(k);
  });
  const extra = items.reduce(
    (n, i) =>
      n +
      Math.max(0, (num(i.facts.count) ?? 0) - ((i.facts.destinations as unknown[])?.length ?? 0)),
    0,
  );
  const connections = items.reduce((n, i) => n + (num(i.facts.connections) ?? 0), 0);
  const since = items
    .map((i) => i.since)
    .filter((x): x is string => !!x)
    .sort();
  return {
    kind: key.endsWith('new_destination')
      ? 'new'
      : key.endsWith('large_upload_new')
        ? 'large'
        : 'raw',
    source: plainName(p.about.name),
    sourceKind: p.kind,
    members: num(p.facts.memberCount) ?? 1,
    destinations,
    count: destinations.length + extra,
    // The alert counts ten minutes.
    perMinute: connections > 0 ? connections / 10 : null,
    sentBytes: num(p.facts.sentBytes),
    since: since[0] ?? null,
    items,
  };
}

/** "Google DNS and Quad9", "a, b and 3 more". */
export function destinationList(s: Speak, q: Question): string {
  const names = [...new Set(q.destinations.map((d) => d.name))];
  if (names.length < 2) return names[0] ?? '';
  if (names.length === 2 && q.count <= q.destinations.length)
    return s.t('problems.and', { a: names[0], b: names[1] });
  return s.t('problems.andMore', { a: names[0], b: names[1], n: Math.max(1, q.count - 2) });
}

/** The question's words: its row's short title, its sentence and the line under it. */
export function questionWords(s: Speak, q: Question) {
  const names = new Set(q.destinations.map((d) => d.name)).size;
  const many = names > 2;
  const v = { name: q.source, list: destinationList(s, q), n: q.count };
  const key =
    q.kind === 'large'
      ? 'titleLarge'
      : `${q.kind === 'new' ? 'titleNew' : 'title'}${many ? 'Many' : ''}`;
  const title = s.t(`problems.question.${key}`, v);
  const rate =
    q.perMinute !== null
      ? s.t('problems.question.rate', { n: Math.max(1, Math.round(q.perMinute)) })
      : null;
  const about =
    q.kind === 'large'
      ? s.t('problems.question.large', { size: q.sentBytes ? formatBytes(q.sentBytes) : '' })
      : s.t(`problems.question.${q.kind}`);
  return {
    title,
    short: s.t(many ? 'problems.question.shortMany' : 'problems.question.short', v),
    line: [rate, about].filter(Boolean).join(' '),
  };
}

/** A destination's second line: its network and port when it goes by a name, else the port. */
export function destinationLine(s: Speak, d: Destination): string {
  if (d.name !== d.destination && d.port)
    return s.t('problems.question.network', { network: d.destination, port: d.port });
  if (d.name !== d.destination) return d.destination;
  return d.port ? s.t('problems.question.port', { port: d.port }) : s.t('problems.question.talks');
}

/** The alerts whose list is longer than what their row carries. */
export const cutAlerts = (q: Question): string[] =>
  q.items
    .filter((p) => p.alertId && (num(p.facts.count) ?? 0) > destinationsOf(p).length)
    .map((p) => p.alertId!);

/** One POST /egress/expected per destination: this source, this port, from this alert. */
export function expectedBodies(
  q: Question,
  clusterId: string,
  /** An alert's whole list, when its row carries only the first ten. */
  full: Map<string, Destination[]> = new Map(),
): Record<string, unknown>[] {
  const bodies = q.items.flatMap((p) => {
    const members = (Array.isArray(p.facts.members) ? p.facts.members : []) as {
      labels?: Record<string, string>;
    }[];
    const labels = members.map((m) => m.labels).filter((l): l is Record<string, string> => !!l);
    const own = { ...p.labels };
    delete own.destination;
    delete own.port;
    // More members than the alert lists: everything on that server (or in that namespace).
    const all = (num(p.facts.memberCount) ?? 0) > labels.length && labels.length > 0;
    const who = all
      ? {
          scope: p.labels.namespace
            ? { namespace: p.labels.namespace }
            : p.labels.compose_project
              ? { composeProject: p.labels.compose_project }
              : { node: p.labels.node },
        }
      : { sources: (labels.length ? labels : [own]).map(expectationSource) };
    return (full.get(p.alertId ?? '') ?? destinationsOf(p)).map((d) => ({
      cluster: clusterId,
      pattern: d.destination,
      ...(d.port ? { port: d.port } : {}),
      ...who,
      ...(p.alertId ? { alertId: p.alertId } : {}),
    }));
  });
  // Two alerts can name one destination (a raw address that is also new): marked once, since the
  // server refuses the same expectation twice.
  const seen = new Set<string>();
  return bodies.filter((b) => {
    const k = JSON.stringify({ ...b, alertId: null });
    return !seen.has(k) && !!seen.add(k);
  });
}

/**
 * A large upload fires for an expected destination too (ADR-187), so its "Yes" is a silence, for
 * as long as the destination counts as new.
 */
export const LARGE_QUIET_MINUTES = 1440;

/** The Egress page's filters for this source. */
export function egressQuery(q: Question): Record<string, string> {
  const l = expectationSource(q.items[0]!.labels);
  const keys: [string, string | undefined][] = [
    ['namespace', l.namespace],
    ['kind', l.workloadKind],
    ['workload', l.workload],
    ['project', l.composeProject],
    ['service', l.composeService],
    // A Compose service's containers move between servers: its name says enough.
    ['host', l.composeService ? undefined : l.host],
    ['container', l.composeService ? undefined : l.container],
  ];
  return Object.fromEntries(keys.filter((k): k is [string, string] => !!k[1]));
}
