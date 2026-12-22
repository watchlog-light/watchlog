// SPDX-License-Identifier: AGPL-3.0-only
// Vitals 1.14.1: the panel is the window's height under the page's header (at least 420 px) at
// 1288×684, 1280×640, 1280×720, 1440×900 and 1920×1080, with and without the demo's banner; the
// card, the zoom buttons and the legend are pinned over it and the selected circle is never left
// under them; a tooltip on hover and focus; a click selects anything, a healthy thing with its
// "Healthy" card; each dot is a thing, the last "N more healthy"; nothing more asked at load.
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { AllClusters } from '@watchlog/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudConfig } from '@/api/cloud';
import { allClustersPath } from '@/lib/all-clusters';
import { EXAMPLE } from '@/lib/all-clusters-example';
import { clearFactsCache } from '@/lib/vitals-facts';
import { freeRects } from '@/lib/vitals-layout';
import VitalsMap from '@/components/vitals/VitalsMap.vue';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';
import VitalsPage from '@/views/VitalsPage.vue';
import { mockFetch, USER, type Routes } from './fetch-mock';
import { createPlugins } from './helpers';

const SHOW_KEY = `watchlog.vitals.show.${USER.id}`;
const CONFIG: CloudConfig = {
  signup: true,
  signupMode: 'public',
  providers: { github: false, google: false },
  turnstileSiteKey: null,
  passwordMinLength: 10,
  verifyGraceDays: 7,
  supportEmail: 'support@watchlog.io',
  sampleUrl: 'https://demo.watchlog.io',
};
const NOW = '2026-12-14T15:00:00Z';
/** The example org, every cell reporting just now but the last, whose agents went quiet. */
function data(): AllClusters {
  const s = structuredClone(EXAMPLE);
  // Its first two problems drawn as circles in their clusters' workloads.
  for (const [i, p] of s.problems.slice(0, 2).entries()) {
    const ref = p.places[0]!.cluster;
    const c = s.clusters.find((x) => x.id === ref.id)!;
    c.tiles.workloads.items.unshift({
      subject: {
        kind: 'workload',
        name: i === 0 ? 'causes-e2e/web' : 'mail-relay',
        namespace: 'causes-e2e',
        id: null,
        type: 'Deployment',
        cluster: ref,
      },
      status: p.severity,
      problem: p.title,
      problemId: p.id,
    });
    c.tiles.workloads.total += 1;
  }
  for (const c of s.clusters) c.reporting = { ...c.reporting, lastSeen: NOW };
  const last = s.clusters.at(-1)!;
  last.reporting = { live: 0, total: last.reporting.total || 1, lastSeen: '2026-12-14T13:05:00Z' };
  return s;
}
const all = `GET /api/v1${allClustersPath(86_400, 'all')}`;

let mounted: VueWrapper | null = null;
let restore: (() => void)[] = [];
beforeEach(() => clearFactsCache());
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  localStorage.clear();
  for (const r of restore) r();
  restore = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The window and the page around the map: its height, the map's top, the pinned parts' sizes. */
function geometry({ vh = 900, top = 198, width = 1000 } = {}) {
  const before = window.innerHeight;
  Object.defineProperty(window, 'innerHeight', { value: vh, configurable: true });
  restore.push(() =>
    Object.defineProperty(window, 'innerHeight', { value: before, configurable: true }),
  );
  const rect = (y: number) =>
    ({ x: 0, y, top: y, left: 0, right: 0, bottom: y, width: 0, height: 0 }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return rect(this.dataset.testid === 'vitals-map' ? top : 0);
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.testid === 'vitals-map' ? width : 0;
  });
  const size = (el: HTMLElement): [number, number] =>
    el.dataset.testid === 'vitals-zoom'
      ? [138, 50]
      : el.dataset.testid === 'vitals-legend'
        ? [227, 26]
        : el.classList.contains('bottom-4')
          ? [440, 190]
          : [0, 0];
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return size(this)[0];
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return size(this)[1];
  });
  // A ResizeObserver that reports once, as a browser does when it starts observing.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private cb: () => void) {}
      observe() {
        queueMicrotask(() => this.cb());
      }
      unobserve() {}
      disconnect() {}
    },
  );
}

