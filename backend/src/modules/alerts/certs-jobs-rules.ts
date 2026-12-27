// SPDX-License-Identifier: AGPL-3.0-only
// Default rules for certificates and scheduled jobs (0.10.0, ADR-225), Kubernetes and Servers
// alike: the agents' series through the rules engine like any metric rule, each hit enriched
// from what the backend stored (names, expiry, where served, exit code, last good run), so the
// message says what, where, since when and what to do. One alert per certificate identity
// and problem, per job; the next good run or a new certificate resolves it.
import { counted } from '@watchlog/cause-words';
import type { Database } from '../../db/index.js';
import type { MetricKey } from '../query/catalog.js';
import type { DefaultRule } from './defaults.js';
import type { EvalContext, RuleEvaluator } from './engine.js';
import { queryThreshold, type ThresholdHit } from './metric-rules.js';
import type { Observation } from './state-machine.js';
import type { Condition } from './defaults.js';

const DAY = 86_400;

interface CertRow {
  node: string;
  cert_id: string;
  names: string[];
  issuer: string;
  issuer_org: string;
  not_after: Date;
  chain: string;
  name_mismatch: string[];
  endpoints: unknown;
}

interface JobRow {
  node: string;
  job_id: string;
  name: string;
  kind: string;
  schedule: string;
  frequent: boolean;
  failed_streak: number;
  failed_runs: number;
  failed_since: Date | null;
  last_good_at: Date | null;
  missed_at: Date | null;
  missed_why: string | null;
  usual_seconds: number | null;
  every_sec: string | number | bigint;
}

function certs(ctx: EvalContext): Promise<Map<string, CertRow>> {
  return ctx.memo(`certs:${ctx.cluster.id}`, async () => {
    const rows = await ctx.db
      .selectFrom('certificates')
      .select([
        'node',
        'cert_id',
        'names',
        'issuer',
        'issuer_org',
        'not_after',
        'chain',
        'name_mismatch',
        'endpoints',
      ])
      .where('cluster_id', '=', ctx.cluster.id)
      .where('current', '=', true)
      .limit(20_000)
      .execute();
    return new Map(rows.map((r) => [`${r.node}/${r.cert_id}`, r as CertRow]));
  });
}

function jobs(ctx: EvalContext): Promise<Map<string, JobRow>> {
  return ctx.memo(`jobs:${ctx.cluster.id}`, () => loadJobs(ctx.db, ctx.cluster.id));
}

async function loadJobs(db: Database, clusterId: string): Promise<Map<string, JobRow>> {
  const rows = await db
    .selectFrom('scheduled_jobs')
    .select([
      'node',
      'job_id',
      'name',
      'kind',
      'schedule',
      'frequent',
      'failed_streak',
      'failed_runs',
      'failed_since',
      'last_good_at',
      'missed_at',
      'missed_why',
      'usual_seconds',
      'every_sec',
    ])
    .where('cluster_id', '=', clusterId)
    .where('gone_at', 'is', null)
    .limit(20_000)
    .execute();
  return new Map(rows.map((r) => [`${r.node}/${r.job_id}`, r as JobRow]));
}

/** The last ended run of a job, for its exit code and duration. */
async function lastRun(ctx: EvalContext, node: string, jobId: string) {
  return ctx.db
    .selectFrom('job_runs')
    .select(['started_at', 'ended_at', 'code', 'result'])
    .where('cluster_id', '=', ctx.cluster.id)
    .where('node', '=', node)
    .where('job_id', '=', jobId)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
}

/** A job's last ended runs, newest first: its last one, and the streak of a job not counted yet. */
async function recentRuns(ctx: EvalContext, node: string, jobId: string) {
  return ctx.db
    .selectFrom('job_runs')
    .select(['started_at', 'ended_at', 'code', 'result'])
    .where('cluster_id', '=', ctx.cluster.id)
    .where('node', '=', node)
    .where('job_id', '=', jobId)
    .orderBy('started_at', 'desc')
    .limit(50)
    .execute();
}

/**
 * The failure streak in the job's stored runs, as the agent counts it (ADR-268): failed runs
 * since the last good one, a running run skipped, so the next run starting doesn't end it. The
 * first failed run of the streak, and the last run that ended and whether it failed.
 */
export function failureStreak(runs: { started_at: Date; result: string }[]): {
  failedRuns: number;
  firstFailedAt: Date | null;
  lastRunAt: Date | null;
  lastRunFailed: boolean;
} {
  let failedRuns = 0;
  let firstFailedAt: Date | null = null;
  const ended = runs.filter((r) => r.result !== 'running');
  for (const r of ended) {
    if (r.result !== 'failed') break;
    failedRuns++;
    firstFailedAt = r.started_at;
  }
  const last = ended[0];
  return {
    failedRuns,
    firstFailedAt,
    lastRunAt: last?.started_at ?? null,
    lastRunFailed: last?.result === 'failed',
  };
}

