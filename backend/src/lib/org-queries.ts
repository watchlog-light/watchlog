// SPDX-License-Identifier: AGPL-3.0-only
// A per-org cap on concurrent VictoriaMetrics queries (security review SR-9), Cloud only.
// Every org shares the metrics stores' CPU; the per-org request bucket (plugins/org-limits.ts)
// bounds how often an org asks, this bounds how much it asks at once. Each org runs at most
// ORG_QUERIES.running queries at a time; more wait in a queue, in order, up to
// ORG_QUERIES.queued of them and ORG_QUERIES.waitMs each. Beyond either, the query fails with
// OrgQueriesBusy, which the routes answer as 429 with Retry-After. An overview asks for
// about 20 series at once: they queue behind each other within the org, not behind
// other orgs'. In memory, per backend process; the alert worker has none.
//
// A single request sends at most ORG_QUERIES.perRequest of them into the org's share at a
// time; the rest wait in the request's own line, which has no limit. A one-page app's page
// asks for 50-odd series at once (the MongoDB page in 1.7.2 asked for about 55, and twice
// that while a plan change reads both tiers): sent all at once they filled the org's queue
// by themselves, and every load of the page answered 429 within milliseconds. Once one of a
// request's queries is refused, its waiting ones are refused at once: the request answers
// 429 anyway, and a retry shouldn't find its predecessor's queries still in the org's queue.

export interface OrgQueryLimits {
  /** Queries of one org running at once. */
  running: number;
  /** Queries of one org waiting for a slot; beyond it: busy. */
  queued: number;
  /** The longest a query waits for a slot; beyond it: busy. */
  waitMs: number;
  /** Queries of one request in the org's share (running or queued) at once. */
  perRequest: number;
}

export const ORG_QUERIES: OrgQueryLimits = {
  running: 8,
  queued: 64,
  waitMs: 5_000,
  perRequest: 6,
};
/** Seconds the answer asks the caller to wait. */
export const BUSY_RETRY_AFTER_S = 2;

/** Too many metric queries of one org at once: answered 429 with Retry-After. */
export class OrgQueriesBusy extends Error {
  readonly statusCode = 429;
  readonly retryAfter = BUSY_RETRY_AFTER_S;
  constructor() {
    super('Too many metric queries for this organization at once; try again in a few seconds.');
    this.name = 'OrgQueriesBusy';
  }
}

interface Waiter {
  start: () => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One request's line in front of the org's share. */
interface RequestLine {
  inside: number;
  waiting: { go: () => void; refuse: (err: Error) => void }[];
  refused: boolean;
}

interface OrgState {
  running: number;
  queue: Waiter[];
}

export class OrgQueryLimiter {
  private readonly orgs = new Map<string, OrgState>();
  private readonly lines = new WeakMap<object, RequestLine>();

  constructor(private readonly limits: OrgQueryLimits = ORG_QUERIES) {}

  /** Queries of an org running and waiting now (tests, metrics). */
  load(orgId: string): { running: number; queued: number } {
    const s = this.orgs.get(orgId);
    return { running: s?.running ?? 0, queued: s?.queue.length ?? 0 };
  }

  /**
   * Runs fn within the org's share, waiting for a slot or failing with OrgQueriesBusy. With
   * `request` (the request's scope, db/org-context.ts), at most `perRequest` of that
   * request's queries are in the org's share at once.
   */
  async run<T>(orgId: string, fn: () => Promise<T>, request?: object | null): Promise<T> {
    const line = request ? this.lineOf(request) : null;
    if (line) await this.enter(line);
    try {
      await this.acquire(orgId);
      try {
        return await fn();
      } finally {
        this.release(orgId);
      }
    } catch (err) {
      if (line && err instanceof OrgQueriesBusy) this.refuseWaiting(line);
      throw err;
    } finally {
      if (line) this.leave(line);
    }
  }

  private lineOf(request: object): RequestLine {
    let line = this.lines.get(request);
    if (!line) {
      line = { inside: 0, waiting: [], refused: false };
      this.lines.set(request, line);
    }
    return line;
  }

  private enter(line: RequestLine): Promise<void> {
    if (line.refused) return Promise.reject(new OrgQueriesBusy());
    if (line.inside < this.limits.perRequest) {
      line.inside++;
      return Promise.resolve();
    }
    return new Promise<void>((go, refuse) => line.waiting.push({ go, refuse }));
  }

  private leave(line: RequestLine): void {
    const next = line.waiting.shift();
    // Hands the place over: inside stays the same.
    if (next) return next.go();
    line.inside--;
  }

  private refuseWaiting(line: RequestLine): void {
    line.refused = true;
    for (const w of line.waiting.splice(0)) w.refuse(new OrgQueriesBusy());
  }

  private acquire(orgId: string): Promise<void> {
    let s = this.orgs.get(orgId);
    if (!s) {
      s = { running: 0, queue: [] };
      this.orgs.set(orgId, s);
    }
    if (s.running < this.limits.running) {
      s.running++;
      return Promise.resolve();
    }
    if (s.queue.length >= this.limits.queued) return Promise.reject(new OrgQueriesBusy());
    const state = s;
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        // release() hands its slot over: running stays the same.
        start: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        timer: setTimeout(() => {
          const i = state.queue.indexOf(waiter);
          if (i >= 0) state.queue.splice(i, 1);
          reject(new OrgQueriesBusy());
        }, this.limits.waitMs),
      };
      state.queue.push(waiter);
    });
  }

  private release(orgId: string): void {
    const s = this.orgs.get(orgId);
    if (!s) return;
    const next = s.queue.shift();
    if (next) return next.start();
    s.running--;
    if (s.running <= 0) this.orgs.delete(orgId);
  }
}