async function open(routes: Routes = {}, body: AllClusters = data()) {
  const { calls } = mockFetch({ [all]: { status: 200, body }, ...routes });
  const plugins = await createPlugins('/vitals');
  const auth = useAuthStore();
  auth.user = USER;
  auth.cloud = CONFIG;
  // The plan isn't known here (null): the server's answer decides.
  usePlanStore().loaded = true;
  const w = mount(VitalsPage, {
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
    attachTo: document.body,
  });
  mounted = w;
  await flushPromises();
  await new Promise((r) => setTimeout(r, 0));
  await flushPromises();
  return { w, calls };
}
const transformOf = (w: VueWrapper) => {
  const m = /translate\(([-\d.e]+),([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(
    w.get('[data-testid="vitals-world"]').attributes('transform')!,
  )!;
  return { x: Number(m[1]), y: Number(m[2]), k: Number(m[3]) };
};
const onScreen = (w: VueWrapper, el: Element) => {
  const t = transformOf(w);
  return {
    x: Number(el.getAttribute('data-x')) * t.k + t.x,
    y: Number(el.getAttribute('data-y')) * t.k + t.y,
  };
};
const inside = (p: { x: number; y: number }, b: { x: number; y: number; w: number; h: number }) =>
  p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
/** 1.15.3: the map moves to a selected problem in half a second; this waits for the end. */
const moved = async () => {
  await new Promise((r) => setTimeout(r, 650));
  await flushPromises();
};

describe('Vitals 1.14.1: the panel fits the window', () => {
  for (const [vw, vh] of [
    [1288, 684],
    [1280, 640],
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ] as const)
    for (const banner of [true, false])
      it(`${vw}×${vh}${banner ? ', with the demo banner' : ''}: the window under the header`, async () => {
        // The map's top: the app's bars and the page's title, and the banner above them.
        const top = banner ? 198 : 165;
        geometry({ vh, top, width: vw - 288 });
        const { w } = await open();
        const h = Math.max(420, vh - top - 24);
        expect(w.get('[data-testid="vitals-map"]').attributes('style')).toContain(`height: ${h}px`);
        expect(top + h).toBeLessThanOrEqual(vh);
      });

  it('a window too short: 420 px, and the page scrolls', async () => {
    geometry({ vh: 520, top: 198 });
    const { w } = await open();
    expect(w.get('[data-testid="vitals-map"]').attributes('style')).toContain('height: 420px');
  });

  it('the card, the zoom buttons and the legend are pinned to the panel, not to the map', async () => {
    geometry({ vh: 684, top: 198, width: 1000 });
    const { w } = await open();
    const map = w.get('[data-testid="vitals-map"]').element;
    const world = w.get('[data-testid="vitals-world"]').element;
    for (const sel of [
      '[data-testid="vitals-zoom"]',
      '[data-testid="vitals-legend"]',
      '.bottom-4',
    ]) {
      const el = map.querySelector(sel)!;
      expect(el.parentElement).toBe(map);
      expect(world.contains(el)).toBe(false);
      expect(el.className).toContain('absolute');
    }
    // A solid bar for the buttons.
    expect(w.get('[data-testid="vitals-zoom"]').classes()).toContain('bg-surface-2');
    // Zoomed and moved, they stay where they are; the map's world is what moves.
    const before = w.get('[data-testid="vitals-world"]').attributes('transform');
    await w.get('[data-testid="vitals-zoom-in"]').trigger('click');
    await w.get('[data-testid="vitals-svg"]').trigger('keydown', { key: 'ArrowLeft' });
    await flushPromises();
    expect(w.get('[data-testid="vitals-world"]').attributes('transform')).not.toBe(before);
    expect(map.querySelector('.bottom-4')!.parentElement).toBe(map);
  });

  it('opens readable on the first problem, its circle clear of the card and the buttons', async () => {
    geometry({ vh: 684, top: 198, width: 1000 });
    const { w } = await open();
    await moved();
    const h = 684 - 198 - 24;
    expect(transformOf(w).k).toBeGreaterThanOrEqual(0.85 - 1e-9);
    const sel = w.get('[data-testid="vitals-thing"][data-selected]').element;
    const p = onScreen(w, sel);
    expect(inside(p, { x: 0, y: 0, w: 1000, h })).toBe(true);
    expect(inside(p, { x: 16 - 8, y: h - 16 - 190 - 8, w: 440 + 16, h: 190 + 16 })).toBe(false);
    expect(inside(p, { x: 1000 - 12 - 138 - 8, y: 12 - 8, w: 138 + 16, h: 50 + 16 })).toBe(false);
    // "Next problem" too: each one is brought clear of the card.
    for (let i = 0; i < 3; i++) {
      const next = w.find('[data-testid="vitals-card-next"]');
      if (!next.exists()) break;
      await next.trigger('click');
      await moved();
      const s = w.find('[data-testid="vitals-thing"][data-selected]');
      if (!s.exists()) continue;
      const q = onScreen(w, s.element);
      expect(inside(q, { x: 16 - 8, y: h - 16 - 190 - 8, w: 440 + 16, h: 190 + 16 })).toBe(false);
    }
  });
});

describe('Vitals 1.14.1: hover, click and the dots', () => {
  it('nothing more is asked at load: no facts until a hover or a click', async () => {
    const { calls } = await open();
    expect(calls.map((c) => c.path)).toEqual(
      expect.arrayContaining([`/api/v1${allClustersPath(86_400, 'all')}`]),
    );
    expect(
      calls.filter(
        (c) => !c.path.startsWith('/api/v1/overview/all') && !c.path.startsWith('/api/v1/problems'),
      ),
    ).toEqual([]);
  });

  it('hovering a dot shows what it is, its state and "Click for details", out of the pointer\'s way', async () => {
    const { w, calls } = await open();
    const dot = w.get('[data-testid="vitals-dot"]');
    await dot.trigger('pointerover', { clientX: 300, clientY: 200 });
    const tip = w.get('[data-testid="vitals-tip"]');
    expect(tip.attributes('role')).toBe('tooltip');
    expect(tip.classes()).toContain('pointer-events-none');
    expect(tip.text()).toContain('Healthy');
    expect(tip.text()).toContain('Click for details');
    expect(dot.attributes('aria-label')).toContain(w.get('[data-testid="vitals-tip-name"]').text());
    // Its facts are asked once, after a short pause; leaving hides it.
    const n = calls.length;
    await new Promise((r) => setTimeout(r, 200));
    await flushPromises();
    expect(calls.length).toBe(n + 1);
    await dot.trigger('pointerout', { relatedTarget: null });
    expect(w.find('[data-testid="vitals-tip"]').exists()).toBe(false);
    // Keyboard focus shows it too.
    await w.get('[data-testid="vitals-thing"]').trigger('focusin');
  });

  it("a problem's tooltip: its name, kind and state, and its problem in one line", async () => {
    const { w } = await open();
    const th = w.get('[data-testid="vitals-thing"]');
    await th.trigger('pointerover', { clientX: 300, clientY: 200 });
    const tip = w.get('[data-testid="vitals-tip"]');
    expect(tip.text()).toMatch(/Critical|Warning/);
    expect(w.find('[data-testid="vitals-tip-line"]').exists()).toBe(true);
  });

  it('a click on a healthy dot: a ring round it, its "Healthy" card, and back to "Fix this first"', async () => {
    const { w } = await open();
    const first = w.get('[data-testid="vitals-card"]').text();
    const dot = w.get('[data-testid="vitals-dot"]');
    await dot.trigger('click');
    await flushPromises();
    expect(dot.attributes('data-selected')).toBe('true');
    expect(dot.find('[data-testid="vitals-ring"]').exists()).toBe(true);
    const card = w.get('[data-testid="vitals-thing-card"]');
    expect(card.text()).toContain('Healthy');
    expect(card.get('[data-testid="vitals-thing-open"]').text()).toMatch(/^Open this /);
    // The card lit up as it changed.
    expect(w.find('.vt-flash').exists()).toBe(true);
    // No problem path while a healthy thing is selected.
    expect(w.find('[data-testid="vitals-path"]').exists()).toBe(false);
    await card.get('[data-testid="vitals-thing-back"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="vitals-thing-card"]').exists()).toBe(false);
    expect(w.get('[data-testid="vitals-card"]').text()).toBe(first);
  });

  it('"N more healthy" turns Everything on and zooms on its category; there, it opens the list', async () => {
    const { w } = await open();
    const more = w.get('[data-testid="vitals-dot-more"]');
    expect(more.attributes('role')).toBe('button');
    expect(more.attributes('aria-label')).toMatch(/more healthy .*Show Everything here/);
    const before = transformOf(w);
    await more.trigger('click');
    await flushPromises();
    expect(localStorage.getItem(SHOW_KEY)).toContain('everything');
    expect(w.get('[data-testid="vitals-show-everything"]').attributes('aria-pressed')).toBe('true');
    expect(transformOf(w)).not.toEqual(before);
    // In Everything the named ones are circles, and the rest is a link to the list.
    const rest = w.get('[data-testid="vitals-dot-more"]');
    expect(rest.element.tagName.toLowerCase()).toBe('a');
    expect(rest.attributes('href')).toBeTruthy();
    expect(w.findAll('[data-testid="vitals-dot"]')).toHaveLength(0);
    // A named healthy circle is selected by a click too.
    const healthy = w.get('[data-testid="vitals-healthy"]');
    await healthy.trigger('click');
    await flushPromises();
    expect(healthy.attributes('data-selected')).toBe('true');
    expect(w.find('[data-testid="vitals-thing-card"]').exists()).toBe(true);
  });
});

describe('Vitals 1.14.1: the membrane is alive', () => {
  it('breathes, beats once for fresh data, and goes still and dim with no data', async () => {
    const { w } = await open();
    const cells = w.findAll('[data-testid="vitals-cell"]');
    const quiet = data().clusters.at(-1)!;
    for (const c of cells) {
      const silent = c.attributes('data-cell') === quiet.name;
      const m = c.get('[data-testid="vitals-membrane"]');
      expect(m.attributes('data-still')).toBe(silent ? 'true' : undefined);
      expect(m.classes().includes('opacity-50')).toBe(silent);
      expect(c.find('[data-testid="vitals-ripple"]').exists()).toBe(!silent);
      expect(c.get('[data-testid="vitals-inner-ring"]').classes().includes('vt-drift')).toBe(
        !silent,
      );
    }
    const silentCell = cells.find((c) => c.attributes('data-cell') === quiet.name)!;
    expect(silentCell.get('[data-testid="vitals-cell-sub"]').text()).toMatch(/^No data since /);
  });

  it('under prefers-reduced-motion: a still organic outline, no ripple, no drift', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { w } = await open();
    expect(w.findAll('[data-testid="vitals-ripple"]')).toHaveLength(0);
    expect(w.findAll('.vt-drift')).toHaveLength(0);
    const d = w.get('[data-testid="vitals-membrane"]').attributes('d')!;
    expect(d.match(/C/g)).toHaveLength(9);
  });
});

// --- 1.15.3 ----------------------------------------------------------------------------------------
/** The pinned parts as geometry() sizes them, for a view w × h (card room as the map keeps it). */
function pinned(w: number, h: number, vh: number) {
  const room = vh < 820 ? 190 : 230;
  return [
    { x: 16, y: h - 16 - room, w: 440, h: room },
    { x: w - 12 - 138, y: 12, w: 138, h: 50 },
    { x: w - 16 - 227, y: h - 12 - 26, w: 227, h: 26 },
    // 1.17.0: on a panel 560 px high or more, the replay's band (176 px) is kept clear too.
    ...(h >= 560 ? [{ x: 16, y: h - 16 - 176, w: w - 32, h: 176 }] : []),
  ];
}
const pointIn = (p: { x: number; y: number }, b: { x: number; y: number; w: number; h: number }) =>
  p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;
/** The selected problem's node, its category and its cell's nucleus, on screen. */
function selectedGroup(w: VueWrapper) {
  const node = w.get('[data-testid="vitals-thing"][data-selected]').element;
  const cell = node.closest('[data-testid="vitals-cell"]')!;
  const category = [...cell.querySelectorAll('[data-testid="vitals-category"]')].find(
    (c) => c.getAttribute('data-category') === 'workloads',
  )!;
  return {
    node: onScreen(w, node),
    nucleus: onScreen(w, cell.querySelector('[data-testid="vitals-nucleus"]')!),
    category: onScreen(w, category),
    cell: cell.getAttribute('data-cell'),
  };
}
const reduceMotion = () =>
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('prefers-reduced-motion'),
    addEventListener() {},
    removeEventListener() {},
  }));

