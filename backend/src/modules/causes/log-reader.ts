// SPDX-License-Identifier: AGPL-3.0-only
// Reads the last lines of what just failed (ADR-338), so that its cause can say what the
// program itself said: a port in use, a file that isn't there, a login refused. In the backend's
// process, where readers and agents meet (logs/broker.ts), through the on-demand path a person's
// read takes (ADR-167): the agent redacts the lines on the host, they pass through this
// process's memory, and are dropped. Kept with the alert (alert_states.log_seen): the pattern's
// code and its few allowed facts (log-lines.ts), when the run ended and its exit code.
//
// Bounds: one read per alert when it fires and at most one more while it stays open, ORG_PER_MIN
// a minute per organisation and ALL_PER_MIN in all, AT_ONCE at the same time. A request that no
// agent took (it was being updated) is not a read, and is made again after AGAIN_MS. Nothing is
// read where log reading is off: in Settings (or left to Admins only, since a cause is shown to
// everybody), or at the agent's install.
import { isManagerLine } from '@watchlog/cause-words';
import { sql } from 'kysely';
import type { Database } from '../../db/index.js';
import { withOrg } from '../../db/org-context.js';
import type { LogBroker, LogChunk, LogLine, LogSpec } from '../logs/broker.js';
import type { LogsAccess } from '../settings/service.js';
import {
  endedRun,
  envFileMissing,
  journalEnd,
  readEnd,
  type LogCode,
  type LogFacts,
} from './log-lines.js';

/** Alerts about something that crashed, failed or was restarted. */
export const LOG_RULE_KEYS = [
  'k8s.pod.crashloop',
  'docker.container.restarts',
  'server.unit.failed',
  'server.unit.crashloop',
  'server.process.crashloop',
  'job.failed',
] as const;

/** Lines asked for: a runtime's dump after its error can be long. */
export const LINES = 200;
export const ORG_PER_MIN = 10;
export const ALL_PER_MIN = 60;
export const AT_ONCE = 8;
/** The second read, when the first proved nothing, comes this long after it. */
export const AGAIN_MS = 5 * 60_000;
/** A read an agent never answered is given up after this long. */
const READ_MS = 15_000;
/** The end of a run newer than the inventory's arrives in seconds: asked for this often… */
const END_EVERY_MS = 4_000;
/** …and this many times. */
const END_ASKS = 5;
const MAX_BYTES = 512 * 1024;
export const LOG_READER_EVERY_MS = 1_000;

/** What is kept of a read (alert_states.log_seen). */
export interface LogSeen {
  /** What was read, as a cause's subject names it. */
  object:
    | { kind: 'pod'; namespace: string; name: string; container: string }
    | { kind: 'container' | 'service' | 'process'; host: string; name: string };
  code: LogCode;
  facts: LogFacts;
  /** It was the run's last error, and the process ended right after it. */
  last: boolean;
  /** When that run ended, and with which code, when known. */
  endedAt: string | null;
  exitCode: number | null;
}

interface AlertRow {
  id: string;
  org_id: string;
  cluster_id: string;
  kind: string;
  labels: Record<string, string>;
  details: { jobId?: string };
  log_reads: number;
}

/** A failed run to read: where, and what is known of its end. */
export interface Run {
  host: string;
  /** The agent that reads it, as its heartbeats name it. */
  agent: string;
  spec: LogSpec;
  object: LogSeen['object'];
  endedAt: string | null;
  exitCode: number | null;
  /** The log is this one run and nothing else (Kubernetes keeps each run's apart). */
  alone: boolean;
}

interface StoredTermination {
  reason?: string;
  exit_code?: number;
  finished_at?: string;
}
interface StoredContainer {
  name: string;
  state?: string;
  reason?: string;
  exit_code?: number;
  finished_at?: string;
  last_termination?: StoredTermination;
}

