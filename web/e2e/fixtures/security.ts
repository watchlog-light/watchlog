// SPDX-License-Identifier: AGPL-3.0-only
// The Security page's data (SPEC §4.20): answers the real backend gave (test/fixtures/security),
// with visitors on their ports and the tries at SSH. The whole API is answered from here, so the
// page needs no backend; "Yes, it's ours" is remembered until the next page. An attack comes with
// the CPU of its server, and with the plan the page is read in (`edition`).
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { runsOf, type Runs } from './security-runs';

type Any = Record<string, unknown>;
type Finding = Any & { id: string; code: string; level: string; facts: Any };
type Check = Any & { code: string; state: string };
type Answer = Any & {
  lookedAt: string;
  findings: Finding[];
  lanes: (Any & { id: string; state: string })[];
  checks: Check[];
  ours: number;
  past: number;
  incident: (Any & { beganAt: string; items: Any[]; marks: Any }) | null;
};
type Tries = Any & { total: number; sure: boolean };
export interface Scene {
  answer: Answer;
  tries: Tries;
  /** Connections of the last half minute, by lane; made up from its state otherwise. */
  visits?: Record<string, { public: number; private: number }>;
  /** What runs where; made up from the findings otherwise. */
  runs?: Runs;
}
// Not in the call: the unit tests read this file too, and Vite would make an asset of the URL.
const HERE = import.meta.url;
const file = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../../test/fixtures/security/${name}.json`, HERE), 'utf8'),
  ) as unknown;
/** One answer, with the tries that belong to it. */
const scene = (name: string, tries = `${name}-tries`): Scene => ({
  answer: file(name) as Answer,
  tries: file(tries) as Tries,
});
const NONE: Tries = { hours: Array(24).fill(0), total: 0, sure: true, nodes: [], latest: [] };

/** Three servers: a key and a login that wait for an answer, and doors to close. */
export const FLEET = scene('servers');
/** The same servers after somebody guessed a password. */
export const GUESSED = scene('signs');
/** Somebody is inside web-2 through Docker's port, and the same after four steps. */
export const ATTACK = scene('attack', 'signs-tries');
export const ATTACK_AFTER = scene('attack-after', 'signs-tries');
/** Somebody is inside a cluster through an app of the shop. */
export const ATTACK_KUBE = scene('attack-kubernetes', 'kubernetes-tries');
export const KUBE = scene('kubernetes');
export const MIXED = scene('mixed');
/** Agents of 1.33 only: they don't look at programs. */
export const BEFORE = scene('before');
export const OLD: Scene = { answer: file('old') as Answer, tries: NONE };
const without = (from: Scene, gone: (f: Finding) => boolean): Answer => {
  const findings = from.answer.findings.filter((f) => !gone(f));
  const left = new Set(findings.map((f) => f.code));
  return {
    ...from.answer,
    findings,
    checks: from.answer.checks.map((c) =>
      c.state === 'found' && !left.has(c.code) ? { ...c, state: 'fine' } : c,
    ),
  };
};
/** Nothing to fix and nothing to ask, though SSH is guessed at: the drawing's quiet page. */
export const CALM: Scene = {
  answer: {
    ...without(FLEET, () => true),
    lanes: FLEET.answer.lanes
      .filter((l) => l.state !== 'fix' && l.state !== 'new')
      .concat({ ...FLEET.answer.lanes[0]!, state: 'key', why: 'key' }),
  },
  tries: { ...FLEET.tries, sure: true },
};
/** Names as long as real ones get. */
export const LONG: Scene = {
  answer: JSON.parse(
    JSON.stringify(KUBE.answer)
      .replaceAll('"demo-worker"', '"ip-10-0-12-34.eu-central-1.compute.internal"')
      .replaceAll('"demo-control-plane"', '"ip-10-0-98-200.eu-central-1.compute.internal"')
      .replaceAll('"ingress-nginx-controller"', '"kube-prometheus-stack-prometheus-node-exporter"')
      .replaceAll('"shop"', '"customer-facing-production-services"'),
  ) as Answer,
  tries: KUBE.tries,
};
export const LONG_ATTACK: Scene = JSON.parse(
  JSON.stringify(ATTACK)
    .replaceAll('web-2', 'db-primary-eu-central-1a.internal.example-company.com')
    .replaceAll('relaxed_noyce', 'customer-facing-production-services-worker-1')
    .replaceAll('203.0.113.50', '2001:db8:85a3:1319:8a2e:370:7344:1f2e'),
) as Scene;

/** What Pro lists: two attacks that are over, told by their findings. */
const PAST_ITEMS = ATTACK_AFTER.answer.incident!.items;
/** Every time of the items, `days` earlier. */
const earlier = <T>(what: T, days: number): T =>
  JSON.parse(
    JSON.stringify(what).replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, (_, t: string) =>
      JSON.stringify(new Date(Date.parse(t) - days * 86_400_000).toISOString()),
    ),
  ) as T;
const pastOf = (items: Any[], days: number, endedAfter: number) => {
  const its = earlier(items, days) as { at: string; link: string }[];
  const began = its.flatMap((i) => (i.link === 'sign' ? [i.at] : [])).sort()[0]!;
  const later = (min: number) => new Date(Date.parse(began) + min * 60_000).toISOString();
  return {
    id: `p${days}`,
    beganAt: began,
    openedAt: later(1),
    endedAt: later(endedAfter),
    how: 'done',
    items: its,
    marks: {},
  };
};
const PAST = [
  pastOf(PAST_ITEMS, 9, 40),
  pastOf(
    GUESSED.answer.incident!.items.map((i) => ({ ...i, over: i.over ?? later(i, 6) })),
    21,
    1500,
  ),
];
function later(i: Any, min: number) {
  return new Date(Date.parse(i.at as string) + min * 60_000).toISOString();
}

/** Who reads the page: self-hosted without a licence, with Pro in it, or Cloud's Free plan. */
export type Edition = 'community' | 'pro' | 'cloud-free';
const PLAN_FREE = {
  plan: 'free',
  source: 'plan',
  betaUntil: null,
  proFeatures: false,
  limits: { clusters: 1, nodes: 3, users: 1, retentionDays: 3, applications: 10 },
  usage: { clusters: 1, nodes: 3, kubernetesNodes: 0, dockerHosts: 3, users: 1, applications: 0 },
  period: { from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z', p95: 3, peak: 3 },
  refusedNodes: 0,
  price: { currency: 'USD', perNodeMonth: 3, minimumMonth: 15 },
};

const CLOUD = {
  signup: true,
  signupMode: 'public',
  providers: { github: false, google: false },
  turnstileSiteKey: null,
  passwordMinLength: 10,
  verifyGraceDays: 7,
  supportEmail: 'support@watchlog.io',
  sampleUrl: 'https://demo.watchlog.io',
};

const HOURS = [
  410, 380, 402, 366, 420, 512, 640, 598, 560, 505, 460, 442, 470, 530, 610, 668, 702, 655, 580,
  540, 562, 640, 720, 318,
];

/** The CPU of the attacked machine: theirs from three minutes in until they were stopped. */
function cpuOf(answer: Answer, from: number, to: number) {
  const items = (answer.incident?.items ?? []) as {
    code: string;
    facts: Any;
    frozen?: string;
    over?: string;
  }[];
  const mines = items.find((i) => i.code === 'mining');
  const stopped = mines?.frozen ?? mines?.over;
  const start = Date.parse((mines?.facts.since as string) ?? answer.lookedAt) / 1000;
  const end = stopped ? Date.parse(stopped) / 1000 : Infinity;
  const points: [number, number][] = [];
  for (let t = Math.ceil(from / 15) * 15; t <= to; t += 15) {
    const calm = 0.21 + 0.05 * Math.sin(t / 47) + 0.03 * Math.sin(t / 13);
    points.push([t, t >= start + 20 && t < end ? 0.972 + 0.01 * Math.sin(t / 9) : calm]);
  }
  return { metric: 'cpu', unit: 'ratio', step: 15, series: [{ labels: {}, points }] };
}

export async function mockSecurity(
  page: Page,
  from: Scene,
  kind: 'server' | 'kubernetes',
  { edition = 'community', past = 0 }: { edition?: Edition; past?: number } = {},
): Promise<{ become: (scene: Scene) => void }> {
  let answer = { ...from.answer, past };
  let current = from;
  const runs = () => current.runs ?? runsOf(answer as unknown as Parameters<typeof runsOf>[0]);
  /** What was marked, with the page as it was before. */
  const marked: { id: string; finding: Finding; how: string }[] = [];
  const now = Date.parse(answer.lookedAt ?? '2027-01-05T15:22:06.000Z') + 20_000;
  const cluster = {
    id: '01a18f2a-22a8-7457-94af-5a66bca41e97',
    name: 'production',
    kind,
    status: 'active',
    nodeCount: 3,
    agentVersion: '1.34.0',
    firstSeenAt: '2026-11-01T00:00:00Z',
    lastSeenAt: new Date(now).toISOString(),
    createdAt: '2026-11-01T00:00:00Z',
    ingestFailure: null,
    updateAvailable: false,
  };
  await page.clock.install({ time: now });
  await page.route('**/api/v1/**', (route) => {
    const at = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const said = route.request().method() === 'POST' ? (route.request().postDataJSON() as Any) : {};
    const again = () => {
      const gone = new Set(marked.map((m) => m.finding.id));
      answer = {
        ...without(from, (f) => gone.has(f.id)),
        ours: from.answer.ours + marked.length,
        past,
      };
    };
    switch (at) {
      case '/setup':
        return json({
          required: false,
          demoMode: false,
          smtp: true,
          ...(edition === 'cloud-free' ? { cloud: true } : {}),
        });
      case '/auth/config':
        return json(CLOUD);
      case '/auth/account':
        return json({
          email: 'ada@example.com',
          emailVerified: true,
          verifyBy: null,
          restriction: null,
          password: true,
          mfa: { enabled: false, required: false, recoveryCodesLeft: 0 },
          identities: [],
        });
      case '/orgs':
        return json({
          orgs: [{ id: 'o1', name: 'Default', slug: 'default', role: 'owner', current: true }],
        });
      case '/plan':
        return json(PLAN_FREE);
      case '/license/summary':
        return json({
          pro: edition === 'pro',
          features: edition === 'pro' ? ['pro'] : [],
          banners: [],
        });
      case '/me':
        return json({
          user: {
            id: 'u1',
            email: 'ada@example.com',
            name: 'Ada',
            locale: 'en',
            theme: 'system',
            role: 'owner',
            org: { id: 'o1', name: 'Default', slug: 'default', plan: 'community' },
          },
        });
      case '/clusters':
        return json({ clusters: [cluster] });
      case '/security':
        return json(answer);
      case '/security/count':
        return json({ attacks: answer.incident ? 1 : 0 });
      case '/security/past':
        return edition === 'pro'
          ? json({ access: 'pro', days: 30, count: past, attacks: PAST.slice(0, past) })
          : json({ type: 'about:blank', title: 'Not Found', status: 404 }, 404);
      case '/security/incident/steps': {
        const marks = { ...answer.incident!.marks };
        if (said.done) marks[said.step as string] = { at: new Date(now).toISOString() };
        else delete marks[said.step as string];
        answer = { ...answer, incident: { ...answer.incident!, marks } };
        return route.fulfill({ status: 204 });
      }
      case '/security/incident/ours':
        answer = {
          ...without(from, (f) => f.attack !== undefined),
          incident: null,
          past,
          ours: 7,
        };
        return json({ ids: ['m1'] }, 201);
      case '/query/range':
        return json(cpuOf(answer, said.from as number, said.to as number));
      case '/security/visits':
        if (current.visits)
          return json({
            lanes: Object.entries(current.visits).map(([id, v]) => ({ id, ...v })),
            hours: HOURS,
          });
        return json({
          lanes: answer.lanes.flatMap((l) =>
            l.state === 'web'
              ? [{ id: l.id, public: 38, private: 4 }]
              : l.state === 'fix'
                ? [{ id: l.id, public: 5, private: 1 }]
                : [],
          ),
          hours: HOURS,
        });
      case '/security/tries':
        return json(current.tries);
      case '/security/ours': {
        if (route.request().method() === 'GET')
          return json({
            total: marked.length,
            items: marked.map(({ id, finding, how }) => ({
              id,
              code: finding.code,
              level: finding.level,
              facts: finding.facts,
              how,
              at: new Date(now).toISOString(),
              by: 'Ada Admin',
            })),
          });
        const ids = said.findings as string[];
        const found = from.answer.findings.filter((f) => ids.includes(f.id));
        const got = found.map((finding) => ({ id: `m-${finding.id}`, finding, how: 'ours' }));
        marked.push(...got);
        again();
        return json({ ids: got.map((g) => g.id) }, 201);
      }
      case '/security/ours/undo': {
        const ids = said.ids as string[];
        marked.splice(0, marked.length, ...marked.filter((m) => !ids.includes(m.id)));
        again();
        return route.fulfill({ status: 204 });
      }
      case '/applications':
        return json({ applications: [] });
      case '/security/containers':
        return json(runs().containers);
      case `/clusters/${cluster.id}/pods`:
        return json({ pods: runs().pods, systemNamespaces: ['kube-system'] });
      case `/clusters/${cluster.id}/servers`:
        return json({ servers: [], totals: {}, workloads: [] });
      case `/clusters/${cluster.id}/docker/containers`:
        return json({ containers: runs().docker, range: 300, step: 15 });
      case `/clusters/${cluster.id}/service-map`:
        return json(runs().map);
      default:
        return json({ type: 'about:blank', title: 'Not Found', status: 404 }, 404);
    }
  });
  return {
    /** What the agent sees from now on. */
    become: (scene) => {
      current = scene;
      answer = { ...scene.answer, past };
    },
  };
}
