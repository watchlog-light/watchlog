// SPDX-License-Identifier: AGPL-3.0-only
// Vitals' "Healthy" card: a skeleton until its facts come, then the facts as rows, "Open this job"
// to the job's page, "Back" emitted, a new thing's facts when the subject changes, and its state
// and since when for a thing without facts.
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import VitalsThingCard from '@/components/vitals/VitalsThingCard.vue';
import type { Subject } from '@/lib/all-clusters-board';
import { clearFactsCache } from '@/lib/vitals-facts';
import { mockFetch } from './fetch-mock';
import { createPlugins } from './helpers';

const K8S = {
  id: '01a1b869-739a-7082-aa66-1f7ce7fcbc32',
  name: 'sample-cluster',
  kind: 'kubernetes',
};
const JOB: Subject = {
  kind: 'job',
  name: 'shop/analytics',
  namespace: null,
  id: 'ada97d322c7e8b11',
  type: null,
  cluster: K8S,
} as Subject;
const CERT: Subject = {
  ...JOB,
  kind: 'certificate',
  name: 'localhost',
  id: 'f7addbe1a44760c8',
} as Subject;
const now = Math.floor(Date.now() / 1000);
const JOB_BODY = {
  job: { id: 'ada97d322c7e8b11', name: 'shop/analytics', nextAt: now + 1800 },
  runs: Array.from({ length: 3 }, (_, i) => ({
    startedAt: now - 600 - i * 1800,
    endedAt: now - 600 - i * 1800 + 41,
    seconds: 41,
    code: 0,
    result: 'success',
  })),
  hours: [],
};
const CERT_BODY = {
  certificate: {
    id: 'f7addbe1a44760c8',
    issuer: 'localhost-ca',
    issuerOrg: '',
    notBefore: now - 86400,
    daysLeft: 328,
  },
};

async function mountCard(subject: Subject) {
  const plugins = await createPlugins('/');
  return mount(VitalsThingCard, {
    props: { subject },
    global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
  });
}

describe('VitalsThingCard', () => {
  beforeEach(() => clearFactsCache());
  afterEach(() => clearFactsCache());

  it('shows a skeleton, then the facts, Open this job and Back', async () => {
    mockFetch({
      [`GET /api/v1/clusters/${K8S.id}/scheduled-jobs/ada97d322c7e8b11`]: {
        status: 200,
        body: JOB_BODY,
      },
    });
    const w = await mountCard(JOB);
    expect(w.find('[data-testid="vitals-thing-loading"]').exists()).toBe(true);
    await flushPromises();
    expect(w.find('[data-testid="vitals-thing-loading"]').exists()).toBe(false);
    const card = w.get('[data-testid="vitals-thing-card"]');
    expect(card.text()).toContain('Healthy');
    expect(card.text()).toContain('Job · sample-cluster');
    expect(w.get('[data-testid="vitals-thing-name"]').text()).toBe('shop/analytics');
    const rows = w.findAll('[data-testid="vitals-thing-fact"]');
    expect(rows.map((r) => r.find('dt').text())).toEqual(['Last run', 'Next run', 'Last 24 hours']);
    expect(rows[0]!.find('dd').text()).toContain('took 41 s');
    expect(rows[2]!.find('dd').text()).toBe('3 of 3 runs succeeded');
    // Under 820 px of screen height the third row gives way.
    expect(rows[2]!.classes()).toContain('[@media(max-height:819px)]:hidden');
    expect(rows[1]!.classes()).not.toContain('[@media(max-height:819px)]:hidden');
    const open = w.get('[data-testid="vitals-thing-open"]');
    expect(open.text()).toBe('Open this job');
    expect(open.attributes('href')).toContain('/scheduled-jobs/ada97d322c7e8b11');
    await w.get('[data-testid="vitals-thing-back"]').trigger('click');
    expect(w.emitted('back')).toHaveLength(1);
  });

  it("loads the new thing's facts when the subject changes", async () => {
    const m = mockFetch({
      [`GET /api/v1/clusters/${K8S.id}/scheduled-jobs/ada97d322c7e8b11`]: {
        status: 200,
        body: JOB_BODY,
      },
      [`GET /api/v1/clusters/${K8S.id}/certificates/f7addbe1a44760c8`]: {
        status: 200,
        body: CERT_BODY,
      },
    });
    const w = await mountCard(JOB);
    await flushPromises();
    await w.setProps({ subject: CERT });
    await flushPromises();
    const rows = w.findAll('[data-testid="vitals-thing-fact"]');
    expect(rows.map((r) => r.text())).toEqual(['Days left328 days', 'Issuerlocalhost-ca']);
    expect(w.get('[data-testid="vitals-thing-open"]').text()).toBe('Open this certificate');
    expect(m.calls).toHaveLength(2);
  });

  it('a thing without facts says its state', async () => {
    mockFetch({});
    const w = await mountCard({ ...JOB, id: null } as Subject);
    await flushPromises();
    const rows = w.findAll('[data-testid="vitals-thing-fact"]');
    expect(rows.map((r) => r.text())).toEqual(['StateHealthy']);
  });
});
