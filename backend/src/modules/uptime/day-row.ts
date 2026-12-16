// SPDX-License-Identifier: AGPL-3.0-only
// The row of day bars a status page and a measurement's private report both draw (ADR-298), so
// the two can't read differently: today is the rightmost bar, older days to its left, the days
// before the monitor existed the neutral grey on the left ("not monitored yet"). A bar is the
// 24 hours that end at its right edge, titled with the date it ends on. The bars themselves
// come from `strip` (history.ts); the words in the titles are the page's own.
import type { Bar } from './history.js';
import { day } from './status-chart.js';

const DAY_MS = 86_400_000;

/** A title's word for each kind of bar, as the page says it. */
export type BarWords = Readonly<Record<Bar, string>>;

/** The `<li>`s of a row: `days` oldest first, one a day, the last ending at `to`. */
export function dayBars(days: readonly Bar[], to: number, words: BarWords): string {
  const from = to - days.length * DAY_MS;
  return days
    .map(
      (d, i) => `<li class="${d}" title="${day(from + (i + 1) * DAY_MS - 1)}: ${words[d]}"></li>`,
    )
    .join('');
}

/**
 * The big row with its two ends under it, "N days ago" on the left and "Today" on the right:
 * a status page's service and a measurement's report. `label` (already HTML-escaped) is what
 * a screen reader hears for the whole row.
 */
export function dayRow(o: {
  days: readonly Bar[];
  to: number;
  words: BarWords;
  label: string;
  /** One more class on the row, for the page's own spacing. */
  className?: string;
}): string {
  const cls = o.className ? `bars bars-big ${o.className}` : 'bars bars-big';
  return `<ol class="${cls}" role="img" aria-label="${o.label}">${dayBars(o.days, o.to, o.words)}</ol>
<div class="bars-ends"><span>${o.days.length} days ago</span><span>Today</span></div>`;
}
