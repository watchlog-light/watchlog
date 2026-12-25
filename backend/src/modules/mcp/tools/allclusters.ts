// SPDX-License-Identifier: AGPL-3.0-only
// get_all_clusters (ADR-226): "is anything wrong anywhere?" in one call. The same summary as
// the All clusters and fleets page (GET /overview/all), without the sparklines. Pro: Cloud
// and the live demo register it; Community doesn't (as get_what_changed, ADR-202).
import { Type } from 'typebox';
import { ApiReadError } from '../reader.js';
import { name, text, ToolError } from '../output.js';
import type { ProblemKind } from '../../overview/about.js';
import type { ProblemClass } from '../../overview/classes.js';
import { likelyField, type ApiLikelyCause } from './causes.js';
import { defineTool, describe, round, summary } from './common.js';

/** Problems the tool returns at most. */
export const MCP_ALL_PROBLEMS = 30;

export const ALL_CLUSTERS_REFUSAL =
  'All clusters and fleets is part of WatchLog Pro; this organization is on Free.';

interface Ref {
  id: string;
  name: string;
  kind: 'kubernetes' | 'server';
}
interface ApiAll {
  range: number;
  counts: { all: number; kubernetes: number; server: number };
  hosts: { nodes: number; servers: number; notReporting: number };
  clusters: (Ref & {
    status: string;
    version: string | null;
    hosts: number;
    reporting: { live: number; total: number };
    cpu: { now: number | null };
    memory: number | null;
    problems: { critical: number; warning: number };
    whatChanged: number | null;
    alerts: number;
    certificates: { total: number; expiring: number };
    jobs: { total: number; failing: number };
  })[];
  certificatesExpiring: { count: number; places: (Ref & { count: number })[] };
  jobsFailing: { count: number; jobs: { name: string; node: string; cluster: Ref }[] };
  problems: {
    severity: string;
    class: ProblemClass;
    kind: ProblemKind;
    title: string;
    why: string | null;
    since: string | null;
    alertId: string | null;
    likelyCause?: ApiLikelyCause;
    places: { cluster: Ref; alertId: string | null }[];
    alerts: { id: string; title: string; severity: string; since: string | null }[];
  }[];
  totals: { alerts: number; problems: number; critical: number; warning: number };
  applications: { total: number; down: number; degraded: number };
  whatChanged: { total: number; learning: Ref[] };
  uptime?: {
    monitors: number;
    down: {
      name: string;
      target: string;
      since: string;
      alertId: string;
      error: string | null;
      why: { state: string; text: string } | null;
      servedBy: { kind: string; name: string; clusterName: string } | null;
      checkedFrom: Ref | null;
    }[];
  };
  housekeeping: {
    latestVersion: string;
    oldAgents: { cluster: Ref; count: number; versions: string[] }[];
    failingChannels: { name: string; type: string; since: string }[];
    noChannel: Ref[];
    ebpfOff: { cluster: Ref; count: number }[];
  };
}

const ref = (r: Ref) => ({ id: r.id, name: name(r.name), kind: r.kind });

/** The page's status sentence, in words an assistant can repeat. */
export function statusSentence(a: Pick<ApiAll, 'counts' | 'clusters' | 'uptime'>): string {
  const down = a.uptime?.down ?? [];
  // Down monitors (ADR-290) after the clusters: a site can be down with every cluster healthy.
  const uptime = !down.length
    ? ''
    : down.length === 1
      ? ` 1 uptime monitor is down: ${name(down[0]!.name)}.`
      : ` ${down.length} uptime monitors are down: ${down
          .slice(0, 5)
          .map((m) => name(m.name))
          .join(', ')}${down.length > 5 ? '…' : ''}.`;
  return clustersSentence(a) + uptime;
}