/**
 * How many runs in a row failed and since when (ADR-337): the count kept with the job as its
 * runs ended, else (none kept) the longest the stored runs or the agent's own streak show. The
 * agent's series may be ahead of its snapshot: the newest runs then, not the streak's start.
 */
export function failedInARow(
  job: { failed_runs: number; failed_since: Date | string | null } | null,
  streak: ReturnType<typeof failureStreak>,
  agent: number,
): { failedRuns: number; firstFailedAt: Date | null } {
  const best =
    job && job.failed_since && job.failed_runs >= streak.failedRuns
      ? { failedRuns: job.failed_runs, firstFailedAt: new Date(job.failed_since) }
      : { failedRuns: streak.failedRuns, firstFailedAt: streak.firstFailedAt };
  return agent > best.failedRuns ? { ...best, failedRuns: agent } : best;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : undefined);

/** Where a certificate is served, for the message: "nginx.service :443", "shop/web (shop.wl.test)". */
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

function evaluator(
  key: MetricKey,
  observe: (ctx: EvalContext, hit: ThresholdHit) => Promise<Observation | null>,
): RuleEvaluator {
  return {
    kinds: ['kubernetes', 'server'],
    async evaluate(ctx) {
      const hits = await queryThreshold(ctx, key, {});
      const out: Observation[] = [];
      for (const hit of hits) {
        const o = await observe(ctx, hit);
        if (o) out.push(o);
      }
      return out;
    },
  };
}

function thresholds(ctx: EvalContext) {
  const c = ctx.rule.condition as unknown as Condition;
  return {
    threshold: c.value,
    ...(c.critical !== undefined ? { critical: c.critical } : {}),
    forSeconds: ctx.rule.for_seconds,
  };
}

/** A certificate's labels: the server it was read on (Servers), its first name. */
function certLabels(l: Record<string, string>) {
  return { ...(l.host ? { node: l.host } : {}), certificate: l.cert ?? '' };
}

/** A job's labels: its server and name (Servers), its namespace and CronJob (Kubernetes). */
function jobLabels(ctx: EvalContext, l: Record<string, string>): Record<string, string> {
  if (ctx.cluster.kind === 'kubernetes') {
    return { namespace: l.namespace ?? '', workload: l.job ?? '', workload_kind: 'CronJob' };
  }
  return { node: l.host ?? '', job: l.job ?? '' };
}

/** The stored job of a hit: a cluster's are stored under node '' and named namespace/name. */
async function jobOf(ctx: EvalContext, l: Record<string, string>) {
  const node = ctx.cluster.kind === 'kubernetes' ? '' : (l.host ?? '');
  return (await jobs(ctx)).get(`${node}/${l.job_id ?? ''}`) ?? null;
}

