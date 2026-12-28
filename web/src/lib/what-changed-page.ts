// SPDX-License-Identifier: AGPL-3.0-only
// What changed's page (1.10.0, ADR-273): what the header counts, and the metric a row or a gauge
// opens (`?metric=`), resolved from the story's rows or the live read. Pure: given the answers.
import type {
  WhatChanged,
  WhatChangedLive,
  WhatChangedSeries,
  WhatChangedStory,
} from '@watchlog/api-types';
import type { OpenedMetric } from './what-changed-opened';

type LiveSeries = WhatChangedLive['series'][number];

/** The header's numbers: the metrics compared (own parts left out when hidden), and the own ones. */
export function headerCounts(
  live: Pick<WhatChangedLive, 'series'> | null,
  hideOwn: boolean,
): { total: number; own: number } {
  const series = live?.series ?? [];
  const own = series.filter((s) => s.own).length;
  return { total: hideOwn ? series.length - own : series.length, own };
}

/** The window's length in whole hours, for "On the cluster, last N hours" (at least 1). */
export function windowHours(w: { from: string; to: string }): number {
  return Math.max(1, Math.round((Date.parse(w.to) - Date.parse(w.from)) / 3_600_000));
}

/**
 * The metric `?metric=` names: a row of the selected episode (by its id), else a live series (by
 * its id). The episode's row brings its minutes, the linked change, the likely cause and its open
 * alert; a live series brings the minutes the page read for it (`series`), or none yet.
 */
export function openedMetric(
  id: string | null,
  ctx: {
    answer: WhatChanged | null;
    live: WhatChangedLive | null;
    series: WhatChangedSeries | null;
    likely: string | null;
    kind: 'kubernetes' | 'server';
    clusterName: string;
  },
): OpenedMetric | null {
  if (!id) return null;
  const story: WhatChangedStory | null = ctx.answer?.story ?? null;
  const row = story?.rows.find((r) => r.id === id);
  if (row && story) {
    const spark = (story.spark ?? []).find((s) => s.rowId === id);
    const alert = (story.alerts ?? []).find((a) => a.rowId === id);
    const first = story.rows[0]?.id === id;
    return {
      id,
      key: row.key,
      unit: row.unit,
      peer: row.peer,
      object: row.object,
      state: row.until ? 'inside' : 'outside',
      value: row.value,
      usualLow: row.usualLow,
      usualHigh: row.usualHigh,
      busyLow: row.busyLow,
      busyHigh: row.busyHigh,
      since: row.since,
      until: row.until,
      ended: row.until !== null,
      spark: spark ? { from: spark.from, step: spark.step, values: spark.values } : null,
      change: story.change,
      likely: first ? ctx.likely : null,
      alert: alert ? { id: alert.id, startedAt: alert.startedAt } : null,
      kind: ctx.kind,
      clusterName: ctx.clusterName,
    };
  }
  const s: LiveSeries | undefined = ctx.live?.series.find((x) => x.id === id);
  if (!s) return null;
  const minutes = ctx.series && ctx.series.id === id ? ctx.series : null;
  return {
    id,
    key: s.key,
    unit: s.unit,
    peer: s.peer,
    object: s.object,
    state: s.state,
    value: s.value,
    usualLow: s.usualLow,
    usualHigh: s.usualHigh,
    busyLow: s.busyLow,
    busyHigh: s.busyHigh,
    since: null,
    until: null,
    ended: false,
    spark: minutes ? { from: minutes.from, step: minutes.step, values: minutes.values } : null,
    change: null,
    likely: null,
    alert: null,
    kind: ctx.kind,
    clusterName: ctx.clusterName,
  };
}
