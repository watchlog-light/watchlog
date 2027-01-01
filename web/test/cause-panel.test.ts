// SPDX-License-Identifier: AGPL-3.0-only
// The probable-cause panel (v0.4 slice 6, ADR-146 to ADR-148, ADR-156; laid out again in
// 1.12.0, ADR-278) in every state, from GET /causes answers replayed from the kind and Docker
// e2e recordings (slices 1 to 5): likely with its chain of circles, "Also possible", possible
// only (side by side), no clear cause (the checks circle, the list open), loading, network
// flows off, a resolved alert ("was likely", toned down), the compact form, an error that
// never breaks the page, "Copy as text", Ask your AI, and Needs attention's small chain.
import type { Causes, OverviewProblem } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CausePanel from '@/components/causes/CausePanel.vue';
import AttentionCard from '@/components/overview/AttentionCard.vue';
import {
  causesText,
  checksSummary,
  mcpTool,
  objectKind,
  panelState,
  possibleLine,
  problemCause,
  say,
} from '@/lib/causes';
import type { Overview } from '@/lib/overview';
import { mockFetch, type Route } from './fetch-mock';
import { createPlugins } from './helpers';
import { createAppI18n } from '@/i18n';
import { formatWhen } from '@/lib/format';
import kubeDep from './fixtures/causes/kube-dependency-down.json';
import dockerDep from './fixtures/causes/docker-dependency-down.json';
import kubeRabbit from './fixtures/causes/kube-rabbit-consumer-oom.json';
import dockerRabbit from './fixtures/causes/docker-rabbit-consumer-oom.json';
import dockerDns from './fixtures/causes/docker-dns-typo.json';
import kubeDrain from './fixtures/causes/kube-node-drain.json';
import dockerSilent from './fixtures/causes/docker-host-silent.json';
import kubeThrottle from './fixtures/causes/kube-cpu-throttle.json';
// Captured live from the e2e backend (GET /causes, the Docker host renamed docker-01).
import liveGreedy from './fixtures/causes/kube-greedy-also.json';
import livePossible from './fixtures/causes/kube-alert-possible.json';
import liveNone from './fixtures/causes/kube-alert-none.json';
import liveWasKube from './fixtures/causes/kube-alert-resolved.json';
import liveWasDocker from './fixtures/causes/docker-alert-resolved.json';
import { problemItem } from './problem-fixture';

const answer = (a: unknown) => a as Causes;
const KUBE = answer(kubeDep).cluster.id;
const DOCKER = answer(dockerDep).cluster.id;
const url = (cluster: string, subject: string) =>
  `GET /api/v1/causes?cluster=${encodeURIComponent(cluster)}&subject=${encodeURIComponent(subject)}`;
const subjectOf = (a: Causes) => `${a.subject.kind}:${a.subject.ref}`;

/** Every cause possible: the "possible" state as the engine gives it (ADR-147). */
function possible(a: Causes): Causes {
  return {
    ...a,
    state: 'possible',
    headline: { code: 'possible', facts: { name: a.subject.name, n: 2 } },
    causes: [
      ...a.causes.map((c) => ({ ...c, strength: 'possible' as const })),
      ...answer(kubeThrottle).causes.map((c) => ({ ...c, strength: 'possible' as const })),
    ],
    checks: a.checks.map((c) => (c.result === 'explains' ? { ...c, result: 'possible' } : c)),
  };
}

/** No clear cause: nothing matched, what was checked is open. */
function none(a: Causes): Causes {
  return {
    ...a,
    state: 'none',
    headline: { code: 'none_found', facts: { name: a.subject.name, n: a.checks.length, found: 1 } },
    causes: [],
    checks: a.checks.map((c) => (c.result === 'explains' ? { ...c, result: 'possible' } : c)),
  };
}

async function render(
  a: Causes | Route | Route[],
  props: Partial<{ subject: string; clusterId: string; compact: boolean; quiet: boolean }> = {},
) {
  const isAnswer = (x: unknown): x is Causes => !!x && typeof x === 'object' && 'checks' in x;
  const cluster = props.clusterId ?? (isAnswer(a) ? a.cluster.id : KUBE);
  const subject = props.subject ?? (isAnswer(a) ? subjectOf(a) : 'pod:shop/web');
  const route = isAnswer(a) ? { status: 200, body: a } : a;
  const { calls } = mockFetch({ [url(cluster, subject)]: route });
  const plugins = await createPlugins();
  const w = mount(CausePanel, {
    props: { clusterId: cluster, subject, name: 'web', ...props },
    global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    attachTo: document.body,
  });
  await flushPromises();
  return { w, calls };
}

const texts = (w: ReturnType<typeof mount>, testid: string) =>
  w.findAll(`[data-testid="${testid}"]`).map((x) => x.text());

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/** The circles' data, in order: tone and icon. */
const circles = (w: ReturnType<typeof mount>) =>
  w.findAll('[data-testid="cause-chain"] > li').map((li) => ({
    tone: li.attributes('data-tone'),
    icon: li.get('[data-testid="cause-circle"]').attributes('data-icon'),
  }));
