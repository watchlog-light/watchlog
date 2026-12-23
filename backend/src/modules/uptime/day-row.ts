// SPDX-License-Identifier: AGPL-3.0-only
// The row of day bars a status page's list, a status page's service and a measurement's
// private report all draw (ADR-298, ADR-303), so none can read differently: today is the
// rightmost bar, older days to its left, the days before the monitor existed the neutral grey
// on the left ("not monitored yet"). A bar is the 24 hours that end at its right edge, named by
// the date it ends on. Its colour is its time without an answer (history.ts, `dayFacts`):
// green none, amber up to 4 hours, red more.
//
// Each bar carries its own box, shown by CSS alone (status.css): pointing at a bar, or tapping
// it on a touch screen (a tap focuses it: tabindex -1, out of the tab order). No script, nothing
// inline. The words are the same on every page. The row keeps its text description; the boxes
// are inside it and not read out. In a status page's list the row is part of a link: its bars
// take no focus there, so a tap follows the link.
import { counted } from '@watchlog/cause-words';
import type { DayFact } from './history.js';
import { day } from './status-chart.js';

const DAY_MS = 86_400_000;
/** The bar's place in the row, in twentieths: status.css turns the box away from the edges. */
const PLACES = 20;

const plural = (n: number, w: string) => counted(n, w);
/** "1 stretch", "4 stretches". */
export const stretchCount = (n: number) => counted(n, 'stretch', 'stretches');

/** "3 minutes", "1 hour 5 minutes", "2 days 4 hours". */
export function length(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return plural(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24)
    return m % 60 ? `${plural(h, 'hour')} ${plural(m % 60, 'minute')}` : plural(h, 'hour');
  const d = Math.floor(h / 24);
  return h % 24 ? `${plural(d, 'day')} ${plural(h % 24, 'hour')}` : plural(d, 'day');
}

/** A day's share answered, cut (never rounded up) to one decimal: 100% only without downtime. */
export function dayShare(answered: number): string {
  if (answered >= 1) return '100%';
  const cut = (Math.floor(answered * 1000) / 10).toFixed(1).replace(/\.0$/, '');
  return `${cut}%`;
}

/** The box's three lines: the date, what happened, and its figures. */
export function dayTip(f: DayFact, endMs: number, today: boolean): string {
  const date = `${day(endMs)}${today ? ' · so far' : ''}`;
  const ofDay = `of the day${today ? ' so far' : ''}`;
  const line = (what: string, cls: string, more: string | null) =>
    `<span class="tip"><span class="tip-date mono">${date}</span><span class="tip-what${cls}">${what}</span>${
      more ? `<span class="tip-more">${more}</span>` : ''
    }</span>`;
  switch (f.kind) {
    case 'none':
      return line('Not monitored yet', '', null);
    case 'unchecked':
      return line('No data', '', null);
    case 'clean':
      return line('No downtime', '', `Answered ${dayShare(f.answered ?? 1)} ${ofDay}`);
    default:
      return line(
        `Down for ${length(f.downMs)}`,
        ` tip-${f.kind}`,
        `in ${stretchCount(f.stretches)} · answered ${dayShare(f.answered ?? 0)} ${ofDay}`,
      );
  }
}

/**
 * The `<li>`s of a row: `days` oldest first, one a day, the last ending at `to`. `focusable`:
 * each bar takes focus on a tap (not in a link: there a tap follows the link).
 */
export function dayBars(days: readonly DayFact[], to: number, focusable: boolean): string {
  const n = days.length;
  const from = to - n * DAY_MS;
  const focus = focusable ? ' tabindex="-1"' : '';
  return days
    .map((d, i) => {
      const place = Math.min(PLACES - 1, Math.floor((PLACES * (i + 0.5)) / n));
      return `<li class="${d.kind} at${place}"${focus}>${dayTip(d, from + (i + 1) * DAY_MS - 1, i === n - 1)}</li>`;
    })
    .join('');
}

/** "no downtime", or "down on 2 days, more than 4 hours on 1 of them": a row's text. */
export function daysWords(days: readonly DayFact[]): string {
  const down = days.filter((d) => d.kind === 'some' || d.kind === 'long').length;
  const long = days.filter((d) => d.kind === 'long').length;
  if (!down) return 'no downtime';
  return `down on ${plural(down, 'day')}${long ? `, more than 4 hours on ${long} of them` : ''}`;
}

/**
 * The big row with its two ends under it, "N days ago" on the left and "Today" on the right:
 * a status page's service and a measurement's report. `label` (already HTML-escaped) is what
 * a screen reader hears for the whole row.
 */
export function dayRow(o: {
  days: readonly DayFact[];
  to: number;
  label: string;
  /** One more class on the row, for the page's own spacing. */
  className?: string;
}): string {
  const cls = o.className ? `bars bars-big ${o.className}` : 'bars bars-big';
  return `<ol class="${cls}" role="img" aria-label="${o.label}">${dayBars(o.days, o.to, true)}</ol>
<div class="bars-ends"><span>${o.days.length} days ago</span><span>Today</span></div>`;
}