function clustersSentence(a: Pick<ApiAll, 'counts' | 'clusters'>): string {
  const bad = a.clusters.filter((c) => c.status === 'critical' || c.status === 'warning');
  const n = a.counts.all;
  if (n === 0) return 'This organization has no Kubernetes cluster or Server fleet yet.';
  if (bad.length === 0)
    return n === 1
      ? 'The one cluster or fleet is healthy.'
      : `All ${n} clusters and fleets are healthy.`;
  return bad.length === 1
    ? `1 of ${n} clusters and fleets needs attention: ${bad[0]!.name}.`
    : `${bad.length} of ${n} clusters and fleets need attention: ${bad.map((c) => c.name).join(', ')}.`;
}

export const getAllClustersTool = defineTool({
  name: 'get_all_clusters',
  title: 'All clusters and fleets',
  description: describe(
    'Every Kubernetes cluster and Server fleet of the organization at once: use it first for "is anything wrong anywhere?", "which cluster needs attention?" or "what is broken across prod and staging?". Returns `status` (one sentence), the counts, `problems` (every open problem, critical first, then the most recent: severity, class (broken, slower, soon, or question: nothing is wrong, is this right?), kind (what it is about), title, why, since, the likely cause when known, `places`, the cluster or fleet it is open in, and `alertCount` with the first 10 `alerts` it holds: a problem is one alert item of the problems list of a cluster or fleet, one rule on one thing, so two services failing under one rule are two problems, each with its own cause), `totals` (firing alerts; problems, critical and warning, counted as get_problems counts them: also findings with no alert and each down Uptime monitor once), `applications` (monitored applications: total, down, degraded), `uptime` (Uptime monitors not paused, and the down ones: name, address, since, what its check found, why when it is linked to what serves it, and where it is checked from), `clusters` (one row each: status critical, warning, healthy or waiting for its first agent; agents reporting of total; CPU now and memory as ratios; open problems; What changed in the last 24 hours, null while learning; alerts sent in the range; certificates with how many expire within 14 days; scheduled jobs with how many are failing), `certificatesExpiring` and `jobsFailing` (the totals and where) and `housekeeping` (agents older than the server, failing alert channels, clusters with no channel, eBPF off).',
    `\`kind\`: all (default), kubernetes or server. \`range\`: 1h, 6h, 24h (default), 7d or 30d, for CPU and alerts. At most ${MCP_ALL_PROBLEMS} problems; \`truncated\` says when cut. For one problem's evidence use explain_problem or explain_alert with its place's cluster; for one cluster, get_problems. Part of WatchLog Pro: on Free the tool says so.`,
    'Example question: "Is anything wrong in any of our clusters?"',
  ),
  input: Type.Object(
    {
      kind: Type.Optional(
        Type.Union([Type.Literal('all'), Type.Literal('kubernetes'), Type.Literal('server')], {
          description: 'Which kind to show (default all).',
        }),
      ),
      range: Type.Optional(
        Type.Union(
          [
            Type.Literal('1h'),
            Type.Literal('6h'),
            Type.Literal('24h'),
            Type.Literal('7d'),
            Type.Literal('30d'),
          ],
          { description: 'The range for CPU and alerts sent (default 24h).' },
        ),
      ),
    },
    { additionalProperties: false },
  ),
  summarize: (a) => summary(a.kind, a.range),
  async run(args, { api }) {
    const seconds = { '1h': 3600, '6h': 21_600, '24h': 86_400, '7d': 604_800, '30d': 2_592_000 }[
      args.range ?? '24h'
    ];
    let a: ApiAll;
    try {
      a = await api.get<ApiAll>('/overview/all', { range: seconds, kind: args.kind ?? 'all' });
    } catch (err) {
      if (err instanceof ApiReadError && err.status === 403) {
        throw new ToolError(
          ALL_CLUSTERS_REFUSAL,
          'An Owner or Admin sees the plan in WatchLog under Settings → Plan & billing. list_clusters and get_problems work on Free.',
        );
      }
      if (err instanceof ApiReadError && err.status === 400) {
        throw new ToolError(
          "That range is beyond this organization's retention.",
          'Pass a shorter `range`, such as 24h.',
          { apiError: text(err.detail, 200) },
        );
      }
      throw err;
    }
    const problems = a.problems.slice(0, MCP_ALL_PROBLEMS);
    return {
      body: {
        status: statusSentence(a),
        counts: {
          clusters: a.counts.kubernetes,
          fleets: a.counts.server,
          nodes: a.hosts.nodes,
          servers: a.hosts.servers,
          notReporting: a.hosts.notReporting,
        },
        // The page's counts (1.22.0): firing alerts, and the problems as the Problems lists count
        // them (findings with no alert and down monitors too).
        totals: a.totals,
        applications: a.applications,
        // Uptime (ADR-290): its alerts have no cluster, so they are no problem row; the totals
        // count each down monitor once.
        ...(a.uptime?.monitors
          ? {
              uptime: {
                monitors: a.uptime.monitors,
                down: a.uptime.down.slice(0, MCP_ALL_PROBLEMS).map((m) => ({
                  name: name(m.name),
                  target: text(m.target, 300),
                  since: m.since,
                  ...(m.alertId ? { alertId: m.alertId } : {}),
                  ...(m.error ? { error: text(m.error, 300) } : {}),
                  ...(m.why ? { why: text(m.why.text, 512), whyState: m.why.state } : {}),
                  ...(m.servedBy
                    ? {
                        servedBy: `${name(m.servedBy.name)} (${m.servedBy.kind}) in ${name(m.servedBy.clusterName)}`,
                      }
                    : {}),
                  checkedFrom: m.checkedFrom ? ref(m.checkedFrom) : 'WatchLog Cloud',
                })),
              },
            }
          : {}),
        problems: problems.map((p) => ({
          severity: p.severity,
          class: p.class,
          kind: p.kind,
          title: text(p.title, 300),
          why: text(p.why, 512),
          since: p.since,
          ...(p.likelyCause ? { likelyCause: likelyField(p.likelyCause) } : {}),
          places: p.places.map((pl) => ({ cluster: ref(pl.cluster), alertId: pl.alertId })),
          alertCount: p.alerts.length,
          alerts: p.alerts.slice(0, 10).map((x) => ({
            id: x.id,
            title: text(x.title, 200),
            severity: x.severity,
            since: x.since,
          })),
        })),
        clusters: a.clusters.map((c) => ({
          ...ref(c),
          status: c.status,
          ...(c.version ? { kubernetes: c.version } : {}),
          reporting: `${c.reporting.live}/${c.reporting.total}`,
          cpu: round(c.cpu.now),
          memory: round(c.memory),
          problems: c.problems,
          whatChanged: c.whatChanged,
          alerts: c.alerts,
          certificates: c.certificates,
          jobs: c.jobs,
        })),
        // Certificates expiring within 14 days and jobs failing, across them all (0.13.0).
        certificatesExpiring: {
          count: a.certificatesExpiring.count,
          places: a.certificatesExpiring.places.map((p) => ({ ...ref(p), count: p.count })),
        },
        jobsFailing: {
          count: a.jobsFailing.count,
          jobs: a.jobsFailing.jobs.map((j) => ({
            name: name(j.name),
            ...(j.node ? { server: name(j.node) } : {}),
            cluster: ref(j.cluster),
          })),
        },
        learning: a.whatChanged.learning.map(ref),
        housekeeping: {
          latestAgent: a.housekeeping.latestVersion,
          oldAgents: a.housekeeping.oldAgents.map((o) => ({
            cluster: ref(o.cluster),
            count: o.count,
            versions: o.versions,
          })),
          failingChannels: a.housekeeping.failingChannels.map((ch) => ({
            name: name(ch.name),
            type: ch.type,
            since: ch.since,
          })),
          noChannel: a.housekeeping.noChannel.map(ref),
          ebpfOff: a.housekeeping.ebpfOff.map((o) => ({ cluster: ref(o.cluster), count: o.count })),
        },
        ...(a.problems.length > problems.length
          ? {
              truncated: true,
              hint: `${a.problems.length - problems.length} more problems: pass kind, or use get_problems per cluster.`,
            }
          : {}),
      },
    };
  },
});