const lineKinds = (w: ReturnType<typeof mount>) =>
  w.findAll('[data-testid="cause-line"]').map((l) => l.attributes('data-kind'));
const strip = (w: ReturnType<typeof mount>) => w.get('[data-testid="cause-checks"]');

describe('the panel: likely, on Kubernetes and Docker', () => {
  it('kind dependency down: the sentence, three circles joined by lines, where it starts, links, the checks strip', async () => {
    const { w } = await render(answer(kubeDep));
    const panel = w.get('[data-testid="cause-panel"]');
    expect(panel.attributes('data-state')).toBe('likely');
    expect(w.get('h2').text()).toBe('Likely cause');
    // The section is named by its heading; no chip in the header any more (1.12.0).
    expect(panel.attributes('aria-labelledby')).toBe(w.get('h2').attributes('id'));
    expect(w.find('[data-testid="cause-chip"]').exists()).toBe(false);
    expect(w.get('[data-testid="cause-headline"]').text()).toBe(
      'web fails because api was scaled to 0: nothing answers its calls.',
    );
    // The cause's own words are underlined in green, never coloured (1.13, ADR-286).
    expect(w.get('[data-testid="cause-key"]').text()).toBe('api was scaled to 0');
    expect(w.get('[data-testid="cause-key"]').classes()).toContain('decoration-primary');
    expect(w.get('[data-testid="cause-icon"]').classes()).toContain('text-link');
    // The chain: an ordered list, the symptom first, where it starts last.
    expect(w.get('[data-testid="cause-chain"]').element.tagName).toBe('OL');
    const steps = w.findAll('[data-testid="cause-step"]');
    expect(steps).toHaveLength(3);
    expect(circles(w)).toEqual([
      { tone: 'symptom', icon: 'connection' },
      { tone: 'middle', icon: 'workload' },
      { tone: 'root', icon: 'scale' },
    ]);
    // The failing connection's line is dashed (critical, with its ✕); the line into the root
    // ends in the text colour: where it starts is neutral (ADR-286), never blue or green.
    expect(lineKinds(w)).toEqual(['failing', 'toRoot']);
    expect(texts(w, 'cause-hop')).toEqual(['calls', 'because']);
    expect(steps[0]!.text()).toContain('causes-e2e/web → causes-e2e/api');
    // Each step is labelled for a screen reader.
    expect(steps.map((s) => s.get('.sr-only').text())).toEqual(['Step 1', 'Step 2', 'Step 3']);
    // Only the last step is where it starts.
    expect(steps.map((s) => s.find('[data-testid="cause-root"]').exists())).toEqual([
      false,
      false,
      true,
    ]);
    // Each step links to its object: the edge on the map, the workload, the change's workload.
    const links = w.findAll('[data-testid="cause-link"]');
    expect(links.map((l) => l.text())).toEqual([
      'Open in service map',
      'Open workload',
      'Open change',
    ]);
    expect(links[0]!.attributes('href')).toContain('/service-map');
    expect(links[1]!.attributes('href')).toContain('wname=api');
    // "What we checked": always in view as a strip, the full list a click away.
    expect(strip(w).attributes('data-open')).toBe('false');
    expect(w.get('[data-testid="cause-checks-summary"]').text()).toBe('7 checks, 1 explains it');
    const items = w.findAll('[data-testid="cause-strip-item"]');
    expect(items).toHaveLength(7);
    expect(items.filter((i) => i.attributes('data-result') === 'explains')).toHaveLength(1);
    // The footer: fixed rules; the MCP tool for anything but an alert ends the checks row.
    const footer = w.get('[data-testid="cause-footer"]').text();
    expect(footer).toContain(
      'Fixed rules over data WatchLog already collects. The same facts give the same answer.',
    );
    expect(footer).not.toMatch(/no AI/i);
    expect(w.get('[data-testid="cause-tool"]').text()).toBe(
      'Your AI gets the same evidence: explain_problem',
    );
    // No blue anywhere in the panel (ADR-286).
    expect(panel.html()).not.toMatch(/\binfo\b|-info-|bg-info|text-info/);
    const root = panel.findAll('[data-testid="cause-circle"]').at(-1)!;
    expect(root.classes()).toContain('bg-cause-root');
    // Every sentence was worded: no raw key, placeholder or null.
    expect(panel.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });

  it('Docker dependency stopped: the Compose service, the lookup and the stopped container', async () => {
    const { w } = await render(answer(dockerDep));
    expect(w.get('[data-testid="cause-headline"]').text()).toContain('was stopped (exit code 0)');
    expect(texts(w, 'cause-hop')).toEqual(['calls']);
    expect(circles(w).at(-1)!.tone).toBe('root');
    const links = w.findAll('[data-testid="cause-link"]');
    expect(links[1]!.attributes('href')).toContain('/containers/docker-01/causes-e2e-api-1');
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });

  it.each([
    ['kind', kubeRabbit, 'consumed by'],
    ['Docker', dockerRabbit, 'consumed by'],
  ])(
    'RabbitMQ lost consumer on %s: the queue, then the consumer it links to',
    async (_, a, hop) => {
      const { w } = await render(answer(a));
      expect(w.get('[data-testid="cause-headline"]').text()).toMatch(
        /^orders is filling up because its consumer .+ is OOM-killed at its .+ memory limit\.$/,
      );
      expect(texts(w, 'cause-hop')).toEqual([hop]);
      expect(circles(w)[0]!.icon).toBe('application');
      expect(circles(w).at(-1)!.icon).toBe('memory');
      // The application's step carries the RabbitMQ logo.
      expect(w.find('[data-logo="rabbitmq"]').exists()).toBe(true);
    },
  );

  it.each([
    ['kind node drain', kubeDrain, 'node_or_host'],
    ['Docker DNS typo', dockerDns, 'dns_nxdomain'],
    ['Docker silent host', dockerSilent, 'node_or_host'],
  ])('%s: worded, the last step where it starts', async (_, a, rule) => {
    expect(answer(a).causes[0]!.rule).toBe(rule);
    const { w } = await render(answer(a));
    expect(w.findAll('[data-testid="cause-root"]')).toHaveLength(1);
    // Never a bare number or word in a circle: each one holds an icon.
    for (const c of w.findAll('[data-testid="cause-circle"]')) {
      expect(c.find('svg').exists()).toBe(true);
      expect(c.text()).toBe('');
    }
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });

  it('a second cause is "Also possible", quietly under the chain', async () => {
    const a = answer(kubeDep);
    const two = {
      ...a,
      causes: [
        ...a.causes,
        ...answer(kubeThrottle).causes.map((c) => ({ ...c, strength: 'possible' as const })),
      ],
    };
    const { w } = await render(two);
    const also = w.get('[data-testid="cause-also"]');
    expect(also.get('h3').text()).toBe('Also possible');
    expect(also.findAll('[data-testid="cause-possible"]')).toHaveLength(1);
    expect(also.text()).toContain('CPU-throttled');
    // The chain is still the likely cause's alone.
    expect(w.findAll('[data-testid="cause-step"]')).toHaveLength(3);
  });

  it('Ask your AI: the header button shows the MCP call for this answer', async () => {
    const { w } = await render(answer(kubeDep));
    const ask = w.get('[data-testid="cause-ask"]');
    const box = w.get('[data-testid="cause-ask-panel"]');
    expect(ask.attributes('aria-expanded')).toBe('false');
    expect((box.element as HTMLElement).style.display).toBe('none');
    await ask.trigger('click');
    expect(ask.attributes('aria-expanded')).toBe('true');
    expect(ask.attributes('aria-controls')).toBe(box.attributes('id'));
    expect(box.text()).toContain(
      `explain_problem(cluster: "${answer(kubeDep).cluster.name}", subject: "${subjectOf(answer(kubeDep))}")`,
    );
  });
});

describe('the other states', () => {
  it('possible only: the symptom and the possible causes side by side, as equals', async () => {
    const { w } = await render(possible(answer(kubeDep)));
    expect(w.get('[data-testid="cause-panel"]').attributes('data-state')).toBe('possible');
    expect(w.get('h2').text()).toBe('Possible causes');
    expect(w.get('[data-testid="cause-headline"]').text()).toBe(
      'Nothing proves one cause for causes-e2e/web. These 2 could explain it.',
    );
    const tones = circles(w).map((c) => c.tone);
    expect(tones).toEqual(['symptom', 'possible', 'possible']);
    // One dashed line to the first; the others stand beside it, unjoined.
    expect(lineKinds(w)).toEqual(['possible']);
    const leads = w.findAll('[data-testid="cause-possible"]');
    expect(leads).toHaveLength(2);
    expect(leads.map((l) => l.get('.sr-only').text())).toEqual([
      'Possible cause 1',
      'Possible cause 2',
    ]);
    expect(w.find('[data-testid="cause-root"]').exists()).toBe(false);
    expect(strip(w).attributes('data-open')).toBe('false');
  });

  it('no clear cause (Docker): the symptom and the checks circle, the list open, every check worded', async () => {
    const { w } = await render(none(answer(dockerDns)));
    expect(w.get('h2').text()).toBe('No clear cause');
    expect(circles(w)).toEqual([
      expect.objectContaining({ tone: 'symptom' }),
      { tone: 'checks', icon: 'checks' },
    ]);
    expect(lineKinds(w)).toEqual(['neutral']);
    expect(strip(w).attributes('data-open')).toBe('true');
    expect(w.get('[data-testid="cause-checks-summary"]').text()).toMatch(/^6 checks, 2 possible$/);
    // The list and the strip show every check, the one that doesn't apply too (neutral);
    // the summary counts those that applied.
    const all = answer(dockerDns).checks;
    expect(all.filter((c) => c.result !== 'not_applicable')).toHaveLength(6);
    expect(w.findAll('[data-testid="cause-check"]')).toHaveLength(all.length);
    expect(w.findAll('[data-testid="cause-strip-item"]')).toHaveLength(all.length);
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });

  it('"Show what each found" opens the full list from the keyboard: a button with aria-expanded', async () => {
    const { w } = await render(answer(kubeDep));
    const toggle = w.get('[data-testid="cause-checks-toggle"]');
    expect(toggle.element.tagName).toBe('BUTTON');
    expect(toggle.text()).toBe('Show what each found');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    const list = w.get(`#${CSS.escape(toggle.attributes('aria-controls')!)}`);
    expect((list.element as HTMLElement).style.display).toBe('none');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(toggle.text()).toBe('Hide what each found');
    expect((list.element as HTMLElement).style.display).toBe('');
    expect(list.findAll('[data-testid="cause-check"]')).toHaveLength(7);
  });

  it('loading: a skeleton, marked busy, for the first moments', async () => {
    let release!: (v: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (release = r))),
    );
    vi.useFakeTimers();
    const plugins = await createPlugins();
    const w = mount(CausePanel, {
      props: { clusterId: KUBE, subject: 'pod:shop/web', name: 'shop/web' },
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    await vi.advanceTimersByTimeAsync(200);
    const loading = w.get('[data-testid="cause-loading"]');
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loading.text()).toContain('Checking shop/web and what is around it…');
    expect(loading.findAll('.skeleton').length).toBeGreaterThan(0);
    expect(w.find('[data-testid="cause-copy"]').exists()).toBe(false);
    release(
      new Response(JSON.stringify(kubeDep), { headers: { 'content-type': 'application/json' } }),
    );
    await vi.advanceTimersByTimeAsync(10);
    vi.useRealTimers();
    await flushPromises();
    expect(w.find('[data-testid="cause-loading"]').exists()).toBe(false);
    expect(w.get('[data-testid="cause-panel"]').attributes('data-state')).toBe('likely');
  });

  it('network flows off: the banner says the dependency rules could not run', async () => {
    const a = none(answer(kubeDep));
    const off: Causes = {
      ...a,
      headline: { code: 'none_flows_off', facts: { name: 'causes-e2e/web' } },
      flowsOff: [{ node: 'demo-worker', cause: 'kernel', reason: 'no BTF' }],
      checks: a.checks.map((c) =>
        c.topic === 'dependencies'
          ? { ...c, code: 'dependencies_flows_off', result: 'not_run' as const }
          : c,
      ),
    };
    const { w } = await render(off);
    const banner = w.get('[data-testid="cause-flows-off"]');
    expect(banner.text()).toContain('Network flows are off on demo-worker');
    expect(banner.get('a').text()).toBe('How to turn network flows on');
    expect(w.get('[data-testid="cause-headline"]').text()).toContain(
      "Without network flows we couldn't check the services it calls.",
    );
    expect(w.get('[data-testid="cause-checks-summary"]').text()).toContain("1 couldn't run");
    expect(
      w.findAll('[data-testid="cause-strip-item"]').map((i) => i.attributes('data-result')),
    ).toContain('not_run');
  });

  it('a resolved alert: "Was likely", the same row toned down, the resolution line, explain_alert', async () => {
    const a = answer(kubeDep);
    const was: Causes = {
      ...a,
      subject: {
        kind: 'alert',
        ref: '01a1c74f-028f-74f2-8692-f1b4c3e65d7e',
        name: 'web cannot reach api',
        platform: 'kubernetes',
      },
      resolvedAt: '2026-11-10T19:45:00.000Z',
    };
    const { w } = await render(was);
    expect(w.get('[data-testid="cause-panel"]').attributes('data-state')).toBe('was');
    expect(w.get('h2').text()).toBe('Was likely');
    expect(w.get('[data-testid="cause-chain"]').classes()).toContain('opacity-70');
    expect(w.get('[data-testid="cause-resolved"]').text()).toMatch(/^Resolved at .+\.$/);
    expect(w.get('[data-testid="cause-meta"]').text()).toMatch(/^resolved /);
    expect(w.get('[data-testid="cause-checks-summary"]').text()).toContain('1 explained it');
    expect(w.get('[data-testid="cause-tool"]').text()).toContain('explain_alert');
    await w.get('[data-testid="cause-ask"]').trigger('click');
    expect(w.get('[data-testid="cause-ask-panel"]').text()).toContain(
      'explain_alert(id: "01a1c74f-028f-74f2-8692-f1b4c3e65d7e")',
    );
  });

  it('compact (the edge panel, a phone): the sentence and a short list of the steps', async () => {
    const { w } = await render(answer(kubeDep), { compact: true });
    expect(w.get('[data-testid="cause-panel"]').attributes('data-compact')).toBe('true');
    const list = w.get('[data-testid="cause-chain"]');
    expect(list.element.tagName).toBe('OL');
    expect(w.findAll('[data-testid="cause-step"]')).toHaveLength(3);
    expect(w.find('[data-testid="cause-circle"]').exists()).toBe(false);
    for (const gone of ['cause-checks', 'cause-footer', 'cause-copy', 'cause-also', 'cause-ask'])
      expect(w.find(`[data-testid="${gone}"]`).exists(), gone).toBe(false);
  });

  it('an error never breaks the page: one line and a retry that loads the answer', async () => {
    const { w, calls } = await render([
      { status: 500, body: { type: 'about:blank', title: 'Error', status: 500, detail: 'x' } },
      { status: 200, body: kubeDep },
    ]);
    expect(w.get('[data-testid="cause-panel"]').attributes('data-state')).toBe('error');
    expect(w.get('[data-testid="cause-error"]').text()).toContain("couldn't work out the cause");
    await w.get('[data-testid="cause-retry"]').trigger('click');
    await flushPromises();
    expect(calls).toHaveLength(2);
    expect(w.get('[data-testid="cause-panel"]').attributes('data-state')).toBe('likely');
  });

  it('quiet: nothing on an object with nothing to explain, nor on an error', async () => {
    const healthy: Causes = {
      ...none(answer(dockerDns)),
      symptomSince: null,
      headline: { code: 'none_no_changes', facts: { name: 'web', n: 6, minutes: 60 } },
      checks: answer(dockerDns).checks.map((c) => ({ ...c, result: 'ok' as const })),
    };
    expect(
      (await render(healthy, { quiet: true })).w.find('[data-testid="cause-panel"]').exists(),
    ).toBe(false);
    document.body.innerHTML = '';
    const err = await render(
      { status: 404, body: { status: 404, detail: 'gone' } },
      { quiet: true },
    );
    expect(err.w.find('[data-testid="cause-panel"]').exists()).toBe(false);
  });

  it('the chart slot sits in the same card, under the chain', async () => {
    const isAnswer = answer(kubeDep);
    mockFetch({ [url(isAnswer.cluster.id, subjectOf(isAnswer))]: { status: 200, body: isAnswer } });
    const plugins = await createPlugins();
    const w = mount(CausePanel, {
      props: { clusterId: isAnswer.cluster.id, subject: subjectOf(isAnswer), name: 'web' },
      slots: { chart: '<div data-testid="the-chart">chart</div>' },
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    await flushPromises();
    const panel = w.get('[data-testid="cause-panel"]').element;
    const chart = w.get('[data-testid="the-chart"]').element;
    const chain = w.get('[data-testid="cause-chain"]').element;
    expect(panel.contains(chart)).toBe(true);
    expect(chain.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('live answers (captured from the e2e backend)', () => {
  it('kind greedy: likely unschedulable, the cordoned node "Also possible"', async () => {
    const { w } = await render(answer(liveGreedy));
    expect(w.get('[data-testid="cause-headline"]').text()).toMatch(
      /can't be scheduled: it requests 64 CPU/,
    );
    expect(w.get('[data-testid="cause-also"] h3').text()).toBe('Also possible');
    expect(w.get('[data-testid="cause-possible-fact"]').text()).toMatch(/cordoned/);
  });

  it('kind pinned alert: possible only, one lead', async () => {
    const { w } = await render(answer(livePossible));
    expect(w.get('h2').text()).toBe('Possible causes');
    expect(w.get('[data-testid="cause-headline"]').text()).toMatch(/This one could explain it\.$/);
    expect(w.findAll('[data-testid="cause-possible"]')).toHaveLength(1);
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });

  it('kind hot alert: no clear cause, checks open, counted as the headline counts', async () => {
    const a = answer(liveNone);
    const { w } = await render(a);
    expect(strip(w).attributes('data-open')).toBe('true');
    const n = a.checks.filter((c) => c.result !== 'not_applicable').length;
    expect(w.get('[data-testid="cause-checks-summary"]').text()).toBe(
      `${n} checks, none explains it`,
    );
    expect(w.get('[data-testid="cause-headline"]').text()).toContain(`We checked ${n} things`);
    // The checks circle counts the same.
    expect(w.get('[data-tone="checks"]').text()).toContain(`${n} checks`);
  });

  it.each([
    ['kind', liveWasKube],
    ['Docker', liveWasDocker],
  ])('%s resolved alert: was likely', async (_, a) => {
    const { w } = await render(answer(a));
    expect(w.get('h2').text()).toBe('Was likely');
    expect(w.find('[data-testid="cause-resolved"]').exists()).toBe(true);
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });
});

describe('kept while the alert fired (ADR-313)', () => {
  const at = '2026-12-20T07:12:00.000Z';
  const hm = (iso: string) => formatWhen(iso);

  it.each([
    ['kind', liveWasKube],
    ['Docker', liveWasDocker],
  ])('%s resolved alert: "Cause when this was firing", recorded at its time', async (_, a) => {
    const { w } = await render({ ...answer(a), recorded: { at, firing: false } });
    expect(w.get('h2').text()).toBe('Cause when this was firing');
    expect(w.get('[data-testid="cause-meta"]').text()).toContain(`recorded`);
    expect(w.get('[data-testid="cause-meta"]').text()).toContain(hm(at));
    expect(w.find('[data-testid="cause-resolved"]').exists()).toBe(true);
    expect(w.find('[data-testid="cause-recorded-firing"]').exists()).toBe(false);
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });

  it('a resolved alert with nothing kept: one line, never "No rule explains…"', async () => {
    const a = answer(liveWasKube);
    const { w } = await render({
      ...a,
      state: 'none',
      headline: { code: 'none_not_recorded', facts: {} },
      causes: [],
      checks: [],
      recorded: { at: null, firing: false },
    });
    expect(w.get('h2').text()).toBe('No cause recorded');
    expect(w.text()).toContain('No cause was recorded while this alert was firing');
    expect(w.text()).not.toContain('No rule explains');
    expect(w.find('[data-testid="cause-checks"]').exists()).toBe(false);
  });

  it('a firing alert whose cause no longer shows: "Last recorded cause", with when', async () => {
    const a = answer(kubeDep);
    const { w } = await render({ ...a, resolvedAt: null, recorded: { at, firing: true } });
    expect(w.get('h2').text()).toBe('Last recorded cause');
    expect(w.get('[data-testid="cause-recorded-firing"]').text()).toBe(
      `Recorded at ${hm(at)}, while this alert was firing. It no longer shows in what WatchLog sees now.`,
    );
    expect(w.find('[data-testid="cause-chain"]').exists()).toBe(true);
  });

  it('Copy as text names it the same way', () => {
    const i18n = createAppI18n();
    const t = (k: string, v?: Record<string, unknown>, n?: number) =>
      n === undefined ? i18n.global.t(k, v ?? {}) : i18n.global.t(k, v ?? {}, n);
    const text = causesText(
      { ...answer(liveWasKube), recorded: { at, firing: false } },
      t,
      () => '07:12',
    );
    expect(text).toContain('Cause when this was firing');
    expect(text).toContain('Recorded at 07:12, while the alert was firing.');
  });
});

describe('Copy as text', () => {
  it('copies the headline and the chain, then says Copied', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { w } = await render(answer(kubeDep));
    const button = w.get('[data-testid="cause-copy"]');
    expect(button.attributes('aria-label')).toBe('Copy the headline and the chain as text');
    await button.trigger('click');
    await flushPromises();
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    const lines = text.split('\n');
    expect(lines[0]).toBe(
      'Likely cause: web fails because api was scaled to 0: nothing answers its calls.',
    );
    expect(lines[1]).toMatch(
      /^1\. causes-e2e\/web → causes-e2e\/api \(connection, service map\): /,
    );
    expect(lines[2]).toBe('   ↓ calls');
    expect(lines.find((l) => l.startsWith('3. '))).toMatch(/— where it starts$/);
    expect(text).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
    expect(button.text()).toBe('Copied');
  });

  it('carries the last error line, or the places to look when no cause is proven', () => {
    const t = createAppI18n().global.t as unknown as Parameters<typeof causesText>[1];
    const line = 'config not found';
    expect(causesText(answer(kubeDep), t, (x) => x, { lastError: line })).toContain(
      'The last error it wrote: config not found',
    );
    const leads = [
      { head: 'The last error it wrote', say: line },
      { head: 'The last change before it', say: 'None seen in the last 6 hours' },
    ];
    const text = causesText(none(answer(dockerDep)), t, (x) => x, { lastError: line, leads });
    expect(text.split('config not found')).toHaveLength(2);
    expect(text).toContain('The last change before it: None seen in the last 6 hours');
  });
  it('possible causes are listed when none is likely', () => {
    const t = (k: string, v?: Record<string, unknown>) => `${k}${v ? JSON.stringify(v) : ''}`;
    const text = causesText(possible(answer(dockerDep)), t, (x) => x);
    expect(text.split('\n').filter((l) => l.startsWith('causes.text.possible'))).toHaveLength(2);
  });
});

describe('helpers', () => {
  it('panelState, mcpTool, checksSummary', () => {
    expect(panelState({ state: 'likely', resolvedAt: 'x' })).toBe('was');
    expect(panelState({ state: 'none', resolvedAt: 'x' })).toBe('none');
    expect(mcpTool('alert:1')).toBe('explain_alert');
    expect(mcpTool('edge:a>b:80')).toBe('explain_problem');
    expect(checksSummary([{ result: 'ok' }, { result: 'not_run' }]).map((l) => l.key)).toEqual([
      'causes.panel.checksSummary',
      'causes.panel.summary.notRun',
      'causes.panel.summary.none',
    ]);
  });
});

describe('Needs attention: one line under each problem (ADR-156)', () => {
  const base = problemItem({
    id: 'p',
    source: 'alert',
    severity: 'critical',
    type: 'connections',
    title: 'web cannot reach api',
    why: null,
    since: null,
    alertId: 'a1',
    object: null,
    related: 0,
  });
  const a = answer(kubeDep);
  const items: OverviewProblem[] = [
    {
      ...base,
      id: 'likely',
      causeState: 'likely',
      likelyCause: {
        rule: 'dependency_down',
        code: a.causes[0]!.code,
        facts: a.causes[0]!.facts,
        since: a.causes[0]!.since,
        headline: a.headline,
        subject: 'workload:causes-e2e/Deployment/web',
      },
    },
    {
      ...base,
      id: 'possible',
      causeState: 'possible',
      // Where each starts, as the overview sends it (a rollout, the throttled container).
      possibleCauses: [
        {
          rule: 'bad_change',
          code: 'bad_change',
          facts: { name: 'slow' },
          since: null,
          where: { code: 'rolled_out', facts: { from: '1', to: '2' }, name: 'backend' },
        },
        {
          rule: 'cpu_throttled',
          code: 'cpu_throttled',
          facts: { pct: 35 },
          since: null,
          where: {
            code: 'cpu_throttled',
            facts: { container: 'backend', pct: 100, limitCores: 0.1 },
            name: 'backend',
          },
        },
      ],
    },
    { ...base, id: 'none', causeState: 'none' },
    { ...base, id: 'later' },
  ];

  it('problemCause: likely, possible joined, none (the chip alone), nothing when not worked out', () => {
    const t = (k: string) => k;
    expect(items.map((p) => problemCause(p)?.state ?? null)).toEqual([
      'likely',
      'possible',
      'none',
      null,
    ]);
    expect(problemCause(items[1]!)!.line.map((l) => l.key)).toEqual([
      'causes.step.rolled_out',
      'causes.step.cpu_throttled',
    ]);
    // An answer without a step falls back to the rule's one-line cause.
    expect(
      say(t, possibleLine({ rule: 'bad_change', code: 'bad_change', facts: {}, since: null })),
    ).toBe('causes.cause.bad_change');
    expect(problemCause(items[2]!)!.line).toEqual([]);
  });

  it('possibleLine: names the object unless its sentence does, without the full stop', async () => {
    const { global: i18n } = (await createPlugins()).i18n;
    const t = (k: string, v?: Record<string, unknown>, n?: number) =>
      n === undefined ? i18n.t(k, v ?? {}) : i18n.t(k, v ?? {}, n);
    const [rollout, throttled] = items[1]!.possibleCauses!.map((c) => say(t, possibleLine(c)));
    expect(rollout).toBe('backend: Rolled out: revision 1 → 2');
    expect(throttled).toBe('backend is throttled 100% of the time at its 100m CPU limit');
  });

  it.each(['kubernetes', 'docker'] as const)(
    'renders the small chain and the sentence (%s)',
    async (kind) => {
      const plugins = await createPlugins();
      const withChain: OverviewProblem[] = [
        {
          ...items[0]!,
          causeChain: a.causes[0]!.chain,
          causeHeadline: a.headline,
          causeAbout: a.subject,
          causeChecked: 7,
        },
        {
          ...items[1]!,
          causeHeadline: { code: 'possible', facts: { name: 'backend', n: 2 } },
          causeAbout: {
            kind: 'workload',
            ref: 'shop/Deployment/backend',
            name: 'backend',
            platform: 'kubernetes',
          },
        },
        {
          ...items[2]!,
          causeHeadline: { code: 'none_found', facts: { name: 'web', n: 5, found: 0 } },
          causeChecked: 5,
        },
        items[3]!,
      ];
      const overview = {
        kind,
        health: 'critical',
        cluster: { id: KUBE, name: 'kind', ingestFailure: null },
        problems: {
          items: withChain,
          critical: 4,
          warning: 0,
          types: [],
          silenced: 0,
          oldestSince: null,
        },
      } as unknown as Overview;
      const w = mount(AttentionCard, {
        props: { overview },
        global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
      });
      const lines = w.findAll('[data-testid="attention-cause"]');
      // The fourth wasn't worked out in time: nothing under it.
      expect(lines.map((l) => l.attributes('data-state'))).toEqual(['likely', 'possible', 'none']);
      const tones = (i: number) =>
        lines[i]!.findAll('[data-testid="cause-chain"] > li').map((li) =>
          li.attributes('data-tone'),
        );
      expect(tones(0)).toEqual(['symptom', 'middle', 'root']);
      expect(tones(1)).toEqual(['symptom', 'possible', 'possible']);
      expect(tones(2)).toEqual(['symptom', 'checks']);
      expect(
        lines.every((l) => l.get('[data-testid="cause-chain"]').attributes('data-size') === 'sm'),
      ).toBe(true);
      expect(lines[0]!.get('[data-testid="attention-cause-text"]').text()).toBe(
        'web fails because api was scaled to 0: nothing answers its calls.',
      );
      expect(lines[1]!.get('[data-testid="attention-cause-text"]').text()).toBe(
        'Nothing proves one cause for backend. These 2 could explain it.',
      );
      expect(lines[2]!.text()).toContain('5 checks');
      // No link inside the item's link: the small chain has no "Open" links.
      expect(w.findAll('[data-testid="attention-item"] a')).toHaveLength(0);
      // Never cut with an ellipsis: the whole sentence wraps.
      for (const t of w.findAll('[data-testid="attention-cause-text"]'))
        expect(t.classes().some((c) => c.startsWith('line-clamp') || c === 'truncate')).toBe(false);
      expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
    },
  );

  it('shows the first six, worst first as the overview sends them, and how many more', async () => {
    const plugins = await createPlugins();
    const many = Array.from({ length: 9 }, (_, i) => ({ ...base, id: `p${i}`, title: `p${i}` }));
    const overview = {
      kind: 'server',
      health: 'critical',
      problems: { items: many, critical: 9, warning: 0, types: [], silenced: 0, oldestSince: null },
    } as unknown as Overview;
    const w = mount(AttentionCard, {
      props: { overview },
      global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    });
    expect(w.findAll('[data-testid="attention-item"]').map((x) => x.text())).toEqual(
      ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'].map((t) => expect.stringContaining(t)),
    );
    expect(w.text()).toContain('+ 3 more in Alerts');
  });
});

// The Server fleet's answers carry their own cluster id.
it('fixtures: kind and Docker answers', () => {
  expect(KUBE).not.toBe(DOCKER);
  expect(answer(dockerDep).cluster.kind).toBe('server');
});

describe('a step under an application names the product the collector found', () => {
  it('MariaDB under the MySQL type, Valkey under Redis, else the type', () => {
    const { t } = createAppI18n().global;
    const app = (type: string, product?: string) =>
      say(
        t,
        objectKind({
          kind: 'application',
          ref: 'a1',
          name: 'shop/inventory',
          platform: 'kubernetes',
          type,
          ...(product ? { product } : {}),
        }),
      );
    expect(app('mysql', 'mariadb')).toBe('MariaDB');
    expect(app('mysql')).toBe('MySQL');
    expect(app('redis', 'valkey')).toBe('Valkey (Redis-compatible)');
    expect(app('postgres')).toBe('PostgreSQL');
  });
});

describe('a workload at 0 on purpose (ADR-321)', () => {
  it('says it is scaled to 0, how, and links the callers whose calls fail', async () => {
    const at = '2026-12-21T06:00:03.730Z';
    // A day later: in another year the sentence names the year too.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at) + 86_400_000 });
    const a = answer(kubeDep);
    const { w } = await render({
      ...a,
      subject: {
        kind: 'workload',
        ref: 'shop/Deployment/api',
        name: 'shop/api',
        platform: 'kubernetes',
      },
      object: {
        kind: 'workload',
        ref: 'shop/Deployment/api',
        name: 'shop/api',
        platform: 'kubernetes',
      },
      state: 'none',
      causes: [],
      headline: {
        code: 'scaled_to_zero_change_callers',
        facts: {
          name: 'api',
          at,
          replicas: 1,
          change: 'Scaled api to 0 for a maintenance window',
          source: 'demo scripts',
          callers: 'traefik/traefik, shop/frontend',
          n: 2,
        },
      },
      atZero: {
        kind: 'scaled',
        since: at,
        from: 1,
        change: { title: 'Scaled api to 0 for a maintenance window', source: 'demo scripts' },
        callers: [
          {
            object: {
              kind: 'application',
              ref: 'app-1',
              name: 'traefik/traefik',
              platform: 'kubernetes',
            },
            via: 'finding',
            pct: null,
            finding: {
              code: 'no_server_up',
              facts: { service: 'shop-api-9898@kubernetes', backend: 'shop/api', answered: 0.4 },
            },
            since: null,
          },
          {
            object: {
              kind: 'workload',
              ref: 'shop/Deployment/frontend',
              name: 'shop/frontend',
              platform: 'kubernetes',
            },
            via: 'edge',
            pct: 11,
            finding: null,
            since: at,
          },
        ],
      },
    });
    expect(w.get('h2').text()).toBe('Scaled to 0');
    expect(w.get('[data-testid="cause-headline"]').text()).toBe(
      `api is scaled to 0 since ${formatWhen(at)}, so it runs no pods: “Scaled api to 0 for a maintenance window”. Since then, calls to it from traefik/traefik, shop/frontend fail.`,
    );
    const z = w.get('[data-testid="cause-at-zero"]');
    expect(z.text()).toContain(`Scaled from 1 to 0 at ${formatWhen(at)}.`);
    expect(z.text()).toContain('Recorded by demo scripts.');
    const callers = w.findAll('[data-testid="cause-caller"]');
    expect(callers.map((c) => c.get('a').attributes('href'))).toEqual([
      '/applications/app-1',
      expect.stringContaining('wname=frontend'),
    ]);
    expect(callers[0]!.text()).toContain(
      'shop/api has no server up, so Traefik answers 0.4 requests a second itself with 503',
    );
    expect(callers[1]!.text()).toContain('11% of its calls to it fail');
    expect(w.text()).not.toContain('No rule explains');
    expect(w.text()).not.toMatch(/causes\.|\{\w+\}|undefined|null/);
  });
});