/** The container of a pod whose failed run is read, with that run's end; null when none failed. */
export function failedContainer(
  containers: StoredContainer[],
): { name: string; previous: boolean; endedAt: string | null; exitCode: number } | null {
  const failed = containers.flatMap((c) => {
    // Ended and not started again: the log is its current one.
    if (c.state === 'terminated')
      return c.exit_code && c.reason !== 'OOMKilled'
        ? [
            {
              name: c.name,
              previous: false,
              endedAt: c.finished_at ?? null,
              exitCode: c.exit_code,
              waits: false,
            },
          ]
        : [];
    const t = c.last_termination;
    return t?.exit_code && t.reason !== 'OOMKilled'
      ? [
          {
            name: c.name,
            previous: true,
            endedAt: t.finished_at ?? null,
            exitCode: t.exit_code,
            waits: c.state === 'waiting',
          },
        ]
      : [];
  });
  failed.sort(
    (a, b) =>
      Number(b.waits) - Number(a.waits) ||
      Date.parse(b.endedAt ?? '') - Date.parse(a.endedAt ?? ''),
  );
  const top = failed[0];
  return top
    ? { name: top.name, previous: top.previous, endedAt: top.endedAt, exitCode: top.exitCode }
    : null;
}

/** The services of pm2 and supervisord, by the names they are installed under. */
const MANAGER_UNIT = /^(pm2|supervisor)/;

const specOf = (o: Partial<LogSpec>): LogSpec => ({
  container: '',
  previous: false,
  lines: LINES,
  follow: false,
  ...o,
});

async function timerUnit(
  db: Database,
  clusterId: string,
  node: string,
  jobId: string | undefined,
): Promise<string | null> {
  if (!jobId) return null;
  const row = await db
    .selectFrom('scheduled_jobs')
    .select('unit')
    .where('cluster_id', '=', clusterId)
    .where('node', '=', node)
    .where('job_id', '=', jobId)
    .where('kind', '=', 'timer')
    .executeTakeFirst();
  return row?.unit ?? null;
}

/** A container's newest end by its events, when it was a failure. */
async function lastDeath(
  db: Database,
  clusterId: string,
  host: string,
  name: string,
): Promise<{ at: string; exitCode: number } | null> {
  const row = await db
    .selectFrom('k8s_events')
    .select(['message', 'last_ts'])
    .where('cluster_id', '=', clusterId)
    .where('involved_key', '=', `Container/${host}/${name}`)
    .where('reason', '=', 'Died')
    .orderBy('day', 'desc')
    .limit(1)
    .executeTakeFirst();
  const exitCode = Number(/code (\d+)/.exec(row?.message ?? '')?.[1] ?? 0);
  return row && exitCode ? { at: row.last_ts.toISOString(), exitCode } : null;
}

/** What an alert's run is read from; null when there is nothing to read. */
export async function runOf(db: Database, a: AlertRow): Promise<Run | null> {
  const l = a.labels;
  if (a.kind === 'kubernetes') {
    let q = db
      .selectFrom('objects')
      .select(['name', 'status_summary'])
      .where('cluster_id', '=', a.cluster_id)
      .where('kind', '=', 'Pod')
      .where('namespace', '=', l.namespace ?? '')
      .where('deleted_at', 'is', null);
    if (l.pod) q = q.where('name', '=', l.pod);
    // A CronJob's newest failed pod.
    else if (l.workload && l.workload_kind === 'CronJob')
      q = q.where(
        'spec_summary',
        '@>',
        JSON.stringify({ workload: { kind: 'CronJob', name: l.workload } }),
      );
    else return null;
    const pods = await q.limit(50).execute();
    const runs = pods.flatMap((p) => {
      const status = p.status_summary as { containers?: StoredContainer[] };
      const c = failedContainer(status.containers ?? []);
      return c ? [{ pod: p.name, ...c }] : [];
    });
    runs.sort((x, y) => Date.parse(y.endedAt ?? '') - Date.parse(x.endedAt ?? ''));
    const r = runs[0];
    if (!r) return null;
    const namespace = l.namespace!;
    return {
      host: '',
      agent: 'cluster-agent',
      spec: specOf({ namespace, pod: r.pod, container: r.name, previous: r.previous }),
      object: { kind: 'pod', namespace, name: r.pod, container: r.name },
      endedAt: r.endedAt,
      exitCode: r.exitCode,
      alone: true,
    };
  }
  const host = l.node ?? l.host;
  if (!host) return null;
  const at = { host, agent: host, endedAt: null, exitCode: null, alone: false };
  if (l.container) {
    const row = await db
      .selectFrom('objects')
      .select('status_summary')
      .where('cluster_id', '=', a.cluster_id)
      .where('kind', '=', 'DockerContainer')
      .where('node', '=', host)
      .where('name', '=', l.container)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    const s = row?.status_summary as
      | { state?: string; finished_at?: string; exit_code?: number; oom_killed?: boolean }
      | undefined;
    if (!s || s.oom_killed) return null;
    // Docker forgets the exit code as soon as the container runs again: its events still have it.
    const end = s.exit_code
      ? { at: s.finished_at ?? null, exitCode: s.exit_code }
      : s.state === 'running' && s.finished_at
        ? await lastDeath(db, a.cluster_id, host, l.container)
        : null;
    if (!end) return null;
    return {
      ...at,
      spec: specOf({ container: l.container }),
      object: { kind: 'container', host, name: l.container },
      endedAt: end.at,
      exitCode: end.exitCode,
    };
  }
  if (l.group) {
    // Two services may run a program of the same name (index.js): the journal of the alert's own.
    // Only pm2 and supervisord keep a file of each group.
    const own = l.unit?.endsWith('.service') && !MANAGER_UNIT.test(l.unit);
    return {
      ...at,
      spec: specOf(own ? { unit: l.unit! } : { group: l.group }),
      object: { kind: 'process', host, name: l.group },
    };
  }
  // A scheduled job: the service its timer starts. Cron keeps no output.
  const unit = l.unit ?? (await timerUnit(db, a.cluster_id, host, a.details.jobId));
  if (!unit?.endsWith('.service')) return null;
  return { ...at, spec: specOf({ unit }), object: { kind: 'service', host, name: unit } };
}