export const CERT_JOB_RULES: DefaultRule[] = [
  {
    key: 'cert.expiring',
    metric: 'cert.expires_in',
    metrics: { kubernetes: 'cert.expires_in', server: 'cert.expires_in' },
    unit: 'seconds',
    name: 'Certificate expiring',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '<', value: 14 * DAY, critical: 3 * DAY },
    evaluator: evaluator('cert.expires_in', async (ctx, hit) => {
      const l = hit.labels;
      if (!l.cert_id) return null;
      const row = (await certs(ctx)).get(`${l.host ?? ''}/${l.cert_id}`);
      const notAfter = row ? new Date(row.not_after).getTime() / 1000 : ctx.now / 1000 + hit.value;
      return {
        fingerprint: `cert:${l.host ?? ''}/${l.cert_id}`,
        labels: certLabels(l),
        severity: hit.severity,
        details: {
          summary:
            hit.value < 0 ? 'expired' : `expires in ${counted(Math.round(hit.value / DAY), 'day')}`,
          value: hit.value,
          ...thresholds(ctx),
          notAfter: new Date(notAfter * 1000).toISOString(),
          names: row?.names.slice(0, 5) ?? [l.cert ?? ''],
          issuer: row ? row.issuer_org || row.issuer : undefined,
          servedAt: servedAt(row?.endpoints),
          certId: l.cert_id,
        },
      };
    }),
  },
  {
    key: 'cert.problem',
    metric: 'cert.problem',
    metrics: { kubernetes: 'cert.problem', server: 'cert.problem' },
    unit: 'count',
    name: 'Certificate name or chain wrong',
    severity: 'warning',
    forSeconds: 600,
    condition: { op: '>', value: 0 },
    evaluator: evaluator('cert.problem', async (ctx, hit) => {
      const l = hit.labels;
      if (!l.cert_id || (l.problem !== 'name' && l.problem !== 'chain')) return null;
      const row = (await certs(ctx)).get(`${l.host ?? ''}/${l.cert_id}`);
      return {
        fingerprint: `certproblem:${l.host ?? ''}/${l.cert_id}/${l.problem}`,
        labels: { ...certLabels(l), problem: l.problem },
        severity: hit.severity,
        details: {
          summary: l.problem === 'name' ? 'name mismatch' : 'chain incomplete',
          value: hit.value,
          ...thresholds(ctx),
          mismatch: row?.name_mismatch.slice(0, 5) ?? [],
          servedAt: servedAt(row?.endpoints),
          certId: l.cert_id,
        },
      };
    }),
  },
  {
    key: 'job.failed',
    metric: 'job.failed_streak',
    metrics: { kubernetes: 'job.failed_streak', server: 'job.failed_streak' },
    unit: 'count',
    name: 'Scheduled job failed',
    severity: 'warning',
    forSeconds: 0,
    // A warning however long it keeps failing (ADR-268): one alert, one reminder, then the
    // weekly summary. Until 1.8.1 it turned critical at 3 in a row, which reminds every 4 hours
    // for as long as the job fails; a rule can still set a critical level.
    condition: { op: '>', value: 0 },
    evaluator: evaluator('job.failed_streak', async (ctx, hit) => {
      const l = hit.labels;
      if (!l.job_id) return null;
      const job = await jobOf(ctx, l);
      // A job every 5 minutes or more often alerts on 3 failures in a row only (ADR-225).
      if (job?.frequent && hit.value < 3) return null;
      const runs = job ? await recentRuns(ctx, job.node, job.job_id) : [];
      const run = runs.find((r) => r.result !== 'running');
      const streak = failureStreak(runs);
      // One alert while runs keep failing, until one succeeds (ADR-268): the agent's streak
      // counts every failed run since the last good one, so the alert stays open across runs.
      const { failedRuns, firstFailedAt } = failedInARow(job, streak, Math.round(hit.value));
      return {
        fingerprint: `job:${l.host ?? l.namespace ?? ''}/${l.job_id}`,
        labels: jobLabels(ctx, l),
        severity: hit.severity,
        details: {
          summary: `failed ${counted(Math.round(hit.value), 'time')} in a row`,
          value: hit.value,
          ...thresholds(ctx),
          streak: Math.round(hit.value),
          failedRuns,
          firstFailedAt: iso(firstFailedAt),
          lastRunAt: iso(streak.lastRunAt),
          lastRunFailed: streak.lastRunFailed,
          exitCode: run?.code ?? undefined,
          lastGood: iso(job?.last_good_at),
          everySeconds: job ? Number(job.every_sec) : undefined,
          jobKind: l.kind,
          jobId: l.job_id,
        },
      };
    }),
  },
  {
    key: 'job.missed',
    metric: 'job.missed_runs',
    metrics: { kubernetes: 'job.missed_runs', server: 'job.missed_runs' },
    unit: 'count',
    name: 'Scheduled job missed',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 0 },
    evaluator: evaluator('job.missed_runs', async (ctx, hit) => {
      const l = hit.labels;
      if (!l.job_id) return null;
      const job = await jobOf(ctx, l);
      return {
        fingerprint: `jobmissed:${l.host ?? l.namespace ?? ''}/${l.job_id}`,
        labels: jobLabels(ctx, l),
        severity: hit.severity,
        details: {
          summary: `missed ${counted(Math.round(hit.value), 'run')}`,
          value: hit.value,
          ...thresholds(ctx),
          missed: Math.round(hit.value),
          expectedAt: iso(job?.missed_at),
          schedule: job?.schedule,
          lastGood: iso(job?.last_good_at),
          jobKind: l.kind,
          jobId: l.job_id,
        },
      };
    }),
  },
  {
    key: 'job.slow',
    metric: 'job.slow',
    metrics: { kubernetes: 'job.slow', server: 'job.slow' },
    unit: 'count',
    name: 'Scheduled job slow',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '>', value: 0 },
    evaluator: evaluator('job.slow', async (ctx, hit) => {
      const l = hit.labels;
      if (!l.job_id) return null;
      const job = await jobOf(ctx, l);
      const run = job ? await lastRun(ctx, job.node, job.job_id) : undefined;
      const started = run ? new Date(run.started_at).getTime() : null;
      const ended = run?.ended_at ? new Date(run.ended_at).getTime() : null;
      return {
        fingerprint: `jobslow:${l.host ?? l.namespace ?? ''}/${l.job_id}`,
        labels: jobLabels(ctx, l),
        severity: hit.severity,
        details: {
          summary: 'far longer than usual',
          value: hit.value,
          ...thresholds(ctx),
          running: run?.result === 'running',
          seconds: started === null ? undefined : Math.round(((ended ?? ctx.now) - started) / 1000),
          usualSeconds: job?.usual_seconds ?? undefined,
          jobKind: l.kind,
          jobId: l.job_id,
        },
      };
    }),
  },
];
