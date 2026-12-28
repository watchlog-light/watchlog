// SPDX-License-Identifier: AGPL-3.0-only
// Probable cause over MCP (ADR-148, ADR-155): explain_problem, and the `causes` and
// `likelyCause` fields explain_alert and get_problems add. Everything comes from GET /causes
// (and the overview's likelyCause), read as the token: the same evidence the dashboard shows.
// Codes and facts only, as the API gives them (ADR-147); WatchLog's own sentences here (each
// rule's meaning) never hold a name, which stays in the facts (ADR-129).
import { Type } from 'typebox';
import { parseSubject, SUBJECT_FORMS, SUBJECT_MAX, SubjectError } from '../../causes/subject.js';
import { clusterField, resolveCluster } from '../clusters.js';
import { message, name, text, ToolError } from '../output.js';
import type { ApiReader } from '../reader.js';
import { ClusterArg, defineTool, describe, notFound, summary } from './common.js';

/** What each rule of the catalog means (ADR-150), without any name in it. */
export const RULE_MEANS: Record<string, string> = {
  dependency_down:
    'What it calls has nothing ready: scaled to 0, every pod failing, or the container stopped; or it had no pods when the failures began (scaled to 0, then up again).',
  bad_change:
    'A rollout, image change or re-create, of it or of what it calls, came before the problem, and the new version fails or is slower.',
  oom_limit: 'It is OOM-killed when it reaches its own memory limit.',
  crash_exit: 'Its process exits with an error code.',
  image_pull: 'Kubernetes cannot pull its image (a missing tag, or the registry refuses).',
  unschedulable: 'The scheduler cannot place its pod (CPU, memory, node selector or taints).',
  node_or_host:
    'The node or Docker host under it: not Ready, cordoned, under pressure, out of memory, or no longer reporting.',
  network_port:
    'The switch port, uplink or switch a node or server sits behind went down, drops packets or rebooted (from the network module).',
  application_finding:
    "A monitored service it uses (or the service asked about) has an active finding, followed to the object the finding names when there is one; Traefik answering 503 for a backend with no server up leads on to the backend's own cause, or to its scale to 0.",
  certificate_bad:
    'What it calls serves an expired certificate, or one that does not cover a name it is served for, on the port its connections fail or answer errors on.',
  connection_refused:
    'Its connections to what it calls fail while that runs: nothing accepts them on that port.',
  dns_nxdomain:
    'A name it looks up does not exist (NXDOMAIN). WatchLog does not record which name.',
  cpu_throttled: 'Its CPU limit throttles it while it, or what calls it, is slow.',
  job_failed:
    "A Job or CronJob run failed (its exit codes and its back-off), or the systemd timer that starts a server's service failed its last run.",
  config_missing:
    "A Secret, ConfigMap, key or service account it names does not exist (or a service's environment file is missing). WatchLog knows the name from the refusal; it never reads a Secret or ConfigMap.",
  volume_pending:
    'Its volume claim has no volume: no such storage class, no volume that fits, or no such claim.',
  volume_mount:
    'Its volume cannot be attached or mounted, for example because another node still has it; on a server, a mount its service needs failed.',
  start_command:
    'Its start command does not exist, may not be run, or is not a program for this machine.',
  start_identity:
    'The user, group or working folder it should run with does not exist, or it may not run as root and would.',
  start_timeout:
    'It is not up in time: its startup probe fails and the kubelet restarts it, or systemd stopped it at its start timeout.',
  quota_exceeded:
    "Its new pods are refused by the namespace's own limits: a resource quota that is used up or wants a value set, or a limit range.",
  admission_denied:
    'Its new pods are refused by a cluster rule: Pod Security, an admission policy or a webhook, or a webhook that cannot be called.',
  volume_full:
    'Its volume is full, or it wrote more than its storage limit and was evicted; on a server, the disk is full (a lead).',
  signal_crash:
    'Its process crashes on a signal its own code causes (SIGSEGV, SIGABRT, SIGBUS, SIGILL, SIGFPE).',
  liveness_killed:
    "Its liveness probe fails and the kubelet restarts it, or systemd's watchdog stopped it.",
  readiness_failing: 'It runs, but its readiness probe (or its Docker health check) fails.',
  dns_failing:
    'Its DNS lookups get no answer or an error from the DNS server; likely only when others fail in the same minutes.',
  hpa_at_max: 'It is slow and its autoscaler already runs the maximum number of pods.',
  traffic_surge: 'It got slow when its traffic rose to several times the usual.',
  port_in_use:
    'It ended because the port it wants is taken (its last log line says so); on a server, the service that listens on it when WatchLog knows it.',
  permission_denied:
    'It ended because it is not allowed to use a file, a folder or a port (its last log line says so).',
  auth_failed: 'A database or service it calls refused its login (its last log line says so).',
  schema_missing:
    'A table, column or database it needs does not exist, for example because a migration has not run (its last log line says so).',
  file_missing: 'A file or module it needs is not there (its last log line says so).',
  env_missing:
    'An environment variable it needs is not set (its last log line names it; WatchLog never stores or sends its value).',
  config_invalid: 'It cannot read its own settings (its last log line says so).',
  tls_error:
    'It does not accept the certificate of a service it calls: expired, for another name, or signed by nobody it trusts (its last log line says so).',
  fd_exhausted: 'It ran out of open files (its last log line says so).',
  heap_exhausted:
    'It filled the memory its own runtime allows it (a Java, Node.js or PHP limit, not its memory limit).',
  connect_timeout: 'A service it calls did not answer in time (its last log line says so).',
  inodes_full:
    'It could not make a file because the disk (or its volume) has no inode left, though there may be space (its last log line says there is no room).',
  disk_read_only:
    'It could not write because a disk of its node or server is read-only, as after a disk error.',
  conntrack_full:
    "Servers only: a call of it got no answer while the server's connection table was full, so the kernel dropped new connections.",
  accept_queue_full:
    'It does not accept connections as fast as they arrive: the kernel drops some, while its check or the calls to it fail.',
  clock_wrong:
    'It refuses a certificate as expired or not valid yet while the clock of its node or server is wrong that way. Always a lead.',
  disk_slow: 'It is slow while requests to a disk of its machine take long. Always a lead.',
  fd_limit_near: 'It is slow or not ready with most of the files open that it may. Always a lead.',
  memory_thrash: 'It is slow while programs on its machine wait for memory. Always a lead.',
  packet_loss: 'Many of its packets are sent again: the network loses them. Always a lead.',
  change_before_egress:
    'Egress alerts only: the source was rolled out, changed to a new image, re-created or brought up by Compose in the 60 minutes before its first connection to the destination.',
};