/** Whether a pod's lines are of a run after the one whose end the inventory knew. */
function ofNewerRun(run: Run, lines: LogLine[]): boolean {
  if (!run.alone || !run.endedAt) return false;
  const newest = lines.map((l) => l.ts).findLast((t) => !!t);
  return !!newest && Date.parse(newest) > Date.parse(run.endedAt) + 1000;
}

/** What a run's lines say; null when no pattern fits them. */
export function seenIn(run: Run, all: LogLine[], over?: LogChunk['ended']): LogSeen | null {
  // A log file without times: its last line has the time of the file's last write.
  const lines =
    over && all.length ? [...all.slice(0, -1), { ...all.at(-1)!, ts: over.wrote }] : all;
  // systemd never got as far as starting it: there is no run to read.
  const noFile = run.object.kind === 'service' ? envFileMissing(lines) : null;
  if (noFile)
    return {
      object: run.object,
      code: 'env_file_missing',
      facts: {},
      last: true,
      endedAt: noFile,
      exitCode: null,
    };
  const journal =
    run.object.kind === 'service' || run.object.kind === 'process' ? journalEnd(lines) : null;
  let endedAt = journal?.at ?? over?.by ?? run.endedAt;
  const exitCode = journal ? journal.exitCode : (over?.exit_code ?? run.exitCode);
  // The run after the one the inventory knew: its log is whole, its end isn't known.
  if (ofNewerRun(run, lines)) endedAt = null;
  if (!run.alone && endedAt && !endedRun(lines, endedAt).length) endedAt = null;
  const f = readEnd(lines, endedAt);
  return f && { object: run.object, code: f.code, facts: f.facts, last: f.last, endedAt, exitCode };
}

export interface LogReaderLog {
  info(o: object, msg: string): void;
  warn(o: object, msg: string): void;
}

export interface LogReaderDeps {
  /** Finds the alerts of every organisation. */
  systemDb: Database;
  /** The organisation's own rows (inside withOrg). */
  db: Database;
  broker: LogBroker;
  /** The organisation's Settings switch, inside withOrg. */
  access: () => Promise<LogsAccess>;
  log: LogReaderLog;
  now?: () => number;
  readMs?: number;
  endEveryMs?: number;
}

/** Reads within a minute, and how many more may start. */
class Minute {
  private times: number[] = [];
  constructor(private readonly max: number) {}
  room(now: number): boolean {
    this.times = this.times.filter((t) => now - t < 60_000);
    return this.times.length < this.max;
  }
  add(now: number): void {
    this.times.push(now);
  }
  get idle(): boolean {
    return this.times.length === 0;
  }
}

