// SPDX-License-Identifier: AGPL-3.0-only
// What changed (1.10.0, ADR-273) in a real browser, on a Kubernetes cluster and a Server fleet,
// at 1440 and 390 px: every state the page has, each passing the layout checks (the document
// never wider than the window, no text under 12 px, touch targets on a phone). The states the
// data doesn't hold are made by rewriting the answer in flight, from the place's own answer:
//   - changed: the Last 6 hours window (the demo always has an episode in it), as it comes;
//   - a likely cause: a rollout of the first thing that moved, 2 minutes before it;
//   - no clear cause; an ended episode; several episodes (the stepper);
//   - quiet with past episodes, and quiet with none;
//   - some metrics still learning; 300 workloads; WatchLog's own parts shown;
//   - one metric opened (`?metric=`), the drawer;
//   - two usual ranges at once (ADR-347), on the page and in the drawer.
// Measured in a browser because the unit tests' DOM has no layout. Against the live demo or a
// running Pro dashboard with an account:
//   WATCHLOG_E2E_URL=… WATCHLOG_E2E_DEMO=true (or WATCHLOG_E2E_EMAIL=… WATCHLOG_E2E_PASSWORD=…)
//   WATCHLOG_E2E_KUBE=<cluster id> WATCHLOG_E2E_FLEET=<fleet id> \
//     pnpm exec playwright test e2e/what-changed.spec.ts
// WATCHLOG_E2E_SHOT_DIR saves a screenshot of each state; WATCHLOG_E2E_THEME=light.
import { expect, test, type Page } from '@playwright/test';
import { layoutProblems, report, viewportFor } from './layout-checks';

const email = process.env.WATCHLOG_E2E_EMAIL;
const password = process.env.WATCHLOG_E2E_PASSWORD;
const demo = process.env.WATCHLOG_E2E_DEMO === 'true';
const SHOTS = process.env.WATCHLOG_E2E_SHOT_DIR?.replace(/\/+$/, '');
const THEME = process.env.WATCHLOG_E2E_THEME === 'light' ? 'light' : 'dark';
const PLACES = [
  { kind: 'kubernetes', id: process.env.WATCHLOG_E2E_KUBE ?? '' },
  { kind: 'server', id: process.env.WATCHLOG_E2E_FLEET ?? '' },
] as const;
const MIN = 60_000;

/* eslint-disable @typescript-eslint/no-explicit-any -- answers rewritten in flight */
type Json = any;
type Rewrite = { what: string; fn: (body: Json) => Json };

