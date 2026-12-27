// SPDX-License-Identifier: AGPL-3.0-only
// The overview's problems (ADR-110): one list that the status
// strip counts and "Needs attention" shows, so the two always agree. Firing alerts
// first, one item per object (an OOM alert and a crash-loop alert on the same pod are
// one problem); then object problems no alert covers, one per workload. Silenced
// alerts are counted, not listed. Titles and "why" lines come from the alert texts.
import type { Database } from '../../db/index.js';
import type { AttentionItem } from '../kubernetes/views.js';
import { alertText } from '../alerts/text.js';
import type { CausesAnswer } from '../causes/engine.js';
import {
  causeSummary,
  type CauseSummary,
  type LikelyCause,
  type PossibleCause,
} from '../causes/likely.js';
import type { Subject } from '../causes/subject.js';
import type { ObjectRef, Sentence, Step } from '../causes/types.js';
import { problemAbout, type ProblemAbout, type ProblemKind } from './about.js';
import { applicationClass, problemClass, type ProblemClass } from './classes.js';
import {
  findingProblems,
  mutedObject,
  noFindings,
  noMuting,
  type FindingInput,
  type Muting,
} from './findings.js';
import { lostReader, type LostReader } from './readers.js';
import { assignRows } from './rows.js';

export type ProblemType = 'crashloop' | 'oom' | 'connections' | 'nodes' | 'other';
export type Severity = 'critical' | 'warning';

export interface FiringAlert {
  id: string;
  ruleId: string;
  ruleKey: string | null;
  ruleName: string;
  severity: string;
  silenced: boolean;
  labels: Record<string, string>;
  details: Record<string, unknown>;
  startedAt: Date;
  firedAt: Date | null;
  /** A service rule's default key (integrations/alert-defaults.ts). */
  defaultKey?: string | null;
  /** The cause the alert-worker recorded while it fires (ADR-313), in brief. */
  recorded?: CauseSummary;
}

/** The alert rule behind a problem: its id to silence, its key for the words. */
export interface ProblemRule {
  id: string | null;
  /** A default rule's key, or a service rule's default key; null for a rule people wrote. */
  key: string | null;
  name: string;
}

export interface Problem {
  id: string;
  source: 'alert' | 'object';
  severity: Severity;
  type: ProblemType;
  /** What to do first (ADR-334, classes.ts): broken, slower, soon or question. */
  class: ProblemClass;
  /** What kind of thing it is about (about.ts): the row's icon. */
  kind: ProblemKind;
  about: ProblemAbout;
  rule: ProblemRule | null;
  /** The alert's labels, or the ones its rule would give this object. */
  labels: Record<string, string>;
  /** The alert's details, or the finding's facts: numbers and names for the page's sentences. */
  facts: Record<string, unknown>;
  /** The row it belongs to: the id of the item that stands for its cause (rows.ts). */
  row: string;
  title: string;
  why: string | null;
  since: string | null;
  /** The alert to open; object problems open the object. */
  alertId: string | null;
  object: { kind: string; namespace: string | null; name: string } | null;
  /** Other firing alerts about the same object, merged into this item. */
  related: number;
  /**
   * The alert rule behind an alert's item, for the route only: not in the response schema,
   * so the serializer leaves it out.
   */
  ruleKey?: string | null;
  /** Its likely cause (ADR-148), filled in by the route. */
  likelyCause?: LikelyCause;
  /** How sure the cause is, when it was worked out in time (ADR-156). */
  causeState?: 'likely' | 'possible' | 'none';
  /** Without a likely cause: the first possible ones, at most 2 (ADR-156). */
  possibleCauses?: PossibleCause[];
  /** With a likely cause: its evidence chain, as GET /causes gives it (the Problems page). */
  causeChain?: Step[];
  /** The answer's first sentence (GET /causes's headline), when the cause was worked out. */
  causeHeadline?: Sentence;
  /** What GET /causes was asked about (its `subject`), when the cause was worked out. */
  causeAbout?: ObjectRef;
  /** How many checks applied (not `not_applicable`), when the cause was worked out. */
  causeChecked?: number;
  /** A down monitor's item (ADR-290): the monitor its page opens. */
  monitorId?: string;
  /** The Everything scope's list (GET /problems/all): the cluster or fleet it is in. */
  clusterId?: string;
  /**
   * For the route only: what to work the cause out for instead of the alert (a down monitor's
   * linked thing); null for none. Not in the response schema.
   */
  causeSubject?: Subject | null;
  /** For the row merge only (rows.ts): the recorded cause, and what else this is the row of. */
  recorded?: CauseSummary;
  joins?: { subject?: string; certificate?: string; lost?: LostReader };
}

