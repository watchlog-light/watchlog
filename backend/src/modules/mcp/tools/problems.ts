// SPDX-License-Identifier: AGPL-3.0-only
// get_problems (ADR-128): the dashboard's "Needs attention" list for one cluster.
import { Type } from 'typebox';
import type { ProblemClass } from '../../overview/classes.js';
import { BREAK_IN_RULE } from '../../security/alerts.js';
import type { ProblemKind } from '../../overview/about.js';
import { reasonSentence } from './applications.js';
import { clusterField, resolveCluster, type ClusterRef } from '../clusters.js';
import { labels, message, name, text, ToolError } from '../output.js';
import type { ApiAlert } from './alerts.js';
import { problemSubject } from '../../causes/likely.js';
import { formatSubject } from '../../causes/subject.js';
import { likelyField, type ApiLikelyCause } from './causes.js';
import { ClusterArg, defineTool, describe, NamespaceArg, summary } from './common.js';

const MAX_PROBLEMS = 50;

interface OverviewProblem {
  severity: 'critical' | 'warning';
  type: 'crashloop' | 'oom' | 'connections' | 'nodes' | 'other';
  class: ProblemClass;
  kind: ProblemKind;
  facts: Record<string, unknown>;
  why: string | null;
  since: string | null;
  alertId: string | null;
  object: { kind: string; namespace: string | null; name: string } | null;
  related: number;
  likelyCause?: ApiLikelyCause;
}

interface Overview {
  health: string;
  problems: {
    items: OverviewProblem[];
    critical: number;
    warning: number;
    questions: number;
    silenced: number;
  };
}

/** WatchLog's explanation of a problem type, without any name in it (ADR-129). */
function reason(p: OverviewProblem, kind: ClusterRef['kind']): string {
  if (p.class === 'question')
    return 'Not a failure: it talks to an internet address nobody marked as expected. Is that right?';
  switch (p.type) {
    case 'crashloop':
      return kind === 'server'
        ? 'Restarting repeatedly: the container keeps exiting.'
        : 'Restarting repeatedly (CrashLoopBackOff): a container keeps exiting.';
    case 'oom':
      return 'Killed for using more memory than its limit (OOMKilled).';
    case 'connections':
      return 'Connections to it are failing.';
    case 'nodes':
      return kind === 'server'
        ? 'A Docker host is not reporting or is short of resources.'
        : 'A node is not ready or is under pressure.';
    case 'other':
      return p.alertId ? 'An alert rule is firing; see `rule`.' : foundReason(p.kind);
  }
}

/** What WatchLog found by itself, with no alert: its rule is off, or there is none. */
function foundReason(kind: ProblemKind): string {
  switch (kind) {
    case 'certificate':
      return 'A certificate expired, expires soon or is served wrong; see list_certificates.';
    case 'job':
      return 'A scheduled job failed, did not run or is slow; see list_scheduled_jobs.';
    case 'application':
      return 'A monitored application needs a look; `detail` says why.';
    case 'monitor':
      return 'An Uptime monitor is down.';
    default:
      return 'WatchLog found it, with no alert.';
  }
}

/** The dashboard's line; an application's is worded from its finding's code. */
function detailOf(p: OverviewProblem): string | null {
  const code = p.facts.finding;
  return p.why ?? (typeof code === 'string' ? reasonSentence({ code, facts: p.facts }) : null);
}

/** What a problem is about, as data: Kubernetes namespace and name, or Docker host and name. */
function objectField(
  kind: ClusterRef['kind'],
  object: OverviewProblem['object'],
  alertLabels?: Record<string, string>,
) {
  if (object) {
    // On a fleet the object's `namespace` is its host (ADR-110).
    return kind === 'server' && object.namespace
      ? { kind: object.kind, host: name(object.namespace), name: name(object.name) }
      : { kind: object.kind, namespace: name(object.namespace), name: name(object.name) };
  }
  return alertLabels ? labels(alertLabels) : null;
}

