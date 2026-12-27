// SPDX-License-Identifier: AGPL-3.0-only
// The likely cause in other answers (ADR-148, ADR-155): the alert detail, each problem of
// Needs attention and each application with a finding carry `likelyCause`, the short form
// of GET /causes's top cause when it is likely (possible and no clear cause leave it out).
// One CausesService per backend holds the 15 s answer cache that GET /causes, these fields
// and MCP share, and keeps a list's work bounded: at most LIST_MAX subjects, LIST_WORKERS
// at a time per list and LIST_SLOTS in the whole process, within LIST_BUDGET_MS.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiReader } from '../mcp/reader.js';
import { AnswerCache } from './cache.js';
import { explain, type CausesAnswer } from './engine.js';
import type { Reader } from './evidence.js';
import { memoReader } from './gather.js';
import {
  fromRecord,
  notRecorded,
  SURENESS,
  type AlertRecord,
  type RecordedAnswer,
  type RecordedCauses,
} from './recorded.js';
import { NotFoundError, type ClusterRef } from './resolve.js';
import { formatSubject, type Subject } from './subject.js';
import type { Facts, ObjectRef, Sentence, Step } from './types.js';

/** The top cause, short: the panel (GET /causes) has the chain and what was checked. */
export interface LikelyCause {
  /** The catalog rule (ADR-150). */
  rule: string;
  code: string;
  facts: Facts;
  /** When the cause began; null when the evidence doesn't say. */
  since: string | null;
  /** The answer's first sentence (causes.headline.<code>). */
  headline: Sentence;
  /** GET /causes?cluster=<the cluster>&subject=<this>: the whole answer. */
  subject: string;
}

/** An answer's likely cause, short; undefined when the answer is possible or none. */
export function likelyCause(a: CausesAnswer): LikelyCause | undefined {
  if (a.state !== 'likely') return undefined;
  const top = a.causes.find((c) => c.strength === 'likely');
  if (!top) return undefined;
  return {
    rule: top.rule,
    code: top.code,
    facts: top.facts,
    since: top.since,
    headline: a.headline,
    subject: `${a.subject.kind}:${a.subject.ref}`,
  };
}

/** A possible cause, short: what the Needs-attention line shows when nothing is likely. */
export interface PossibleCause {
  rule: string;
  code: string;
  facts: Facts;
  since: string | null;
  /**
   * Where it starts: the chain's last step (its sentence, the object it is about and its kind;
   * a pod's workload, when known, ADR-286).
   */
  where?: {
    code: string;
    facts: Facts;
    name: string;
    kind?: ObjectRef['kind'];
    workload?: string;
  };
}

/** At most this many possible causes go on a problem (the line joins them with " · "). */
export const POSSIBLE_MAX = 2;

/**
 * An answer in brief, for a list's line (ADR-156): its state, the likely cause when there is
 * one, else the first possible ones; its headline, what it was asked about and how many
 * checks applied; and the likely cause's evidence chain, for the Problems page.
 */
export interface CauseSummary {
  state: CausesAnswer['state'];
  likely?: LikelyCause;
  possible: PossibleCause[];
  /** The answer's first sentence (GET /causes's `headline`), whatever the state. */
  headline: Sentence;
  /** What the answer is about: GET /causes's `subject`. */
  about: ObjectRef;
  /** How many of the answer's checks applied: those whose result isn't `not_applicable`. */
  checked: number;
  /** Only with a likely cause: its evidence chain, the symptom first, where it starts last. */
  chain?: Step[];
}