/** What a caller that words its own items gives; buildProblems adds the rest. */
export type RawProblem = Omit<Problem, 'class' | 'kind' | 'about' | 'row' | 'rule'> & {
  rule?: ProblemRule | null;
};

export interface Problems {
  items: Problem[];
  /** How many rows the Problems page lists: one per cause, questions included. */
  rows: number;
  /** Questions ("Is this right?") among the items: in no count of what is wrong. */
  questions: number;
  critical: number;
  warning: number;
  /** One chip per problem type, with the rule to filter the Alerts page by when single. */
  types: { type: ProblemType; count: number; severity: Severity; ruleId: string | null }[];
  silenced: number;
  oldestSince: string | null;
}

export function problemType(ruleKey: string | null): ProblemType {
  if (
    ruleKey === 'k8s.pod.crashloop' ||
    ruleKey === 'docker.container.restarts' ||
    ruleKey === 'docker.container.restarting' ||
    ruleKey === 'server.unit.crashloop' ||
    ruleKey === 'server.process.crashloop' ||
    ruleKey === 'server.unit.failed'
  )
    return 'crashloop';
  if (
    ruleKey === 'k8s.container.oomkilled' ||
    ruleKey === 'docker.container.oom' ||
    ruleKey === 'server.unit.oom' ||
    ruleKey === 'server.process.oom'
  )
    return 'oom';
  if (ruleKey === 'server.memory.high') return 'nodes';
  if (ruleKey === 'network.connections.failed') return 'connections';
  if (ruleKey?.startsWith('k8s.node.') || ruleKey?.startsWith('node.')) return 'nodes';
  return 'other';
}

/** Rules about a pod's health: one problem per object, the most specific alert first. */
const POD_RULES = [
  'k8s.container.oomkilled',
  'k8s.pod.crashloop',
  'k8s.pod.imagepull',
  'k8s.pod.pending',
  'k8s.deployment.unavailable',
  'docker.container.unhealthy',
  'docker.container.restarts',
];

const sev = (s: string): Severity => (s === 'critical' ? 'critical' : 'warning');
const subject = (l: Record<string, string>) =>
  `${l.namespace ?? ''}/${l.workload ?? l.pod ?? l.container ?? ''}`;

const KIND_RULE: Record<AttentionItem['kind'], string> = {
  CrashLoopBackOff: 'k8s.pod.crashloop',
  OOMKilled: 'k8s.container.oomkilled',
  ImagePull: 'k8s.pod.imagepull',
  PendingPod: 'k8s.pod.pending',
  // Problems no alert covers, so rules of the Problems page alone (ADR-337).
  NotReady: 'k8s.pod.not_ready',
  CreateRefused: 'k8s.workload.refused',
  NodeNotReady: 'k8s.node.notready',
  PVCFull: 'k8s.pvc.usage',
};

/** Whether an alert (firing or silenced) already says this object has a problem. */
function covers(a: FiringAlert, item: AttentionItem, workload: string | undefined): boolean {
  const l = a.labels;
  if (item.objectKind === 'Node') return l.node === item.name && !l.pod && !l.workload;
  if (item.objectKind === 'Workload')
    return l.namespace === item.namespace && l.workload === item.name;
  if (item.objectKind === 'PersistentVolumeClaim')
    return l.pvc === item.name && (l.namespace ?? null) === item.namespace;
  return (
    l.namespace === item.namespace &&
    (l.pod === item.name || (!!workload && l.workload === workload))
  );
}