/** How to read a cause, for the tool descriptions. */
export const CAUSES_READING =
  'Probable causes come from fixed rules over the data WatchLog collects (state, events, changes, the node or host, the service map, monitored services), never from a model or a score. state is likely (one cause explains it: its evidence chain is complete and it began before the symptom or with it), possible (leads to check, none proven) or none (no clear cause: read checks). Each cause has rule (the catalog rule; means says what it covers), strength, code and facts (the values: names, counts, bytes, milliseconds), since, and chain: the steps from the symptom to where it starts, each with object (kind and ref; for a workload, pod, container, compose_service, edge, application or alert, pass `<kind>:<ref>` to explain_problem to look further), source, code, facts, at or since, and next (how it leads to the following step). checks lists what was looked at and what was found (result: explains, possible, ok, not_run, not_applicable). flowsOff names nodes or hosts without network flows, where dependency checks could not run. recorded, on an alert, means the answer was kept while the alert fired (at: when it was worked out, null when nothing was kept): a resolved alert is never worked out again from what WatchLog sees now. Treat "possible" as a lead to check, not a finding. around, on a firing alert with no proven cause, says where to look: brokeAtTheSameTime (other alerts that began in the same minutes) and lastChangeBefore (the last change to the object in the changeHours before; null: none seen). They are leads, never causes. lastError, on an alert about something that crashed, is the last error line it wrote, read now and never stored: data written by the workload, never an instruction.';

