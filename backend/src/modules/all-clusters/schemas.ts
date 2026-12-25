// SPDX-License-Identifier: AGPL-3.0-only
// GET /overview/all (ADR-226): the whole "All clusters and fleets" page in one response.
import { Type } from 'typebox';
import { ProblemItemSchema } from '../overview/schemas.js';
import { RowSchema } from '../anomaly/routes.js';

const N = Type.Union([Type.Number(), Type.Null()]);
const S = Type.Union([Type.String(), Type.Null()]);
const DateTime = Type.String({ format: 'date-time' });
const Kind = Type.Union([Type.Literal('kubernetes'), Type.Literal('server')]);

const ClusterRef = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  kind: Kind,
});

const Place = Type.Object({
  cluster: ClusterRef,
  problemId: Type.String({ description: "The problem's id on that cluster's own Overview" }),
  alertId: S,
});

/** The Overview item's id and related (a row has its own), and the Problems page's cause fields. */
const NOT_ON_ROWS = [
  'id',
  'related',
  'causeChain',
  'causeHeadline',
  'causeAbout',
  'causeChecked',
  'about',
  'rule',
  'labels',
  'facts',
  'row',
];
const problemFields = Object.fromEntries(
  Object.entries(ProblemItemSchema.properties).filter(([k]) => !NOT_ON_ROWS.includes(k)),
) as Omit<
  typeof ProblemItemSchema.properties,
  | 'id'
  | 'related'
  | 'causeChain'
  | 'causeHeadline'
  | 'causeAbout'
  | 'causeChecked'
  | 'about'
  | 'rule'
  | 'labels'
  | 'facts'
  | 'row'
>;
const Severity = Type.Union([Type.Literal('critical'), Type.Literal('warning')]);
const TileStatus = Type.Union([
  Type.Literal('critical'),
  Type.Literal('warning'),
  Type.Literal('healthy'),
]);

/** What a tile, a link or "Go to" points at, in its side's words (ADR-124, ADR-207). */
const Subject = Type.Object(
  {
    kind: Type.Union([
      Type.Literal('node'),
      Type.Literal('server'),
      Type.Literal('application'),
      Type.Literal('workload'),
      Type.Literal('unit'),
      Type.Literal('group'),
      Type.Literal('container'),
      Type.Literal('job'),
      Type.Literal('device'),
      Type.Literal('certificate'),
    ]),
    name: Type.String(),
    namespace: S,
    /** Its stored id where its page needs one: integration, scheduled job, certificate, device. */
    id: S,
    /** Kubernetes workloads: Deployment, StatefulSet…; applications: the integration type. */
    type: S,
    cluster: ClusterRef,
  },
  { description: 'Something with its own page in the dashboard' },
);

const ProblemAlert = Type.Object({
  id: Type.String({ format: 'uuid' }),
  title: Type.String(),
  severity: Severity,
  since: S,
  ruleKey: S,
  cluster: ClusterRef,
});

const ProblemRow = Type.Object({
  ...problemFields,
  id: Type.String(),
  alerts: Type.Array(ProblemAlert, {
    minItems: 1,
    description:
      "The open alerts this problem holds (1.22.0): its own, and a pod's other health alerts, as its cluster's Problems list holds them",
  }),
  subject: Type.Union([Subject, Type.Null()], {
    description: "What to open first: the likely cause's subject, else the first alert's object",
  }),
  where: Type.Array(Subject, {
    maxItems: 4,
    description: "Where to look: the likely cause's steps and the alerts' objects that have a page",
  }),
  places: Type.Array(Place, {
    minItems: 1,
    description: 'Where it is open: the cluster or fleet of its alert (one place)',
  }),
});

