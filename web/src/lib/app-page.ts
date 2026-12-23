// SPDX-License-Identifier: AGPL-3.0-only
// The application page (1.6, ADR-252): what the shared components need to colour, format and
// address things. Colours are the --page-* tokens; nothing here writes a colour itself.
import { formatDuration } from './units';
import type { Panel } from '@watchlog/api-types';
import type { PanelOf } from './panels';

export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'violet' | 'grey' | 'empty';
export type Sev = 'ok' | 'info' | 'warning' | 'critical';

export const TONE: Record<Tone, string> = {
  green: 'var(--page-green)',
  amber: 'var(--page-amber)',
  red: 'var(--page-red)',
  blue: 'var(--page-blue)',
  violet: 'var(--page-violet)',
  grey: 'var(--page-legend)',
  empty: 'var(--page-hairline)',
};

/** A number's or a word's colour by severity (critical red, warning amber). */
export function sevText(s: Sev | undefined | null, quiet = 'var(--page-text)'): string {
  return s === 'critical' ? 'var(--page-red-text)' : s === 'warning' ? 'var(--page-amber)' : quiet;
}

const clockFmt = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const dayFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "14:00", or "Nov 30, 14:00" when it isn't today. */
export function clock(unix: number, now = Date.now()): string {
  const d = new Date(unix * 1000);
  return (d.toDateString() === new Date(now).toDateString() ? clockFmt : dayFmt).format(d);
}

/** A Text's values for the page: `at` (unix seconds) as a clock time. */
export function textValues(values: Record<string, unknown> | undefined): Record<string, unknown> {
  const v = { ...(values ?? {}) };
  // `at` and any `…At` value hold unix seconds: the viewer's clock time.
  for (const k of Object.keys(v))
    if ((k === 'at' || /At$/.test(k)) && typeof v[k] === 'number') v[k] = clock(v[k] as number);
  return v;
}

/**
 * The count a text's wording follows ("1 queue | {n} queues"): its `n`, `count`, `instances` or
 * `of`, else the fallback (a card's own number), else plural.
 */
export function pluralOf(values: Record<string, unknown> | undefined, fallback?: number | null) {
  const v = values?.n ?? values?.count ?? values?.instances ?? values?.of ?? fallback;
  const n = Number(v);
  return v === undefined || v === null || !Number.isFinite(n) ? 2 : n;
}

/** A big number and its small unit: 2,840 · 6.2 % · 840 ms · 4.8 s. */
export function bigNumber(
  value: number | null | undefined,
  unit: string,
): { n: string; u: string } {
  if (value === null || value === undefined || !Number.isFinite(value)) return { n: '–', u: '' };
  switch (unit) {
    case 'ratio': {
      const p = value * 100;
      return {
        n: `${p === 0 ? 0 : p < 10 ? p.toFixed(1).replace(/\.0$/, '') : Math.round(p)}%`,
        u: '',
      };
    }
    case 'per_second':
      return {
        n:
          value >= 10
            ? Math.round(value).toLocaleString('en')
            : (Math.round(value * 10) / 10).toString(),
        u: '',
      };
    case 'seconds':
      // Durations as minutes and hours from 90 s ("83 min since the last save", "8 min behind"),
      // the axis's rule; latencies in ms and s.
      if (value >= 90) return { n: formatDuration(value), u: '' };
      if (value === 0) return { n: '0', u: ' s' };
      return value >= 1
        ? { n: (Math.round(value * 10) / 10).toString(), u: ' s' }
        : { n: Math.round(value * 1000).toLocaleString('en'), u: ' ms' };
    case 'bytes':
    case 'bytes_per_second': {
      const units = ['B', 'KB', 'MB', 'GB', 'TB'].map((u) => (unit === 'bytes' ? u : `${u}/s`));
      let x = value;
      let i = 0;
      while (x >= 1024 && i < units.length - 1) {
        x /= 1024;
        i++;
      }
      return { n: x >= 100 ? Math.round(x).toString() : x.toFixed(1), u: ` ${units[i]}` };
    }
    default:
      return { n: Math.round(value).toLocaleString('en'), u: '' };
  }
}

