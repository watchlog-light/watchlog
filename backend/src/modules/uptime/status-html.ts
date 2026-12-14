// SPDX-License-Identifier: AGPL-3.0-only
// The public status page's HTML (ADR-290, slice 3), rendered on the server from the public
// snapshot only: nothing else is in scope here. Every text is escaped; there is no inline
// script or style (the page's policy allows neither): one stylesheet and one script, both
// files. Times are written in UTC and the script shows them in the visitor's zone.
import type { PublicSnapshot, PublicState } from './status-snapshot.js';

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

const percent = (u: number | null) =>
  u === null ? '' : `${u >= 0.99995 ? '100' : (Math.floor(u * 10_000) / 100).toFixed(2)}%`;

export interface PageUrls {
  css: string;
  js: string;
  json: string;
  logo: string | null;
  /** "Get your own, free". */
  signup: string;
}

/** The whole page. */
export function renderStatusPage(s: PublicSnapshot, urls: PageUrls): string {
  const h = hero(s);
  const from90 = s.generatedAt - 90 * 86_400_000;
  const monitors = s.monitors
    .map((m) => {
      const counts = { down: 0, slow: 0 };
      for (const d of m.days) if (d === 'down' || d === 'slow') counts[d]++;
      const label = `${esc(m.name)}, the last 90 days: ${
        counts.down || counts.slow
          ? [
              counts.down ? `down on ${counts.down} day${counts.down === 1 ? '' : 's'}` : '',
              counts.slow ? `slow on ${counts.slow} day${counts.slow === 1 ? '' : 's'}` : '',
            ]
              .filter(Boolean)
              .join(', ')
          : 'no outages'
      }`;
      const width = (s.generatedAt - from90) / Math.max(1, m.days.length);
      const bars = m.days
        .map(
          (d, i) => `<li class="${d}" title="${utcDate(from90 + i * width)}: ${BAR_WORD[d]}"></li>`,
        )
        .join('');
      return `<li class="svc">
<div class="svc-head"><span class="svc-name">${esc(m.name)}</span>${
        m.uptime90d === null ? '' : `<span class="svc-uptime mono">${percent(m.uptime90d)}</span>`
      }<span class="svc-state state-${m.state}"><span class="dot" aria-hidden="true"></span>${STATE_WORD[m.state]}</span></div>
<ol class="bars" role="img" aria-label="${label}">${bars}</ol>
</li>`;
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
  const report = `mailto:${ABUSE_EMAIL}?subject=${encodeURIComponent(`Report of the status page ${s.slug}`)}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.name)} status</title>
${s.noindex ? '<meta name="robots" content="noindex, nofollow">\n' : ''}<link rel="stylesheet" href="${esc(urls.css)}">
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
<footer class="foot">
${
  s.watchlogLine
    ? `<span>Status page by <a href="https://watchlog.io/" rel="noopener"><strong>WatchLog</strong></a> · <a href="${esc(urls.signup)}" rel="noopener">Get your own, free</a></span>\n`
    : ''
}<a href="${esc(report)}">Report this page</a>
</footer>
</main>
</body>
</html>
`;
}
