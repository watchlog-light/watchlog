// SPDX-License-Identifier: AGPL-3.0-only
// The three best places to look when no cause is proven (ADR-338): the last error it wrote, what
// broke at the same time, the last change before it. Each is worded so that it never reads as a
// cause, and "none" is said only when WatchLog could look.
import type { Causes } from '@watchlog/api-types';
import { say, stepLine } from './causes';
import { clock, dayWords, span, type Speak } from './problem-words';

export interface LeadRow {
  kind: 'error' | 'broke' | 'change';
  head: string;
  say: string;
  /** What the program wrote, in mono. */
  mono?: boolean;
}

/** "at 23:42, 1 minute before": when a lead was, against the moment the problem began. */
function against(s: Speak, at: string, began: string | null, now: number): string {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  const time = sameDay ? clock(at) : `${dayWords(at, now, true)}, ${clock(at)}`;
  const d = began ? (Date.parse(began) - Date.parse(at)) / 1000 : NaN;
  if (Number.isNaN(d)) return s.t('problems.card.leads.at', { time });
  if (Math.abs(d) < 30) return s.t('problems.card.leads.same', { time });
  return s.t(d > 0 ? 'problems.card.leads.before' : 'problems.card.leads.after', {
    time,
    d: span(s, Math.abs(d)),
  });
}

export function leadRows(
  s: Speak,
  a: Pick<Causes, 'around' | 'symptomSince'>,
  /** The last error line; null: none reads like one. Undefined: it has no log, or none to read. */
  line: string | null | undefined,
  now: number,
): LeadRow[] {
  const x = a.around;
  if (!x) return [];
  const head = (k: LeadRow['kind']) => s.t(`problems.card.leads.${k}`);
  const rows: LeadRow[] = [];
  if (line) rows.push({ kind: 'error', head: head('error'), say: line, mono: true });
  else if (line === null)
    rows.push({ kind: 'error', head: head('error'), say: s.t('problems.card.leads.noError') });
  if (x.broke)
    rows.push({
      kind: 'broke',
      head: head('broke'),
      say: x.broke.length
        ? x.broke.map((b) => `${b.title}, ${against(s, b.at, a.symptomSince, now)}`).join('; ')
        : s.t('problems.card.leads.noBroke'),
    });
  if (x.change !== undefined)
    rows.push({
      kind: 'change',
      head: head('change'),
      say: x.change
        ? `${say((k, v, n) => s.t(k, v, n), stepLine(x.change)).replace(/\.$/, '')}${
            x.change.at ? `, ${against(s, x.change.at, a.symptomSince, now)}` : ''
          }`
        : s.t('problems.card.leads.noChange', { n: x.hours }),
    });
  return rows;
}
