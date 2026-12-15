// SPDX-License-Identifier: AGPL-3.0-only
// The public status pages' HTML (ADR-290, slice 3; ADR-291), rendered on the server from the
// public snapshots only: nothing else is in scope here. Every text is escaped; there is no
// inline script or style (the pages' policy allows neither). The list has one stylesheet and
// one script, both files: times are written in UTC and the script shows them in the visitor's
// zone. A service's own page has the stylesheet only, no script at all: its times stay in
// UTC and say so, and its chart is SVG drawn here (status-chart.ts).
import { CHART_SIZES, chartSvg, day, hhmm, type ChartInput } from './status-chart.js';
import type { PublicService, PublicSnapshot, PublicState } from './status-snapshot.js';

export const ABUSE_EMAIL = 'abuse@watchlog.io';

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

const iso = (ms: number) => new Date(ms).toISOString();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const utcTime = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const utcDate = (ms: number) => {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
/** A <time> the script rewrites in the visitor's zone; UTC until it does. */
const time = (ms: number, fmt: 'time' | 'date' | 'datetime') =>
  `<time datetime="${iso(ms)}" data-fmt="${fmt}">${
    fmt === 'time'
      ? `${utcTime(ms)} UTC`
      : fmt === 'date'
        ? utcDate(ms)
        : `${utcDate(ms)}, ${utcTime(ms)} UTC`
  }</time>`;

/** "3 minutes", "1 hour 5 minutes", "2 days 4 hours". */
export function length(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (m < 60) return plural(m, 'minute');
  const h = Math.floor(m / 60);
  if (h < 24)
    return m % 60 ? `${plural(h, 'hour')} ${plural(m % 60, 'minute')}` : plural(h, 'hour');
  const d = Math.floor(h / 24);
  return h % 24 ? `${plural(d, 'day')} ${plural(h % 24, 'hour')}` : plural(d, 'day');
}

const STATE_WORD: Record<PublicState, string> = {
  operational: 'Operational',
  slow: 'Slow',
  down: 'Down',
  unknown: 'No data',
};

const BAR_WORD = {
  none: 'not monitored yet',
  unchecked: 'no data',
  up: 'no problems',
  slow: 'slow',
  down: 'down',
} as const;

const ICONS: Record<PublicState, string> = {
  operational: '<path d="M20 6 9 17l-5-5"/>',
  slow: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  unknown: '<path d="M5 12h14"/>',
};
const icon = (s: PublicState) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[s]}</svg>`;

function hero(s: PublicSnapshot): { title: string; text: string } {
  const total = s.monitors.length;
  const ok = s.monitors.filter((m) => m.state === 'operational').length;
  const of = (state: PublicState) => s.monitors.filter((m) => m.state === state);
  const since = s.overall.since ? ` Started ${time(s.overall.since, 'datetime')}.` : '';
  const working = `${ok} of ${total} ${total === 1 ? 'service is' : 'services are'} working normally.`;
  switch (s.overall.state) {
    case 'down': {
      const down = of('down');
      return {
        title:
          down.length === 1 ? `${esc(down[0]!.name)} is down` : `${down.length} services are down`,
        text: working + since,
      };
    }
    case 'slow': {
      const slow = of('slow');
      return {
        title:
          slow.length === 1 ? `${esc(slow[0]!.name)} is slow` : `${slow.length} services are slow`,
        text: working + since,
      };
    }
    case 'operational':
      return ok === total
        ? { title: 'All services are operational', text: 'Everything is working normally.' }
        : {
            title: 'No problems found',
            text: `${working} The others have no recent checks.`,
          };
    default:
      return total
        ? { title: 'Status unknown', text: 'None of these services has a recent check.' }
        : { title: 'No services shown yet', text: 'This page lists no services yet.' };
  }
}

/** "no outages", or "down on 2 days, slow on 1 day". */
function daysWords(days: readonly string[]): string {
  const counts = { down: 0, slow: 0 };
  for (const d of days) if (d === 'down' || d === 'slow') counts[d]++;
  const on = (k: 'down' | 'slow') =>
    counts[k] ? `${k} on ${counts[k]} day${counts[k] === 1 ? '' : 's'}` : '';
  return counts.down || counts.slow
    ? [on('down'), on('slow')].filter(Boolean).join(', ')
    : 'no outages';
}

const percent = (u: number | null) =>
  u === null ? '' : `${u >= 0.99995 ? '100' : (Math.floor(u * 10_000) / 100).toFixed(2)}%`;

const CHEVRON =
  '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const BACK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>';

/** The tab's icon: a dot in the page's state colour (status-public.ts serves the four). */
export const faviconPath = (s: PublicState) => `/favicon-${s}.svg`;

/** "Report this page": Cloudflare leaves it a plain mailto (email_off). */
function reportLink(slug: string): string {
  const href = `mailto:${ABUSE_EMAIL}?subject=${encodeURIComponent(`Report of the status page ${slug}`)}`;
  return `<!--email_off--><a href="${esc(href)}">Report this page</a><!--/email_off-->`;
}

function footer(watchlogLine: boolean, signup: string, slug: string): string {
  return `<footer class="foot">
