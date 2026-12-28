// SPDX-License-Identifier: AGPL-3.0-only
// The Security page's data (SPEC §4.20): the answers the real backend gave to the lab's reports
// (test/fixtures/security), with visitors on their ports. The whole API is answered from here,
// so the page needs no backend.
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

type Any = Record<string, unknown>;
type Answer = Any & {
  lookedAt: string;
  findings: Any[];
  lanes: { id: string; state: string }[];
  checks: { state: string }[];
};
const read = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../../test/fixtures/security/${name}.json`, import.meta.url), 'utf8'),
  ) as Answer;

export const FLEET = read('servers');
export const KUBE = read('kubernetes');
export const MIXED = read('mixed');
export const OLD = read('old');
/** Nothing to fix, and everything could be looked at. */
export const CALM: Answer = {
  ...FLEET,
  findings: [],
  lanes: FLEET.lanes.filter((l) => l.state !== 'fix' && l.state !== 'new'),
  checks: FLEET.checks.map((c) => ({ ...c, state: c.state === 'found' ? 'fine' : c.state })),
};
/** Names as long as real ones get. */
export const LONG: Answer = JSON.parse(
  JSON.stringify(KUBE)
    .replaceAll('"demo-worker"', '"ip-10-0-12-34.eu-central-1.compute.internal"')
    .replaceAll('"demo-control-plane"', '"ip-10-0-98-200.eu-central-1.compute.internal"')
    .replaceAll('"ingress-nginx-controller"', '"kube-prometheus-stack-prometheus-node-exporter"')
    .replaceAll('"shop"', '"customer-facing-production-services"'),
) as Answer;

const HOURS = [
  410, 380, 402, 366, 420, 512, 640, 598, 560, 505, 460, 442, 470, 530, 610, 668, 702, 655, 580,
  540, 562, 640, 720, 318,
];

export async function mockSecurity(page: Page, answer: Answer, kind: 'server' | 'kubernetes') {
  const now = Date.parse(answer.lookedAt ?? '2027-01-05T15:22:06.000Z') + 20_000;
  const cluster = {
    id: '01a18f2a-22a8-7457-94af-5a66bca41e97',
    name: 'production',
    kind,
    status: 'active',
    nodeCount: 3,
    agentVersion: '1.32.0',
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
      case '/applications':
        return json({ applications: [] });
      default:
        return json({ type: 'about:blank', title: 'Not Found', status: 404 }, 404);
    }
  });
}