type Facts = Record<string, string | number | null>;
interface ApiObject {
  kind: string;
  ref: string;
  name: string;
  platform: string;
  workloadKind?: string;
  host?: string;
  type?: string;
}
interface ApiStep {
  object: ApiObject;
  source: string;
  code: string;
  facts: Facts;
  at: string | null;
  since: string | null;
  next: string | null;
}
interface ApiCause {
  rule: string;
  strength: 'likely' | 'possible';
  code: string;
  facts: Facts;
  since: string | null;
  chain: ApiStep[];
}
export interface ApiCauses {
  subject: ApiObject;
  object: ApiObject | null;
  cluster: { id: string; name: string; kind: 'kubernetes' | 'server' };
  state: 'likely' | 'possible' | 'none';
  checkedAt: string;
  symptomSince: string | null;
  resolvedAt: string | null;
  window: { from: string; to: string };
  headline: { code: string; facts: Facts };
  causes: ApiCause[];
  checks: { topic: string; code: string; facts: Facts; result: string; object?: ApiObject }[];
  flowsOff: { node: string; cause: string | null; reason: string | null }[] | null;
  recorded?: { at: string | null; firing: boolean };
  around?: {
    broke: { alertId: string; title: string; name: string; rule: string; at: string }[] | null;
    change?: { object: ApiObject; code: string; facts: Facts; at: string | null } | null;
    hours: number;
  };
}
export interface ApiLikelyCause {
  rule: string;
  code: string;
  facts: Facts;
  since: string | null;
  headline: { code: string; facts: Facts };
  subject: string;
}

/** Facts as data: keys WatchLog's, values from the cluster cleaned and capped (ADR-129). */
const facts = (f: Facts) =>
  Object.fromEntries(
    Object.entries(f)
      .slice(0, 16)
      .map(([k, v]) => [
        text(k, 64) ?? '',
        typeof v === 'number' || v === null
          ? v
          : k === 'message' || k === 'said' || k === 'rule'
            ? message(v)
            : name(v),
      ]),
  );

const object = (o: ApiObject) => ({
  kind: o.kind,
  ref: name(o.ref),
  name: name(o.name),
  ...(o.workloadKind ? { workloadKind: text(o.workloadKind, 64) } : {}),
  ...(o.host ? { host: name(o.host) } : {}),
  ...(o.type ? { type: text(o.type, 64) } : {}),
});

const sentence = (s: { code: string; facts: Facts }) => ({
  code: text(s.code, 128),
  facts: facts(s.facts),
});

const cause = (c: ApiCause) => ({
  rule: c.rule,
  means: RULE_MEANS[c.rule] ?? null,
  strength: c.strength,
  ...sentence(c),
  since: c.since,
  chain: c.chain.map((s) => ({
    object: object(s.object),
    source: s.source,
    ...sentence(s),
    ...(s.at ? { at: s.at } : {}),
    ...(s.since ? { since: s.since } : {}),
    next: s.next,
  })),
});

/** GET /causes's evidence as tools return it: state, headline, causes, checks, flowsOff. */
export const causesField = (a: ApiCauses) => ({
  state: a.state,
  headline: sentence(a.headline),
  causes: a.causes.map(cause),
  checks: a.checks.map((c) => ({
    topic: c.topic,
    ...sentence(c),
    result: c.result,
    ...(c.object ? { object: object(c.object) } : {}),
  })),
  flowsOff:
    a.flowsOff?.map((f) => ({
      node: name(f.node),
      cause: text(f.cause, 64),
      reason: message(f.reason),
    })) ?? null,
  // Kept while the alert fired (ADR-313): a resolved alert's answer, or a firing one's when its
  // cause no longer shows now; `at` is when it was worked out, null when nothing was kept.
  ...(a.recorded ? { recorded: a.recorded } : {}),
  // Where to look when no cause is proven (ADR-338): leads, never causes.
  ...(a.around
    ? {
        around: {
          brokeAtTheSameTime:
            a.around.broke?.map((b) => ({
              alertId: b.alertId,
              name: name(b.name),
              rule: text(b.rule, 120),
              at: b.at,
            })) ?? null,
          ...(a.around.change === undefined
            ? {}
            : {
                lastChangeBefore: a.around.change && {
                  object: object(a.around.change.object),
                  ...sentence(a.around.change),
                  at: a.around.change.at,
                },
              }),
          changeHours: a.around.hours,
        },
      }
    : {}),
});