export function causeSummary(a: CausesAnswer): CauseSummary {
  const likely = likelyCause(a);
  const top = likely ? a.causes.find((c) => c.strength === 'likely') : undefined;
  const possible = likely
    ? []
    : a.causes
        .filter((c) => c.strength === 'possible')
        .slice(0, POSSIBLE_MAX)
        .map((c): PossibleCause => {
          const last = c.chain.at(-1);
          return {
            rule: c.rule,
            code: c.code,
            facts: c.facts,
            since: c.since,
            ...(last
              ? {
                  where: {
                    code: last.code,
                    facts: last.facts,
                    name: last.object.name,
                    kind: last.object.kind,
                    ...(last.object.workload ? { workload: last.object.workload } : {}),
                  },
                }
              : {}),
          };
        });
  return {
    state: a.state,
    ...(likely ? { likely } : {}),
    possible,
    headline: a.headline,
    about: a.subject,
    checked: a.checks.filter((c) => c.result !== 'not_applicable').length,
    ...(top ? { chain: top.chain } : {}),
  };
}

/**
 * Sent on the in-process reads the engine makes: the answers it reads (the overview, the
 * alert, the applications) leave `likelyCause` out, so a cause never asks for causes. Any
 * caller may send it to skip the work; the field is optional.
 */
export const NO_CAUSE_HEADER = 'x-watchlog-no-cause';

/** Whether this request's answer should carry `likelyCause`. */
export const wantsCause = (request: FastifyRequest) => request.headers[NO_CAUSE_HEADER] !== '1';

/** The reader explain() uses for a request: as its caller, the answers without causes. */
export const causeReader = (app: FastifyInstance, request: FastifyRequest): Reader =>
  ApiReader.forRequest(app, request, { [NO_CAUSE_HEADER]: '1' });

/** Subjects a list answer explains at most: the first ones (lists come worst first). */
export const LIST_MAX = 20;
/** Uncached answers one list computes at a time. */
export const LIST_WORKERS = 4;
/** Uncached answers all lists compute at a time, in the whole process. */
export const LIST_SLOTS = 8;
/**
 * How long a list waits for its causes. An answer not ready by then is left out of that
 * response; one already started still finishes into the cache, for the next refresh.
 */
export const LIST_BUDGET_MS = 2_000;

export interface ListJob {
  cluster: ClusterRef;
  subject: Subject;
}

/** How a list's answers are asked: a budget of its own; `kept`, alerts as GET /causes. */
export interface AnswersOptions {
  budgetMs?: number;
  kept?: boolean;
}

export interface CausesServiceOptions {
  cache?: AnswerCache<CausesAnswer>;
  explainFn?: typeof explain;
  listMax?: number;
  workers?: number;
  slots?: number;
  budgetMs?: number;
  /** The answers kept with alerts while they fired (ADR-313); without it, always worked out. */
  recorded?: RecordedCauses;
  now?: () => number;
}

export class CausesService {
  readonly cache: AnswerCache<CausesAnswer>;
  private readonly explainFn: typeof explain;
  private readonly listMax: number;
  private readonly workers: number;
  private readonly budgetMs: number;
  private free: number;
  private readonly waiting: (() => void)[] = [];
  private readonly recorded: RecordedCauses | undefined;
  private readonly now: () => number;

  constructor(opts: CausesServiceOptions = {}) {
    this.cache = opts.cache ?? new AnswerCache<CausesAnswer>();
    this.explainFn = opts.explainFn ?? explain;
    this.listMax = opts.listMax ?? LIST_MAX;
    this.workers = opts.workers ?? LIST_WORKERS;
    this.budgetMs = opts.budgetMs ?? LIST_BUDGET_MS;
    this.free = opts.slots ?? LIST_SLOTS;
    this.recorded = opts.recorded;
    this.now = opts.now ?? Date.now;
  }

  private key(orgId: string, cluster: ClusterRef, subject: Subject) {
    return `${orgId}\u0000${cluster.id}\u0000${formatSubject(subject)}`;
  }

  /**
   * One subject's answer, worked out now and kept 15 s; an alert's with where to look when no
   * cause is proven (ADR-338), which a list's answers go without.
   */
  private live(reader: Reader, orgId: string, cluster: ClusterRef, subject: Subject) {
    const key = this.key(orgId, cluster, subject);
    if (subject.kind !== 'alert')
      return this.cache.get(key, () => this.explainFn(reader, cluster, subject));
    return this.cache.get(`${key}\u0000around`, () =>
      this.explainFn(reader, cluster, subject, { around: true }),
    );
  }

