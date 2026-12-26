// SPDX-License-Identifier: AGPL-3.0-only
// One row per cause (ADR-286), worked out here so the page, the sidebar's count and the API agree
// (ADR-334). Two items are one row when:
//   - their alerts have the same recorded cause (ADR-313) on the same subject: the likely cause's
//     rule and where its chain starts and ends, a pod by its workload; possible causes by the
//     subject and every lead;
//   - they are questions about one source (its destinations are one question);
//   - a down monitor is explained by the other one's alert or object;
//   - they are applications one silent collector stopped reading;
//   - an application's finding is a certificate that has a row of its own;
//   - a queue lost its readers, and the reader has a row for the same failure (readers.ts).
// The cause comes from what the alert-worker recorded, never from the answer worked out for this
// response: the count, polled without causes, would otherwise say another number than the page.
import type { CauseSummary } from '../causes/likely.js';
import { PROBLEM_CLASSES } from './classes.js';
import type { Problem } from './problems.js';
import { objectKey, readerProblem } from './readers.js';

/** The key two problems share when they have the same cause on the same subject, else null. */
export function causeKey(c: CauseSummary | undefined): string | null {
  if (!c) return null;
  if (c.state === 'likely' && c.likely) {
    const first = c.chain?.[0];
    const root = c.chain?.at(-1);
    if (!first || !root) return null;
    return [
      'likely',
      objectKey(first.object),
      c.likely.rule,
      root.code,
      objectKey(root.object),
    ].join('|');
  }
  if (c.state === 'possible' && c.possible.length && c.about.kind !== 'alert') {
    const leads = c.possible
      .map((p) => `${p.code}@${p.where?.name ?? ''}`)
      .sort()
      .join(',');
    return ['possible', objectKey(c.about), leads].join('|');
  }
  return null;
}

/** The source an egress question is about: every destination of one source is one question. */
function sourceKey(p: Problem): string {
  const l = { ...p.labels };
  delete l.destination;
  delete l.port;
  return `question|${Object.keys(l)
    .sort()
    .map((k) => `${k}=${l[k]}`)
    .join(',')}`;
}

/** What a causes subject (`container:host/name`, `alert:<id>`) is among the items. */
function subjectMatches(p: Problem, subject: string): boolean {
  if (p.alertId && subject === `alert:${p.alertId}`) return true;
  const l = p.labels;
  const refs = [
    l.container && `container:${l.node ?? l.host}/${l.container}`,
    l.workload && l.namespace && `workload:${l.namespace}/${l.workload_kind}/${l.workload}`,
    l.service && `application:${l.service}`,
  ];
  return refs.includes(subject);
}

const urgency = (p: Problem) => PROBLEM_CLASSES.indexOf(p.class);
const at = (p: Problem) => (p.since ? Date.parse(p.since) : 0);

/** Which item stands for its row: a down monitor, then the most urgent class, then the newest. */
export const headFirst = (a: Problem, b: Problem): number =>
  Number(!!b.monitorId) - Number(!!a.monitorId) || urgency(a) - urgency(b) || at(b) - at(a);

/** Sets each item's `row` to the id of the item that stands for it, and returns the row count. */
export function assignRows(items: Problem[]): number {
  const rows: Problem[][] = [];
  const byKey = new Map<string, Problem[]>();
  const add = (key: string | null, p: Problem) => {
    const row = key ? byKey.get(key) : undefined;
    if (row) row.push(p);
    else {
      const r = [p];
      rows.push(r);
      if (key) byKey.set(key, r);
    }
  };
  const late: Problem[] = [];
  // Queues whose lost reader has a row: they go in it once it exists, and never stand for it.
  const lost = new Map<Problem, Problem>();
  for (const p of items) {
    const reader = readerProblem(p, items);
    if (reader) {
      lost.set(p, reader);
      continue;
    }
    const scope = `${p.clusterId ?? ''}|`;
    if (p.class === 'question') add(scope + sourceKey(p), p);
    else if (p.joins?.subject || p.joins?.certificate) late.push(p);
    else {
      const key =
        causeKey(p.recorded) ??
        (p.facts.finding === 'collector_silent'
          ? `collector|${typeof p.facts.host === 'string' ? p.facts.host : ''}`
          : null);
      add(key && scope + key, p);
    }
  }
  for (const [queue, reader] of lost) rows.find((r) => r.includes(reader))!.push(queue);
  for (const p of late) {
    const { subject, certificate } = p.joins!;
    const row = rows.find((r) =>
      r.some(
        (x) =>
          (x.clusterId ?? '') === (p.clusterId ?? '') &&
          ((!!subject && subjectMatches(x, subject)) ||
            (!!certificate &&
              x.kind === 'certificate' &&
              (x.about.name === certificate ||
                (Array.isArray(x.facts.names) && x.facts.names.includes(certificate))))),
      ),
    );
    if (row) row.push(p);
    else rows.push([p]);
  }
  for (const r of rows) {
    const head = r.filter((p) => !lost.has(p)).sort(headFirst)[0]!;
    for (const p of r) p.row = rowId(head);
  }
  return rows.length;
}

/** A row's id: its head's, with the cluster in a list across clusters (ids repeat there). */
export const rowId = (p: Pick<Problem, 'id' | 'clusterId'>): string =>
  p.clusterId ? `${p.clusterId}:${p.id}` : p.id;
