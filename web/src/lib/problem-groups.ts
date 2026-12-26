// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page's list (ADR-334): the items of GET /problems as rows, one per cause, in
// groups by what to do first, and the page's one line about them. The class comes from the
// server's table; only the age is worked out here, against the page's clock.
import type { ClusterProblems } from '@watchlog/api-types';
import type { Line } from './causes';

export type ProblemsItem = ClusterProblems['problems']['items'][number];

export const PROBLEM_GROUPS = [
  'hour',
  'today',
  'unknown',
  'slower',
  'soon',
  'days',
  'question',
] as const;
export type ProblemGroupKey = (typeof PROBLEM_GROUPS)[number];

/** A row: the item that stands for it, and the others with the same cause. */
export interface ProblemRowView {
  /** The server's row id: unique across clusters, and what the page's address keeps. */
  id: string;
  head: ProblemsItem;
  others: ProblemsItem[];
  group: ProblemGroupKey;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The group of a problem: its class, and for a broken one how long ago it began. */
export function groupOf(p: Pick<ProblemsItem, 'class' | 'since'>, now: number): ProblemGroupKey {
  if (p.class !== 'broken') return p.class;
  // Broken since a moment nobody saw: a group of its own, that claims no day (ADR-336).
  if (!p.since) return 'unknown';
  const age = now - Date.parse(p.since);
  return age < HOUR ? 'hour' : age <= DAY ? 'today' : 'days';
}

/** An item's id in a list across clusters, as the server writes `row`. */
const rowId = (p: ProblemsItem) => (p.clusterId ? `${p.clusterId}:${p.id}` : p.id);

const newest = (a: ProblemsItem, b: ProblemsItem) =>
  (b.since ? Date.parse(b.since) : 0) - (a.since ? Date.parse(a.since) : 0);

/** The rows of a list, in the groups' order, the newest first in each. */
export function problemRows(items: ProblemsItem[], now: number): ProblemRowView[] {
  const by = new Map<string, ProblemsItem[]>();
  for (const p of items) by.set(p.row, [...(by.get(p.row) ?? []), p]);
  const rows = [...by].map(([id, list]) => {
    const head = list.find((p) => rowId(p) === id || p.id === id) ?? list[0]!;
    return { id, head, others: list.filter((p) => p !== head), group: groupOf(head, now) };
  });
  const at = (r: ProblemRowView) => PROBLEM_GROUPS.indexOf(r.group);
  return rows.sort((a, b) => at(a) - at(b) || newest(a.head, b.head));
}

/** Rows by group, in order, without the empty ones. */
export function groupRows(rows: ProblemRowView[]) {
  return PROBLEM_GROUPS.map((key) => ({
    key,
    rows: rows.filter((r) => r.group === key),
  })).filter((g) => g.rows.length > 0);
}

/** Every alert or object of the row, the head first. */
export const rowItems = (r: ProblemRowView) => [r.head, ...r.others];

/** Nothing broken, slower or ending soon: only questions, or nothing at all. */
export const isQuiet = (rows: ProblemRowView[]) => rows.every((r) => r.group === 'question');

/**
 * The page's one line: "8 open. WatchLog knows why for 6. Start with the 3 that broke in the
 * last hour." A sentence that would say 0 is left out; with nothing broken in the last hour it
 * names the first group that has rows. On a quiet page: "Nothing open. One question for you."
 */
export function headerLines(rows: ProblemRowView[]): Line[] {
  const line = (key: string, n: number): Line => ({
    key: `problems.header.${key}`,
    values: { n },
    plural: n,
  });
  if (!rows.length) return [line('nothing', 0)];
  if (isQuiet(rows)) return [line('nothing', 0), line('questions', rows.length)];
  const known = rows.filter((r) => r.head.causeState === 'likely' && r.group !== 'question').length;
  const first = rows[0]!.group;
  return [
    line('open', rows.length),
    ...(known ? [line('knows', known)] : []),
    line(`start.${first}`, rows.filter((r) => r.group === first).length),
  ];
}
