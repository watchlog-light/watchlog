// SPDX-License-Identifier: AGPL-3.0-only
// A measurement's private report (ADR-296), `<dashboard>/measurement/<token>`, rendered on the
// server like a status page's service (status-html.ts), with the status pages' strict policy:
// no script at all, no inline style, one stylesheet. Every number is computed here from the
// monitor's checks and history; staff type none of them. Wording follows the result and never
// claims more than the data.
//
// The uptime is time-based (ADR-303), as on the status pages and the dashboard: the share of
// the time outside the stretches with no answer (history.ts). A single miss that answers on
// its repeat is no downtime, and the repeats aren't counted as checks. The top card says what
// we measured, plainly; the company's promise appears once, in the claim box, never next to a
// figure and never compared with one.
import type { Database } from '../../db/index.js';
import type { VictoriaQueryClient } from '../../lib/victoria.js';
import type { DayFact, MonitorHistory } from '../uptime/history.js';
import { dayFacts, uptimeOver } from '../uptime/history.js';
import { histories } from '../uptime/service.js';
import { dayRow, daysWords, length, stretchCount } from '../uptime/day-row.js';
import { CHART_SIZES, chartSvg, day, hhmm, type ChartInput } from '../uptime/status-chart.js';
import { esc } from '../uptime/status-html.js';
import { responseOf } from '../uptime/status-snapshot.js';
import {
  CHECK,
  DAY_MS,
  END_AFTER_SENT_DAYS,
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
  /** The promised uptime (percent); null when staff gave none. Only in the claim box. */
  promised: number | null;
  /** The period covered: the last 30 days, or since it started. */
  from: number;
  to: number;
  /** Checks made in the period, each once: the 30-second repeats aren't counted. */
  checks: number;
  /** The share of the checked time outside the stretches with no answer, 0..1; null before a check came back. */
  uptime: number | null;
  /** Time without an answer in the period (ms). */
  downMs: number;
  /** Stretches with no answer in the period. */
  stretchCount: number;
  /** The last REPORT_DAYS days, oldest first, today last: drawn as a status page's (day-row.ts). */
  days: DayFact[];
  /** Days measured so far, the one under way included: "Measured for 12 days so far." */
  measuredDays: number;
  stretches: Stretch[];
  response: ChartInput | null;
  /** The checker's place (WATCHLOG_PROBER_PLACE). */
  place: string | null;
  /** When it is deleted if nobody claims it: once it was marked as sent. */
  deletesAt: number | null;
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
  const checks = (await deps.measurements.checksOf([row])).get(row.id) ?? 0;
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
  const figure = uptimeOver(history, from, now);
  // The status pages' 24-hour days, today on the right; the days before it began are `none`.
  const facts = dayFacts(history, now - REPORT_DAYS * DAY_MS, now, REPORT_DAYS);
  // No check has come back yet: nothing answered, so nothing is green.
  const days = checks
    ? facts
    : facts.map((d): DayFact =>
        d.kind === 'clean' ? { ...d, kind: 'unchecked', answered: null } : d,
      );
  return {
    company: row.company,
    domain: row.domain,
    host: row.host,
    target: row.target,
    promised,
    from,
    to: now,
    checks,
    uptime: checks ? figure.uptime : null,
    downMs: figure.downMs,
    stretchCount: stretches.length,
    days,
    measuredDays: Math.max(1, Math.ceil((now - started) / DAY_MS)),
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

/** A promise as written: "99.9%". */
export const promiseText = (p: number) => `${p}%`;

/**
 * The share of the time it answered, cut (never rounded up) to two decimals: 100% only
 * without a moment of downtime.
 */
export function uptimeText(uptime: number): string {
  if (uptime >= 1) return '100%';
  const cut = (Math.floor(uptime * 10_000) / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${cut}%`;
}

/** Whole minutes without an answer: 0 only for none at all, never rounded to nothing. */
export const minutesOf = (ms: number) => (ms <= 0 ? 0 : Math.max(1, Math.round(ms / 60_000)));

/** The top card's figure: "20 min", "5 h", "5 h 30 min". */
export function shortLength(ms: number): string {
  const m = minutesOf(ms);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** A period that covers REPORT_DAYS days. */
const fullPeriod = (from: number, to: number) => to - from >= REPORT_DAYS * DAY_MS - 1;

/**
 * The top card's headline (ADR-303). Without downtime the proud one, "northwind.example has
 * answered every check since Dec 5."; with some, a neutral one, "We've checked
 * northwind.example every 5 minutes since Dec 5."; from 30 days on, the last 30 days.
 */
export function headline(r: Report): string {
  const host = esc(r.host);
  if (r.uptime === null) {
    return `We started checking ${host} ${utc(r.from, dayTime(r.from))} UTC. No checks have come back yet.`;
  }
  const full = fullPeriod(r.from, r.to);
  const since = `since ${utc(r.from, day(r.from))}`;
  if (clean(r)) {
    return `${host} has answered every check ${full ? `in the last ${REPORT_DAYS} days` : since}.`;
  }
  const every = `every ${CHECK.intervalS / 60} minutes`;
  return full
    ? `In the last ${REPORT_DAYS} days, we've checked ${host} ${every}.`
    : `We've checked ${host} ${every} ${since}.`;
}

/** Every check answered, its repeat included: no stretch with no answer in the period. */
const clean = (r: Report) => r.uptime !== null && r.downMs <= 0 && r.stretchCount === 0;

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

/** Shorter than this, several stretches on one day share a line (ADR-303). */
export const SHORT_STRETCH_MS = 30 * 60_000;

/** One line of the list: one stretch, or several short ones of the same day. */
export interface StretchLine {
  from: number;
  /** The last one's end; null: it hasn't answered since. */
  to: number | null;
  kind: string | null;
  /** How many stretches it stands for; more than one only for short ones of one day. */
  count: number;
  /** Their time without an answer together (ms); the open one's up to now. */
  downMs: number;
}

const dateOf = (ms: number) => Math.floor(ms / DAY_MS);

/**
 * The list's lines, oldest first: two or more short stretches (ended, under SHORT_STRETCH_MS)
 * that start on the same UTC date make one line, where the first of them was; every other
 * stretch keeps its own.
 */
export function stretchLines(stretches: readonly Stretch[], now: number): StretchLine[] {
  const sorted = [...stretches].sort((a, b) => a.from - b.from);
  const isShort = (s: Stretch) => s.to !== null && s.to - s.from < SHORT_STRETCH_MS;
  const shortOn = new Map<number, number>();
  for (const s of sorted) {
    if (isShort(s)) shortOn.set(dateOf(s.from), (shortOn.get(dateOf(s.from)) ?? 0) + 1);
  }
  const out: StretchLine[] = [];
  const groups = new Map<number, StretchLine>();
  for (const s of sorted) {
    const date = dateOf(s.from);
    const length = (s.to ?? now) - s.from;
    if (isShort(s) && (shortOn.get(date) ?? 0) > 1) {
      const g = groups.get(date);
      if (g) {
        g.count++;
        g.downMs += length;
        g.to = Math.max(g.to!, s.to!);
        g.kind = g.kind === s.kind ? g.kind : null;
        continue;
      }
      const line: StretchLine = { from: s.from, to: s.to, kind: s.kind, count: 1, downMs: length };
      groups.set(date, line);
      out.push(line);
      continue;
    }
    out.push({ from: s.from, to: s.to, kind: s.kind, count: 1, downMs: length });
  }
  return out;
}

export function stretchText(s: StretchLine, now: number): string {
  const sameDay = s.to !== null && dateOf(s.from) === dateOf(s.to);
  const end = s.to ?? now;
  const howLong = length(s.count > 1 ? s.downMs : end - s.from);
  const to = s.to === null ? '' : sameDay ? hhmm(s.to) : dayTime(s.to);
  if (s.count > 1) {
    return `No answer for ${howLong} in ${s.count} short stretches, between ${utc(s.from, hhmm(s.from))} and ${utc(s.to!, to)}.`;
  }
  const why = s.kind && KIND_WORDS[s.kind] ? ` ${KIND_WORDS[s.kind]}` : '';
  if (s.to === null) {
    return `No answer since ${utc(s.from, hhmm(s.from))}, ${howLong} so far.${why}`;
  }
  return `No answer for ${howLong}, from ${utc(s.from, hhmm(s.from))} to ${utc(s.to, to)}.${why}`;
}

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

const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

/**
 * The top card (ADR-303). Without downtime: the green check, the proud headline, the checks,
 * the days and the usual response time. With some: a neutral headline, two plain facts in the
 * text colour (the share of the time it answered; the time without an answer and its
 * stretches), and that we check from one place. Never the promise, never red.
 */
function topCard(r: Report): string {
  if (r.uptime === null) {
    return `<section class="panel m-result" aria-labelledby="result">
<h1 id="result">${headline(r)}</h1>
</section>`;
  }
  if (clean(r)) {
    const days = Math.min(r.measuredDays, REPORT_DAYS);
    const usual = r.response?.usualMs;
    return `<section class="panel m-result m-clean" aria-labelledby="result">
<span class="m-ok">${CHECK_ICON}</span>
<div class="m-clean-text"><h1 id="result">${headline(r)}</h1><p class="m-lede">${plural(r.checks, 'check')} over ${plural(days, 'day')}, from one place.${
      usual === null || usual === undefined ? '' : ` Usually in ${thousands(usual)} ms.`
    }</p></div>
</section>`;
  }
  const fact = (value: string, sub: string) =>
    `<div class="m-fact"><p class="m-value mono">${value}</p><p class="m-sub">${sub}</p></div>`;
  return `<section class="panel m-result" aria-labelledby="result">
<h1 id="result">${headline(r)}</h1>
<div class="m-facts">${fact(esc(uptimeText(r.uptime)), 'of the time, it answered')}${fact(
    shortLength(r.downMs),
    `without an answer, in ${stretchCount(r.stretchCount)}`,
  )}</div>
<p class="m-caveat m-oneplace">${INFO}<span>We check from one place, so some of this may be on our side. Your own monitoring is the reference.</span></p>
</section>`;
}

function daysSection(r: Report): string {
  const shown = Math.min(r.measuredDays, REPORT_DAYS);
  const label = `The last ${REPORT_DAYS} days, measured on ${plural(shown, 'day')}: ${daysWords(r.days)}`;
  const measured = `Measured for ${plural(r.measuredDays, 'day')} so far.`;
  const list = stretchLines(r.stretches, r.to)
    .map(
      (s) =>
        `<li><span class="date mono">${utc(s.from, day(s.from))}</span><span>${stretchText(s, r.to)}</span></li>`,
    )
    .join('\n');
  const none =
    r.measuredDays > REPORT_DAYS
      ? `No stretch with no answer in the last ${REPORT_DAYS} days.`
      : 'No stretch with no answer.';
  return `<section class="panel" aria-labelledby="days">
<div class="m-head"><h2 id="days">Day by day</h2><span>last ${REPORT_DAYS} days</span></div>
${dayRow({ days: r.days, to: r.to, label: esc(label), className: 'm-bars' })}
${
  list
    ? `<p class="empty m-measured">${measured}</p>\n<ul class="outages m-stretches">\n${list}\n</ul>`
    : `<p class="empty m-measured">${measured}${r.uptime === null ? '' : ` ${none}`}</p>`
}
</section>`;
}

function responseSection(r: Report): string {
  const c = r.response;
  const answered = c?.points.some(([, x]) => x !== null && x !== undefined);
  const unit = c && c.usualMs !== null ? `ms · usually ${thousands(c.usualMs)}` : 'ms';
  const body =
    c && (answered || c.noAnswer.length)
      ? `<div class="chart-box"><p class="chart-unit" aria-hidden="true"><span class="mono">${unit}</span><span class="chart-hint"><span class="hint-point">Point at the chart to read a value</span><span class="hint-tap">Tap the chart to read a value</span></span></p>
${CHART_SIZES.map((size) => chartSvg(c, size)).join('\n')}
<p class="chart-note">${RESPONSE_NOTE} Times in UTC.</p></div>`
      : '<p class="empty">No answers to show yet.</p>';
  return `<section class="panel" aria-labelledby="response">
<h2 id="response">Response time</h2>
${body}
</section>`;
}

/**
 * What the response time is (ADR-305), under the chart and in How we measured: never our own
 * DNS lookup, so a slow resolver of ours never shows as a slow site.
 */
export const RESPONSE_TEXT =
  "The response time is connecting, TLS and the first byte of the answer. Our checker's own DNS lookup isn't counted: a slow resolver of ours is not your site being slow.";
const RESPONSE_NOTE = "Connecting, TLS and the first byte; our checker's DNS lookup isn't counted.";

/** How we measured: the request, and the definition of the percentage (ADR-303), word for word. */
export const HOW_TEXT =
  'A check without an answer is tried again 30 seconds later. Two in a row start a stretch with no answer, which lasts until the next answer. The percentage is the share of time outside those stretches; a single miss that answers on the retry is not downtime.';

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
<p class="m-how-text">${HOW_TEXT}</p>
<p class="m-how-text">${RESPONSE_TEXT}</p>
<p class="m-caveat">${INFO}<span>One place can be wrong: a network problem near our checker looks the same as your site not answering, and a site may slow down or block a checker it doesn't know. If ours are off, tell us and we'll correct or remove this.</span></p>
</section>`;
}

/** The claim box: the one place the promise appears, when staff entered one (ADR-303). */
function claimSection(r: Report, urls: ReportUrls): string {
  return `<section class="m-claim" aria-labelledby="claim">
<div class="m-claim-text"><h2 id="claim">${
    r.promised === null
      ? 'Your customers have no page to check. This one is ready.'
      : `You promise your customers ${esc(promiseText(r.promised))}. Give them a page where they can see it.`
  }</h2><p>Prove the domain is yours and these checks become your own status page, free. It stays private until you publish it.</p></div>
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
${topCard(r)}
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
