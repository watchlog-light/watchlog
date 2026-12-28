// SPDX-License-Identifier: AGPL-3.0-only
// The Security page's data (SPEC §4.20): answers the real backend gave (test/fixtures/security),
// with visitors on their ports and the tries at SSH. The whole API is answered from here, so the
// page needs no backend; "Yes, it's ours" is remembered until the next page.
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

type Any = Record<string, unknown>;
type Finding = Any & { id: string; code: string; level: string; facts: Any };
type Check = Any & { code: string; state: string };
type Answer = Any & {
  lookedAt: string;
  findings: Finding[];
  lanes: (Any & { id: string; state: string })[];
  checks: Check[];
  ours: number;
};
type Tries = Any & { total: number; sure: boolean };
export interface Scene {
  answer: Answer;
  tries: Tries;
}
const file = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../../test/fixtures/security/${name}.json`, import.meta.url), 'utf8'),
  ) as unknown;
/** One answer, with the tries that belong to it. */
const scene = (name: string, tries = `${name}-tries`): Scene => ({
  answer: file(name) as Answer,
  tries: file(tries) as Tries,
});
const NONE: Tries = { hours: Array(24).fill(0), total: 0, sure: true, nodes: [], latest: [] };

/** Three servers: a key and a login that wait for an answer, and doors to close. */
export const FLEET = scene('servers');
/** The same servers after somebody got in. */
export const SIGNS = scene('signs');
export const KUBE = scene('kubernetes');
export const MIXED = scene('mixed');
/** Agents of 1.32 only: they don't look at logins and changes. */
export const BEFORE: Scene = { answer: file('before') as Answer, tries: NONE };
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
export const LONG_SIGNS: Scene = JSON.parse(
  JSON.stringify(SIGNS)
    .replaceAll('"web-1"', '"db-primary-eu-central-1a.internal.example-company.com"')
    .replaceAll('"deploy"', '"svc_continuous_deployment_prod"')
    .replaceAll('"203.0.113.41"', '"2001:db8:85a3:1319:8a2e:370:7344:1f2e"'),
) as Scene;

const HOURS = [
  410, 380, 402, 366, 420, 512, 640, 598, 560, 505, 460, 442, 470, 530, 610, 668, 702, 655, 580,
  540, 562, 640, 720, 318,
];

export async function mockSecurity(page: Page, from: Scene, kind: 'server' | 'kubernetes') {
  let { answer } = from;
  /** What was marked, with the page as it was before. */
  const marked: { id: string; finding: Finding; how: string }[] = [];
  const now = Date.parse(answer.lookedAt ?? '2027-01-05T15:22:06.000Z') + 20_000;
  const cluster = {
    id: '01a18f2a-22a8-7457-94af-5a66bca41e97',
    name: 'production',
    kind,
    status: 'active',
    nodeCount: 3,
    agentVersion: '1.33.0',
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
      answer = { ...without(from, (f) => gone.has(f.id)), ours: from.answer.ours + marked.length };
    };
    switch (at) {
      case '/setup':
        return json({ needsSetup: false, setupRequired: false });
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
      case '/security/visits':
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
        return json(from.tries);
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
      default:
        return json({ type: 'about:blank', title: 'Not Found', status: 404 }, 404);
    }
  });
}
