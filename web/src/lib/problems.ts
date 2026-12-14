// SPDX-License-Identifier: AGPL-3.0-only
// The Problems page (1.12.0, ADR-278): every open problem of a cluster or a Server fleet with
// its probable cause, from GET /problems (the same list as the overview's Needs attention and
// MCP's get_problems), in three groups: knows why (a likely cause), leads to check (possible
// causes), no clear cause. And the Pro history's answer, GET /cause-history (ee/, ADR-279).
import type { CauseHistoryAnswer, ClusterProblems, OverviewProblem } from '@watchlog/api-types';
import type { ChainIcon } from './cause-chain';
import { causeLine, headlineLine, possibleLine, stepLine, type Line } from './causes';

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

/**
 * A recurring cause in the Problems rows' words (ADR-287): the sentence its newest occurrence
 * had, with a pod named by its workload. The row's `name` is the workload when the cause was
 * about one of its pods; the headline still holds the pod's name.
 */
export function historySentence(c: Pick<RecurringCause, 'headline' | 'name'>): Line {
  const pod = c.headline.facts.name;
  const names =
    typeof pod === 'string' && pod !== c.name && c.name
      ? new Map([[pod, c.name]])
      : new Map<string, string>();
  return withWorkloads(headlineLine({ headline: c.headline } as never), names);
}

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

// ---- One row per cause (1.13, ADR-286) ----

type ChainObject = NonNullable<OverviewProblem['causeChain']>[number]['object'];

/** What a Problems row names: a pod's workload (`legacy-importer`), else the object's name. */
export const shortName = (o: Pick<ChainObject, 'kind' | 'name'> & { workload?: string }) =>
  o.kind === 'pod' && o.workload ? o.workload : o.name;

/** An object as a merge key: a pod by its workload, so two pods of one workload are one. */
function objectKey(o: ChainObject & { workload?: string }): string {
  if (o.kind === 'pod' && o.workload) return `pod:${o.ref.split('/')[0]}/${o.workload}`;
  return `${o.kind}:${o.ref}`;
}

/** Pod name → its workload's, from every object a problem's cause names. */
export function workloadNames(
  p: Pick<OverviewProblem, 'causeChain' | 'causeAbout'> &
    Partial<Pick<OverviewProblem, 'possibleCauses'>>,
): Map<string, string> {
  const out = new Map<string, string>();
  const objects: (ChainObject & { workload?: string })[] = [
    ...(p.causeChain ?? []).map((s) => s.object),
    ...(p.causeAbout ? [p.causeAbout] : []),
  ];
  for (const o of objects) if (o.kind === 'pod' && o.workload) out.set(o.name, o.workload);
  // A lead's where it starts (ADR-286).
  for (const c of p.possibleCauses ?? [])
    if (c.where?.kind === 'pod' && c.where.workload) out.set(c.where.name, c.where.workload);
  return out;
}

/** A sentence with every pod it names by its workload's name instead (the facts only). */
export function withWorkloads(l: Line, names: Map<string, string>): Line {
  if (!names.size) return l;
  const values = Object.fromEntries(
    Object.entries(l.values).map(([k, v]) => [k, typeof v === 'string' ? (names.get(v) ?? v) : v]),
  );
  return { ...l, values, ...(l.about ? { about: names.get(l.about) ?? l.about } : {}) };
}

/**
 * The key two problems share when they have the same cause on the same subject: the likely
 * cause's rule, the object its chain starts at (a pod by its workload) and where it starts
 * (step and object); possible causes by the subject and every lead. Null for no clear cause:
 * nothing to share.
 */
export function causeKey(
  p: Pick<
    OverviewProblem,
    'causeState' | 'likelyCause' | 'causeChain' | 'causeAbout' | 'possibleCauses'
  >,
): string | null {
  const group = problemGroup(p);
  if (group === 'likely') {
    const chain = p.causeChain ?? [];
    const first = chain[0];
    const root = chain[chain.length - 1];
    if (!first || !root) return null;
    const rule = p.likelyCause?.rule ?? p.likelyCause?.code ?? '';
    return ['likely', objectKey(first.object), rule, root.code, objectKey(root.object)].join('|');
  }
  if (group === 'possible') {
    const about = p.causeAbout;
    if (!about || about.kind === 'alert' || !p.possibleCauses?.length) return null;
    const leads = p.possibleCauses
      .map((c) => `${c.code}@${c.where?.name ?? ''}`)
      .sort()
      .join(',');
    return ['possible', objectKey(about), leads].join('|');
  }
  return null;
}

/** A row of the Problems page: the newest problem of its cause, and the others it stands for. */
export interface ProblemRowItem<T> {
  problem: T;
  /** The rest of the problems with the same cause on the same subject, newest first. */
  others: T[];
}