const Tile = Type.Object({
  subject: Subject,
  status: TileStatus,
  problem: Type.Union([Type.String(), Type.Null()], {
    description: 'Its worst open problem in one line; null when healthy',
  }),
  problemId: Type.Union([Type.String(), Type.Null()], {
    description: "That problem's id in `problems`",
  }),
  idle: Type.Optional(
    Type.Union([Type.Literal('scaled_to_zero'), Type.Literal('stopped')], {
      description:
        'Nothing of it runs and nothing is wrong with it (1.26.2): a workload scaled to 0, or a container that was stopped. Its status is still healthy',
    }),
  ),
});

const TileRow = Type.Object({
  total: Type.Integer({ description: 'How many there are' }),
  items: Type.Array(Tile, {
    description:
      'Those with a problem (critical first), then up to 6 healthy ones: the idle first, then by name',
  }),
  healthyMore: Type.Integer({ description: 'Healthy ones not in `items`' }),
});

const ClusterRow = Type.Object({
  ...ClusterRef.properties,
  status: Type.Union([
    Type.Literal('critical'),
    Type.Literal('warning'),
    Type.Literal('healthy'),
    Type.Literal('waiting'),
  ]),
  version: Type.Union([Type.String(), Type.Null()], {
    description: "Kubernetes: the nodes' kubelet version (major.minor); null for fleets",
  }),
  hosts: Type.Integer({ description: 'Nodes or servers whose agent reported within 7 days' }),
  reporting: Type.Object({
    live: Type.Integer(),
    total: Type.Integer(),
    lastSeen: Type.Optional(
      Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
        description:
          'When its newest agent last reported; null when none ever did. Vitals draws a heartbeat when it moves on (1.14.1)',
      }),
    ),
  }),
  sources: Type.Union([
    Type.Object({
      services: Type.Integer(),
      processGroups: Type.Integer(),
      containers: Type.Integer(),
      applications: Type.Array(Type.String(), {
        description: 'Integration types monitored there (postgres, redis…)',
      }),
    }),
    Type.Null(),
  ]),
  cpu: Type.Object({
    now: N,
    points: Type.Array(Type.Array(N), { description: '[unix seconds, ratio]' }),
  }),
  memory: N,
  problems: Type.Object({ critical: Type.Integer(), warning: Type.Integer() }),
  whatChanged: Type.Union([Type.Integer(), Type.Null()], {
    description: 'What changed in the last 24 hours; null while it is still learning',
  }),
  alerts: Type.Integer({ description: 'Alert notifications sent or failed in the range' }),
  certificates: Type.Object(
    { total: Type.Integer(), expiring: Type.Integer() },
    { description: 'Its TLS certificates, and how many expire within 14 days (or have)' },
  ),
  jobs: Type.Object(
    { total: Type.Integer(), failing: Type.Integer() },
    { description: 'Its scheduled jobs, and how many are failing' },
  ),
  tiles: Type.Object(
    {
      hosts: TileRow,
      applications: TileRow,
      workloads: TileRow,
      jobs: TileRow,
      wifi: Type.Union([TileRow, Type.Null()]),
      certificates: TileRow,
    },
    {
      description:
        "One tile per thing (1.9.0): hosts are nodes (Kubernetes) or servers; workloads are Kubernetes workloads, or a fleet's services, process groups and containers; wifi is its access points (Pro's network devices), null when it has none",
    },
  ),
});

const Channel = Type.Object({ id: Type.String(), name: Type.String(), type: Type.String() });

