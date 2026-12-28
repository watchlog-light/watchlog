// SPDX-License-Identifier: AGPL-3.0-only
// One selected cluster for every page: it never changes unless the user picks another in
// the switcher (or opens a link with ?cluster=). Navigation follows its kind; pages of
// the other kind go to its Overview; old Docker links still work.
import type { Cluster } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import { installClusterGuard, navFor, routes } from '@/router';
import { useAuthStore } from '@/stores/auth';
import { useClustersStore } from '@/stores/clusters';
import { useFleetStore } from '@/stores/fleet';
import { useKubeStore } from '@/stores/kube';
import { mockFetch, USER } from './fetch-mock';
import { createPlugins } from './helpers';

const cluster = (id: string, name: string, kind: Cluster['kind']): Cluster => ({
  id,
  name,
  kind,
  status: 'active',
  nodeCount: 1,
  agentVersion: 'dev',
  firstSeenAt: null,
  lastSeenAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ingestFailure: null,
  updateAvailable: false,
});
const KIND = cluster('01a191fb-b18c-75a0-be51-47fcaa9eadde', 'kind-demo', 'kubernetes');
const FLEET = cluster('01a18f2a-22a8-7457-94af-5a66bca41e97', 'my-cluster', 'server');

async function setup(path = '/') {
  mockFetch({ 'GET /api/v1/clusters': { status: 200, body: { clusters: [KIND, FLEET] } } });
  const plugins = await createPlugins();
  useAuthStore().user = USER;
  const router = createRouter({ history: createMemoryHistory(), routes });
  const store = useClustersStore();
  installClusterGuard(router, () => store);
  await router.push(path);
  return { ...plugins, router, store };
}

describe('the selected cluster', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('stays the Server fleet on every page of its navigation', async () => {
    const { router, store } = await setup(`/?cluster=${FLEET.id}`);
    expect(store.selected?.name).toBe('my-cluster');
    for (const item of navFor('server')) {
      await router.push(item.path);
      expect(router.currentRoute.value.name, item.path).toBe(item.name);
      expect(store.selected?.name, item.path).toBe('my-cluster');
      expect(router.currentRoute.value.query.cluster, item.path).toBe(FLEET.id);
    }
    // The other kind's stores are empty rather than falling back to another cluster.
    expect(useKubeStore().cluster).toBeNull();
    expect(useFleetStore().fleet?.id).toBe(FLEET.id);
  });

  it('sends pages of the other kind to Overview, keeping the selection', async () => {
    const { router, store } = await setup(`/?cluster=${FLEET.id}`);
    // Workloads is both kinds' page (ADR-207).
    for (const path of ['/nodes', '/nodes/w1', '/pods/default/web']) {
      await router.push(path);
      expect(router.currentRoute.value.name, path).toBe('overview');
      expect(store.selected?.id).toBe(FLEET.id);
    }
    store.select(KIND.id);
    for (const path of [
      '/servers',
      '/containers',
      '/servers/h1',
      '/servers/h1/workloads/process:x',
      '/containers/h1/web',
    ]) {
      await router.push(path);
      expect(router.currentRoute.value.name, path).toBe('overview');
      expect(store.selected?.id).toBe(KIND.id);
    }
  });

  it('is remembered per user and kept from a link', async () => {
    let s = await setup(`/?cluster=${FLEET.id}`);
    expect(localStorage.getItem(`watchlog.cluster.${USER.id}`)).toBe(FLEET.id);
    s.store.reset();
    s = await setup('/events');
    expect(s.store.selected?.id).toBe(FLEET.id);
    expect(s.router.currentRoute.value.query.cluster).toBe(FLEET.id);
    // Without a remembered choice: the first Kubernetes cluster.
    localStorage.clear();
    s.store.reset();
    s = await setup('/alerts');
    expect(s.store.selected?.id).toBe(KIND.id);
  });

  it('keeps old Docker links working', async () => {
    const { router } = await setup(`/?cluster=${FLEET.id}`);
    await router.push('/docker?host=h1');
    expect(router.currentRoute.value).toMatchObject({ name: 'containers', query: { host: 'h1' } });
    // 0.8's host page is the server page now (ADR-207).
    await router.push('/docker/hosts/h1');
    expect(router.currentRoute.value).toMatchObject({ name: 'server', params: { server: 'h1' } });
    await router.push('/hosts/h1');
    expect(router.currentRoute.value).toMatchObject({ name: 'server', params: { server: 'h1' } });
    await router.push('/docker/hosts/h1/containers/web');
    expect(router.currentRoute.value).toMatchObject({
      name: 'docker-container',
      params: { host: 'h1', name: 'web' },
    });
  });

  it('shows the navigation of the selected kind', async () => {
    const { router, store, i18n, pinia } = await setup(`/?cluster=${FLEET.id}`);
    const w = mount(AppSidebar, { global: { plugins: [router, i18n, pinia] } });
    await flushPromises();
    const labels = () => w.findAll('nav a').map((a) => a.text());
    // The top, then Infrastructure, Checks and Investigate (1.15.0), then the end.
    expect(labels()).toEqual([
      'VitalsPro',
      'Overview',
      'Problems',
      'Security',
      'Alerts',
      'Servers',
      'Workloads',
      'Applications',
      'NetworkPro',
      'Certificates',
      'Scheduled jobs',
      'Your metrics',
      'What changed',
      'Events',
      'Service Map',
      'Egress',
      'Settings',
    ]);
    store.select(KIND.id);
    await flushPromises();
    expect(labels()).toEqual([
      'VitalsPro',
      'Overview',
      'Problems',
      'Security',
      'Alerts',
      'Nodes',
      'Workloads',
      'Applications',
      'NetworkPro',
      'Certificates',
      'Scheduled jobs',
      'Your metrics',
      'What changed',
      'Events',
      'Service Map',
      'Egress',
      'Settings',
    ]);
    w.unmount();
  });
});