${
  watchlogLine
    ? `<span>Status page by <a href="https://watchlog.io/" rel="noopener"><strong>WatchLog</strong></a> · <a href="${esc(signup)}" rel="noopener">Get your own, free</a></span>\n`
    : ''
}${reportLink(slug)}
</footer>`;
}

export interface PageUrls {
  css: string;
  js: string;
  json: string;
  logo: string | null;
  /** "Get your own, free". */
  signup: string;
  /** Before each service's id: '' on the root page, '/<slug>' on the page's own address. */
  base: string;
}

/** The whole page. */
export function renderStatusPage(s: PublicSnapshot, urls: PageUrls): string {
  const h = hero(s);
  const from90 = s.generatedAt - 90 * 86_400_000;
  const monitors = s.monitors
    .map((m) => {
      // A bar is the 24 hours ending at its right edge, titled with the day it ends on.
      const width = (s.generatedAt - from90) / Math.max(1, m.days.length);
      const bars = m.days
        .map(
          (d, i) =>
            `<li class="${d}" title="${utcDate(from90 + (i + 1) * width - 1)}: ${BAR_WORD[d]}"></li>`,
        )
        .join('');
      const ms = m.responseMs === undefined || m.responseMs === null ? null : `${m.responseMs} ms`;
      // The whole row is one link to the service's page; its name says what the row shows.
      const name = [
        `${esc(m.name)}: ${STATE_WORD[m.state].toLowerCase()}`,
        m.uptime90d === null ? '' : `${percent(m.uptime90d)} over the last 90 days`,
        ms ? `usually ${ms}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      return `<li class="svc"><a class="svc-link" href="${esc(`${urls.base}/${m.id}`)}" aria-label="${name}. The last 90 days: ${daysWords(m.days)}.">
<div class="svc-head"><span class="svc-name">${esc(m.name)}</span>${
        m.uptime90d === null ? '' : `<span class="svc-uptime mono">${percent(m.uptime90d)}</span>`
      }${ms ? `<span class="svc-ms mono">${ms}</span>` : ''}<span class="svc-state state-${m.state}"><span class="dot" aria-hidden="true"></span>${STATE_WORD[m.state]}</span>${CHEVRON}</div>
<ol class="bars" aria-hidden="true">${bars}</ol>
</a></li>`;
    })
    .join('\n');
  const outages = s.outages
    .map(
      (o) =>
        `<li><span class="date mono">${time(o.startedAt, 'date')}</span><span><strong>${esc(o.name)}</strong> was down for ${length(
          o.endedAt - o.startedAt,
        )}, from ${time(o.startedAt, 'time')} to ${time(o.endedAt, 'time')}.</span></li>`,
    )
    .join('\n');
  const letter = esc(Array.from(s.name.trim())[0]?.toUpperCase() ?? 'S');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.name)} status</title>