  /**
   * One subject's answer (GET /causes, MCP). An alert of this cluster (ADR-313): resolved, the
   * answer kept while it fired, or one line saying none was; firing, the answer worked out now
   * unless an earlier one was surer (its cause no longer shows now), which is then answered
   * with when it was recorded. Everything else is worked out now.
   */
  async answer(
    reader: Reader,
    orgId: string,
    cluster: ClusterRef,
    subject: Subject,
  ): Promise<RecordedAnswer> {
    const rec = await this.record(orgId, { cluster, subject });
    if (!rec) return this.live(reader, orgId, cluster, subject);
    if (rec.state === 'resolved' || !rec.answer) {
      return this.settle(rec, cluster, undefined) ?? this.live(reader, orgId, cluster, subject);
    }
    let now: CausesAnswer;
    try {
      now = await this.live(reader, orgId, cluster, subject);
    } catch (err) {
      // What it was about is gone (a pod replaced): the kept answer still says what it was.
      if (err instanceof NotFoundError) return fromRecord(rec);
      throw err;
    }
    return this.settle(rec, cluster, now)!;
  }

  /** The alert's record, when the job is an alert of this cluster and answers are kept. */
  private async record(orgId: string, job: ListJob): Promise<AlertRecord | null> {
    if (job.subject.kind !== 'alert' || !this.recorded) return null;
    const rec = await this.recorded.alert(orgId, job.subject.id);
    return rec && rec.clusterId === job.cluster.id ? rec : null;
  }

  /**
   * An alert's answer from its record and the one worked out now (ADR-313): resolved, the kept
   * one or the line saying none was kept, never today's; firing, the kept one when it was surer
   * than now's, or when there is none now. Undefined: nothing kept and nothing now.
   */
  private settle(
    rec: AlertRecord,
    cluster: ClusterRef,
    now: CausesAnswer | undefined,
  ): RecordedAnswer | undefined {
    if (rec.state === 'resolved') {
      return rec.answer ? fromRecord(rec) : notRecorded(rec, cluster, this.now());
    }
    if (!rec.answer) return now;
    if (!now) return fromRecord(rec);
    return SURENESS[rec.answer.state] > SURENESS[now.state] ? fromRecord(rec) : now;
  }

  /**
   * The likely cause of each job, in order (undefined: none likely, not explained, or not
   * ready within the budget). The same subject twice is explained once; the reads every
   * answer makes (the overview, the alerts, the lists) are made once for the whole list.
   */
  async likely(
    reader: Reader,
    orgId: string,
    jobs: ListJob[],
    opts: AnswersOptions = {},
  ): Promise<(LikelyCause | undefined)[]> {
    return (await this.summaries(reader, orgId, jobs, opts)).map((s) => s?.likely);
  }

  /**
   * Each job's answer in brief (undefined: not explained, or not ready within the budget),
   * bounded as `likely` is: the Needs-attention line's state and possible causes (ADR-156).
   */
  async summaries(
    reader: Reader,
    orgId: string,
    jobs: ListJob[],
    opts: AnswersOptions = {},
  ): Promise<(CauseSummary | undefined)[]> {
    return (await this.answers(reader, orgId, jobs, opts)).map((a) => a && causeSummary(a));
  }

