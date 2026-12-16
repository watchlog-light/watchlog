// SPDX-License-Identifier: AGPL-3.0-only
// A measurement's private report (ADR-296): `<dashboard>/measurement/<token>`, rendered on the
// server like a status page's service (status-html.ts), with the status pages' strict policy:
// no script at all, no inline style, one stylesheet. Every number is computed here from the
// monitor's checks and history; staff type none of them. Wording follows the result and never
// claims more than the data: "answered N% of our checks", never "was down".
import type { Database } from '../../db/index.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import type { Bar, MonitorHistory } from '../uptime/history.js';
import { strip, uptimeOver } from '../uptime/history.js';
import { histories } from '../uptime/service.js';
import { CHART_SIZES, chartSvg, day, hhmm, type ChartInput } from '../uptime/status-chart.js';
import { esc } from '../uptime/status-html.js';
import { responseOf } from '../uptime/status-snapshot.js';
import {
  CHECK,
  COMPARE_MIN_DAYS,
  DAY_MS,
  END_AFTER_SENT_DAYS,
  measuredOf,
  REPORT_DAYS,
  type MeasurementsService,
} from './service.js';

type Row = NonNullable<Awaited<ReturnType<MeasurementsService['byToken']>>>;

export interface Stretch {
  from: number;
  /** Null: it hasn't answered since. */
  to: number | null;
  kind: string | null;
}

export interface Report {
  company: string;
  domain: string;
  /** The address checked (its host): what the report speaks of. */
  host: string;
  target: string;
  /** The promised uptime (percent) and where they say it; null when staff gave none. */
  promised: number | null;
  promiseUrl: string | null;
  /** The period covered: the last 30 days, or since it started. */
  from: number;
  to: number;
  checks: number;
  answered: number;
  /** The share of checks answered, percent; null without checks. */
  measured: number | null;
  /** Time without an answer in the period (ms). */
  downMs: number;
  /** Under 7 days: too short to set next to a monthly promise. */
  short: boolean;
  /** Always REPORT_DAYS slots, one UTC day each, oldest first (dayRow). */
  days: DaySlot[];
  /** "Day N of 30" while the row fills; null once it is full and slides. */
  dayNumber: number | null;
  stretches: Stretch[];
  response: ChartInput | null;
  /** The checker's place (WATCHLOG_PROBER_PLACE). */
  place: string | null;
  /** When it is deleted if nobody claims it: once it was marked as sent. */
  deletesAt: number | null;
}

/** One slot of the report's day row: a UTC day. */
export interface DaySlot {
  /** Its start, midnight UTC. */
  start: number;
  /** 'none': a day not measured yet. */
  bar: Bar;
  /** The first day's checks: it starts when measuring did, so its title says how many. */
  checks?: number;
}

/**
 * The report's day row: always REPORT_DAYS slots of one UTC day each, filled from the left as
 * the days go by; the days still to come are grey, "not monitored yet". A row of a single
 * day must never read like a month of answers. Once a measurement has run longer than
 * REPORT_DAYS days, the row is the last REPORT_DAYS days and `dayNumber` is null.
 */
export function dayRow(
  h: MonitorHistory,
  started: number,
  now: number,
): { days: DaySlot[]; dayNumber: number | null } {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const first = Math.floor(started / DAY_MS) * DAY_MS;
  const n = Math.max(1, Math.round((today - first) / DAY_MS) + 1);
  if (n > REPORT_DAYS) {
    const from = today - (REPORT_DAYS - 1) * DAY_MS;
    const bars = strip(h, from, today + DAY_MS, REPORT_DAYS, Infinity);
    return { days: bars.map((bar, i) => ({ start: from + i * DAY_MS, bar })), dayNumber: null };
  }
  const bars = strip(h, first, first + n * DAY_MS, n, Infinity);
  const days = Array.from({ length: REPORT_DAYS }, (_, i) => ({
    start: first + i * DAY_MS,
    bar: i < n ? bars[i]! : ('none' as const),
  }));
  return { days, dayNumber: n };
}

