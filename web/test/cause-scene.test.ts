// SPDX-License-Identifier: AGPL-3.0-only
// The alert page's scene, its steps and its ending (ADR-328), from answers recorded on the live
// demo (RabbitMQ firing and resolved, a PostgreSQL lock) and on Docker. Those were recorded
// before the API had `scene`; its values here are what the API now adds (causes-scene.test.ts).
import type { Causes, CauseScene as Scene, ScenePlace } from '@watchlog/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CausePanel from '@/components/causes/CausePanel.vue';
import {
  bareQueue,
  endingOf,
  envelopeScale,
  markersRange,
  memory,
  sceneOf,
} from '@/lib/cause-scene';
import { consumersCommand, doubled, memoryCommands, remedySteps, sh, yaml } from '@/lib/remedy';
import { mockFetch } from './fetch-mock';
import { createPlugins } from './helpers';
import dockerRabbit from './fixtures/causes/docker-rabbit-consumer-oom.json';
import kubeDep from './fixtures/causes/kube-dependency-down.json';
import lockResolved from './fixtures/causes/scene-kube-lock-resolved.json';
import rabbitFiring from './fixtures/causes/scene-kube-rabbit-firing.json';
import rabbitResolved from './fixtures/causes/scene-kube-rabbit-resolved.json';

const MI = 1024 ** 2;
const answer = (a: unknown) => structuredClone(a) as Causes;
const withScene = (a: Causes, patch: Partial<Scene>): Causes => {
  a.causes[0]!.scene = { ...a.causes[0]!.scene!, ...patch };
  return a;
};
/** The recorded lock as it was while it fired. */
const lockFiring = () => {
  const a = answer(lockResolved);
  a.resolvedAt = null;
  delete a.recorded;
  return a;
};
const DOCKER: Scene = {
  kind: 'queue_consumer_oom',
  app: {
    runtime: 'docker',
    host: 'docker-01',
    container: null,
    project: 'rabbitmq-e2e',
    service: 'rabbitmq',
  },
  root: {
    runtime: 'docker',
    host: 'docker-01',
    container: 'rabbitmq-e2e-consumer-1',
    project: 'rabbitmq-e2e',
    service: 'consumer',
  },
  publisher: null,
  vhost: '/',
  waiter: null,
  pid: null,
  idle: null,
};
const docker = () => {
  const a = answer(dockerRabbit);
  a.causes[0]!.scene = DOCKER;
  return a;
};

const EPISODE = { firedAt: '2026-12-22T08:47:30.588Z', resolvedAt: '2026-12-22T09:03:01.390Z' };
const EARLIER = [
  { firedAt: '2026-12-22T08:17:30.571Z', resolvedAt: '2026-12-22T08:33:00.573Z' },
  { firedAt: '2026-12-22T07:47:30.544Z', resolvedAt: '2026-12-22T08:03:00.554Z' },
];
const rollout = (ts: string) => ({
  kind: 'rollout',
  target: 'Deployment/shop/payments-worker',
  namespace: 'shop',
  details: { from: '3', to: '4' },
  ts,
});

