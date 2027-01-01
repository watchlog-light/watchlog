// SPDX-License-Identifier: AGPL-3.0-only
// The page of something that is gone (ADR-367): a container, a service and a process group on a
// Server fleet, a pod and a workload on Kubernetes. What is known is said, what isn't is left
// out, and when nothing is kept there is one sentence and the way back.
import type { Gone } from '@watchlog/api-types';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import GoneCard from '@/components/gone/GoneCard.vue';
import { gonePath, goneWhat, goneWords, imageOf, ranFor, type GoneAsk } from '@/lib/gone';
import type { Speaker } from '@/lib/egressMap';
import { useAuthStore } from '@/stores/auth';
import DockerContainerPage from '@/views/DockerContainerPage.vue';
import { CLUSTER, GONE, NOW } from '../e2e/fixtures/egress';
import { FLEET } from './docker-fixtures';
import { mockFetch, problem, USER } from './fetch-mock';
import { createPlugins } from './helpers';

// Every time here is read in UTC.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'UTC';
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

let s: Speaker;
beforeAll(async () => {
  const { i18n } = await createPlugins('/');
  const say = i18n.global.t as unknown as (...a: unknown[]) => string;
  s = {
    t: (key, values, n) => (n === undefined ? say(key, values ?? {}) : say(key, values ?? {}, n)),
    now: NOW,
    range: '24h',
    side: 'servers',
    machines: 0,
  };
});

const CONTAINER: GoneAsk = { kind: 'container', host: 'web-1', name: 'funny_feistel' };
const container = GONE['container/funny_feistel']!;

let mounted: VueWrapper | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, '');
});

describe('the words', () => {
  it('a container that ran once more, as drawn', () => {
    const w = goneWords(container, CONTAINER, s);
    expect(w.title).toBe('This container ran for 40 seconds');
    expect(w.line).toBe(
      'funny_feistel, on web-1, yesterday at 14:02. It’s gone, and this is what we kept.',
    );
    expect(w.cards.map((c) => [c.label, c.value, c.sub])).toEqual([
      ['Image', 'bash:5', 'Not part of a Compose project'],
      ['It tried', 'Your server, SSH', 'Never got through'],
      ['It ended', 'By itself', 'With code 1'],
    ]);
    expect(w.more).toBe(
      '24 more like it ran that day, all from the same image. A script on web-1 probably starts them.',
    );
    expect(w.map).toEqual({ label: 'See all 25 on the map', range: '24h' });
  });

  it('a pod, a Deployment and a service in their own words', () => {
    const pod = goneWords(
      GONE['pod/seed-orders-7xk2p']!,
      { kind: 'pod', namespace: 'shop', name: 'seed-orders-7xk2p' },
      s,
    );
    expect(pod.title).toBe('This pod ran for 12 minutes');
    expect(pod.cards.map((c) => [c.value, c.sub])).toEqual([
      ['seed:1.4.2', 'Part of the Job seed-orders'],
      ['It finished', 'Without an error'],
    ]);
    expect([pod.more, pod.map]).toEqual(['', null]);

    const deployment = goneWords(
      GONE['workload/legacy-sync']!,
      { kind: 'workload', namespace: 'shop', workloadKind: 'Deployment', name: 'legacy-sync' },
      s,
    );
    expect(deployment.title).toBe('This Deployment ran for 28 days');
    expect(deployment.line).toContain('legacy-sync, in shop, until 29 Dec at 16:40.');
    expect(deployment.cards[1]).toMatchObject({
      label: 'It talked to',
      value: '198.51.100.0/24, Stripe and Postmark',
      sub: '1 of 3 never got through',
    });

    const service = goneWords(
      GONE['workload/old-queue.service']!,
      { kind: 'workload', host: 'web-1', workloadKind: 'Service', name: 'old-queue.service' },
      s,
    );
    expect(service.title).toBe('This service is gone');
    expect(service.cards.map((c) => c.id)).toEqual(['tried', 'end']);
  });

  it('leaves out what isn’t known', () => {
    const bare: Gone = {
      ...container,
      image: null,
      from: null,
      to: null,
      ranMs: null,
      end: null,
      tried: null,
      alike: 0,
      onMap: null,
    };
    expect(goneWords(bare, CONTAINER, s)).toEqual({
      title: 'This container is gone',
      line: 'funny_feistel, on web-1. It’s gone, and this is what we kept.',
      cards: [],
      more: '',
      map: null,
    });
    // Two more that day are no sign of a script.
    expect(goneWords({ ...container, alike: 2 }, CONTAINER, s).more).toBe(
      '2 more like it ran that day, all from the same image.',
    );
    // The map counts another window than that day.
    expect(goneWords({ ...container, onMap: { range: '7d', runs: 90 } }, CONTAINER, s).map).toEqual(
      {
        label: 'See them on the map',
        range: '7d',
      },
    );
  });

  it.each([
    ['stopped', 143, 'It was stopped', 'With code 143'],
    ['killed', 137, 'It was killed', 'With code 137'],
    ['memory', 137, 'It ran out of memory', 'With code 137'],
    ['failed', 2, 'It failed', 'With code 2'],
    ['deleted', null, 'It was deleted', ''],
  ] as const)('how it ended: %s', (how, code, value, sub) => {
    const end = goneWords({ ...container, end: { how, code } }, CONTAINER, s).cards.at(-1)!;
    expect([end.value, end.sub]).toEqual([value, sub]);
  });

  it('says how long, which kind, and what an image is called', () => {
    expect(
      [400, 40_000, 720_000, 3 * 3_600_000, 12 * 86_400_000].map((ms) => ranFor(ms, s.t)),
    ).toEqual(['one second', '40 seconds', '12 minutes', '3 hours', '12 days']);
    expect(
      goneWhat({ kind: 'workload', host: 'h', workloadKind: 'ProcessGroup', name: 'x' }, s.t),
    ).toBe('This process');
    expect(imageOf('ghcr.io/example/api:2.4@sha256:abc')).toBe('api:2.4');
    expect(imageOf('sha256:0123456789abcdef')).toBe('0123456789ab');
    expect(imageOf('registry.example:5000/tools/cron')).toBe('cron');
  });
});