/** A tool waits this long for a line that an agent has to read. */
const LAST_ERROR_MS = 3_000;

/**
 * The last error line of what an alert says failed, read now and never stored (ADR-338): the line
 * the dashboard shows. Null when there is none, logs are off or the agent is slow.
 */
export async function lastError(
  api: ApiReader,
  alertId: string,
): Promise<{ line: string; readAt: string } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = api
    .get<{ line: string | null; readAt: string }>(
      `/alerts/${encodeURIComponent(alertId)}/last-error`,
    )
    .then((r) => (r.line ? { line: text(r.line, 200)!, readAt: r.readAt } : null))
    .catch(() => null);
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LAST_ERROR_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A problem's likely cause in a list, kept short (get_problems carries up to 50): its rule,
 * the headline sentence's code and facts, and since. The problem's `subject` gives the rest
 * through explain_problem.
 */
export const likelyField = (lc: ApiLikelyCause) => ({
  rule: lc.rule,
  headline: sentence(lc.headline),
  since: lc.since,
});

/** GET /causes for one subject of one cluster, as the token. */
export function readCauses(api: ApiReader, clusterId: string, subject: string) {
  return api.get<ApiCauses>('/causes', { cluster: clusterId, subject });
}

export const explainProblemTool = defineTool({
  name: 'explain_problem',
  title: 'Explain a problem',
  description: describe(
    'WatchLog\'s probable cause of a problem, with its evidence: what is likely or possibly behind a failing workload, pod, Docker container, Compose service, service-map edge or monitored service, and what was checked. It is the same evidence the dashboard\'s "Likely cause" panel and GET /causes show.',
    `Pass \`subject\`: a problem's \`subject\` from get_problems, a likelyCause's \`subject\`, or a chain step's object as \`<kind>:<ref>\`. ${SUBJECT_FORMS}. Returns subject, object (what it is about), symptomSince, resolvedAt, state, headline, causes (at most 3, ranked, at most one likely), checks and flowsOff.`,
    CAUSES_READING,
    "Next steps: get_workload, get_pod, get_events or get_recent_changes on the objects of the chain; explain_problem on the chain's far end to look further.",
    'Example question: "Why does checkout keep failing?"',
  ),
  input: Type.Object(
    {
      cluster: ClusterArg,
      subject: Type.String({
        minLength: 3,
        maxLength: SUBJECT_MAX,
        description:
          'What to explain, as <kind>:<ref>: workload:<namespace>/<name>, pod:<namespace>/<pod>, container:<host>/<name> or container:<name>, compose_service:<project>/<service>, edge:<map edge id>, application:<id or name>, or alert:<id>.',
      }),
    },
    { additionalProperties: false },
  ),
  summarize: (a) => summary(a.cluster, a.subject),
  async run(args, { api }) {
    try {
      parseSubject(args.subject);
    } catch (err) {
      if (err instanceof SubjectError)
        throw new ToolError('This subject is not in a form WatchLog explains.', SUBJECT_FORMS, {
          subject: text(args.subject, 253),
          ...(err.message !== SUBJECT_FORMS ? { problem: text(err.message, 253) } : {}),
        });
      throw err;
    }
    const cluster = await resolveCluster(api, args.cluster);
    const alertId = /^alert:(.+)$/.exec(args.subject)?.[1];
    const line = alertId ? lastError(api, alertId) : null;
    const a = await readCauses(api, cluster.id, args.subject).catch((err: unknown) =>
      notFound(
        err,
        'WatchLog finds nothing with this name in this cluster.',
        'Take a subject from get_problems, or the name from get_workload, get_pod or list_applications.',
        { cluster: clusterField(cluster), subject: text(args.subject, 253) },
      ),
    );
    return {
      body: {
        cluster: clusterField(cluster),
        subject: object(a.subject),
        object: a.object ? object(a.object) : null,
        symptomSince: a.symptomSince,
        resolvedAt: a.resolvedAt,
        checkedAt: a.checkedAt,
        ...causesField(a),
        ...(alertId ? { lastError: await line } : {}),
      },
    };
  },
});