describe('Vitals 1.15.3: Next problem brings the problem into view', () => {
  for (const [vw, vh] of [
    [1288, 684],
    [1440, 900],
  ] as const)
    it(`${vw}×${vh}: moved in half a second to the middle of the free part, readable, its group in view`, async () => {
      const top = 198;
      const W = vw - 288;
      const h = Math.max(420, vh - top - 24);
      geometry({ vh, top, width: W });
      const { w } = await open();
      await moved();
      const rects = freeRects(W, h, pinned(W, h, vh));
      const first = selectedGroup(w);
      const next = w.get('[data-testid="vitals-card-next"]');
      const start = transformOf(w);
      await next.trigger('click');
      await flushPromises();
      // Under way: neither where it was nor yet where it goes.
      await new Promise((r) => setTimeout(r, 200));
      const mid = transformOf(w);
      expect(mid).not.toEqual(start);
      await moved();
      const end = transformOf(w);
      expect(end).not.toEqual(mid);
      const g = selectedGroup(w);
      // Another cluster: the map travelled there.
      expect(g.cell).not.toBe(first.cell);
      expect(end.k).toBeGreaterThanOrEqual(0.85 - 1e-9);
      expect(end.k).toBeLessThanOrEqual(1.2 + 1e-9);
      // The node in one of the free rectangles, as near its middle as keeping its cell's nucleus
      // and name in view allows (1.17.0: the replay's band, kept clear on this tall panel, leaves
      // less room above it, so it is no longer exactly in the middle at 1440×900 either).
      expect(rects.some((r) => pointIn(g.node, r))).toBe(true);
      // The node, its category and its cell's nucleus in view, none under the card or buttons.
      for (const p of [g.node, g.category, g.nucleus]) {
        expect(pointIn(p, { x: 0, y: 0, w: W, h })).toBe(true);
        for (const c of pinned(W, h, vh)) expect(pointIn(p, c)).toBe(false);
      }
      // A short pulse on it as the move ends.
      const ring = w.get('[data-testid="vitals-arrive"]');
      expect(ring.classes()).toContain('vt-arrive');
      const sel = w.get('[data-testid="vitals-thing"][data-selected]');
      expect(ring.attributes('cx')).toBe(sel.attributes('data-x'));
    });

  it('a problem without a circle of its own: its cluster is shown, nothing pinned over its nucleus', async () => {
    geometry({ vh: 900, top: 198, width: 1152 });
    const { w } = await open();
    await moved();
    // The third problem has no circle (the example's first two have).
    for (let i = 0; i < 2; i++) {
      await w.get('[data-testid="vitals-card-next"]').trigger('click');
      await moved();
    }
    const cell = data().problems[2]!.places[0]!.cluster.name;
    const nucleus = w
      .findAll('[data-testid="vitals-cell"]')
      .find((c) => c.attributes('data-cell') === cell)!
      .get('[data-testid="vitals-nucleus"]').element;
    const p = onScreen(w, nucleus);
    const h = 900 - 198 - 24;
    const rects = freeRects(1152, h, pinned(1152, h, 900));
    expect(rects.some((r) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h)).toBe(
      true,
    );
  });

  it('under prefers-reduced-motion it jumps, and the pulse only fades', async () => {
    reduceMotion();
    geometry({ vh: 900, top: 198, width: 1152 });
    const { w } = await open();
    const start = transformOf(w);
    await w.get('[data-testid="vitals-card-next"]').trigger('click');
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
    expect(transformOf(w)).not.toEqual(start);
    expect(w.get('[data-testid="vitals-arrive"]').classes()).toContain('vt-arrive-still');
  });

  it('a click on a problem selects it without moving the map more than it must', async () => {
    reduceMotion();
    geometry({ vh: 900, top: 198, width: 1152 });
    const { w } = await open();
    await flushPromises();
    const before = transformOf(w);
    const other = w
      .findAll('[data-testid="vitals-thing"]')
      .find((t) => t.attributes('aria-label')?.includes('mail-relay'))!;
    await other.trigger('click');
    await flushPromises();
    expect(other.attributes('data-selected')).toBe('true');
    expect(transformOf(w).k).toBe(before.k);
  });

  it('?problem= opens the map on that problem, and the problem selected stays in the address', async () => {
    reduceMotion();
    geometry({ vh: 900, top: 198, width: 1152 });
    const second = data().problems[1]!;
    const { calls } = mockFetch({ [all]: { status: 200, body: data() } });
    void calls;
    const plugins = await createPlugins(`/vitals?problem=${encodeURIComponent(second.id)}`);
    const auth = useAuthStore();
    auth.user = USER;
    auth.cloud = CONFIG;
    const w = mount(VitalsPage, {
      global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
      attachTo: document.body,
    });
    mounted = w;
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
    await flushPromises();
    expect(w.get('[data-testid="vitals-card"]').text()).toContain(second.title);
    const g = selectedGroup(w);
    expect(g.cell).toBe(second.places[0]!.cluster.name);
    await w.get('[data-testid="vitals-card-next"]').trigger('click');
    await flushPromises();
    expect(plugins.router.currentRoute.value.query.problem).toBe(data().problems[2]!.id);
  });
});

