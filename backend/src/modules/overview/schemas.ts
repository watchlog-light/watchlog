// SPDX-License-Identifier: AGPL-3.0-only
// The overview API (ADR-110): everything the page shows in
// one response.
import { Type, type TSchema } from 'typebox';
import {
  HeadlineSchema,
  LikelyCauseSchema,
  ObjectRefSchema,
  PossibleCauseSchema,
  StepSchema,
} from '../causes/schemas.js';
import { IngestFailureSchema } from '../clusters/schemas.js';

const N = Type.Union([Type.Number(), Type.Null()]);
const S = Type.Union([Type.String(), Type.Null()]);
const Nullable = <T extends TSchema>(t: T) => Type.Union([t, Type.Null()]);
/** A copy of a shared schema object (TypeBox's hidden kind kept) with this field's description. */
const described = <T extends TSchema>(t: T, description: string): T =>
  Object.assign(Object.defineProperties({}, Object.getOwnPropertyDescriptors(t)) as T, {
    description,
  });
/** [unix seconds, value] */
export const Points = Type.Array(Type.Array(N));
const Sev = Type.Union([Type.Literal('critical'), Type.Literal('warning')]);
const PType = Type.Union([
  Type.Literal('crashloop'),
  Type.Literal('oom'),
  Type.Literal('connections'),
  Type.Literal('nodes'),
  Type.Literal('other'),
]);

const PClass = Type.Union(
  [Type.Literal('broken'), Type.Literal('slower'), Type.Literal('soon'), Type.Literal('question')],
  {
    description:
      'What to do first (ADR-334), from the rule: broken (something stopped or fails), slower (a number past its threshold while the thing still works), soon (a date ahead: it runs out or expires), question (nothing is wrong: is this right?)',
  },
);
const PKind = Type.Union(
  [
    Type.Literal('application'),
    Type.Literal('workload'),
    Type.Literal('container'),
    Type.Literal('service'),
    Type.Literal('process'),
    Type.Literal('server'),
    Type.Literal('node'),
    Type.Literal('volume'),
    Type.Literal('job'),
    Type.Literal('certificate'),
    Type.Literal('monitor'),
    Type.Literal('destination'),
    Type.Literal('device'),
    Type.Literal('cluster'),
  ],
  { description: 'What kind of thing it is about' },
);

export const ProblemItemSchema = Type.Object({
  id: Type.String(),
  source: Type.Union([Type.Literal('alert'), Type.Literal('object')]),
  severity: Sev,
  type: PType,
  class: PClass,
  kind: PKind,
  about: Type.Object(
    {
      name: Type.String(),
      where: S,
      id: S,
      type: S,
    },
    {
      description:
        "The thing itself: its name, where it is (namespace, Compose project or server), its id where its page needs one, and an application's type",
    },
  ),
  rule: Type.Union([Type.Object({ id: S, key: S, name: Type.String() }), Type.Null()], {
    description:
      "The alert rule behind it: its id, a default rule's key (null for one people wrote) and its name; null for an application without an alert",
  }),
  labels: Type.Record(Type.String(), Type.String(), {
    description: "The alert's labels, or the ones its rule would give the object",
  }),
  facts: Type.Record(Type.String(), Type.Unknown(), {
    description: "The alert's details, or what WatchLog read about the object (lists cut at 10)",
  }),
  row: Type.String({
    description:
      'The row it belongs to (one row per cause, ADR-286): the `id` of the item that stands for it, after `<cluster id>:` in a list across clusters',
  }),
  title: Type.String(),
  why: S,
  since: S,
  alertId: S,
  object: Nullable(Type.Object({ kind: Type.String(), namespace: S, name: Type.String() })),
  related: Type.Integer(),
  /** Its likely cause, when one is (ADR-148): the first 20 problems at most. */
  likelyCause: Type.Optional(LikelyCauseSchema),
  /**
   * How sure GET /causes is about this problem (ADR-156), when it was worked out in time:
   * the first 20 problems at most, within 2 s.
   */
  causeState: Type.Optional(
    Type.Union([Type.Literal('likely'), Type.Literal('possible'), Type.Literal('none')], {
      description:
        'likely: likelyCause has it; possible: possibleCauses lists the leads; none: no clear cause. Left out when the cause was not worked out in time',
    }),
  ),
  possibleCauses: Type.Optional(
    Type.Array(PossibleCauseSchema, {
      maxItems: 2,
      description: 'With no likely cause: the first possible ones (GET /causes has them all)',
    }),
  ),
  causeChain: Type.Optional(
    Type.Array(StepSchema, {
      maxItems: 3,
      description:
        "Only with likelyCause: that cause's evidence chain, the symptom first, where it starts last (the same steps as GET /causes's causes[].chain). Left out when the cause was not worked out in time",
    }),
  ),
  causeHeadline: Type.Optional(
    described(
      HeadlineSchema,
      "The answer's first sentence (GET /causes's headline) whatever causeState is: likely, possible or none. Left out when the cause was not worked out in time",
    ),
  ),
  causeAbout: Type.Optional(
    described(
      ObjectRefSchema,
      "What the cause was worked out for (GET /causes's subject): the problem's alert, pod or container. Left out when the cause was not worked out in time",
    ),
  ),
  causeChecked: Type.Optional(
    Type.Integer({
      minimum: 0,
      description:
        "How many checks applied: GET /causes's checks whose result is not not_applicable. Left out when the cause was not worked out in time",
    }),
  ),
  monitorId: Type.Optional(
    Type.String({
      format: 'uuid',
      description:
        'A down Uptime monitor (ADR-290), linked to something here or checked from here: its page is /uptime/<monitorId>. Its alert has no cluster',
    }),
  ),
  clusterId: Type.Optional(
    Type.String({
      format: 'uuid',
      description:
        'Only in a list across every cluster: the cluster or fleet the problem is in; absent for a down monitor linked to none',
    }),
  ),
});