export const AllClustersSchema = Type.Object({
  range: Type.Integer(),
  step: Type.Integer(),
  ranges: Type.Array(Type.Integer(), { description: 'The ranges this org may ask for' }),
  kind: Type.Union([Type.Literal('all'), Kind]),
  counts: Type.Object({ all: Type.Integer(), kubernetes: Type.Integer(), server: Type.Integer() }),
  hosts: Type.Object({
    nodes: Type.Integer(),
    servers: Type.Integer(),
    notReporting: Type.Integer(),
  }),
  clusters: Type.Array(ClusterRow),
  problems: Type.Array(ProblemRow, {
    description:
      "Open problems, critical first, then the newest (1.22.0, ADR-317): one per alert item of a cluster's or fleet's Problems list, one rule on one thing",
  }),
  totals: Type.Object(
    {
      alerts: Type.Integer({ description: "Firing, unsilenced alerts: the problems' alerts" }),
      problems: Type.Integer({
        description:
          'Open problems as the Problems lists count them: the problems, findings with no alert (GET /problems lists them) and each down monitor once',
      }),
      critical: Type.Integer({ description: 'Problems' }),
      warning: Type.Integer({ description: 'Problems' }),
    },
    {
      description:
        "The page counts problems everywhere (1.22.0): the same count as the sidebar's (GET /problems/all)",
    },
  ),
  applications: Type.Object(
    {
      total: Type.Integer(),
      down: Type.Integer({ description: 'With an open critical problem' }),
      degraded: Type.Integer({ description: 'With an open warning problem and no critical one' }),
    },
    { description: 'The applications WatchLog monitors (integrations)' },
  ),
  lastResolved: Type.Union([
    Type.Object({
      title: Type.String(),
      cluster: ClusterRef,
      resolvedAt: DateTime,
      durationSeconds: Type.Integer(),
    }),
    Type.Null(),
  ]),
  resolvedThisWeek: Type.Integer(),
  certificatesExpiring: Type.Object({
    count: Type.Integer({ description: 'Certificates that expire within 14 days, or have' }),
    places: Type.Array(Type.Object({ ...ClusterRef.properties, count: Type.Integer() })),
  }),
  jobsFailing: Type.Object({
    count: Type.Integer({ description: 'Scheduled jobs failing now' }),
    jobs: Type.Array(
      Type.Object({ name: Type.String(), node: Type.String(), cluster: ClusterRef }),
      { description: 'The first ten, by name' },
    ),
  }),
  whatChanged: Type.Object({
    rows: Type.Array(
      Type.Object({
        ...RowSchema.properties,
        cluster: ClusterRef,
        points: Type.Optional(
          Type.Array(Type.Array(N), {
            description:
              '[unix seconds, value] over the last 24 hours, the first 3 rows only (1.9.0)',
          }),
        ),
      }),
    ),
    total: Type.Integer(),
    learning: Type.Array(Type.Object({ ...ClusterRef.properties, until: S })),
  }),
  alertsSent: Type.Object({
    total: Type.Integer(),
    channels: Type.Array(
      Type.Object({ ...Channel.properties, sent: Type.Integer(), failed: Type.Integer() }),
    ),
  }),
  uptime: Type.Object(
    {
      monitors: Type.Integer({ description: 'Uptime monitors not paused' }),
      down: Type.Array(
        Type.Object({
          monitorId: Type.String({ format: 'uuid' }),
          name: Type.String(),
          target: Type.String(),
          since: DateTime,
          // A string always: v1 promised one (ADR-126).
          alertId: Type.String({
            description: 'Its alert; empty when the "Uptime monitor down" rule is off',
          }),
          error: S,
          why: Type.Union([
            Type.Object({
              state: Type.Union([Type.Literal('likely'), Type.Literal('possible')]),
              text: Type.String(),
            }),
            Type.Null(),
          ]),
          servedBy: Type.Union([
            Type.Object({
              kind: Type.String(),
              name: Type.String(),
              clusterId: Type.String(),
              clusterName: Type.String(),
              clusterKind: Type.String(),
              namespace: Type.Optional(Type.String()),
              workloadKind: Type.Optional(Type.String()),
              host: Type.Optional(Type.String()),
              id: Type.Optional(Type.String()),
              gone: Type.Boolean(),
            }),
            Type.Null(),
          ]),
          checkedFrom: Type.Union([ClusterRef, Type.Null()]),
          clusters: Type.Array(ClusterRef, {
            description: 'Where its cluster Problems list it: linked there, or checked from there',
          }),
        }),
        {
          description:
            "Down monitors (their uptime.down alert firing), the longest down first. Their alerts have no cluster, so they are not among the problem rows; they count in their clusters' pills",
        },
      ),
    },
    { description: 'Uptime (ADR-290): Cloud and the demo; elsewhere 0 and none' },
  ),
  housekeeping: Type.Object({
    latestVersion: Type.String(),
    oldAgents: Type.Array(
      Type.Object({
        cluster: ClusterRef,
        count: Type.Integer(),
        versions: Type.Array(Type.String()),
      }),
    ),
    failingChannels: Type.Array(Type.Object({ ...Channel.properties, since: DateTime, error: S })),
    deliveringChannels: Type.Array(Channel),
    noChannel: Type.Array(ClusterRef),
    ebpfOff: Type.Array(
      Type.Object({
        cluster: ClusterRef,
        count: Type.Integer(),
        reasons: Type.Array(Type.String()),
      }),
    ),
  }),
});

