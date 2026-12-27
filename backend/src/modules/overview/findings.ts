// SPDX-License-Identifier: AGPL-3.0-only
// Problems no alert speaks for (ADR-334): the certificates, scheduled jobs and applications the
// sidebar's badges count. An alert rule can be off (or a certificate rule never fired), and the
// thing still needs a look, so the list reads the stored inventory itself, with the badges' own
// tests: certStatus for certificates, the job's state, the application's health. One an alert
// (firing or silenced) is about is left out: an alert and its object are one row. Worded by the
// alert texts, with the facts the rules put on their alerts.
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { loadSilences } from '../alerts/engine.js';
import { failedInARow, failureStreak } from '../alerts/certs-jobs-rules.js';
import { isSilenced, silenceTarget, type ActiveSilence } from '../alerts/silences.js';
import { alertText } from '../alerts/text.js';
import { CERT_WARNING_DAYS, certStatus, RENEWAL_JOB } from '../certs-jobs/service.js';
import type { FiringAlert, Problem, RawProblem } from './problems.js';
import type { LostFinding } from './readers.js';

/** The facts of an application these rows need, from GET /applications. */
export interface ApplicationFinding {
  id: string;
  type: string;
  name: string;
  product: string | null;
  cluster: { id: string };
  health: string;
  reason: { code: string; facts: Record<string, unknown> };
  finding?: LostFinding | null;
}

export interface CertificateFinding {
  node: string;
  cert_id: string;
  names: string[];
  issuer: string;
  issuer_org: string;
  not_before: Date;
  not_after: Date;
  chain: string;
  name_mismatch: string[];
  endpoints: unknown;
  first_seen: Date;
}

export interface JobFinding {
  node: string;
  job_id: string;
  name: string;
  kind: string;
  unit: string;
  schedule: string;
  state: string;
  failed_streak: number;
  failed_runs: number;
  failed_since: Date | null;
  last_good_at: Date | null;
  missed_runs: number;
  missed_at: Date | null;
  usual_seconds: number | null;
  every_sec: string | number | bigint;
  first_seen: Date;
  runs: { started_at: Date; ended_at: Date | null; code: number | null; result: string }[];
}

/** What one cluster's or fleet's findings are built from. */
export interface FindingInput {
  certificates: CertificateFinding[];
  /** node → the job there that renews certificates (certbot, acme.sh). */
  renewers: Map<string, string>;
  jobs: JobFinding[];
  applications: ApplicationFinding[];
  /** Every application's type and name, for an alert's logo. */
  services: Map<string, { type: string; name: string }>;
}

export const noFindings = (): FindingInput => ({
  certificates: [],
  renewers: new Map(),
  jobs: [],
  applications: [],
  services: new Map(),
});

/** Silences and rule ids, so that "Snooze" also hides a row that has no alert. */
export interface Muting {
  silences: ActiveSilence[];
  /** A default rule's id by its key (the silence names the rule). */
  ruleIds: Map<string, string>;
}
export const noMuting = (): Muting => ({ silences: [], ruleIds: new Map() });

/** The runs a failing job's streak and exit code are read from. */
const RUNS = 50;

/**
 * When an application's finding began: `sinceAt` (unix seconds) where its page knows it, or a
 * `since` that is a time. On some pages `since` is words for the reader ("3 min ago").
 */
function findingSince(facts: Record<string, unknown>): string | null {
  if (typeof facts.sinceAt === 'number') return new Date(facts.sinceAt * 1000).toISOString();
  const { since } = facts;
  return typeof since === 'string' && /^\d{4}-\d\d-\d\dT/.test(since) ? since : null;
}