  /**
   * Each job's whole answer, bounded as `likely` is (undefined: not explained, or not ready
   * within the budget; `budgetMs` overrides the service's). The notifications use it for the
   * likely cause's chain (ADR-157), and the alert-worker to keep each firing alert's answer,
   * so by default it is always worked out now. With `kept`, an alert answers as GET /causes
   * does (ADR-313): a resolved one from what was kept while it fired, never from today's data.
   */
  async answers(
    reader: Reader,
    orgId: string,
    jobs: ListJob[],
    opts: AnswersOptions = {},
  ): Promise<(CausesAnswer | undefined)[]> {
    if (!opts.kept || !this.recorded) return this.workOut(reader, orgId, jobs, opts.budgetMs);
    const recs = await Promise.all(jobs.map((j) => this.record(orgId, j)));
    // A resolved alert is never worked out again: its record says all there is.
    const now = await this.workOut(
      reader,
      orgId,
      jobs.map((j, i) => (recs[i]?.state === 'resolved' ? null : j)),
      opts.budgetMs,
    );
    return jobs.map((j, i) => {
      const rec = recs[i];
      return rec ? this.settle(rec, j.cluster, now[i]) : now[i];
    });
  }

  /** Each job's answer worked out now, within the budget; a null job is left out. */
  private async workOut(
    reader: Reader,
    orgId: string,
    jobs: (ListJob | null)[],
    budgetMs?: number,
  ): Promise<(CausesAnswer | undefined)[]> {
    const out: (CausesAnswer | undefined)[] = new Array(jobs.length).fill(undefined);
    const keys = jobs.map((j) => (j ? this.key(orgId, j.cluster, j.subject) : null));
    const unique = [...new Set(keys.filter((k): k is string => k !== null))].slice(0, this.listMax);
    if (unique.length === 0) return out;
    const shared = memoReader(reader);
    const found = new Map<string, CausesAnswer>();
    const deadline = Date.now() + (budgetMs ?? this.budgetMs);
    let next = 0;
    const work = async () => {
      while (next < unique.length) {
        const key = unique[next++]!;
        const job = jobs[keys.indexOf(key)]!;
        const release = await this.slot(deadline);
        if (!release) return;
        try {
          const a = await this.cache.get(key, () =>
            this.explainFn(shared, job.cluster, job.subject),
          );
          // Ready, but after the deadline: left out as if it weren't (never late).
          if (Date.now() <= deadline) found.set(key, a);
        } catch {
          // A subject that can't be explained (gone, ambiguous) has no cause to show.
        } finally {
          release();
        }
      }
    };
    const all = Promise.all(Array.from({ length: Math.min(this.workers, unique.length) }, work));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      all,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
      }),
    ]);
    clearTimeout(timer);
    keys.forEach((k, i) => (out[i] = k === null ? undefined : found.get(k)));
    return out;
  }

  /** A slot for one uncached answer; null when the deadline passed while waiting. */
  private async slot(deadline: number): Promise<(() => void) | null> {
    if (this.free === 0) {
      const ready = new Promise<void>((resolve) => this.waiting.push(resolve));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), Math.max(0, deadline - Date.now()));
      });
      const won = await Promise.race([ready.then(() => 'ready' as const), late]);
      clearTimeout(timer);
      if (won === 'late') {
        // Hand a slot freed later on to the next waiter instead.
        void ready.then(() => this.release());
        return null;
      }
    } else this.free--;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.release();
    };
  }

  private release() {
    const w = this.waiting.shift();
    if (w) w();
    else this.free++;
  }
}

/** A Needs-attention problem as GET /causes is asked about it: its alert, pod or container. */
export function problemSubject(
  p: {
    alertId: string | null;
    object: { kind: string; namespace: string | null; name: string } | null;
  },
  platform: ClusterRef['kind'],
): Subject | null {
  if (p.alertId) return { kind: 'alert', id: p.alertId };
  const o = p.object;
  if (!o) return null;
  if (platform === 'kubernetes' && o.kind === 'Pod' && o.namespace)
    return { kind: 'pod', namespace: o.namespace, name: o.name };
  // Docker problems name the container's host in `namespace`.
  if (platform === 'server' && o.kind === 'Container' && o.namespace)
    return { kind: 'container', host: o.namespace, name: o.name };
  // Nodes and volumes are no subject (ADR-146).
  return null;
}
