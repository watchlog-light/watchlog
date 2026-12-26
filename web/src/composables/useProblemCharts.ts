// SPDX-License-Identifier: AGPL-3.0-only
import type { ProblemCharts } from '@watchlog/api-types';
import { shallowRef } from 'vue';
import { api } from '@/api/client';
import type { ProblemChart } from '@/lib/problem-chart';
import type { ProblemsItem } from '@/lib/problem-groups';

/** As many as GET /problems/charts answers in one call. */
const BATCH = 60;
const HOUR = 3_600_000;
/** A chart is read again after this long: the list itself refreshes twice as often. */
export const CHARTS_FRESH_MS = 60_000;

/** A problem's id as the charts take it: an application's names what is wrong with it. */
export const chartId = (p: Pick<ProblemsItem, 'id' | 'facts'>) =>
  p.id.startsWith('object:Application:') && typeof p.facts.finding === 'string'
    ? `${p.id}@${p.facts.finding}`
    : p.id;

const keyOf = (p: Pick<ProblemsItem, 'id' | 'facts' | 'clusterId'>, clusterId: string | null) =>
  `${p.clusterId ?? clusterId ?? ''}|${chartId(p)}`;

/** The rows' charts (ADR-334), read for all of them at once, one call per cluster. */
export function useProblemCharts() {
  const charts = shallowRef<Map<string, ProblemChart | null>>(new Map());
  const readAt = new Map<string, number>();

  async function load(items: ProblemsItem[], clusterId: string | null, now = Date.now()) {
    const due = items.filter((p) => {
      const at = readAt.get(keyOf(p, clusterId));
      return p.class !== 'question' && (at === undefined || now - at >= CHARTS_FRESH_MS);
    });
    const groups = new Map<string, ProblemsItem[]>();
    for (const p of due) {
      const c = p.clusterId ?? clusterId ?? '';
      groups.set(c, [...(groups.get(c) ?? []), p]);
    }
    const calls = [...groups].flatMap(([c, list]) =>
      Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => ({
        c,
        list: list.slice(i * BATCH, (i + 1) * BATCH),
      })),
    );
    await Promise.all(
      calls.map(async ({ c, list }) => {
        for (const p of list) readAt.set(keyOf(p, clusterId), now);
        const recent = list.filter((p) => p.since && now - Date.parse(p.since) < HOUR);
        const q = new URLSearchParams({
          ...(c ? { cluster: c } : {}),
          ids: list.map(chartId).join(','),
          ...(recent.length ? { recent: recent.map(chartId).join(',') } : {}),
        });
        try {
          const res = await api<ProblemCharts>(`/problems/charts?${q}`);
          const next = new Map(charts.value);
          for (const p of list) next.set(keyOf(p, clusterId), res.charts[chartId(p)] ?? null);
          charts.value = next;
        } catch {
          // The list stands without its pictures; the next refresh asks again.
          for (const p of list) readAt.delete(keyOf(p, clusterId));
        }
      }),
    );
  }
  const chartOf = (p: ProblemsItem, clusterId: string | null) =>
    charts.value.get(keyOf(p, clusterId)) ?? null;
  return { load, chartOf };
}
