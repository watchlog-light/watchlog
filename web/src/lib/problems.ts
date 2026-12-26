// SPDX-License-Identifier: AGPL-3.0-only
// A problem's probable cause in one sentence and two chips, for Needs attention, Vitals and the
// alert page (ADR-278, ADR-286). The Problems page itself has its own plain words since ADR-334
// (lib/problem-words.ts).
import type { ClusterProblems, OverviewProblem } from '@watchlog/api-types';
import { headlineLine, stepLine, type Line } from './causes';

export type ProblemGroup = 'likely' | 'possible' | 'none';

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

/** A problem's sentence: its answer's headline, else the likely cause's, else none. */
export function problemSentence(
  p: Pick<OverviewProblem, 'likelyCause' | 'causeHeadline'>,
): Line | null {
  if (p.causeHeadline) return headlineLine({ headline: p.causeHeadline });
  if (p.likelyCause) return headlineLine(p.likelyCause);
  return null;
}

type ChainObject = NonNullable<OverviewProblem['causeChain']>[number]['object'];

/** What a Problems row names: a pod's workload (`legacy-importer`), else the object's name. */
export const shortName = (o: Pick<ChainObject, 'kind' | 'name'> & { workload?: string }) =>
  o.kind === 'pod' && o.workload ? o.workload : o.name;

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

/** The other alerts firing with the same cause as alert `alertId` ("Same cause: also firing"). */
export function sameCauseAlerts<T extends ProblemsItem>(items: T[], alertId: string): T[] {
  // One row per cause (ADR-286), as the server grouped them (ADR-334).
  const row = items.find((p) => p.alertId === alertId)?.row;
  return row === undefined
    ? []
    : items.filter((p) => p.row === row && p.alertId && p.alertId !== alertId);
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