async function render(
  a: Causes,
  o: { markers?: unknown[] | null; alert?: boolean; episodes?: typeof EARLIER } = {},
) {
  const subject = `alert:${a.subject.ref}`;
  const real = globalThis.fetch;
  mockFetch({
    [`GET /api/v1/causes?cluster=${a.cluster.id}&subject=${encodeURIComponent(subject)}`]: {
      status: 200,
      body: a,
    },
  });
  const base = globalThis.fetch;
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/change-markers')) return base(input, init);
    asked.push(url);
    return o.markers === null
      ? new Response('{}', { status: 500 })
      : Response.json({ markers: o.markers ?? [], truncated: false });
  });
  expect(real).toBeDefined();
  const plugins = await createPlugins();
  const w = mount(CausePanel, {
    props: {
      clusterId: a.cluster.id,
      subject,
      ...(o.alert === false
        ? {}
        : {
            alert: { ...EPISODE, resolvedAt: a.resolvedAt ? EPISODE.resolvedAt : null },
            episodes: o.episodes ?? EARLIER,
          }),
    },
    global: { plugins: [plugins.pinia, plugins.router, plugins.i18n] },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  return { w, asked };
}
const get = (w: Awaited<ReturnType<typeof render>>['w'], id: string) =>
  w.find(`[data-testid="${id}"]`);

beforeEach(() => vi.useRealTimers());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('the scene on the alert page', () => {
  it('a firing RabbitMQ alert: publisher, queue and consumer by name, moving, with the steps', async () => {
    const { w, asked } = await render(answer(rabbitFiring));
    const scene = get(w, 'cause-scene');
    expect(scene.attributes('data-live')).toBe('true');
    expect(get(w, 'cause-chain').exists()).toBe(false);
    const captions = get(w, 'scene-captions').text();
    for (const x of [
      'payments-publisher',
      'orders.payments',
      'payments-worker',
      '256 MiB',
      '2,307',
    ])
      expect(captions).toContain(x);
    expect(get(w, 'scene-root').text()).toBe('Where it starts');
    // The drawings are for the eye only: the text under them says it all.
    for (const svg of scene.findAll('svg')) expect(svg.attributes('aria-hidden')).toBe('true');
    expect(get(w, 'remedy-readonly').text()).toBe('WatchLog only reads. You run these.');
    expect(w.findAll('[data-testid="command"]')).toHaveLength(2);
    expect(get(w, 'remedy-guide').attributes('href')).toBe(
      'https://watchlog.io/fix/rabbitmq/queue-no-consumers/',
    );
    expect(asked[0]).toContain(encodeURIComponent('Deployment/shop/payments-worker'));
    expect(get(w, 'remedy-before').text()).toBe(
      'It has fired 2 times before. Each time it cleared with no recorded change to payments-worker.',
    );
  });

  it('Copy takes the command alone, of the form that is shown', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { w } = await render(answer(rabbitFiring));
    const box = w.find('[data-testid="command"]');
    await box.find('[data-testid="command-copy"]').trigger('click');
    expect(writeText).toHaveBeenLastCalledWith(
      'kubectl set resources deployment/payments-worker -n shop \\\n    -c payments-worker --limits=memory=512Mi',
    );
    await box.findAll('[aria-pressed]')[1]!.trigger('click');
    await box.find('[data-testid="command-copy"]').trigger('click');
    expect(writeText.mock.lastCall![0]).toContain('memory: 512Mi');
  });

  it('resolved: still, no steps, and the change before it ended without claiming it fixed it', async () => {
    const { w } = await render(answer(rabbitResolved), {
      markers: [rollout('2026-12-22T08:58:00.000Z')],
    });
    expect(get(w, 'cause-scene').attributes('data-live')).toBe('false');
    expect(get(w, 'cause-remedy').exists()).toBe(false);
    const end = get(w, 'cause-ending').text();
    expect(end).toContain('This changed just before it ended');
    expect(end).toContain('payments-worker');
    expect(end).toContain('doesn’t prove that it fixed it');
  });

  it('resolved without a change: says so and how often; unknown changes: says nothing of them', async () => {
    const { w } = await render(answer(rabbitResolved));
    expect(get(w, 'cause-ending').text()).toContain(
      'It cleared with no recorded change to payments-worker',
    );
    expect(get(w, 'ending-before').text()).toBe('The same happened 2 times before.');
    const failed = await render(answer(rabbitResolved), { markers: null });
    expect(get(failed.w, 'cause-ending').exists()).toBe(false);
  });

  it('a row lock: who waits, the table, the holder; no RabbitMQ guide', async () => {
    const { w } = await render(lockFiring());
    const captions = get(w, 'scene-captions').text();
    for (const x of ['api', 'stock', 'a row is locked', 'stock-sync', 'idle in its transaction'])
      expect(captions).toContain(x);
    expect(get(w, 'remedy-guide').exists()).toBe(false);
  });

  it('keeps the chain of circles for other causes, "Possible", and every other page', async () => {
    const possible = answer(rabbitFiring);
    possible.state = 'possible';
    for (const [a, alert] of [
      [answer(kubeDep), true],
      [possible, true],
      [answer(rabbitFiring), false],
    ] as const) {
      const { w } = await render(a, { alert });
      expect(get(w, 'cause-scene').exists()).toBe(false);
      expect(get(w, 'cause-remedy').exists()).toBe(false);
      expect(get(w, 'cause-chain').exists()).toBe(true);
    }
    expect(sceneOf(possible)).toBeNull();
  });

  it('leaves out what is not known: no publisher name, nothing coming in, no waiter', async () => {
    const noName = await render(withScene(answer(rabbitFiring), { publisher: null }));
    expect(get(noName.w, 'scene-captions').text()).toContain('Publishers');
    const quiet = answer(rabbitFiring);
    quiet.causes[0]!.chain[0]!.facts.perMin = null;
    const { w } = await render(quiet);
    expect(w.findAll('[data-caption]').map((x) => x.attributes('data-caption'))).toEqual([
      'middle',
      'root',
    ]);
    const lock = await render(withScene(lockFiring(), { waiter: null }));
    expect(get(lock.w, 'scene-captions').text()).toContain('1 session waits');
  });
});

