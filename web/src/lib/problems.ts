// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page (1.12.0, ADR-278): every open problem of a cluster or a Server fleet with
// its probable cause, from GET /problems (the same list as the overview's Needs attention and
// MCP's get_problems), in three groups: knows why (a likely cause), leads to check (possible
// causes), no clear cause. And the Pro history's answer, GET /cause-history (ee/, ADR-279).
import type { CauseHistoryAnswer, ClusterProblems, OverviewProblem } from '@watchlog/api-types';
import type { ChainIcon } from './cause-chain';
import { causeLine, headlineLine, type Line } from './causes';

export type ProblemGroup = 'likely' | 'possible' | 'none';
export const PROBLEM_GROUPS: ProblemGroup[] = ['likely', 'possible', 'none'];

/** GET /problems: a cluster's or fleet's problems, as the overview's `problems`. */
export type ProblemsAnswer = ClusterProblems;
export type ProblemsItem = ClusterProblems['problems']['items'][number];

/**
 * Where a problem goes: a likely cause knows why, possible causes are leads, and no clear
 * cause takes the rest (none, or a cause not worked out in time).
 */
export function problemGroup(p: Pick<OverviewProblem, 'causeState' | 'likelyCause'>): ProblemGroup {
  if (p.causeState === 'likely' && p.likelyCause) return 'likely';
  if (p.causeState === 'possible') return 'possible';
  return 'none';
}

/** The problems in their groups, each in the list's order (worst first). */
export function groupProblems<T extends Pick<OverviewProblem, 'causeState' | 'likelyCause'>>(
  items: T[],
): Record<ProblemGroup, T[]> {
  const out: Record<ProblemGroup, T[]> = { likely: [], possible: [], none: [] };
  for (const p of items) out[problemGroup(p)].push(p);
  return out;
}

/** "5 things are broken. WatchLog knows why for 3.": the two halves of the headline. */
export function problemsHeadline(counts: Record<ProblemGroup, number>): [Line, Line] {
  const n = counts.likely + counts.possible + counts.none;
  const m = counts.likely;
  const first: Line = { key: 'problems.headline.broken', values: { n }, plural: n };
  if (m === 0) return [first, { key: 'problems.headline.knowsNone', values: {} }];
  if (m === n) return [first, { key: 'problems.headline.knowsAll', values: { n }, plural: n }];
  return [first, { key: 'problems.headline.knows', values: { m } }];
}

/** A problem's sentence: its answer's headline, else the likely cause's, else none. */
export function problemSentence(
  p: Pick<OverviewProblem, 'likelyCause' | 'causeHeadline'>,
): Line | null {
  if (p.causeHeadline) return headlineLine({ headline: p.causeHeadline });
  if (p.likelyCause) return headlineLine(p.likelyCause);
  return null;
}

/** GET /cause-history (ee/, Pro): which causes came back in the last 30 days. */
export type CauseHistory = CauseHistoryAnswer;
export type RecurringCause = NonNullable<CauseHistoryAnswer['causes']>[number];

/** A recurring cause's short sentence: the rule's one line ("OOM-killed at its memory limit"). */
export const recurringLine = (c: Pick<RecurringCause, 'code' | 'facts'>): Line => causeLine(c);

const RULE_ICON: Record<string, ChainIcon> = {
  dependency_down: 'connection',
  bad_change: 'release',
  oom_limit: 'memory',
  crash_exit: 'restart',
  image_pull: 'image',
  unschedulable: 'workload',
  node_or_host: 'node',
  network_port: 'network',
  application_finding: 'application',
  certificate_bad: 'certificate',
  connection_refused: 'connection',
  dns_nxdomain: 'dns',
  cpu_throttled: 'cpu',
  job_failed: 'job',
  change_before_egress: 'change',
};

/** The icon of a recurring cause, by its rule (ADR-150's catalog): what kind of cause it is. */
export const ruleIcon = (rule: string): ChainIcon => RULE_ICON[rule] ?? 'alert';

/** Where each occurrence sits on the 30-day line, from 0 (30 days ago) to 1 (now). */
export function timelineDots(times: string[], now: number, days = 30): number[] {
  const span = days * 86_400_000;
  return times
    .map((iso) => 1 - (now - Date.parse(iso)) / span)
    .filter((x) => Number.isFinite(x))
    .map((x) => Math.min(1, Math.max(0, x)));
}