/** The findings of these clusters, in a few queries for all of them. */
export async function loadFindings(
  db: Database,
  clusterIds: string[],
  nowMs: number,
  applications: ApplicationFinding[],
): Promise<Map<string, FindingInput>> {
  const out = new Map(clusterIds.map((id) => [id, noFindings()]));
  if (!clusterIds.length) return out;
  const [certs, jobs, renewers, services] = await Promise.all([
    db
      .selectFrom('certificates')
      .select([
        'cluster_id',
        'node',
        'cert_id',
        'names',
        'issuer',
        'issuer_org',
        'not_before',
        'not_after',
        'chain',
        'name_mismatch',
        'endpoints',
        'first_seen',
      ])
      .where('cluster_id', 'in', clusterIds)
      .where('current', '=', true)
      .where((eb) =>
        eb.or([
          eb('not_after', '<', new Date(nowMs + CERT_WARNING_DAYS * 86_400_000)),
          eb('chain', '=', 'incomplete'),
          eb(sql<number>`cardinality(name_mismatch)`, '>', 0),
        ]),
      )
      .orderBy('not_after')
      .limit(1000)
      .execute(),
    db
      .selectFrom('scheduled_jobs')
      .select([
        'cluster_id',
        'node',
        'job_id',
        'name',
        'kind',
        'unit',
        'schedule',
        'state',
        'failed_streak',
        'failed_runs',
        'failed_since',
        'last_good_at',
        'missed_runs',
        'missed_at',
        'usual_seconds',
        'every_sec',
        'first_seen',
      ])
      .where('cluster_id', 'in', clusterIds)
      .where('gone_at', 'is', null)
      .where('state', 'in', ['failed', 'missed', 'slow'])
      .limit(1000)
      .execute(),
    db
      .selectFrom('scheduled_jobs')
      .select(['cluster_id', 'node', 'name'])
      .where('cluster_id', 'in', clusterIds)
      .where('gone_at', 'is', null)
      .where(sql<boolean>`name ~ 'certbot|acme'`)
      .limit(5000)
      .execute(),
    db
      .selectFrom('integrations')
      .select(['id', 'cluster_id', 'type', 'name'])
      .where('cluster_id', 'in', clusterIds)
      .execute(),
  ]);
  const runs = jobs.length
    ? await sql<{
        cluster_id: string;
        node: string;
        job_id: string;
        started_at: Date;
        ended_at: Date | null;
        code: number | null;
        result: string;
      }>`
        SELECT r.* FROM (
          SELECT * FROM unnest(${jobs.map((j) => j.cluster_id)}::uuid[], ${jobs.map((j) => j.node)}::text[],
                               ${jobs.map((j) => j.job_id)}::text[]) AS j(cluster_id, node, job_id)
        ) j CROSS JOIN LATERAL (
          SELECT cluster_id, node, job_id, started_at, ended_at, code, result
            FROM job_runs
           WHERE cluster_id = j.cluster_id AND node = j.node AND job_id = j.job_id
           ORDER BY started_at DESC LIMIT ${RUNS}
        ) r`.execute(db)
    : { rows: [] };
  const runsOf = new Map<string, JobFinding['runs']>();
  for (const r of runs.rows) {
    const k = `${r.cluster_id}/${r.node}/${r.job_id}`;
    runsOf.set(k, [...(runsOf.get(k) ?? []), r]);
  }
  for (const c of certs) out.get(c.cluster_id)!.certificates.push(c);
  for (const r of renewers)
    if (RENEWAL_JOB.test(r.name) && !out.get(r.cluster_id)!.renewers.has(r.node))
      out.get(r.cluster_id)!.renewers.set(r.node, r.name);
  for (const j of jobs)
    out.get(j.cluster_id)!.jobs.push({
      ...j,
      runs: runsOf.get(`${j.cluster_id}/${j.node}/${j.job_id}`) ?? [],
    });
  for (const s of services) out.get(s.cluster_id)!.services.set(s.id, s);
  for (const a of applications)
    if (a.health === 'critical' || a.health === 'warning')
      out.get(a.cluster.id)?.applications.push(a);
  return out;
}