/**
 * A cluster's or fleet's problems: the overview's `problems` and GET /problems's, built by
 * one function so the two never differ.
 */
export const ProblemsSchema = Type.Object({
  items: Type.Array(ProblemItemSchema),
  rows: Type.Integer({
    description:
      "How many rows the items make, one per cause, questions included: the sidebar's count",
  }),
  questions: Type.Integer({ description: 'Items of class `question`: in no other count here' }),
  critical: Type.Integer(),
  warning: Type.Integer(),
  types: Type.Array(Type.Object({ type: PType, count: Type.Integer(), severity: Sev, ruleId: S })),
  silenced: Type.Integer(),
  oldestSince: S,
});

/**
 * GET /problems/all (1.15.0): the Everything scope's Problems, every cluster's and fleet's and
 * every down monitor's; each item says its cluster in `clusterId`.
 */
export const OrgProblemsSchema = Type.Object({
  clusters: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      kind: Type.Union([Type.Literal('kubernetes'), Type.Literal('server')]),
    }),
  ),
  problems: ProblemsSchema,
});

/** GET /problems (the Problems page, the sidebar's count): one cluster's problems only. */
export const ClusterProblemsSchema = Type.Object({
  cluster: Type.Object({
    id: Type.String(),
    name: Type.String(),
    kind: Type.Union([Type.Literal('kubernetes'), Type.Literal('server')]),
  }),
  problems: ProblemsSchema,
});

const Window = { from: Type.Number(), to: Type.Number() };
const ProblemChartSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('line'),
      ...Window,
      metric: S,
      unit: S,
      // Not a tuple: the serializer refuses one whose second item may be null.
      points: Type.Array(Type.Array(N)),
      bad: Type.Union([
        Type.Object({
          op: Type.Union([Type.Literal('>'), Type.Literal('<')]),
          value: Type.Number(),
        }),
        Type.Null(),
      ]),
      limit: N,
    },
    {
      description:
        'A number over time: `bad` says past which value it is a problem, `limit` is the rule’s threshold to draw (null when it is 0 or no rule set one).',
    },
  ),
  Type.Object(
    {
      kind: Type.Literal('strip'),
      ...Window,
      words: Type.Union([
        Type.Literal('running'),
        Type.Literal('up'),
        Type.Literal('ready'),
        Type.Literal('healthy'),
        Type.Literal('reporting'),
        Type.Literal('reachable'),
        Type.Literal('node_ready'),
        Type.Literal('pressure'),
        Type.Literal('writable'),
      ]),
      segments: Type.Array(Type.Object({ ...Window, on: Type.Boolean() })),
      crashes: Type.Array(Type.Number()),
    },
    {
      description:
        'Something that runs or stops: `on` while it does; `crashes` are the restarts and kills, each too short for a segment.',
    },
  ),
  Type.Object(
    {
      kind: Type.Literal('runs'),
      runs: Type.Array(
        Type.Object({
          at: N,
          result: Type.Union([
            Type.Literal('worked'),
            Type.Literal('failed'),
            Type.Literal('missed'),
            Type.Literal('running'),
          ]),
        }),
      ),
    },
    { description: 'A scheduled job: its last runs, oldest first; a missed one has no time.' },
  ),
  Type.Object(
    { kind: Type.Literal('validity'), ...Window, now: Type.Number() },
    { description: 'A certificate: its whole life and where now is in it.' },
  ),
  Type.Null(),
]);
/** GET /problems/charts: each asked problem's one chart (ADR-334). */
export const ProblemChartsSchema = Type.Object({
  charts: Type.Record(Type.String(), ProblemChartSchema),
});