/**
 * A card's number and its words. Words that count something are written with the number,
 * `{value} [[pool/pools]]`, so the shared helper picks the noun's form; the number is then
 * taken off, because the card draws it large.
 */
export function cardNumber(
  card: {
    value: number | null;
    unit: string;
    words: { key: string; values?: Record<string, unknown> };
  },
  t: (key: string, values: Record<string, unknown>, plural: number) => string,
): { n: string; u: string; words: string } {
  const { n, u } = card.value === null ? { n: '', u: '' } : bigNumber(card.value, card.unit);
  const text = t(
    card.words.key,
    { ...textValues(card.words.values), value: n + u },
    pluralOf(card.words.values, card.value),
  );
  return {
    n,
    u,
    words: n && text.startsWith(`${n}${u} `) ? text.slice(n.length + u.length + 1) : text,
  };
}

/** A rate in a row: "210/s", "4.2/s". */
export function rowRate(v: number | null): string {
  if (v === null) return '–';
  return `${v >= 10 ? Math.round(v).toLocaleString('en') : Math.round(v * 10) / 10}/s`;
}

/** A latency in a row: "62 ms", "4.8 s". */
export function rowSeconds(v: number | null): string {
  if (v === null) return '–';
  const b = bigNumber(v, 'seconds');
  return `${b.n}${b.u}`;
}

/** The page's panels by id, typed by kind. */
export function panelOf<K extends Panel['kind']>(
  panels: Panel[] | undefined,
  kind: K,
): PanelOf<K> | undefined {
  return panels?.find((p) => p.kind === kind) as PanelOf<K> | undefined;
}

/**
 * The drawer in the address (?open=): an item ("upstream:checkout") or a view ("urls",
 * "alerts", "connection"). The earlier ?tab= links open the same view.
 */
export type DrawerRef = { kind: 'item'; tab: string; id: string } | { kind: 'view'; tab: string };

/**
 * `items`: the item tabs of the application's definition (Nginx: site, pattern, upstream,
 * client); anything else before a colon is a view's name.
 */
export function parseDrawer(
  open: unknown,
  tab: unknown,
  items: readonly string[] = [],
): DrawerRef | null {
  const o = typeof open === 'string' ? open : '';
  const colon = o.indexOf(':');
  if (colon > 0) {
    const t = o.slice(0, colon);
    if (items.includes(t)) return { kind: 'item', tab: t, id: o.slice(colon + 1) };
  }
  if (o) return { kind: 'view', tab: o };
  if (typeof tab === 'string' && tab && tab !== 'overview') return { kind: 'view', tab };
  return null;
}

export const drawerParam = (d: DrawerRef): string =>
  d.kind === 'item' ? `${d.tab}:${d.id}` : d.tab;

/** Time ticks for a window: about six, on round minutes or hours. */
export function timeTicks(start: number, end: number, target = 6): number[] {
  const steps = [300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400];
  const span = end - start;
  const step = steps.find((s) => span / s <= target) ?? 86_400;
  const offset = new Date().getTimezoneOffset() * 60;
  const first = Math.ceil((start - offset) / step) * step + offset;
  const out: number[] = [];
  for (let t = first; t <= end; t += step) out.push(t);
  return out;
}

/** A cell as a number to sort by: "31%", "4.8 s", "62 ms", "2 / 3", "1.2 MB/s". */
export function sortKey(cell: string | number | null): number | string {
  if (cell === null) return -Infinity;
  if (typeof cell === 'number') return cell;
  const m = /^(-?[\d,.]+)\s*(%|ms|s|min|h|d|KB|MB|GB|B)?/.exec(cell.trim());
  if (!m) return cell.toLowerCase();
  const n = Number(m[1]!.replace(/,/g, ''));
  const mult: Record<string, number> = {
    ms: 0.001,
    s: 1,
    min: 60,
    h: 3600,
    d: 86400,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    B: 1,
  };
  return n * (m[2] ? (mult[m[2]] ?? 1) : 1);
}
