// SPDX-License-Identifier: AGPL-3.0-only
// "Has this happened before?" and "Solved, last 30 days" (ADR-279, ADR-334): both read
// GET /cause-history, which knows every likely cause of the last 30 days. An open problem finds
// its own cause by its alerts; the causes that are not open now are the solved rows, worded by
// the same words as the open ones, in the past.
import type { CauseHistoryAnswer, Causes } from '@watchlog/api-types';
import type { ProblemRowView, ProblemsItem } from './problem-groups';
import { rowItems } from './problem-groups';
import { clock, dayWords, span, type ProblemKind, type Speak } from './problem-words';

export type SolvedCause = NonNullable<CauseHistoryAnswer['causes']>[number];

/** Pro lists the causes; without it only the gate shows. */
export type HistoryView =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'locked'; days: number; upgrade: boolean }
  | { state: 'pro'; days: number; causes: SolvedCause[] };

const str = (v: unknown) =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;

/**
 * The history's key for a problem's likely cause (`rule|name|target`, a pod named by its
 * workload), as the server makes it; null without a likely cause that names its object.
 */
export function keyOf(p: ProblemsItem): string | null {
  const c = p.likelyCause;
  if (p.causeState !== 'likely' || !c) return null;
  const named = str(c.headline.facts.name);
  if (!named) return null;
  const about = p.causeAbout as { name?: string; workload?: string } | undefined;
  const workload = p.labels.workload ?? about?.workload;
  const pod = p.labels.pod ?? /^pod:[^/]+\/(.+)$/.exec(c.subject)?.[1];
  const name = workload && named === pod ? workload : named;
  return `${c.rule}|${name}|${str(c.headline.facts.target) ?? ''}`;
}

/**
 * An open row's own cause among them: the one an alert of the row is recorded with, else (a row
 * without an open alert, or whose cause showed only after it fired) the same cause of the same
 * object in the same cluster (ADR-337).
 */
export function causeOf(h: HistoryView, r: ProblemRowView): SolvedCause | null {
  if (h.state !== 'pro') return null;
  const items = rowItems(r);
  const ids = new Set(items.flatMap((p) => (p.alertId ? [p.alertId] : [])));
  const own = h.causes.find((c) => c.openAlertIds.some((id) => ids.has(id)));
  if (own) return own;
  for (const p of items) {
    const key = keyOf(p);
    const same =
      key && h.causes.find((c) => c.key === key && (!p.clusterId || c.clusterId === p.clusterId));
    if (same) return same;
  }
  return null;
}

/** The causes that are over, most frequent first (the server's order), an open row's left out. */
export function solvedCauses(h: HistoryView, rows: ProblemRowView[]): SolvedCause[] {
  if (h.state !== 'pro') return [];
  const open = new Set(
    rows.flatMap((r) => rowItems(r)).flatMap((p) => (p.alertId ? [p.alertId] : [])),
  );
  // An open row that found its history by its cause isn't over either.
  const shown = new Set(rows.flatMap((r) => causeOf(h, r) ?? []));
  return h.causes.filter((c) => !c.open && !shown.has(c) && !(c.alertId && open.has(c.alertId)));
}

const SUBJECT_KIND: Record<string, ProblemKind> = {
  pod: 'workload',
  workload: 'workload',
  container: 'container',
  compose_service: 'container',
  application: 'application',
};

/** What a solved cause was about, from its alert's labels, else from its subject. */
function kindOf(c: SolvedCause): ProblemKind {
  const l = c.labels;
  if (l.service) return 'application';
  if (l.job) return 'job';
  if (l.workload_kind === 'CronJob') return 'job';
  if (l.compose_service || (l.container && !l.namespace)) return 'container';
  if (l.unit) return 'service';
  if (l.group) return 'process';
  if (l.workload || l.pod) return 'workload';
  if (l.node) return l.namespace ? 'workload' : 'node';
  return SUBJECT_KIND[c.subject.split(':')[0]!] ?? 'workload';
}

export const solvedId = (c: SolvedCause) => `solved:${c.clusterId}:${c.key}`;

/**
 * A solved cause as a problem, so that its row and its card are the open ones': with the answer
 * recorded on its alert (`causes`) it has the chain the tiles need.
 */
export function solvedRow(
  c: SolvedCause,
  typeOf: (applicationId: string) => string | null,
  causes?: Causes | null,
): ProblemRowView {
  const likely = causes?.causes.find((x) => x.strength === 'likely');
  const id = solvedId(c);
  const head = {
    id: c.alertId ? `alert:${c.alertId}` : id,
    row: id,
    source: 'alert',
    severity: 'warning',
    type: 'other',
    class: 'broken',
    kind: kindOf(c),
    about: {
      name: c.name,
      where: c.labels.namespace ?? c.labels.compose_project ?? c.labels.node ?? null,
      id: c.labels.service ?? null,
      type: c.labels.service ? typeOf(c.labels.service) : null,
    },
    rule: c.ruleKey ? { id: '', key: c.ruleKey, name: '' } : null,
    labels: c.labels,
    facts: {},
    title: c.name,
    why: null,
    since: c.lastAt,
    alertId: c.alertId,
    object: null,
    related: 0,
    clusterId: c.clusterId,
    causeState: 'likely',
    causeHeadline: c.headline,
    likelyCause: {
      rule: c.rule,
      code: c.code,
      facts: c.facts,
      since: null,
      headline: c.headline,
      subject: c.subject,
    },
    ...(likely ? { causeChain: likely.chain } : {}),
  } as unknown as ProblemsItem;
  return { id, head, others: [], group: 'days' };
}

/** "Solved at 23:30, after 8 minutes"; on another day, "Solved on 20 December, after 2 hours". */
export function solvedWhen(s: Speak, c: SolvedCause, now: number): string {
  const at = c.solvedAt ?? c.lastAt;
  const took = c.solvedAt ? (Date.parse(c.solvedAt) - Date.parse(c.lastAt)) / 1000 : 0;
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  const key = `problems.when.${today ? 'solvedAt' : 'solvedOn'}${took > 0 ? '' : 'Plain'}`;
  return s.t(key, {
    time: clock(at),
    date: dayWords(at, now),
    d: took > 0 ? span(s, took) : '',
  });
}

/** The row's muted line: "Solved 23:30 · 707 times". */
export function solvedSub(s: Speak, c: SolvedCause, now: number, cluster?: string | null): string {
  const at = c.solvedAt ?? c.lastAt;
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  return [
    s.t('problems.sub.solved', { when: today ? clock(at) : dayWords(at, now, true) }),
    s.t('problems.sub.times', { n: c.count.toLocaleString('en') }),
    ...(cluster ? [cluster] : []),
  ].join(' · ');
}