describe('the commands', () => {
  const codes = (a: Causes) => remedySteps(a).map((s) => s.commands.map((c) => c.code));

  it('Docker: docker update with its swap limit, the Compose file, and the broker through Compose', () => {
    expect(codes(docker())).toEqual([
      [
        'docker update --memory 768m --memory-swap 768m \\\n    rabbitmq-e2e-consumer-1',
        'services:\n  consumer:\n    mem_limit: 768m',
      ],
      [
        'docker compose -p rabbitmq-e2e exec rabbitmq \\\n    rabbitmqctl list_consumers \\\n    queue_name ack_required prefetch_count',
      ],
    ]);
  });

  it('systemd: set-property and the unit file, and rabbitmqctl on the server', () => {
    const unit: ScenePlace = { runtime: 'host', host: 'srv-1', unit: 'payments-worker.service' };
    expect(memoryCommands(unit, 256 * MI).map((c) => c.code)).toEqual([
      'sudo systemctl set-property payments-worker.service \\\n    MemoryMax=512M',
      '[Service]\nMemoryMax=512M',
    ]);
    expect(consumersCommand(unit, '/')).toMatch(/^sudo rabbitmqctl list_consumers /);
    expect(memoryCommands({ ...unit, unit: null }, 256 * MI)).toEqual([]);
  });

  it('Kubernetes: the broker as the workload it is; a kind kubectl cannot set gets the YAML alone', () => {
    const app: ScenePlace = {
      runtime: 'kubernetes',
      namespace: 'shop',
      kind: 'StatefulSet',
      name: 'rabbitmq',
      container: null,
    };
    expect(consumersCommand(app, 'pay ments')).toBe(
      "kubectl exec -n shop statefulset/rabbitmq -- \\\n    rabbitmqctl list_consumers -p 'pay ments' \\\n    queue_name ack_required prefetch_count",
    );
    const job: ScenePlace = { ...app, kind: 'Job', container: 'c' };
    expect(memoryCommands(job, 256 * MI).map((c) => c.tab)).toEqual(['yaml']);
    expect(memoryCommands(app, 256 * MI)).toEqual([]);
  });

  it('a lock: ends only a session known to be idle, and never writes a role it does not know', () => {
    const [end, timeout] = remedySteps(lockFiring());
    expect(end!.commands[0]!.code).toContain(
      "WHERE pid = 4711 AND state LIKE 'idle in transaction%'",
    );
    expect(timeout!.commands[0]!.code).toContain('ALTER ROLE <its role>');
    for (const patch of [{ idle: false }, { idle: null }, { pid: null }]) {
      const steps = remedySteps(withScene(lockFiring(), patch));
      expect(steps).toHaveLength(1);
      expect(steps[0]!.commands[0]!.code).not.toMatch(/terminate|ALTER/);
    }
  });

  it('quotes names a shell or YAML would read as something else', () => {
    expect(sh('payments-worker')).toBe('payments-worker');
    expect(sh("a'; rm -rf $HOME #")).toBe("'a'\\''; rm -rf $HOME #'");
    expect(sh('-rf')).toBe("'-rf'");
    expect(sh('')).toBe("''");
    expect(sh('worker\\x2dpay.service')).toBe("'worker\\x2dpay.service'");
    expect(yaml('worker')).toBe('worker');
    expect([yaml('on'), yaml('123'), yaml('a: b')]).toEqual(['"on"', '"123"', '"a: b"']);
  });

  it('doubles the limit to a whole MiB or GiB', () => {
    expect(doubled(256 * MI)).toEqual([512, 'M']);
    expect(doubled(512 * MI)).toEqual([1, 'G']);
    expect(doubled(250_000_000)).toEqual([477, 'M']);
    expect(memory(256 * MI)).toBe('256 MiB');
    expect(memory(1536 * MI)).toBe('1.5 GiB');
  });
});

describe('the numbers behind the drawing', () => {
  it('one envelope is the smallest round number that fits', () => {
    expect(envelopeScale(2058, 72)).toEqual({ each: 50, filled: 41 });
    expect(envelopeScale(2058, 40)).toEqual({ each: 100, filled: 21 });
    expect(envelopeScale(40, 40)).toEqual({ each: 1, filled: 40 });
    expect(envelopeScale(1, 40)).toEqual({ each: 1, filled: 1 });
    expect(envelopeScale(0, 40).filled).toBe(0);
    expect(envelopeScale(1_000_000, 72)).toEqual({ each: 20_000, filled: 50 });
  });

  it("a queue outside the default virtual host keeps its own name in its page's link", () => {
    expect(bareQueue('pay/orders', 'pay')).toBe('orders');
    expect(bareQueue('pay/orders', '/')).toBe('pay/orders');
  });

  it('counts earlier episodes, with and without a change, and that it fired again', () => {
    const later = { firedAt: '2026-12-22T09:17:31.395Z', resolvedAt: null };
    const e = endingOf(EPISODE, [later, ...EARLIER], [rollout('2026-12-22T08:20:00.000Z')]);
    expect(e).toMatchObject({
      before: 2,
      atLeast: false,
      unchanged: 1,
      changes: [],
      againAt: later.firedAt,
    });
    expect(endingOf(EPISODE, EARLIER, null)).toMatchObject({ unchanged: null, changes: null });
    const [from, to] = markersRange(EPISODE, EARLIER, Date.now());
    expect(from).toBe(Math.floor(Date.parse(EARLIER[1]!.firedAt) / 1000));
    expect(to).toBe(Math.ceil(Date.parse(EPISODE.resolvedAt) / 1000));
  });
});