${s.noindex ? '<meta name="robots" content="noindex, nofollow">\n' : ''}<link rel="icon" href="${faviconPath(s.overall.state)}" type="image/svg+xml">
<link rel="stylesheet" href="${esc(urls.css)}">
<script type="module" src="${esc(urls.js)}"></script>
</head>
<body data-generated="${s.generatedAt}" data-json="${esc(urls.json)}">
<main class="wrap">
<header class="head">
${
  urls.logo
    ? `<img class="logo" src="${esc(urls.logo)}" alt="">`
    : `<span class="letter" aria-hidden="true">${letter}</span>`
}
<div><h1>${esc(s.name)} status</h1><p class="updated">Updated <span id="updated-ago">at ${time(s.generatedAt, 'datetime')}</span></p></div>
</header>
<p class="stale" id="stale" role="status" hidden>Status unknown since <time id="stale-since" datetime="${iso(s.generatedAt)}">${utcTime(s.generatedAt)} UTC</time>. We can't reach our monitoring right now.</p>
<section class="hero hero-${s.overall.state}" aria-labelledby="overall">
<span class="hero-icon">${icon(s.overall.state)}</span>
<div><h2 id="overall">${h.title}</h2><p>${h.text}</p></div>
</section>
<section class="panel" aria-labelledby="services">
<div class="panel-head"><h2 id="services">Services</h2><span>last 90 days</span></div>
${monitors ? `<ul>\n${monitors}\n</ul>` : '<p class="empty">No services are shown on this page yet.</p>'}
</section>
<section class="panel" aria-labelledby="outages">
<div class="panel-head"><h2 id="outages">Past outages</h2><span>last 90 days</span></div>
${outages ? `<ul class="outages">\n${outages}\n</ul>` : '<p class="empty">No outages in the last 90 days.</p>'}
</section>
${footer(s.watchlogLine, urls.signup, s.slug)}
</main>
</body>
</html>
`;
}

// ---------------------------------------------------------------- one service (ADR-291)

export interface ServiceUrls {
  css: string;
  logo: string | null;
  signup: string;
  /** "All services": the page's list. */
  back: string;
  /** This page, without its range: `?range=` links are relative to it. */
  self: string;
}

/** "every minute", "every 5 minutes". */
function every(s: number): string {
  if (s % 60 === 0) {
    const m = s / 60;
    return m === 1 ? 'every minute' : `every ${m} minutes`;
  }
  return `every ${s} seconds`;
}

/** A time in UTC, marked up for machines; the page has no script to change it. */
const utc = (ms: number, fmt: 'time' | 'date' | 'datetime' = 'time') =>
  `<time datetime="${iso(ms)}">${
    fmt === 'time' ? hhmm(ms) : fmt === 'date' ? day(ms) : `${day(ms)}, ${hhmm(ms)}`
  }</time>`;

function serviceHero(v: PublicService): { title: string; text: string } {
  const sv = v.service;
  const t = v.generatedAt;
  const name = esc(sv.name);
  const checked = ` Checked ${every(sv.checkedEveryS)}.`;
  switch (sv.state) {
    case 'down':
      return {
        title: `${name} is down`,
        text: `${sv.since ? `Down for ${length(t - sv.since)}, since ${utc(sv.since, 'datetime')} UTC.` : 'Down.'}${checked}`,
      };
    case 'slow':
      return {
        title: `${name} is slow`,
        text: `${sv.since ? `Slower than usual for ${length(t - sv.since)}.` : 'Slower than usual.'}${checked}`,
      };
    case 'operational': {
      const since90 = sv.checkedSince > t - 90 * 86_400_000;
      const calm = sv.lastOutageEndedAt
        ? `No outage for ${length(t - sv.lastOutageEndedAt)}.`
        : since90
          ? `No outage since checks began, ${length(t - sv.checkedSince)} ago.`
          : 'No outage in the last 90 days.';
      return { title: `${name} is working`, text: calm + checked };
    }
    default:
      return {
        title: `${name} has no recent checks`,
        text: `We have no recent result for it, so we can't say whether it works.${checked}`,
      };
  }
}

const fig = (label: string, value: string, unit = '') =>
  `<div class="fig"><p class="fig-label">${label}</p><p class="fig-value mono">${value}${
    unit ? `<span class="fig-unit"> ${unit}</span>` : ''
  }</p></div>`;
const pct = (u: number | null) => (u === null ? '—' : percent(u));

const RANGE_LABELS = [
  ['24h', '24 hours'],
  ['7d', '7 days'],
  ['30d', '30 days'],
] as const;

/** How to read the chart (ADR-292): pointing with a mouse, tapping on a touch screen. */
const hint = (perCheck: boolean) => {
  const what = perCheck ? 'a check' : 'a value';
  return `<span class="chart-hint"><span class="hint-point">Point at the chart to read ${what}</span><span class="hint-tap">Tap the chart to read ${what}</span></span>`;
};