const Resource = Type.Object({ usage: N, requests: N, allocatable: N });
const Marker = Type.Object({
  kind: Type.String(),
  target: Type.String(),
  namespace: S,
  details: Type.Record(Type.String(), Type.Unknown()),
  ts: Type.String(),
});
const Top = Type.Object({
  kind: Type.String(),
  namespace: S,
  name: Type.String(),
  usage: Type.Number(),
  request: N,
  watchlog: Type.Boolean(),
  /** In a system namespace (Settings → General); the page hides these by default. */
  system: Type.Boolean(),
});

export const OverviewSchema = Type.Object({
  kind: Type.Union([Type.Literal('kubernetes'), Type.Literal('server')]),
  cluster: Type.Object({
    id: Type.String(),
    name: Type.String(),
    /** Ingest failing now (ADR-117): the page says its data is delayed. */
    ingestFailure: Type.Union([IngestFailureSchema, Type.Null()]),
  }),
  range: Type.Integer(),
  step: Type.Integer(),
  facts: Type.Object({
    kubernetesVersion: S,
    /** Docker fleets: the Docker versions the hosts run. */
    dockerVersions: Type.Array(Type.String()),
    nodes: Type.Integer(),
    /** Node agents (or Docker hosts) reporting / expected. */
    agents: Type.Object({ reporting: Type.Integer(), expected: Type.Integer() }),
    clusterAgent: Type.Union([
      Type.Literal('active'),
      Type.Literal('inactive'),
      Type.Literal('missing'),
      Type.Literal('none'),
    ]),
    ebpf: Type.Union([Type.Literal('on'), Type.Literal('partial'), Type.Literal('off')]),
    /** No alert-worker cycle in 2 minutes: health is unknown (ADR-088). */
    alertingRunning: Type.Boolean(),
  }),
  health: Type.Union([
    Type.Literal('healthy'),
    Type.Literal('degraded'),
    Type.Literal('critical'),
    Type.Literal('unknown'),
  ]),
  /** The one list the status strip counts and Needs attention shows. */
  problems: ProblemsSchema,
  kpis: Type.Object({
    /** Kubernetes: nodes Ready; Docker: hosts reporting. */
    nodes: Type.Object({ ready: Type.Integer(), total: Type.Integer(), series: Points }),
    /** Kubernetes: pods; Docker: containers (unhealthy in `failed`). */
    pods: Type.Object({
      running: Type.Integer(),
      pending: Type.Integer(),
      failed: Type.Integer(),
      total: Type.Integer(),
      series: Points,
    }),
    restarts: Type.Object({ total: N, previous: N, series: Points }),
    /** From the service map's flows; null without eBPF. */
    traffic: Nullable(
      Type.Object({
        connectionsPerSecond: Type.Number(),
        previous: N,
        failedRatio: N,
        p95Seconds: N,
        series: Points,
      }),
    ),
    cpu: Resource,
    memory: Resource,
  }),
  resources: Type.Object({
    cpu: Type.Object({ usage: Points, requests: N, allocatable: N }),
    memory: Type.Object({ usage: Points, requests: N, allocatable: N }),
    network: Type.Object({ received: Points, sent: Points }),
  }),
  /** Change markers in the range, for the resources chart. */
  markers: Type.Array(Marker),
  /** The latest changes (last 7 days), newest first. */
  changes: Type.Array(Marker),
  top: Type.Object({ cpu: Type.Array(Top), memory: Type.Array(Top) }),
  events: Type.Array(
    Type.Object({
      kind: Type.String(),
      namespace: S,
      name: Type.String(),
      reason: Type.String(),
      message: Type.String(),
      count: Type.Integer(),
      lastSeen: Type.String(),
      covered: Type.Boolean(),
      watchlog: Type.Boolean(),
    }),
  ),
  nodes: Type.Array(
    Type.Object({
      name: Type.String(),
      ready: Type.Boolean(),
      roles: Type.Array(Type.String()),
      pods: Type.Integer(),
      cpuRatio: N,
      memoryRatio: N,
    }),
  ),
  /** Pods (Docker: containers) for the heatmap: CPU as a share of the request. */
  pods: Type.Array(
    Type.Object({
      namespace: S,
      name: Type.String(),
      node: S,
      /** CPU now and the request (Docker: the limit), in cores. */
      cpu: N,
      cpuRequest: N,
      cpuRatio: N,
      /** Why the pod is failing (CrashLoopBackOff, OOMKilled, ImagePullBackOff…), else null. */
      failing: S,
      watchlog: Type.Boolean(),
    }),
  ),
});