const newest = (a: { since: string | null }, b: { since: string | null }) =>
  (b.since ? Date.parse(b.since) : 0) - (a.since ? Date.parse(a.since) : 0);

/**
 * One row per cause: problems with the same cause on the same subject become one row, where
 * the first of them was in the list (worst first); the row opens the newest.
 */
export function mergeProblems<
  T extends Pick<
    OverviewProblem,
    'causeState' | 'likelyCause' | 'causeChain' | 'causeAbout' | 'possibleCauses' | 'since'
  >,
>(items: T[]): ProblemRowItem<T>[] {
  const rows: { all: T[] }[] = [];
  const byKey = new Map<string, { all: T[] }>();
  for (const p of items) {
    const key = causeKey(p);
    const row = key ? byKey.get(key) : undefined;
    if (row) row.all.push(p);
    else {
      const r = { all: [p] };
      rows.push(r);
      if (key) byKey.set(key, r);
    }
  }
  return rows.map(({ all }) => {
    const [first, ...rest] = [...all].sort(newest);
    return { problem: first!, others: rest };
  });
}

/** The other alerts firing with the same cause as alert `alertId` ("Same cause: also firing"). */
export function sameCauseAlerts<T extends ProblemsItem>(items: T[], alertId: string): T[] {
  const row = mergeProblems(items).find(
    (r) => r.problem.alertId === alertId || r.others.some((o) => o.alertId === alertId),
  );
  if (!row) return [];
  return [row.problem, ...row.others].filter((p) => p.alertId && p.alertId !== alertId);
}

/** "X because Y": the subject's chip and where it starts, for a row with a likely cause. */
export interface CauseChips {
  /** The workload's or object's name. */
  symptom: string;
  /** The full name, when the chip shortens it (a pod with its hash). */
  symptomTitle?: string;
  root: Line;
}

/** Where the cause starts, as a chip: by what kind of thing it is (its icon). */
const SELF_CHIP = new Set([
  'memory',
  'memory_nolimit',
  'restart',
  'restart_nocode',
  'release',
  'change',
  'image',
  'node',
  'cpu',
  'job',
  'certificate',
  'network',
  'dns',
  'scale',
  'connection',
  'slow',
]);
const OTHER_STEP_CHIP = new Set([
  'holds_lock',
  'sends_collscan',
  'holds_connections',
  'consumer_ended',
  'group_member_ended',
]);

export function causeChips(
  p: Pick<OverviewProblem, 'causeState' | 'likelyCause' | 'causeChain' | 'causeAbout'>,
  icon: (s: { code: string; object: { kind: string } }) => string,
): CauseChips | null {
  if (problemGroup(p) !== 'likely') return null;
  const chain = p.causeChain ?? [];
  const first = chain[0];
  const root = chain[chain.length - 1];
  if (!first || !root) return null;
  const symptom = shortName(first.object);
  const rootName = shortName(root.object);
  const names = workloadNames(p);
  const values: Record<string, unknown> = {
    ...withWorkloads(stepLine(root), names).values,
    root: rootName,
  };
  const icon_ = icon(root);
  // A kill or an exit without its number has its own words: no empty placeholder.
  const kind =
    icon_ === 'memory' && values.limit == null
      ? 'memory_nolimit'
      : icon_ === 'restart' && values.exitCode == null
        ? 'restart_nocode'
        : icon_;
  let key: string;
  if (rootName === symptom)
    key = SELF_CHIP.has(kind) ? `causes.chip.self.${kind}` : `causes.chip.rule.${ruleOf(p)}`;
  else if (OTHER_STEP_CHIP.has(root.code)) key = `causes.chip.step.${root.code}`;
  else key = SELF_CHIP.has(kind) ? `causes.chip.other.${kind}` : 'causes.chip.other.default';
  return {
    symptom,
    ...(symptom !== first.object.name ? { symptomTitle: first.object.name } : {}),
    root: { key, values },
  };
}

const ruleOf = (p: Pick<OverviewProblem, 'likelyCause'>) =>
  p.likelyCause?.rule ?? p.likelyCause?.code ?? 'other';

/** A problem's sentence on the Problems page: pods named by their workload (ADR-286). */
export function rowSentence(
  p: Pick<OverviewProblem, 'likelyCause' | 'causeHeadline' | 'causeChain' | 'causeAbout'>,
): Line | null {
  const l = problemSentence(p);
  return l ? withWorkloads(l, workloadNames(p)) : null;
}

/** A lead's sentence: its first possible cause where it would start, else the problem's own. */
export function leadSentence(
  p: Pick<OverviewProblem, 'possibleCauses' | 'causeChain' | 'causeAbout'>,
): Line | null {
  const c = p.possibleCauses?.[0];
  return c ? withWorkloads(possibleLine(c), workloadNames(p)) : null;
}