export function buildProblems(input: {
  alerts: FiringAlert[];
  attention: AttentionItem[];
  /** "namespace/pod" → the pod's workload name. */
  podWorkload: Map<string, string>;
  clusterName: string;
  now: number;
  /** Object problems found by the caller (Docker containers, down monitors), already worded. */
  objects?: RawProblem[];
  platform?: 'kubernetes' | 'server';
  clusterId?: string;
  /** Certificates, jobs and applications that need a look (findings.ts). */
  findings?: FindingInput;
  muting?: Muting;
}): Problems {
  const { alerts, attention, podWorkload, clusterName, now } = input;
  const platform = input.platform ?? 'kubernetes';
  const findings = input.findings ?? noFindings();
  const muting = input.muting ?? noMuting();
  const raw: RawProblem[] = [];
  const active = alerts.filter((a) => !a.silenced);

  // Firing alerts, merged per object for pod-health rules.
  const groups = new Map<string, FiringAlert[]>();
  for (const a of active) {
    const key =
      a.ruleKey && POD_RULES.includes(a.ruleKey) && subject(a.labels) !== '/'
        ? `pod:${subject(a.labels)}`
        : `alert:${a.id}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  for (const list of groups.values()) {
    // The most specific alert names the problem (OOM over crash loop); the item takes
    // the highest severity of the group.
    list.sort(
      (a, b) =>
        rank(a.ruleKey) - rank(b.ruleKey) ||
        Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
        a.startedAt.getTime() - b.startedAt.getTime(),
    );
    const a = list[0]!;
    const text = alertText({
      ruleKey: a.ruleKey,
      ruleName: a.ruleName,
      labels: a.labels,
      details: a.details,
      cluster: { name: clusterName },
      now,
    });
    const since = new Date(Math.min(...list.map((x) => (x.firedAt ?? x.startedAt).getTime())));
    const key = a.ruleKey ?? a.defaultKey ?? null;
    // An expired certificate broke the day it expired, not the day its alert began.
    const left = typeof a.details.value === 'number' ? a.details.value : 0;
    const expired =
      problemClass(key, a.details) === 'broken' &&
      left < 0 &&
      typeof a.details.notAfter === 'string'
        ? a.details.notAfter
        : null;
    raw.push({
      id: `alert:${a.id}`,
      source: 'alert',
      severity: list.some((x) => x.severity === 'critical') ? 'critical' : sev(a.severity),
      type: problemType(a.ruleKey),
      title: text.title,
      why: [a.labels.namespace, text.why].filter(Boolean).join(' · ') || null,
      since: expired ?? since.toISOString(),
      alertId: a.id,
      object: null,
      related: list.length - 1,
      ruleKey: a.ruleKey,
      rule: { id: a.ruleId, key, name: a.ruleName },
      labels: a.labels,
      facts: a.details,
      ...(a.recorded ? { recorded: a.recorded } : {}),
    });
  }

  // Object problems no alert covers (silenced ones included: the user chose to mute
  // them), one per workload.
  const seen = new Set<string>();
  for (const item of attention) {
    const workload =
      item.objectKind === 'Pod' ? podWorkload.get(`${item.namespace}/${item.name}`) : undefined;
    if (alerts.some((a) => covers(a, item, workload))) continue;
    const name = workload ?? item.name;
    // A workload whose pods are refused is one row with its own pods' trouble.
    const key = `${item.objectKind === 'Workload' ? 'Pod' : item.objectKind}:${item.namespace ?? ''}/${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A crash loop whose last exit was an OOM kill is named for the OOM, as alerts are.
    const kind =
      item.kind === 'CrashLoopBackOff' && /OOMKilled/.test(item.detail) ? 'OOMKilled' : item.kind;
    const ruleKey = KIND_RULE[kind];
    const labels: Record<string, string> =
      item.objectKind === 'Node'
        ? { node: item.name }
        : item.objectKind === 'PersistentVolumeClaim'
          ? { pvc: item.name, namespace: item.namespace ?? '' }
          : {
              namespace: item.namespace ?? '',
              workload: name,
              ...(item.objectKind === 'Pod' ? { pod: item.name } : {}),
              ...(item.workloadKind ? { workload_kind: item.workloadKind } : {}),
            };
    const text = alertText({
      ruleKey,
      ruleName: item.kind,
      labels,
      details: { summary: item.detail, ...item.facts, since: item.since },
      cluster: { name: clusterName },
      now,
    });
    raw.push({
      id: `object:${key}`,
      source: 'object',
      severity: item.severity,
      type: problemType(ruleKey),
      title: text.title,
      why: [item.namespace, item.detail].filter(Boolean).join(' · ') || null,
      since: item.since,
      alertId: null,
      object: {
        kind:
          item.objectKind === 'Workload' ? (item.workloadKind ?? 'Deployment') : item.objectKind,
        namespace: item.namespace,
        name: item.name,
      },
      related: 0,
      ruleKey,
      labels,
      facts: { summary: item.detail, ...item.facts },
    });
  }

  raw.push(...(input.objects ?? []));
  raw.push(...findingProblems({ findings, alerts, platform, clusterName, now }));

  let muted = 0;
  const items = raw.flatMap((p): Problem[] => {
    const done = finishProblem(p, { platform, clusterName, findings, muting });
    if (!p.alertId && mutedObject(done, input.clusterId ?? '', muting, now)) {
      muted++;
      return [];
    }
    return [done];
  });

  // Worst first (ADR-159): critical before warning; then firing alerts before object
  // problems; oldest first. Needs attention shows the first few.
  items.sort(
    (a, b) =>
      Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
      Number(a.source === 'object') - Number(b.source === 'object') ||
      (a.since ?? '9').localeCompare(b.since ?? '9'),
  );

  const byType = new Map<ProblemType, { count: number; severity: Severity; rules: Set<string> }>();
  for (const p of items) {
    if (p.class === 'question') continue;
    const t = byType.get(p.type) ?? { count: 0, severity: 'warning', rules: new Set<string>() };
    t.count++;
    if (p.severity === 'critical') t.severity = 'critical';
    const a = p.alertId ? active.find((x) => x.id === p.alertId) : undefined;
    t.rules.add(a ? a.ruleId : `object:${p.type}`);
    byType.set(p.type, t);
  }
  const ORDER: ProblemType[] = ['crashloop', 'oom', 'connections', 'nodes', 'other'];
  const wrong = items.filter((p) => p.class !== 'question');
  const sinces = wrong.map((p) => p.since).filter((s): s is string => !!s);
  return {
    items,
    rows: assignRows(items),
    questions: items.length - wrong.length,
    critical: wrong.filter((p) => p.severity === 'critical').length,
    warning: wrong.filter((p) => p.severity === 'warning').length,
    types: ORDER.flatMap((type) => {
      const t = byType.get(type);
      if (!t) return [];
      const rules = [...t.rules];
      return [
        {
          type,
          count: t.count,
          severity: t.severity,
          ruleId: rules.length === 1 && !rules[0]!.startsWith('object:') ? rules[0]! : null,
        },
      ];
    }),
    silenced: alerts.filter((a) => a.silenced).length + muted,
    oldestSince: sinces.length ? sinces.sort()[0]! : null,
  };
}

const FACT_LIST = 10;
/** An alert's details as the page needs them: long lists cut, everything else as it is. */
export function problemFacts(details: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(details).map(([k, v]) => [
      k,
      Array.isArray(v) && v.length > FACT_LIST ? v.slice(0, FACT_LIST) : v,
    ]),
  );
}