export interface ReportDeps {
  systemDb: Database;
  victoria: VictoriaQueryClient | null | undefined;
  measurements: MeasurementsService;
  place: string | null;
}

export async function buildReport(deps: ReportDeps, row: Row, now: number): Promise<Report> {
  const started = row.started_at.getTime();
  const from = Math.max(started, now - REPORT_DAYS * DAY_MS);
  const orgId = await deps.measurements.systemOrg();
  const figures = (await deps.measurements.figuresOf([row])).get(row.id) ?? {
    checks: 0,
    answered: 0,
  };
  const monitorId = row.monitor_id;
  const history: MonitorHistory = { createdAtMs: started, down: [], slow: [], gaps: [] };
  let stretches: Stretch[] = [];
  let response: ChartInput | null = null;
  if (monitorId) {
    const monitor = { id: monitorId, checker: 'cloud', created_at: row.started_at };
    // The owner's connection: the system org's rows (no org scope to bind on this page).
    const h = (await histories(deps.systemDb, deps.systemDb, [monitor], from, now)).get(monitorId);
    if (h) {
      history.down = h.down;
      history.gaps = h.gaps;
      // Never "slow" on a report: that is a judgement, not a check's answer.
    }
    const rows = await deps.systemDb
      .selectFrom('uptime_incidents')
      .select(['started_at', 'ended_at', 'error_kind'])
      .where('monitor_id', '=', monitorId)
      .where('kind', '=', 'down')
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', new Date(from))]))
      .orderBy('started_at', 'asc')
      .limit(200)
      .execute();
    stretches = rows.map((r) => ({
      from: Math.max(r.started_at.getTime(), from),
      to: r.ended_at ? r.ended_at.getTime() : null,
      kind: r.error_kind,
    }));
    const r = await responseOf(
      { victoria: deps.victoria ?? null },
      orgId,
      { id: monitorId, interval_s: CHECK.intervalS, created_at: row.started_at },
      history.down,
      '30d',
      now,
    );
    response = {
      range: r.range,
      from: r.from,
      to: r.to,
      points: r.points,
      stepMs: r.stepS * 1000,
      perCheck: r.perCheck === true,
      noAnswer: r.noAnswer,
      usualMs: r.usualMs,
      fastestMs: r.fastestMs,
      slowestMs: r.slowestMs,
    };
  }
  const promised = row.promised === null ? null : Number(row.promised);
  const measured = measuredOf(figures.checks, figures.answered);
  const short = now - from < COMPARE_MIN_DAYS * DAY_MS;
  const line = dayRow(history, started, now);
  const firstDay = line.dayNumber === null ? undefined : line.days[0];
  if (firstDay && monitorId) {
    // The first day starts when measuring did: its title says how many checks it holds.
    const checks =
      line.dayNumber === 1
        ? figures.checks
        : await deps.measurements.checksIn(monitorId, started, firstDay.start + DAY_MS);
    if (checks !== null) {
      firstDay.checks = checks;
      if (checks === 0 && firstDay.bar === 'up') firstDay.bar = 'unchecked';
    }
  }
  return {
    company: row.company,
    domain: row.domain,
    host: row.host,
    target: row.target,
    promised,
    promiseUrl: row.promise_url,
    from,
    to: now,
    checks: figures.checks,
    answered: figures.answered,
    measured,
    downMs: uptimeOver(history, from, now).downMs,
    short,
    days: line.days,
    dayNumber: line.dayNumber,
    stretches,
    response,
    place: deps.place,
    deletesAt: row.sent_at ? row.sent_at.getTime() + END_AFTER_SENT_DAYS * DAY_MS : null,
  };
}

// ---------------------------------------------------------------- words

const withYear = (ms: number) => `${day(ms)}, ${new Date(ms).getUTCFullYear()}`;
const dayTime = (ms: number) => `${day(ms)}, ${hhmm(ms)}`;
const iso = (ms: number) => new Date(ms).toISOString();
const utc = (ms: number, text: string) => `<time datetime="${iso(ms)}">${text}</time>`;
const thousands = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, w: string) => `${thousands(n)} ${w}${n === 1 ? '' : 's'}`;