describe('Vitals 1.15.3: focus, full screen and zoom', () => {
  it("a click leaves no outline round the map; the keyboard gets the design's green ring inside the panel", async () => {
    const { w } = await open();
    const svg = w.get('[data-testid="vitals-svg"]');
    expect(svg.classes()).toEqual(expect.arrayContaining(['outline-none', 'peer']));
    expect(svg.classes().some((c) => c.startsWith('focus-visible:outline'))).toBe(false);
    const ring = w.get('[data-testid="vitals-focus-ring"]');
    expect(ring.classes()).toEqual(
      expect.arrayContaining([
        'hidden',
        'peer-focus-visible:block',
        'ring-primary',
        'ring-inset',
        'rounded-[13px]',
      ]),
    );
    // A later sibling of the map, so `peer` reaches it.
    expect(ring.element.previousElementSibling).toBe(svg.element);
    // Circles keep their own ring.
    expect(w.get('[data-testid="vitals-thing"]').html()).toContain(
      'group-focus-visible:opacity-100',
    );
  });

  /** A browser's Fullscreen API on the page's elements. */
  function fullscreenApi() {
    const state: { el: Element | null } = { el: null };
    const change = () => document.dispatchEvent(new Event('fullscreenchange'));
    const request = vi.fn(async function (this: Element) {
      state.el = this;
      change();
    });
    const exit = vi.fn(async () => {
      state.el = null;
      change();
    });
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
    Object.defineProperty(document, 'fullscreenElement', {
      get: () => state.el,
      configurable: true,
    });
    Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      value: request,
      configurable: true,
    });
    restore.push(() => {
      delete (document as unknown as Record<string, unknown>).fullscreenEnabled;
      delete (document as unknown as Record<string, unknown>).fullscreenElement;
      delete (document as unknown as Record<string, unknown>).exitFullscreen;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).requestFullscreen;
    });
    return { request, exit };
  }

  it('full screen: the fourth button puts the panel in full screen, with the switch, the card and the drawer inside', async () => {
    const api = fullscreenApi();
    const { w } = await open();
    const btns = w.get('[data-testid="vitals-zoom"]').findAll('button');
    expect(btns.map((b) => b.attributes('data-testid'))).toEqual([
      'vitals-zoom-in',
      'vitals-zoom-out',
      'vitals-fit',
      'vitals-full',
    ]);
    const full = w.get('[data-testid="vitals-full"]');
    expect(full.attributes('aria-label')).toBe('Full screen');
    expect(full.attributes('aria-pressed')).toBe('false');
    await full.trigger('click');
    await flushPromises();
    const panel = w.get('[data-testid="vitals-panel"]');
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(api.request.mock.contexts[0]).toBe(panel.element);
    expect(panel.attributes('data-full')).toBe('true');
    expect(full.attributes('aria-label')).toBe('Exit full screen');
    expect(full.attributes('aria-pressed')).toBe('true');
    // Inside it: the switch, the card with Next problem, the legend.
    for (const id of [
      'vitals-full-show-everything',
      'vitals-card',
      'vitals-card-next',
      'vitals-legend',
    ])
      expect(panel.element.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
    await w.get('[data-testid="vitals-full-show-everything"]').trigger('click');
    await flushPromises();
    expect(w.get('[data-testid="vitals-show-everything"]').attributes('aria-pressed')).toBe('true');
    // "Open the problem": the drawer opens inside the full screen panel, not in the page's body.
    await w.get('[data-testid="vitals-card-open"]').trigger('click');
    await flushPromises();
    const drawer = document.querySelector('[data-testid="ac-drawer"]');
    expect(drawer).not.toBeNull();
    expect(panel.element.contains(drawer)).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    // The button again: out of full screen, focus back on it.
    await full.trigger('click');
    await flushPromises();
    expect(api.exit).toHaveBeenCalledTimes(1);
    expect(panel.attributes('data-full')).toBeUndefined();
    expect(full.attributes('aria-label')).toBe('Full screen');
    expect(document.activeElement).toBe(full.element);
  });

  it('full screen where the page has none for its elements (iPhone): the panel covers the window; Esc leaves', async () => {
    const { w } = await open();
    const full = w.get('[data-testid="vitals-full"]');
    await full.trigger('click');
    await flushPromises();
    const panel = w.get('[data-testid="vitals-panel"]');
    expect(panel.classes()).toEqual(expect.arrayContaining(['fixed', 'inset-0']));
    expect(full.attributes('aria-pressed')).toBe('true');
    expect(w.find('[data-testid="vitals-tools"]').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(panel.classes()).not.toContain('fixed');
    expect(full.attributes('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(full.element);
  });

  it('in and out of full screen, the same point stays in the middle and the zoom follows the size', async () => {
    reduceMotion();
    let mapWidth = 1000;
    geometry({ vh: 900, top: 198, width: 1000 });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === 'vitals-map' ? mapWidth : 0;
    });
    let mapHeightFull = 0;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === 'vitals-map' ? mapHeightFull : 0;
    });
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private cb: () => void) {
          observers.push(cb);
        }
        observe() {
          queueMicrotask(() => this.cb());
        }
        unobserve() {}
        disconnect() {}
      },
    );
    fullscreenApi();
    const { w } = await open();
    // Moved by hand.
    await w.get('[data-testid="vitals-svg"]').trigger('keydown', { key: 'ArrowLeft' });
    await flushPromises();
    const t0 = transformOf(w);
    const h0 = 900 - 198 - 24;
    const centre = { x: (1000 / 2 - t0.x) / t0.k, y: (h0 / 2 - t0.y) / t0.k };
    mapWidth = 1440;
    mapHeightFull = 900;
    await w.get('[data-testid="vitals-full"]').trigger('click');
    await flushPromises();
    for (const cb of observers) cb();
    await flushPromises();
    const t1 = transformOf(w);
    const ratio = Math.min(1440 / 1000, 900 / h0);
    expect(t1.k).toBeCloseTo(Math.min(3, t0.k * ratio), 6);
    expect((1440 / 2 - t1.x) / t1.k).toBeCloseTo(centre.x, 6);
    expect((900 / 2 - t1.y) / t1.k).toBeCloseTo(centre.y, 6);
  });

  /** happy-dom has no SVG point maths: d3's pointer falls back to the element's box. */
  function plainPointer() {
    const had = Object.getOwnPropertyDescriptor(SVGSVGElement.prototype, 'createSVGPoint');
    Object.defineProperty(SVGSVGElement.prototype, 'createSVGPoint', {
      value: undefined,
      configurable: true,
    });
    // Nor an SVG element's clientLeft and clientTop, which that falls back to.
    for (const side of ['clientLeft', 'clientTop'] as const)
      Object.defineProperty(SVGSVGElement.prototype, side, { value: 0, configurable: true });
    restore.push(() => {
      if (had) Object.defineProperty(SVGSVGElement.prototype, 'createSVGPoint', had);
      else delete (SVGSVGElement.prototype as unknown as Record<string, unknown>).createSVGPoint;
      for (const side of ['clientLeft', 'clientTop'])
        delete (SVGSVGElement.prototype as unknown as Record<string, unknown>)[side];
    });
  }

  /** A wheel event where the pointer is (happy-dom's WheelEvent leaves clientX and clientY out). */
  function wheelAt(dy: number, x = 300, y = 200) {
    const e = new WheelEvent('wheel', { deltaY: dy, cancelable: true, bubbles: true });
    Object.defineProperty(e, 'clientX', { value: x });
    Object.defineProperty(e, 'clientY', { value: y });
    return e;
  }

  it("a zoom tick writes the world group's transform and draws nothing else again", async () => {
    plainPointer();
    const { w } = await open();
    await moved();
    const map = w.findComponent(VitalsMap);
    // The first one may draw what the opening view left out (ADR-330); from then on, nothing.
    w.get('[data-testid="vitals-svg"]').element.dispatchEvent(wheelAt(-120));
    await new Promise((r) => setTimeout(r, 40));
    const tree = map.vm.$.subTree;
    const before = w.get('[data-testid="vitals-world"]').attributes('transform');
    const svg = w.get('[data-testid="vitals-svg"]');
    for (let i = 0; i < 5; i++) svg.element.dispatchEvent(wheelAt(-120));
    await new Promise((r) => setTimeout(r, 40));
    expect(w.get('[data-testid="vitals-world"]').attributes('transform')).not.toBe(before);
    // The same render: nothing in the map was drawn again.
    expect(map.vm.$.subTree).toBe(tree);
  });

  it('a wheel that starts at a zoom limit never scrolls the page, and the zoom stays at the limit', async () => {
    plainPointer();
    const { w } = await open();
    await moved();
    const svg = w.get('[data-testid="vitals-svg"]').element;
    const wheel = (dy: number) => {
      const e = wheelAt(dy);
      svg.dispatchEvent(e);
      return e;
    };
    for (let i = 0; i < 40; i++) wheel(-400);
    // The wheel's gesture ends (d3 waits 150 ms), then another starts at the limit.
    await new Promise((r) => setTimeout(r, 220));
    const k = transformOf(w).k;
    expect(k).toBeCloseTo(3, 6);
    expect(wheel(-400).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    expect(transformOf(w).k).toBeCloseTo(3, 6);
    // Out: never below the floor.
    for (let i = 0; i < 60; i++) wheel(400);
    await new Promise((r) => setTimeout(r, 220));
    expect(wheel(400).defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    expect(transformOf(w).k).toBeGreaterThan(0.1);
    // Over the card too: the page doesn't scroll.
    const card = w.get('[data-testid="vitals-card"]').element;
    const e = new WheelEvent('wheel', { deltaY: 100, cancelable: true, bubbles: true });
    card.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});