const PATH = `GET /api/v1${gonePath(CLUSTER, CONTAINER)}`;
async function card(cameFrom?: string) {
  const plugins = await createPlugins('/');
  useAuthStore().user = USER;
  if (cameFrom) window.history.replaceState({ back: cameFrom }, '');
  const w = mount(GoneCard, {
    props: {
      clusterId: CLUSTER,
      ask: CONTAINER,
      back: { label: 'web-1', to: { name: 'server', params: { server: 'web-1' } } },
    },
    global: { plugins: [plugins.router, plugins.i18n, plugins.pinia] },
  });
  mounted = w;
  await flushPromises();
  return w;
}

describe('the card', () => {
  it('leads to the one-offs on the map, and back to where he came from', async () => {
    mockFetch({
      [PATH]: { status: 200, body: { ...container, onMap: { range: '7d', runs: 25 } } },
    });
    const w = await card(`/egress?range=7d&pick=app:one-off`);
    expect(w.get('[data-testid="gone-title"]').text()).toBe('This container ran for 40 seconds');
    expect(w.get('[data-testid="gone-map"]').attributes('href')).toBe(
      `/egress?cluster=${CLUSTER}&range=7d&pick=app:one-off`,
    );
    const back = w.get('[data-testid="gone-back"]');
    expect([back.text(), back.attributes('href')]).toEqual([
      'Egress',
      '/egress?range=7d&pick=app:one-off',
    ]);
  });

  it('nothing is kept: one sentence and the way back', async () => {
    mockFetch({ [PATH]: problem(404, 'Nothing is kept of it') });
    const w = await card();
    expect(w.get('[data-testid="gone-title"]').text()).toBe('This container is gone');
    expect(w.get('[data-testid="gone-line"]').text()).toBe(
      'Nothing is kept of funny_feistel on web-1: it ended too long ago, or it never was there.',
    );
    expect(w.find('dl').exists()).toBe(false);
    expect(w.get('[data-testid="gone-back"]').text()).toBe('web-1');
    expect(w.emitted('nothing')).toHaveLength(1);
  });

  it('a failed read offers Retry', async () => {
    mockFetch({
      [PATH]: [problem(500, 'x'), { status: 200, body: container }],
    });
    const w = await card();
    expect(w.text()).toContain('Couldn’t load what is kept of it.');
    await w.get('button').trigger('click');
    await flushPromises();
    expect(w.find('[data-testid="gone-card"]').exists()).toBe(true);
  });
});

describe('the container’s page', () => {
  it('shows the card instead of an empty page, without charts that have nothing', async () => {
    const ask = new URLSearchParams(CONTAINER as never).toString();
    mockFetch({
      'GET /api/v1/clusters': { status: 200, body: { clusters: [FLEET] } },
      [`GET /api/v1/clusters/${FLEET.id}/docker/containers?host=web-1`]: {
        status: 200,
        body: { containers: [] },
      },
      [`GET /api/v1/clusters/${FLEET.id}/gone?${ask}`]: { status: 200, body: container },
      'POST /api/v1/query/range': { status: 200, body: { unit: 'cores', series: [] } },
    });
    const plugins = await createPlugins('/containers/web-1/funny_feistel');
    useAuthStore().user = USER;
    const w = mount(DockerContainerPage, {
      global: {
        plugins: [plugins.router, plugins.i18n, plugins.pinia],
        stubs: {
          TimeSeriesChart: { props: ['title'], template: '<div class="chart">{{ title }}</div>' },
        },
      },
    });
    mounted = w;
    await flushPromises();
    await flushPromises();
    expect(w.find('[data-testid="gone-card"]').exists()).toBe(true);
    expect(w.find('[data-testid="container-facts"]').exists()).toBe(false);
    expect(w.find('.chart').exists()).toBe(false);
  });
});