/** Decimals a promise is written with: 99.9 → 1, 99.95 → 2. */
const decimalsOf = (p: number) => (String(p).split('.')[1] ?? '').length;

/** A promise as written: "99.9%". */
export const promiseText = (p: number) => `${p}%`;

/**
 * The measured share, cut (never rounded up) to one decimal more than the promise has, at
 * least two (two without a promise): 100% only when every check was answered.
 */
export function measuredText(measured: number, promised: number | null): string {
  if (measured >= 100) return '100%';
  const d = promised === null ? 2 : Math.min(4, Math.max(2, decimalsOf(promised) + 1));
  const f = 10 ** d;
  const cut = (Math.floor(measured * f) / f).toFixed(d).replace(/\.?0+$/, '');
  return `${cut}%`;
}

/** Whole minutes without an answer: 0 only for none at all, never rounded to nothing. */
export const minutesOf = (ms: number) => (ms <= 0 ? 0 : Math.max(1, Math.round(ms / 60_000)));

/** "in the last 30 days", "in the last 12 days", "since Dec 15, 09:10 UTC". */
export function periodWords(from: number, to: number): string {
  const days = (to - from) / DAY_MS;
  if (days >= REPORT_DAYS - 0.001) return `in the last ${REPORT_DAYS} days`;
  if (days >= 1) return `in the last ${plural(Math.floor(days), 'day')}`;
  return `since ${dayTime(from)} UTC`;
}

/**
 * The headline: what the address answered, nothing more. A company's promise is about the
 * service it sells, not this public address, so the report never sets the two against each
 * other (ADR-296).
 */
export function headline(r: Report): string {
  const host = esc(r.host);
  if (r.measured === null) {
    return `We started checking ${host} ${utc(r.from, dayTime(r.from))} UTC. No checks have come back yet.`;
  }
  return `${host} answered ${measuredText(r.measured, r.promised)} of our checks ${periodWords(r.from, r.to)}.`;
}

const KIND_WORDS: Record<string, string> = {
  timeout: 'The connection timed out.',
  refused: 'The connection was refused.',
  reset: 'The connection was reset.',
  dns: "The name didn't resolve.",
  tls: 'The secure connection failed.',
  cert: "The certificate wasn't valid.",
  status: 'It answered with a status outside 200 to 399.',
  redirect: 'Too many redirects.',
  no_reply: 'No reply came.',
};

export function stretchText(s: Stretch, now: number): string {
  const sameDay = s.to !== null && Math.floor(s.from / DAY_MS) === Math.floor(s.to / DAY_MS);
  const end = s.to ?? now;
  const length = plural(minutesOf(end - s.from), 'minute');
  const why = s.kind && KIND_WORDS[s.kind] ? ` ${KIND_WORDS[s.kind]}` : '';
  if (s.to === null) {
    return `No answer since ${utc(s.from, hhmm(s.from))}, ${length} so far.${why}`;
  }
  const to = sameDay ? hhmm(s.to) : dayTime(s.to);
  return `No answer for ${length}, from ${utc(s.from, hhmm(s.from))} to ${utc(s.to, to)}.${why}`;
}

const BAR_WORD: Record<Bar, string> = {
  none: 'not monitored yet',
  unchecked: 'no checks',
  up: 'answered',
  slow: 'answered',
  down: 'a stretch with no answer',
};

// ---------------------------------------------------------------- the page

export interface ReportUrls {
  css: string;
  claim: string;
  stop: string;
  /** "Something here is wrong": a mailto to staff. */
  wrong: string;
  checks: string;
}

const LOCK =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3"/></svg>';
const INFO =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5h.01"/></svg>';
const ARROW =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

const num = (label: string, value: string, sub: string, cls = '') =>
  `<div class="m-num"><p class="m-label">${label}</p><p class="m-value mono${cls ? ` ${cls}` : ''}">${value}</p>${sub ? `<p class="m-sub">${sub}</p>` : ''}</div>`;