function responseSection(v: PublicService, urls: ServiceUrls): string {
  const r = v.response!;
  const ms = (x: number | null) => (x === null ? '—' : String(x));
  const links = RANGE_LABELS.map(
    ([key, label]) =>
      `<a href="${esc(`${urls.self}?range=${key}`)}"${key === r.range ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('');
  const answered = r.points.some(([, x]) => x !== null);
  const input: ChartInput = {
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
  const newer = r.from > v.generatedAt - { '24h': 1, '7d': 7, '30d': 30 }[r.range] * 86_400_000;
  return `<section class="panel" aria-labelledby="response">
<div class="panel-row"><h2 id="response">Response time</h2><nav class="ranges" aria-label="Range">${links}</nav></div>
<div class="figs">${fig('Usually', ms(r.usualMs), r.usualMs === null ? '' : 'ms')}${fig('Fastest', ms(r.fastestMs), r.fastestMs === null ? '' : 'ms')}${fig('Slowest', ms(r.slowestMs), r.slowestMs === null ? '' : 'ms')}</div>
${
  answered || r.noAnswer.length
    ? `<div class="chart-box"><p class="chart-unit" aria-hidden="true"><span class="mono">ms</span>${hint(r.perCheck === true)}</p>
${CHART_SIZES.map((size) => chartSvg(input, size)).join('\n')}
<p class="chart-note">${newer ? `Since it was added, ${utc(r.from, 'datetime')}. ` : ''}Times in UTC.</p></div>`
    : `<p class="empty">No answers to show in this range yet.</p>`
}
</section>`;
}

/** One service's page. */
export function renderServicePage(v: PublicService, urls: ServiceUrls): string {
  const sv = v.service;
  const p = v.page;
  const h = serviceHero(v);
  const from90 = v.generatedAt - 90 * 86_400_000;
  // A bar is the 24 hours ending at its right edge, titled with the day it ends on.
  const width = (v.generatedAt - from90) / Math.max(1, sv.days.length);
  const bars = sv.days
    .map(
      (d, i) =>
        `<li class="${d}" title="${utcDate(from90 + (i + 1) * width - 1)}: ${BAR_WORD[d]}"></li>`,
    )
    .join('');
  const today = (ms: number) =>
    Math.floor(ms / 86_400_000) === Math.floor(v.generatedAt / 86_400_000);
  const outages = sv.outages
    .map(
      (o) =>
        `<li><span class="date mono">${today(o.startedAt) ? 'Today' : utc(o.startedAt, 'date')}</span><span>Down for ${length(
          o.endedAt - o.startedAt,
        )}, from ${utc(o.startedAt)} to ${utc(o.endedAt)} UTC.</span></li>`,
    )
    .join('\n');
  const letter = esc(Array.from(p.name.trim())[0]?.toUpperCase() ?? 'S');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(sv.name)} · ${esc(p.name)} status</title>
${p.noindex ? '<meta name="robots" content="noindex, nofollow">\n' : ''}<link rel="icon" href="${faviconPath(sv.state)}" type="image/svg+xml">
<link rel="stylesheet" href="${esc(urls.css)}">
</head>
<body>
<main class="wrap">
<header class="head">
${
  urls.logo
    ? `<img class="logo" src="${esc(urls.logo)}" alt="">`
    : `<span class="letter" aria-hidden="true">${letter}</span>`
}
<div><p class="title">${esc(p.name)} status</p><p class="updated">Updated at ${utc(v.generatedAt, 'datetime')} UTC</p></div>
</header>
<a class="back" href="${esc(urls.back)}">${BACK}All services</a>
<section class="panel svc-top hero-${sv.state}" aria-labelledby="state">
<div class="svc-top-head"><span class="hero-icon">${icon(sv.state)}</span><div><h1 id="state">${h.title}</h1><p>${h.text}</p></div></div>
<div class="figs figs-rule">${fig('Last 24 hours', pct(sv.uptime24h))}${fig('Last 7 days', pct(sv.uptime7d))}${fig('Last 30 days', pct(sv.uptime30d))}${fig('Last 90 days', pct(sv.uptime90d))}</div>
</section>
${v.response ? `${responseSection(v, urls)}\n` : ''}<section class="panel" aria-labelledby="days">
<div class="panel-head"><h2 id="days">Day by day</h2><span>last 90 days</span></div>
<ol class="bars bars-big" role="img" aria-label="${esc(sv.name)}, the last 90 days: ${daysWords(sv.days)}">${bars}</ol>
<div class="bars-ends"><span>90 days ago</span><span>Today</span></div>
</section>
<section class="panel" aria-labelledby="outages">
<div class="panel-head"><h2 id="outages">Past outages</h2><span>last 90 days</span></div>
${outages ? `<ul class="outages">\n${outages}\n</ul>` : '<p class="empty">No outages in the last 90 days.</p>'}
</section>
${footer(p.watchlogLine, urls.signup, p.slug)}
</main>
</body>
</html>
`;
}
