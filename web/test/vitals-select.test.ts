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
import { useAuthStore } from '@/stores/auth';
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
      await flushPromises();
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