/**
 * What we measured first, never coloured by the promise; the promise, when staff gave one,
 * only as context: it is about the service they sell, and we measured their public address.
 */
function numbers(r: Report): string {
  const missed = r.checks - r.answered;
  const measured = num(
    'We measured',
    r.measured === null ? '—' : esc(measuredText(r.measured, r.promised)),
    `${plural(r.checks, 'check')}, ${thousands(missed)} with no answer`,
  );
  const promise =
    r.promised === null
      ? ''
      : num(
          'Your promise',
          esc(promiseText(r.promised)),
          `to your customers, for your service${
            r.promiseUrl
              ? `, on <a href="${esc(r.promiseUrl)}" rel="noreferrer nofollow">${esc(shortUrl(r.promiseUrl))}</a>`
              : ''
          }`,
          'm-context',
        );
  const minutes =
    r.short && r.promised !== null
      ? `<div class="m-num m-short"><p class="m-label">In minutes</p><p class="m-note">This covers less than ${COMPARE_MIN_DAYS} days: too short to compare with a monthly promise yet.</p></div>`
      : num('In minutes', `${thousands(minutesOf(r.downMs))} min`, 'without an answer.');
  const context =
    r.promised === null
      ? ''
      : `\n<p class="m-context-line">You promise your customers ${esc(promiseText(r.promised))} for your service. We measured your public address, ${esc(r.host)}, which isn't the same thing.</p>`;
  return `<div class="m-nums">${measured}${promise}${minutes}</div>${context}`;
}

/** "northwind.example/sla" from "https://northwind.example/sla". */
function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    const path = `${x.pathname}${x.search}`.replace(/\/$/, '');
    return `${x.host}${path}`.slice(0, 80);
  } catch {
    return u.slice(0, 80);
  }
}

/** "Dec 18: answered"; the first day: "Dec 16, the first day, 4 checks: answered". */
function dayTitle(d: DaySlot): string {
  const date = day(d.start);
  if (d.checks === undefined) return `${date}: ${BAR_WORD[d.bar]}`;
  if (d.checks === 0) return `${date}, the first day: no checks yet`;
  return `${date}, the first day, ${plural(d.checks, 'check')}: ${BAR_WORD[d.bar]}`;
}

function daysSection(r: Report): string {
  const bars = r.days.map((d) => `<li class="${d.bar}" title="${dayTitle(d)}"></li>`).join('');
  const downDays = r.days.filter((d) => d.bar === 'down').length;
  const which =
    r.dayNumber === null ? `last ${REPORT_DAYS} days` : `day ${r.dayNumber} of ${REPORT_DAYS}`;
  const label = `${which.charAt(0).toUpperCase()}${which.slice(1)}: ${
    downDays
      ? `a stretch with no answer on ${plural(downDays, 'day')}`
      : 'no stretch with no answer'
  }`;
  const list = r.stretches
    .map(
      (s) =>
        `<li><span class="date mono">${utc(s.from, day(s.from))}</span><span>${stretchText(s, r.to)}</span></li>`,
    )
    .join('\n');
  return `<section class="panel" aria-labelledby="days">
<div class="m-head"><h2 id="days">Day by day</h2><span>${which}</span></div>
<ol class="bars bars-big m-bars" role="img" aria-label="${esc(label)}">${bars}</ol>
${
  list
    ? `<ul class="outages m-stretches">\n${list}\n</ul>`
    : `<p class="empty">No stretch with no answer ${periodWords(r.from, r.to)}.</p>`
}
</section>`;
}

function responseSection(r: Report): string {
  const c = r.response;
  const answered = c?.points.some(([, x]) => x !== null && x !== undefined);
  const body =
    c && (answered || c.noAnswer.length)
      ? `<div class="chart-box"><p class="chart-unit" aria-hidden="true"><span class="mono">ms</span><span class="chart-hint"><span class="hint-point">Point at the chart to read a value</span><span class="hint-tap">Tap the chart to read a value</span></span></p>
${CHART_SIZES.map((size) => chartSvg(c, size)).join('\n')}
<p class="chart-note">${c.usualMs === null ? '' : `Usually ${c.usualMs} ms. `}Times in UTC.</p></div>`
      : '<p class="empty">No answers to show yet.</p>';
  return `<section class="panel" aria-labelledby="response">
<h2 id="response">Response time</h2>
${body}
</section>`;
}