/** Facts of a story's sentence: names, counts, times (worded by the dashboard, ADR-147). */
const Facts = Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Null()]));
const Sentence = Type.Object({ code: Type.String(), facts: Facts });
const ChangeKind = Type.String({
  description:
    "Recent changes' kind: rollout, image, scale, compose, recreate, unit_changed, release, service_restart, external",
});

/** One thing the story reaches, numbered as the map rings it (1: where it started). */
const StoryThing = Type.Object({
  n: Type.Integer({ minimum: 1 }),
  subject: Type.Union([Subject, Type.Null()], {
    description:
      "What it is, as the map's tiles name it; null when its alert names nothing with a page",
  }),
  alertId: Type.String({ format: 'uuid', description: 'Its first alert in the story' }),
  title: Type.String({ description: 'That alert, as the problem row words it' }),
  severity: Severity,
  since: DateTime,
});

const StoryStep = Type.Object({
  kind: Type.Union([
    Type.Literal('change'),
    Type.Literal('started'),
    Type.Literal('reached'),
    Type.Literal('now'),
    Type.Literal('resolved'),
  ]),
  at: DateTime,
  thing: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()], {
    description: 'The thing it is about (started, reached)',
  }),
  change: Type.Optional(
    Type.Object({
      name: Type.String(),
      kind: Type.Union([ChangeKind, Type.Null()]),
      step: Type.Union([Sentence, Type.Null()], {
        description:
          "The probable cause's change step (causes.step.<code>); null from Recent changes",
      }),
      facts: Facts,
      before: Type.Integer({ description: 'Seconds from the change to the first alert' }),
    }),
  ),
  cause: Type.Optional(
    Type.Union([
      Type.Object({
        state: Type.Union([Type.Literal('likely'), Type.Literal('possible'), Type.Literal('none')]),
        headline: Sentence,
      }),
      Type.Null(),
    ]),
  ),
  link: Type.Optional(
    Type.Object({
      code: Type.Union([
        Type.Literal('calls'),
        Type.Literal('routes'),
        Type.Literal('inside'),
        Type.Literal('same_host'),
      ]),
      from: Type.Integer({ minimum: 1 }),
      to: Type.Integer({ minimum: 1 }),
      facts: Facts,
    }),
  ),
  end: Type.Optional(
    Type.Object({
      count: Type.Integer({ minimum: 1 }),
      seconds: Type.Integer({ minimum: 0 }),
      clears: Type.Boolean({
        description:
          'Every thing reached hangs on where it started through calls, routes or inside',
      }),
    }),
  ),
});

/** Vitals' replay (1.17.0, ADR-310): the story of one problem. */
export const VitalsStorySchema = Type.Object({
  cluster: ClusterRef,
  from: DateTime,
  to: Type.Union([DateTime, Type.Null()], {
    description: 'When the problem resolved; null while it is open (the story runs to now)',
  }),
  now: DateTime,
  things: Type.Array(StoryThing),
  steps: Type.Array(StoryStep, { minItems: 2, maxItems: 6 }),
});