/** The org's active silences and its default rules' ids. */
export async function loadMuting(db: Database, orgId: string, nowMs: number): Promise<Muting> {
  const [silences, rules] = await Promise.all([
    loadSilences(db, orgId, nowMs),
    db
      .selectFrom('alert_rules')
      .select(['id', 'rule_key'])
      .where('org_id', '=', orgId)
      .where('rule_key', 'is not', null)
      .orderBy('created_at')
      .execute(),
  ]);
  const ruleIds = new Map<string, string>();
  for (const r of rules) if (!ruleIds.has(r.rule_key!)) ruleIds.set(r.rule_key!, r.id);
  return { silences, ruleIds };
}

/** Whether a silence hides this row that has no alert. */
export function mutedObject(
  p: Pick<Problem, 'labels' | 'rule' | 'severity'>,
  clusterId: string,
  m: Muting,
  now: number,
): boolean {
  if (!m.silences.length) return false;
  return isSilenced(
    m.silences,
    silenceTarget(p.labels ?? {}, p.rule?.id ?? '', clusterId, p.severity),
    now,
  );
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Where a certificate is served: "nginx.service :443", "Ingress shop/web (shop.example)". */
function servedAt(eps: unknown): string[] {
  if (!Array.isArray(eps)) return [];
  return eps
    .slice(0, 3)
    .map((e: { kind?: string; workload?: string; port?: number; sni?: string }) =>
      e.kind === 'Ingress'
        ? `Ingress ${e.workload ?? '?'}${e.sni ? ` (${e.sni})` : ''}`
        : `${e.workload ?? '?'} :${e.port ?? '?'}`,
    );
}

/** One cluster's or fleet's findings no alert is about, as problems (buildProblems adds class and kind). */
export function findingProblems(input: {
  findings: FindingInput;
  alerts: FiringAlert[];
  platform: 'kubernetes' | 'server';
  clusterName: string;
  now: number;
}): RawProblem[] {
  const { findings, alerts, platform, clusterName, now } = input;
  const out: RawProblem[] = [];
  const word = (ruleKey: string, labels: Record<string, string>, details: object) =>
    alertText({
      ruleKey,
      ruleName: ruleKey,
      labels,
      details: details as Record<string, unknown>,
      cluster: { name: clusterName },
      now,
    });
  const push = (
    id: string,
    ruleKey: string,
    severity: RawProblem['severity'],
    labels: Record<string, string>,
    facts: Record<string, unknown>,
    since: string | null,
    object: NonNullable<RawProblem['object']>,
  ) => {
    const text = word(ruleKey, labels, facts);
    out.push({
      id,
      source: 'object',
      severity,
      type: 'other',
      title: text.title,
      why: text.why || null,
      since,
      alertId: null,
      object,
      related: 0,
      ruleKey,
      labels,
      facts,
    });
  };

  for (const c of findings.certificates) {
    const left = (c.not_after.getTime() - now) / 1000;
    const status = certStatus(left, c.chain, c.name_mismatch);
    if (status === 'ok') continue;
    if (
      alerts.some((a) => a.details.certId === c.cert_id && (a.labels.node ?? '') === (c.node ?? ''))
    )
      continue;
    const name = c.names[0] ?? '';
    const wrong = status === 'problem';
    push(
      `object:Certificate:${c.node}/${c.cert_id}`,
      wrong ? 'cert.problem' : 'cert.expiring',
      status === 'expired' || status === 'expires_soon' ? 'critical' : 'warning',
      {
        ...(c.node ? { node: c.node } : {}),
        certificate: name,
        ...(wrong ? { problem: c.name_mismatch.length ? 'name' : 'chain' } : {}),
      },
      {
        certId: c.cert_id,
        names: c.names.slice(0, 5),
        issuer: c.issuer_org || c.issuer,
        servedAt: servedAt(c.endpoints),
        ...(findings.renewers.has(c.node) ? { renewedBy: findings.renewers.get(c.node) } : {}),
        ...(wrong
          ? { mismatch: c.name_mismatch.slice(0, 5) }
          : { value: Math.round(left), notAfter: iso(c.not_after), notBefore: iso(c.not_before) }),
      },
      // An expired certificate broke the day it expired; one that expires has not begun yet.
      status === 'expired' ? iso(c.not_after) : wrong ? iso(c.first_seen) : null,
      { kind: 'Certificate', namespace: c.node || null, name },
    );
  }

  for (const j of findings.jobs) {
    const slash = platform === 'kubernetes' ? j.name.indexOf('/') : -1;
    const namespace = slash > 0 ? j.name.slice(0, slash) : '';
    const name = slash > 0 ? j.name.slice(slash + 1) : j.name;
    if (
      alerts.some((a) =>
        a.details.jobId === j.job_id
          ? (a.labels.node ?? '') === j.node
          : platform === 'kubernetes' &&
            a.labels.namespace === namespace &&
            a.labels.workload === name,
      )
    )
      continue;
    const labels: Record<string, string> =
      platform === 'kubernetes'
        ? { namespace, workload: name, workload_kind: 'CronJob' }
        : { node: j.node, job: j.name };
    const base = {
      jobId: j.job_id,
      jobKind: j.kind,
      ...(j.unit ? { unit: j.unit } : {}),
      schedule: j.schedule,
      lastGood: iso(j.last_good_at),
      everySeconds: Number(j.every_sec),
    };
    const object = {
      kind: platform === 'kubernetes' ? 'CronJob' : 'ScheduledJob',
      namespace: platform === 'kubernetes' ? namespace : j.node,
      name,
    };
    const id = `object:Job:${j.node}/${j.job_id}`;
    if (j.state === 'failed') {
      const s = failureStreak(j.runs);
      const row = failedInARow(j, s, Math.max(j.failed_streak, 1));
      const failedRuns = row.failedRuns;
      // The counted runs may begin after the streak did: then the last good run says since when.
      const since = iso(row.firstFailedAt) ?? iso(j.last_good_at) ?? iso(j.first_seen);
      push(
        id,
        'job.failed',
        'warning',
        labels,
        {
          ...base,
          streak: failedRuns,
          failedRuns,
          firstFailedAt: since,
          lastRunAt: iso(s.lastRunAt),
          lastRunFailed: s.lastRunFailed,
          exitCode: j.runs.find((r) => r.result !== 'running')?.code ?? null,
        },
        since,
        object,
      );
    } else if (j.state === 'missed') {
      push(
        id,
        'job.missed',
        'warning',
        labels,
        { ...base, missed: j.missed_runs, value: j.missed_runs, expectedAt: iso(j.missed_at) },
        iso(j.missed_at),
        object,
      );
    } else {
      const run = j.runs[0];
      const end = run?.ended_at?.getTime() ?? now;
      push(
        id,
        'job.slow',
        'warning',
        labels,
        {
          ...base,
          running: run?.result === 'running',
          seconds: run ? Math.round((end - run.started_at.getTime()) / 1000) : null,
          usualSeconds: j.usual_seconds,
        },
        iso(run?.started_at),
        object,
      );
    }
  }

  for (const a of findings.applications) {
    if (alerts.some((x) => x.labels.service === a.id)) continue;
    // The health's own reason comes first when WatchLog can't read the application at all.
    const why = a.reason.code === 'connected' ? (a.finding ?? a.reason) : a.reason;
    out.push({
      id: `object:Application:${a.id}`,
      source: 'object',
      severity: a.health === 'critical' ? 'critical' : 'warning',
      type: 'other',
      title: `${a.name} needs a look`,
      why: null,
      since: findingSince(why.facts),
      alertId: null,
      object: { kind: 'Application', namespace: null, name: a.name },
      related: 0,
      ruleKey: null,
      labels: { service: a.id, service_name: a.name },
      facts: {
        ...why.facts,
        finding: why.code,
        health: a.health,
        ...(a.product ? { product: a.product } : {}),
      },
      // The certificate an application is about to lose has a row of its own (rows.ts).
      ...(why.code === 'certificate_expiring' && typeof why.facts.host === 'string'
        ? { joins: { certificate: why.facts.host } }
        : {}),
    });
  }
  return out;
}