function howSection(r: Report): string {
  const item = (label: string, value: string) =>
    `<div class="m-how-item"><p class="m-label">${label}</p><p>${value}</p></div>`;
  const every = CHECK.intervalS / 60;
  return `<section class="panel m-how" aria-labelledby="how">
<h2 id="how">How we measured, and where it can be wrong</h2>
<div class="m-how-grid">${item('What', `GET ${esc(r.target)}`)}${item('How often', `Every ${every} minutes`)}${item(
    'From',
    r.place ? `One place, in ${esc(r.place)}` : 'One place',
  )}${item('Counts as an answer', `A status from ${CHECK.expectMin} to ${CHECK.expectMax} within ${CHECK.timeoutS} seconds`)}</div>
<p class="m-how-text">We follow up to 3 redirects. A check without an answer is tried again 30 seconds later; two in a row start a stretch with no answer, which lasts until the next answer. Every check counts once, the repeats too. When our checker's own network failed, its checks aren't counted at all.</p>
<p class="m-caveat">${INFO}<span>One place can be wrong: a network problem near our checker looks the same as your site not answering. Your own numbers decide. If ours are off, tell us and we'll correct or remove this.</span></p>
</section>`;
}

function claimSection(r: Report, urls: ReportUrls): string {
  const days = Math.floor((r.to - r.from) / DAY_MS);
  const what =
    days >= REPORT_DAYS
      ? `these ${REPORT_DAYS} days`
      : days >= 1
        ? `these ${plural(days, 'day')}`
        : 'these checks';
  return `<section class="m-claim" aria-labelledby="claim">
<div class="m-claim-text"><h2 id="claim">${
    r.promised === null
      ? 'Your customers have no page to check. This one is ready.'
      : 'Your customers are promised uptime and have no page to check it. This one is ready.'
  }</h2><p>Prove the domain is yours and ${what} move into your own account as your status page, free. It stays private until you publish it.</p></div>
<a class="m-cta" href="${esc(urls.claim)}">Claim this page${ARROW}</a>
</section>`;
}

/** The report's page. */
export function renderReport(r: Report, urls: ReportUrls): string {
  const company = esc(r.company);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>${esc(r.domain)}: an independent measurement by WatchLog</title>
<link rel="stylesheet" href="${esc(urls.css)}">
</head>
<body>
<main class="wrap m-wrap">
<div class="m-banner" role="note"><span class="m-banner-icon">${LOCK}</span><div><p class="m-banner-title">An independent measurement by WatchLog. This is not an official page of ${company}.</p><p>It is private: only someone with this link can open it, and it is not listed anywhere.</p></div></div>
<header class="m-brand"><span class="m-mark" aria-hidden="true">w</span><span class="m-name">WatchLog</span><span class="m-period">Measured from ${utc(r.from, dayTime(r.from))} to ${utc(r.to, dayTime(r.to))} UTC · ${plural(r.checks, 'check')}</span></header>
<section class="panel m-result" aria-labelledby="result">
<h1 id="result">${headline(r)}</h1>
${numbers(r)}
</section>
${daysSection(r)}
${responseSection(r)}
${howSection(r)}
${claimSection(r, urls)}
<nav class="m-links" aria-label="About this report"><a href="${esc(urls.stop)}">Stop measuring this address</a><!--email_off--><a href="${esc(urls.wrong)}">Something here is wrong</a><!--/email_off--><a href="${esc(urls.checks)}">How WatchLog's checks work</a></nav>
${
  r.deletesAt !== null
    ? `<p class="m-deletes">If nobody claims it, this report and its data are deleted on ${utc(r.deletesAt, withYear(r.deletesAt))}.</p>\n`
    : ''
}</main>
</body>
</html>
`;
}