async function signIn(page: Page) {
  if (demo) {
    const res = await page.request.post('/api/v1/demo/session');
    expect(res.ok(), `demo session: ${res.status()}`).toBe(true);
    return;
  }
  if (!email || !password) throw new Error('set WATCHLOG_E2E_DEMO, or an email and password');
  const res = await page.request.post('/api/v1/auth/login', {
    data: { email, password, turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The told episode with a rollout of its first thing 2 minutes before it. */
function likely(b: Json): Json {
  const s = b.story;
  if (!s) return b;
  const first = s.rows[0];
  const at = iso(Date.parse(first.since) - 2 * MIN);
  const name = String(first.object.name).split('/').pop();
  const ns = first.object.namespace ?? null;
  const host = first.object.host ?? null;
  const kind = b.cluster?.kind === 'server' ? 'service_restart' : 'rollout';
  const change = { at, kind, name, namespace: ns, host, facts: { from: '1', to: '2' } };
  s.change = change;
  s.cause = {
    state: 'change',
    change: {
      code: 'change',
      facts: { change: kind, target: name, namespace: ns, host, at, gap: 2, who: name },
    },
  };
  s.changes = [change, ...s.changes];
  return b;
}
function noCause(b: Json): Json {
  if (b.story) {
    b.story.change = null;
    b.story.cause = { state: 'none', change: null };
  }
  return b;
}
/** The told episode ended 10 minutes after its last row's start. */
function ended(b: Json): Json {
  const s = b.story;
  if (!s) return b;
  const last = Math.max(...s.rows.map((r: Json) => Date.parse(r.since)));
  const to = iso(Math.min(Date.now() - MIN, last + 10 * MIN));
  for (const r of s.rows) r.until ??= to;
  b.episodes[b.episode].to = to;
  return b;
}
/** Three episodes in the window, the last one told. */
function several(b: Json): Json {
  const e = b.episodes[b.episode];
  if (!e) return b;
  const from = Date.parse(e.from);
  b.episodes = [
    { from: iso(from - 200 * MIN), to: iso(from - 180 * MIN), count: 2 },
    { from: iso(from - 100 * MIN), to: iso(from - 90 * MIN), count: 1 },
    e,
  ];
  b.episode = 2;
  return b;
}
function quiet(b: Json): Json {
  return { ...b, story: null, episodes: [], episode: -1, rows: [], total: 0 };
}
function liveInside(b: Json): Json {
  for (const s of b.series) if (s.state === 'outside') s.state = 'near';
  return b;
}
function noPast(b: Json): Json {
  return { ...b, episodes: [], marks: [] };
}
function pastEnded(b: Json): Json {
  return {
    ...b,
    episodes: (b.episodes ?? []).filter((e: Json) => e.to),
    marks: (b.marks ?? []).filter((m: Json) => m.to),
  };
}
/** Some metrics joined later and still learn. */
function learning(b: Json): Json {
  const l = b.learning;
  l.series = { ...l.series, learning: 12, readyAt: iso(Date.now() + 2 * 24 * 60 * MIN) };
  return b;
}
/** 300 workloads, each with CPU and memory, a few outside. */
function many(b: Json): Json {
  const server = b.series.some((s: Json) => s.object.kind === 'container' || s.object.host);
  const out: Json[] = [];
  for (let i = 0; i < 300; i++) {
    const object = server
      ? { kind: 'container', name: `worker-${i}-with-a-rather-long-name`, host: `node-${i % 7}` }
      : {
          kind: 'workload',
          name: `worker-${i}-with-a-rather-long-name`,
          namespace: `team-${i % 9}`,
        };
    for (const [key, unit, v] of [
      [server ? 'container.cpu.usage' : 'workload.cpu.usage', 'cores', 0.2],
      [server ? 'container.memory.working_set' : 'workload.memory.working_set', 'bytes', 2e8],
    ] as const)
      out.push({
        id: `${i.toString(16).padStart(8, '0')}${key.length.toString(16).padStart(8, '0')}`,
        key,
        unit,
        object,
        peer: null,
        value: i % 50 === 0 ? v * 9 : v,
        usualLow: v * 0.5,
        usualHigh: v * 1.5,
        score: i % 50 === 0 ? 12 : 0,
        state: i % 50 === 0 ? 'outside' : 'inside',
        shade: 0,
        own: false,
      });
  }
  return { ...b, series: out };
}

/** A second usual range above the ordinary one (ADR-347), on everything that has a range. */
function twoRanges(b: Json): Json {
  const add = (r: Json) => {
    if (!r || typeof r.usualHigh !== 'number' || r.usualHigh <= 0) return;
    r.busyLow = r.usualHigh * 2;
    r.busyHigh = r.usualHigh * 2.6;
  };
  for (const r of [...(b.rows ?? []), ...(b.story?.rows ?? []), ...(b.series ?? [])]) add(r);
  if (b.series && !Array.isArray(b.series)) add(b.series);
  add(b);
  return b;
}

interface State {
  name: string;
  window: '1h' | '6h';
  answer?: Rewrite['fn'];
  live?: Rewrite['fn'];
  recent?: Rewrite['fn'];
  own?: 'show';
  metric?: true;
  /** What must be on the page: the state really is this one. */
  expect: string;
}
const STATES: State[] = [
  { name: 'changed', window: '6h', expect: 'wc-verdict' },
  { name: 'likely-cause', window: '6h', answer: likely, expect: 'wc-verdict-cause' },
  { name: 'no-clear-cause', window: '6h', answer: noCause, expect: 'wc-verdict-cause' },
  { name: 'ended', window: '6h', answer: ended, expect: 'wc-verdict' },
  { name: 'several', window: '6h', answer: several, expect: 'wc-verdict-stepper' },
  {
    name: 'quiet-past',
    window: '1h',
    answer: quiet,
    live: liveInside,
    recent: pastEnded,
    expect: 'wc-last-times',
  },
  {
    name: 'quiet-none',
    window: '1h',
    answer: quiet,
    live: liveInside,
    recent: noPast,
    expect: 'wc-last-none',
  },
  { name: 'learning', window: '6h', answer: learning, expect: 'wc-verdict' },
  {
    name: 'many',
    window: '1h',
    answer: quiet,
    live: many,
    recent: pastEnded,
    expect: 'wc-now',
  },
  { name: 'own-shown', window: '6h', own: 'show', expect: 'wc-verdict' },
  { name: 'metric', window: '6h', metric: true, expect: 'wc-metric-drawer' },
  {
    name: 'two-ranges',
    window: '6h',
    answer: twoRanges,
    live: twoRanges,
    expect: 'wc-verdict',
  },
  {
    name: 'two-ranges-metric',
    window: '6h',
    metric: true,
    answer: twoRanges,
    live: twoRanges,
    expect: 'wc-metric-drawer',
  },
];

async function rewrite(page: Page, path: string, fn: Rewrite['fn']) {
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: fn(await res.json()) });
    },
  );
}