// The scope (1.15.0, ADR-290): Everything (Vitals, and Uptime, Problems and Alerts with
// ?scope=all) or one cluster. Shared pages say theirs in the URL; a cluster's page leaves
// Everything for the selected cluster, which Everything never forgets.
describe('the scope', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('enters Everything on Vitals and keeps it on the shared pages, in the URL', async () => {
    const { router, store } = await setup(`/?cluster=${FLEET.id}`);
    expect(store.everything).toBe(false);
    await router.push('/vitals');
    expect(store.everything).toBe(true);
    expect(router.currentRoute.value.query.cluster).toBeUndefined();
    for (const path of ['/uptime', '/problems', '/alerts', '/uptime/new', '/settings']) {
      await router.push(path);
      expect(router.currentRoute.value.query, path).toEqual({ scope: 'all' });
      expect(store.everything, path).toBe(true);
    }
    // The selected fleet is still there for the way back.
    expect(store.selected?.id).toBe(FLEET.id);
    await router.push('/servers');
    expect(store.everything).toBe(false);
    expect(router.currentRoute.value.query.cluster).toBe(FLEET.id);
  });

  it("puts a shared page in the cluster's scope inside a cluster, and follows its link", async () => {
    const { router, store } = await setup(`/?cluster=${KIND.id}`);
    await router.push('/problems');
    expect(router.currentRoute.value.query).toEqual({ cluster: KIND.id });
    await router.push('/uptime?scope=all');
    expect(store.everything).toBe(true);
    await router.push(`/alerts?cluster=${FLEET.id}`);
    expect(store.everything).toBe(false);
    expect(store.selected?.id).toBe(FLEET.id);
    // A cluster that isn't there keeps the menu's scope.
    await router.push('/alerts?cluster=01a191fb-0000-7000-8000-000000000000');
    expect(router.currentRoute.value.query).toEqual({ cluster: FLEET.id });
  });

  it('is remembered per user, and is always Everything without a cluster', async () => {
    const first = await setup('/vitals');
    expect(first.store.everything).toBe(true);
    first.store.reset();
    await first.store.ensure();
    expect(first.store.everything).toBe(true);

    mockFetch({ 'GET /api/v1/clusters': { status: 200, body: { clusters: [] } } });
    await createPlugins();
    useAuthStore().user = USER;
    const router = createRouter({ history: createMemoryHistory(), routes });
    const store = useClustersStore();
    installClusterGuard(router, () => store);
    localStorage.clear();
    await router.push('/problems');
    expect(store.everything).toBe(true);
    expect(router.currentRoute.value.query).toEqual({ scope: 'all' });
  });
});