export class LogReader {
  private readonly all = new Minute(ALL_PER_MIN);
  private readonly orgs = new Map<string, Minute>();
  private readonly off = new Map<string, number>();
  /** The alerts whose lines are being read now. */
  private readonly running = new Set<string>();
  private ticking = false;
  private readonly now: () => number;

  constructor(private readonly deps: LogReaderDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Starts the reads that are due and may start; resolves when they are started. */
  async tick(): Promise<Promise<void>[]> {
    if (this.ticking) return [];
    this.ticking = true;
    try {
      return await this.start();
    } catch (err) {
      this.deps.log.warn({ err: (err as Error).message }, 'last log lines could not be read');
      return [];
    } finally {
      this.ticking = false;
    }
  }

  private async start(): Promise<Promise<void>[]> {
    const now = this.now();
    if (this.running.size >= AT_ONCE || !this.all.room(now)) return [];
    for (const [org, until] of this.off) if (until <= now) this.off.delete(org);
    for (const [org, m] of this.orgs) if (m.room(now) && m.idle) this.orgs.delete(org);
    const skip = [
      ...this.off.keys(),
      ...[...this.orgs].filter(([, m]) => !m.room(now)).map(([org]) => org),
    ];
    const again = new Date(now - AGAIN_MS);
    let q = this.deps.systemDb
      .selectFrom('alert_states as a')
      .innerJoin('alert_rules as r', 'r.id', 'a.rule_id')
      .innerJoin('clusters as c', 'c.id', 'a.cluster_id')
      .select([
        'a.id',
        'a.org_id',
        'a.cluster_id',
        'a.labels',
        'a.details',
        'a.log_reads',
        'c.kind',
      ])
      .where('a.state', '=', 'firing')
      .where('r.rule_key', 'in', [...LOG_RULE_KEYS])
      .where((eb) =>
        eb.or([
          // Not read yet; one that no agent answered (it was being updated) waits before the next try.
          eb.and([
            eb('a.log_reads', '=', 0),
            eb.or([eb('a.log_read_at', 'is', null), eb('a.log_read_at', '<=', again)]),
          ]),
          // Once more, when the first read proved nothing (or never ended), or was of a pod that a
          // newer one has replaced (a release that crashes too, under the same alert).
          eb.and([
            eb('a.log_reads', '=', 1),
            eb('a.fired_at', '<=', again),
            eb.or([eb('a.log_read_at', 'is', null), eb('a.log_read_at', '<=', again)]),
            eb.or([
              eb('a.log_seen', 'is', null),
              eb.not(eb('a.log_seen', '@>', JSON.stringify({ last: true }))),
              sql<boolean>`a.log_seen->'object'->>'kind' = 'pod' and a.log_seen->'object'->>'name' <> a.labels->>'pod'`,
            ]),
          ]),
        ]),
      );
    if (skip.length) q = q.where('a.org_id', 'not in', skip);
    if (this.running.size) q = q.where('a.id', 'not in', [...this.running]);
    const rows = await q
      // Tries again that no agent answered come last: a machine that is off holds up nobody.
      .orderBy(sql`a.log_reads = 0 and a.log_read_at is not null`)
      .orderBy('a.log_reads')
      .orderBy('a.fired_at', 'desc')
      .limit(AT_ONCE * 2)
      .execute();
    const started: Promise<void>[] = [];
    for (const row of rows) {
      if (this.running.size >= AT_ONCE || !this.all.room(now)) break;
      if (this.off.has(row.org_id)) continue;
      const mine = this.orgs.get(row.org_id) ?? new Minute(ORG_PER_MIN);
      if (!mine.room(now)) continue;
      if ((await withOrg(row.org_id, this.deps.access)) !== 'all') {
        this.off.set(row.org_id, now + 60_000);
        continue;
      }
      // Claimed: another backend, or the next tick, leaves it alone.
      const claimed = await this.deps.systemDb
        .updateTable('alert_states')
        .set({ log_reads: row.log_reads + 1, log_read_at: null })
        .where('id', '=', row.id)
        .where('log_reads', '=', row.log_reads)
        .returning('id')
        .executeTakeFirst();
      if (!claimed) continue;
      this.orgs.set(row.org_id, mine);
      mine.add(now);
      this.all.add(now);
      this.running.add(row.id);
      started.push(this.read(row as AlertRow).finally(() => this.running.delete(row.id)));
    }
    return started;
  }

  private async read(a: AlertRow): Promise<void> {
    let seen: LogSeen | null = null;
    let error: string | undefined;
    let reads = a.log_reads + 1;
    try {
      seen = await withOrg(a.org_id, async () => {
        let run = await runOf(this.deps.db, a);
        if (!run) return null;
        if (await this.turnedOff(a.cluster_id, run.agent)) return null;
        let got = await this.lines(a.cluster_id, run);
        // No agent took the request, so nothing was read: the alert keeps its reads.
        if (got.error === 'no_agent') reads = a.log_reads;
        // The inventory is seconds old: the next run may have started since and be silent so far,
        // or the kubelet has dropped the previous one's log. The other of the two is then read;
        // it is the alert's second read, not one more.
        const nothing = got.lines.every((l) => isManagerLine(l.text));
        if (run.alone && a.labels.pod && nothing && !got.error && reads === 1) {
          reads = 2;
          this.all.add(this.now());
          this.orgs.get(a.org_id)?.add(this.now());
          run.spec = { ...run.spec, previous: !run.spec.previous };
          got = await this.lines(a.cluster_id, run);
        }
        error = got.error;
        // It crashed again meanwhile: whether the line was that run's last is told by that
        // run's own end, not by the one before.
        for (let i = 0; i < END_ASKS && ofNewerRun(run, got.lines); i++) {
          await new Promise((done) => setTimeout(done, this.deps.endEveryMs ?? END_EVERY_MS));
          const now = await runOf(this.deps.db, a);
          if (now?.object.name !== run.object.name) break;
          if (JSON.stringify(now.object) === JSON.stringify(run.object))
            run = { ...run, endedAt: now.endedAt, exitCode: now.exitCode };
        }
        return got.lines.length ? seenIn(run, got.lines, got.ended) : null;
      });
    } catch (err) {
      error = (err as Error).message;
    }
    try {
      await this.deps.systemDb
        .updateTable('alert_states')
        .set({
          log_reads: reads,
          log_read_at: new Date(this.now()),
          // A second read that found nothing leaves what the first one found.
          ...(seen ? { log_seen: JSON.stringify(seen), cause_asked_at: null } : {}),
        })
        .where('id', '=', a.id)
        .execute();
    } catch (err) {
      error ??= (err as Error).message;
    }
    // Never a line: what was found, or why nothing was read.
    this.deps.log.info(
      { alert: a.id, org: a.org_id, found: seen?.code ?? null, last: seen?.last, error },
      'last log lines read for a firing alert',
    );
  }

  private async turnedOff(clusterId: string, node: string): Promise<boolean> {
    const row = await this.deps.db
      .selectFrom('agent_instances')
      .select('capabilities')
      .where('cluster_id', '=', clusterId)
      .where('node', '=', node)
      .executeTakeFirst();
    return (row?.capabilities as { logs?: string } | undefined)?.logs === 'off';
  }

  private lines(
    clusterId: string,
    run: Run,
  ): Promise<{ lines: LogLine[]; ended?: LogChunk['ended']; error?: string }> {
    return new Promise((resolve) => {
      const lines: LogLine[] = [];
      let bytes = 0;
      let ended: LogChunk['ended'];
      let leave = () => {};
      const finish = (error?: string) => {
        clearTimeout(timer);
        leave();
        resolve({ lines, ended, ...(error ? { error } : {}) });
      };
      const timer = setTimeout(() => finish('timeout'), this.deps.readMs ?? READ_MS);
      timer.unref?.();
      leave = this.deps.broker.submit(clusterId, run.host, run.spec, {
        chunk: (c) => {
          ended = c.ended ?? ended;
          for (const l of c.lines) {
            bytes += l.text.length;
            if (bytes <= MAX_BYTES) lines.push(l);
          }
        },
        end: (error) => finish(error?.code),
      });
    });
  }
}