const widths = async (page: Page) =>
  page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));

for (const place of PLACES)
  for (const width of [1440, 390])
    test(`${place.kind}, ${width} px: every state fits the window`, async ({ page }) => {
      test.skip(!place.id, `set WATCHLOG_E2E_${place.kind === 'server' ? 'FLEET' : 'KUBE'}`);
      await page.setViewportSize(
        width < 1024 ? viewportFor(width).viewport : { width, height: 1000 },
      );
      await signIn(page);
      for (const st of STATES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await page
          .evaluate(
            (own) =>
              own
                ? localStorage.setItem('watchlog.whatChanged.hideOwn', '0')
                : localStorage.removeItem('watchlog.whatChanged.hideOwn'),
            st.own ?? null,
          )
          .catch(() => undefined);
        if (st.answer) await rewrite(page, '/api/v1/what-changed', st.answer);
        if (st.live) await rewrite(page, '/api/v1/what-changed/live', st.live);
        if (st.recent) await rewrite(page, '/api/v1/what-changed/recent', st.recent);
        let url = `/what-changed?cluster=${place.id}&window=${st.window}`;
        if (st.metric) {
          const res = await page.request.get(
            `/api/v1/what-changed?cluster=${place.id}&from=${Math.floor(Date.now() / 1000) - 6 * 3600}`,
          );
          const id = (await res.json()).story?.rows?.[0]?.id;
          test.skip(!id, 'no episode in the last 6 hours');
          url += `&metric=${id}`;
        }
        await page.goto(url);
        await expect(page.getByTestId('wc-foot'), st.name).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId(st.expect).first(), st.name).toBeVisible();
        // Never the learning page, the upgrade page or an empty state in its place.
        await expect(page.getByTestId('wc-learning')).toHaveCount(0);
        // Both ranges in words: "120–180 ms or 600–800 ms".
        if (st.name.startsWith('two-ranges'))
          await expect(page.getByText(/ or \S*\d/).first(), st.name).toBeVisible();
        if (st.name === 'many') {
          await page.getByTestId('wc-now-more').click();
          await expect(page.getByTestId('wc-now-thing').nth(20)).toBeVisible();
        }
        const w = await widths(page);
        expect(w.doc, `${place.kind} ${width} ${st.name}: document width`).toBeLessThanOrEqual(
          w.win,
        );
        const problems = await layoutProblems(page);
        expect(problems, report(`${place.kind} ${st.name}`, width, problems)).toEqual([]);
        if (SHOTS)
          await page.screenshot({
            path: `${SHOTS}/${THEME}-${place.kind}-${width}-${st.name}.png`,
            fullPage: true,
          });
      }
    });