/** Adds what the list says of every problem: its class, its kind, its name and its rule. */
export function finishProblem(
  p: RawProblem,
  ctx: {
    platform: 'kubernetes' | 'server';
    clusterName: string;
    findings?: FindingInput;
    muting?: Muting;
  },
): Problem {
  const key = p.rule?.key ?? p.ruleKey ?? null;
  const { kind, about } = problemAbout({
    ruleKey: key,
    labels: p.labels,
    details: p.facts,
    platform: ctx.platform,
    clusterName: ctx.clusterName,
    application: (id) => ctx.findings?.services.get(id),
  });
  const finding = typeof p.facts.finding === 'string' ? p.facts.finding : null;
  const lost = lostReader(
    { ruleKey: key, facts: p.facts, ...(p.recorded ? { recorded: p.recorded } : {}) },
    p.labels.service
      ? ctx.findings?.applications.find((a) => a.id === p.labels.service)?.finding
      : null,
  );
  return {
    ...p,
    ...(lost ? { joins: { ...p.joins, lost } } : {}),
    facts: problemFacts(p.facts),
    class: finding ? applicationClass(p.severity, finding) : problemClass(key, p.facts),
    kind,
    about,
    rule: p.rule ?? (key ? { id: ctx.muting?.ruleIds.get(key) ?? null, key, name: p.title } : null),
    row: p.id,
  };
}