export const getProblemsTool = defineTool({
  name: 'get_problems',
  title: 'Get problems',
  description: describe(
    'What needs attention in one cluster right now: the dashboard\'s "Needs attention" list. Start here for "what is wrong?".',
    'On Kubernetes: crash-looping or OOM-killed pods, nodes not ready, failing connections and firing alerts. On a Server fleet: restarting, unhealthy or OOM-killed containers, silent hosts and firing alerts. On both: the certificates, scheduled jobs and monitored applications that need a look and the down Uptime monitors, also when no alert rule covers them.',
    `Returns health (ok, warning or critical), counts (questions apart from critical and warning), and up to ${MAX_PROBLEMS} problems, most severe first. Each has severity, class (what to do first: broken = something stopped or fails; slower = a number past its threshold while the thing works; soon = it runs out or expires; question = nothing is wrong, is this right?), kind (what it is about: application, workload, container, service, process, server, node, volume, job, certificate, monitor, destination, device, cluster), type (crashloop, oom, connections, nodes, other), reason (WatchLog's explanation), object (kind, namespace and name on Kubernetes; host and container name on Docker), detail (the dashboard's line, e.g. the last exit code), since, alertId and rule when an alert covers it, subject (what explain_problem takes) and likelyCause when one cause likely explains it (from fixed rules over collected data, no score: rule, headline as a code with its facts, since). A problem without likelyCause has only possible causes, no clear one, or was not worked out in time: explain_problem tells which. When the list is cut, pass \`namespace\` (Kubernetes) to narrow it.`,
    "Next steps: explain_problem with a problem's subject for its probable cause and evidence; explain_alert for a problem with an alertId; get_security when the rule is security.break_in; get_pod for a pod or container; get_workload for a Deployment or a Compose service.",
    'Example question: "Why is my prod cluster red?"',
  ),
  input: Type.Object(
    {
      cluster: ClusterArg,
      namespace: NamespaceArg('Kubernetes only: problems in this namespace.'),
    },
    { additionalProperties: false },
  ),
  summarize: (a) => summary(a.cluster, a.namespace),
  async run(args, { api }) {
    const cluster = await resolveCluster(api, args.cluster);
    if (args.namespace && cluster.kind === 'server') {
      throw new ToolError(
        'Namespaces are a Kubernetes notion; this cluster is a Server fleet.',
        'Leave `namespace` out. Docker problems name their host and container.',
        { cluster: clusterField(cluster) },
      );
    }
    const [overview, alerts] = await Promise.all([
      api.get<Overview>(`/clusters/${cluster.id}/overview`, { namespaces: args.namespace }),
      api.get<{ alerts: ApiAlert[] }>('/alerts', {
        view: 'firing',
        clusterId: cluster.id,
        limit: 200,
      }),
    ]);
    const byId = new Map(alerts.alerts.map((a) => [a.id, a]));
    const subjectOf = (x: OverviewProblem) => {
      const s = problemSubject(x, cluster.kind);
      return s ? { subject: text(formatSubject(s), 700) } : {};
    };
    const p = overview.problems;
    const items = p.items.slice(0, MAX_PROBLEMS).map((x) => {
      const alert = x.alertId ? byId.get(x.alertId) : undefined;
      return {
        severity: x.severity,
        class: x.class,
        kind: x.kind,
        type: x.type,
        reason:
          alert?.rule.key === BREAK_IN_RULE
            ? 'Signs of a break-in: get_security says what happened and what stops it.'
            : reason(x, cluster.kind),
        object: objectField(cluster.kind, x.object, alert?.labels),
        detail: message(detailOf(x)),
        since: x.since,
        ...(x.alertId ? { alertId: x.alertId } : {}),
        ...(alert ? { rule: { key: alert.rule.key, name: text(alert.rule.name, 120) } } : {}),
        ...(x.related > 0 ? { alsoAffected: x.related } : {}),
        ...subjectOf(x),
        ...(x.likelyCause ? { likelyCause: likelyField(x.likelyCause) } : {}),
      };
    });
    return {
      body: {
        cluster: clusterField(cluster),
        health: overview.health,
        summary:
          p.items.length === 0
            ? 'No problems.'
            : `${p.critical} critical, ${p.warning} warning${p.questions ? `, ${p.questions} to confirm` : ''}${p.silenced ? `, ${p.silenced} silenced` : ''}.`,
        counts: {
          critical: p.critical,
          warning: p.warning,
          questions: p.questions,
          silenced: p.silenced,
        },
      },
      list: {
        key: 'problems',
        items,
        total: p.items.length,
        noun: 'problems',
        narrow:
          cluster.kind === 'kubernetes'
            ? 'Pass `namespace` to see one namespace.'
            : 'The most severe come first.',
      },
    };
  },
});