/**
 * The Everything scope's Problems (1.15.0): every cluster's and fleet's lists in one, each item
 * with its cluster, a down monitor once (in its first cluster), then the monitors no cluster
 * lists; worst first as in one cluster's list.
 */
export function mergeProblems(
  lists: { clusterId: string; problems: Problems }[],
  unlinked: (seen: ReadonlySet<string>) => Promise<Problem[]>,
): Promise<Problems> {
  const seen = new Set<string>();
  const items: Problem[] = [];
  for (const { clusterId, problems } of lists) {
    for (const p of problems.items) {
      if (p.monitorId) {
        if (seen.has(p.monitorId)) continue;
        seen.add(p.monitorId);
      }
      items.push({ ...p, clusterId });
    }
  }
  return unlinked(seen).then((monitors) => {
    items.push(...monitors);
    items.sort(
      (a, b) =>
        Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
        Number(a.source === 'object') - Number(b.source === 'object') ||
        (a.since ?? '9').localeCompare(b.since ?? '9'),
    );
    const wrong = items.filter((p) => p.class !== 'question');
    const ORDER: ProblemType[] = ['crashloop', 'oom', 'connections', 'nodes', 'other'];
    const types = ORDER.flatMap((type) => {
      const count = wrong.filter((p) => p.type === type).length;
      if (!count) return [];
      const parts = lists.flatMap((l) => l.problems.types.filter((t) => t.type === type));
      const rules = new Set(parts.map((t) => t.ruleId));
      const severity: Severity = wrong.some((p) => p.type === type && p.severity === 'critical')
        ? 'critical'
        : 'warning';
      const ruleId = rules.size === 1 && !monitorsOf(items, type) ? [...rules][0]! : null;
      return [{ type, count, severity, ruleId }];
    });
    const sinces = wrong.map((p) => p.since).filter((s): s is string => !!s);
    return {
      items,
      rows: assignRows(items),
      questions: items.length - wrong.length,
      critical: wrong.filter((p) => p.severity === 'critical').length,
      warning: wrong.filter((p) => p.severity === 'warning').length,
      types,
      silenced: lists.reduce((n, l) => n + l.problems.silenced, 0),
      oldestSince: sinces.length ? sinces.sort()[0]! : null,
    };
  });
}
/** Whether monitors no cluster lists are of this type (their rule isn't in any list's types). */
const monitorsOf = (items: Problem[], type: ProblemType) =>
  items.some((p) => p.type === type && p.monitorId && !p.clusterId);

export function rank(ruleKey: string | null): number {
  const i = POD_RULES.indexOf(ruleKey ?? '');
  return i < 0 ? POD_RULES.length : i;
}

/** Firing alerts of a cluster, silenced ones included (flagged), held ones left out. */
export async function firingAlerts(db: Database, clusterId: string): Promise<FiringAlert[]> {
  const rows = await db
    .selectFrom('alert_states')
    .innerJoin('alert_rules', 'alert_rules.id', 'alert_states.rule_id')
    .select([
      'alert_states.id',
      'alert_states.rule_id',
      'alert_rules.rule_key',
      'alert_rules.default_key',
      'alert_rules.name',
      'alert_states.severity',
      'alert_states.silenced',
      'alert_states.labels',
      'alert_states.details',
      'alert_states.started_at',
      'alert_states.fired_at',
      'alert_states.cause_seen',
    ])
    .where('alert_states.cluster_id', '=', clusterId)
    .where('alert_states.state', '=', 'firing')
    .where('alert_states.held', '=', false)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    ruleId: r.rule_id,
    ruleKey: r.rule_key,
    ruleName: r.name,
    severity: r.severity,
    silenced: r.silenced,
    labels: r.labels as Record<string, string>,
    details: r.details as Record<string, unknown>,
    startedAt: r.started_at,
    firedAt: r.fired_at,
    defaultKey: r.default_key,
    ...(r.cause_seen ? { recorded: recordedSummary(r.cause_seen) } : {}),
  }));
}

/** A recorded answer in brief; undefined when it can't be read (an older shape). */
export function recordedSummary(raw: unknown): CauseSummary | undefined {
  try {
    return causeSummary(raw as CausesAnswer);
  } catch {
    return undefined;
  }
}
