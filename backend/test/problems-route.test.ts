// SPDX-License-Identifier: AGPL-3.0-only
// GET /api/v1/problems: one cluster's or fleet's problems alone, for the Problems page and the
// sidebar's count. On a Kubernetes cluster (the kind fixtures and an alert) and a Server fleet
// (a systemd service's alert, a process group's alert and a restarting container: the three
// sources, ADR-207), its `problems` is the overview's `problems` at the same moment, cause
// fields included; `causes=0` and the no-cause header leave every cause field out; another
// org's cluster is 404 and a signed-out call 401. The cause fields the page draws: a likely
// cause's chain, headline, subject and checks as GET /causes gives them, a possible one's
// where-it-starts kind.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../src/lib/ids.js';
import { explain, type CausesAnswer } from '../src/modules/causes/engine.js';
import { CausesService, problemSubject } from '../src/modules/causes/likely.js';
import type { ClusterRef } from '../src/modules/causes/resolve.js';
import { formatSubject, parseSubject, type Subject } from '../src/modules/causes/subject.js';
import {
  closeTestContext,
  createTestContext,
  createUserSession,
  setupAdmin,
  type TestContext,
} from './helpers.js';
import { insertRule } from './support/alerts.js';
import {
  BEFORE_SLICE_4,
  beforeSlice4,
  recording,
  replay,
  type RecordingName,
} from './support/causes.js';
import { container, dockerFleet, kindCluster } from './support/mcp-fixtures.js';

let ctx: TestContext | undefined;
afterEach(async () => {
  vi.useRealTimers();
  if (ctx) await closeTestContext(ctx);
  ctx = undefined;
});

const CAUSE_FIELDS = [
  'causeState',
  'likelyCause',
  'possibleCauses',
  'causeChain',
  'causeHeadline',
  'causeAbout',
  'causeChecked',
];

interface Item {
  id: string;
  source: string;
  title: string;
  alertId: string | null;
  object: { kind: string; namespace: string | null; name: string } | null;
  causeState?: string;
  likelyCause?: Record<string, unknown>;
  possibleCauses?: { where?: { kind?: string; name: string; code: string } }[];
  causeChain?: { object: { kind: string; name: string }; next: string | null }[];
  causeHeadline?: { code: string; facts: Record<string, unknown> };
  causeAbout?: { kind: string; ref: string };
  causeChecked?: number;
}

async function recorded(name: RecordingName): Promise<CausesAnswer> {
  const rec = recording(name);
  const reader = replay(rec, undefined, beforeSlice4(rec) ? BEFORE_SLICE_4 : undefined);
  return explain(reader, rec.cluster, parseSubject(rec.subject), { now: rec.now });
}

/** Recorded answers made possible or none, for problems with no likely cause. */
function demoted(a: CausesAnswer, state: 'possible' | 'none'): CausesAnswer {
  return state === 'none'
    ? { ...a, state, headline: { code: 'none_found', facts: { n: 6 } }, causes: [] }
    : {
        ...a,
        state,
        headline: { code: 'possible', facts: { n: 2 } },
        causes: a.causes.map((c) => ({ ...c, strength: 'possible' as const })),
      };
}

/**
 * A backend whose probable causes come from recorded answers, never late: on both platforms
 * an alert is likely; a Kubernetes pod is possible and a Docker container has none.
 */
async function seeded() {
  const answers = {
    kubernetes: {
      alert: await recorded('kube-dependency-down'),
      other: demoted(await recorded('kube-cpu-throttle'), 'possible'),
    },
    server: {
      alert: await recorded('docker-dependency-down'),
      other: demoted(await recorded('docker-host-silent'), 'none'),
    },
  };
  const asked: string[] = [];
  const fake = async (_r: unknown, c: ClusterRef, s: Subject) => {
    asked.push(`${c.kind} ${formatSubject(s)}`);
    return answers[c.kind][s.kind === 'alert' ? 'alert' : 'other'];
  };
  ctx = await createTestContext(
    {},
    { causes: new CausesService({ explainFn: fake as unknown as typeof explain }) },
  );
  const cookie = await setupAdmin(ctx.app);
  const kube = await kindCluster(ctx, cookie);
  const fleet = await dockerFleet(ctx, cookie, {
    'docker-01': [
      container('a', 'shop-web-1', { compose_service: 'web' }),
      // A container problem with no alert: restarting.
      container('b', 'shop-api-1', {
        compose_service: 'api',
        state: 'restarting',
        exit_code: 1,
        restart_count: 6,
        restarting: true,
      }),
    ],
  });
  const org = await ctx.db.selectFrom('orgs').select('id').executeTakeFirstOrThrow();
  return { cookie, kube, fleet, orgId: org.id, answers, asked };
}

async function alert(
  orgId: string,
  clusterId: string,
  ruleKey: string,
  labels: Record<string, string>,
) {
  const ruleId = await insertRule(ctx!.db, orgId, { rule_key: ruleKey, name: ruleKey });
  const id = newId();
  const at = new Date(Date.now() - 5 * 60_000);
  await ctx!.db
    .insertInto('alert_states')
    .values({
      id,
      org_id: orgId,
      rule_id: ruleId,
      cluster_id: clusterId,
      fingerprint: `f-${id}`,
      state: 'firing',
      severity: 'critical',
      labels: JSON.stringify(labels),
      started_at: at,
      fired_at: at,
    })
    .execute();
  return id;
}

const read = (cookie: string | null, url: string, headers: Record<string, string> = {}) =>
  ctx!.app.inject({
    method: 'GET',
    url: `/api/v1${url}`,
    ...(cookie ? { cookies: { wl_session: cookie } } : {}),
    headers,
  });

/** The overview's problems and GET /problems's, read at one frozen moment. */
async function both(cookie: string, clusterId: string, query = '') {
  // Problem texts and states read the clock: both answers see the same moment.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date());
  const ov = await read(cookie, `/clusters/${clusterId}/overview`);
  const pr = await read(cookie, `/problems?cluster=${clusterId}${query}`);
  vi.useRealTimers();
  expect(ov.statusCode, ov.body).toBe(200);
  expect(pr.statusCode, pr.body).toBe(200);
  return { overview: ov.json(), problems: pr.json() };
}

const withoutCauses = (items: Item[]) =>
  items.map((p) =>
    Object.fromEntries(Object.entries(p).filter(([k]) => !CAUSE_FIELDS.includes(k))),
  );

describe('GET /problems', () => {
  it('Kubernetes: the overview’s problems, causes included; causes=0 and the header carry none', async () => {
    const { cookie, kube, orgId, asked } = await seeded();
    const alertId = await alert(orgId, kube.id, 'network.connections.failed', {
      namespace: 'causes-e2e',
      workload: 'web',
      workload_kind: 'Deployment',
      dst_kind: 'workload',
      dst_namespace: 'causes-e2e',
      dst_workload: 'api',
    });
    // The sidebar's count first: no cause is worked out at all.
    const count = await read(cookie, `/problems?cluster=${kube.id}&causes=0`);
    expect(count.statusCode, count.body).toBe(200);
    expect(asked).toEqual([]);
    const { overview, problems } = await both(cookie, kube.id);
    expect(problems.cluster).toEqual({ id: kube.id, name: 'kind', kind: 'kubernetes' });
    expect(problems.problems).toEqual(overview.problems);
    const items = problems.problems.items as Item[];
    // The alert and the kind fixture's failing pods, worked out, on the overview too.
    const ovAlert = (overview.problems.items as Item[]).find((p) => p.alertId === alertId)!;
    expect(ovAlert.causeState).toBe('likely');
    expect(ovAlert.causeChain?.length).toBeGreaterThan(0);
    expect(ovAlert.causeHeadline).toEqual(expect.objectContaining({ code: expect.any(String) }));
    expect(ovAlert.causeAbout).toEqual(expect.objectContaining({ kind: 'workload' }));
    expect(ovAlert.causeChecked).toEqual(expect.any(Number));
    expect(items.find((p) => p.alertId === alertId)?.causeState).toBe('likely');
    const pods = items.filter((p) => p.object?.kind === 'Pod');
    expect(pods.map((p) => p.object!.name)).toEqual(expect.arrayContaining(['crashloop']));
    for (const p of pods) {
      expect(p.causeState).toBe('possible');
      expect(p.possibleCauses![0]!.where!.kind).toEqual(expect.any(String));
    }
    // Nodes are no subject: no cause fields.
    for (const p of items.filter((x) => x.object?.kind === 'Node'))
      for (const k of CAUSE_FIELDS) expect(p, k).not.toHaveProperty(k);

    // The sidebar's count: no cause work, no cause field; the same list otherwise.
    const light = await both(cookie, kube.id, '&causes=0');
    for (const p of light.problems.problems.items as Item[])
      for (const k of CAUSE_FIELDS) expect(p, k).not.toHaveProperty(k);
    expect(light.problems.problems.items).toEqual(
      withoutCauses(light.overview.problems.items as Item[]),
    );
    expect({ ...light.problems.problems, items: [] }).toEqual({
      ...light.overview.problems,
      items: [],
    });
    const header = await read(cookie, `/problems?cluster=${kube.id}`, {
      'x-watchlog-no-cause': '1',
    });
    for (const p of header.json().problems.items as Item[])
      for (const k of CAUSE_FIELDS) expect(p, k).not.toHaveProperty(k);
  });

  it('Server fleet: a service, a process group and a container, as the overview lists them', async () => {
    const { cookie, fleet, orgId } = await seeded();
    const unit = await alert(orgId, fleet.id, 'server.unit.failed', {
      node: 'docker-01',
      unit: 'backup.service',
    });
    const group = await alert(orgId, fleet.id, 'server.process.crashloop', {
      node: 'docker-01',
      group: 'php-fpm: shop',
    });
    const { overview, problems } = await both(cookie, fleet.id);
    expect(problems.cluster).toEqual({ id: fleet.id, name: 'fleet', kind: 'server' });
    expect(problems.problems).toEqual(overview.problems);
    const items = problems.problems.items as Item[];
    expect(items.find((p) => p.alertId === unit)?.title).toBe('backup.service failed on docker-01');
    expect(items.find((p) => p.alertId === group)?.title).toBe(
      'php-fpm: shop is crash-looping on docker-01',
    );
    const ctr = items.find((p) => p.object?.kind === 'Container');
    expect(ctr?.object).toEqual({ kind: 'Container', namespace: 'docker-01', name: 'shop-api-1' });
    expect(problems.problems.critical + problems.problems.warning).toBe(items.length);
    // Alerts are likely; the container's answer is none: its headline and checks, no chain.
    expect(items.find((p) => p.alertId === unit)?.causeState).toBe('likely');
    expect(ctr?.causeState).toBe('none');
    expect(ctr?.causeHeadline).toEqual({ code: 'none_found', facts: { n: 6 } });
    expect(ctr?.causeChecked).toEqual(expect.any(Number));
    expect(ctr).not.toHaveProperty('causeChain');
    expect(ctr).not.toHaveProperty('possibleCauses');

    const light = await both(cookie, fleet.id, '&causes=0');
    expect(light.problems.problems.items).toEqual(
      withoutCauses(light.overview.problems.items as Item[]),
    );
    expect((light.problems.problems.items as Item[]).length).toBe(3);
  });

  it('needs a session, a uuid and a cluster of the caller’s org', async () => {
    const { cookie, kube, fleet } = await seeded();
    expect((await read(null, `/problems?cluster=${kube.id}`)).statusCode).toBe(401);
    expect((await read(cookie, '/problems?cluster=not-a-uuid')).statusCode).toBe(400);
    expect((await read(cookie, '/problems')).statusCode).toBe(400);
    expect((await read(cookie, `/problems?cluster=${kube.id}&causes=2`)).statusCode).toBe(400);
    const other = await createUserSession(ctx!.db, { role: 'owner' });
    for (const id of [kube.id, fleet.id]) {
      const res = await read(other.cookie, `/problems?cluster=${id}&causes=0`);
      expect(res.statusCode).toBe(404);
      expect(res.json().detail).toBe('Cluster not found');
    }
  });
});

describe('the Problems page’s cause fields', () => {
  it('a likely cause: its chain, headline, subject and checks, as GET /causes has them', async () => {
    const { cookie, kube, fleet, orgId, answers } = await seeded();
    const ka = await alert(orgId, kube.id, 'network.connections.failed', {
      namespace: 'causes-e2e',
      workload: 'web',
      workload_kind: 'Deployment',
      dst_kind: 'workload',
      dst_namespace: 'causes-e2e',
      dst_workload: 'api',
    });
    const da = await alert(orgId, fleet.id, 'docker.container.unhealthy', {
      container: 'shop-web-1',
      node: 'docker-01',
    });
    for (const [cluster, alertId, answer] of [
      [kube.id, ka, answers.kubernetes.alert],
      [fleet.id, da, answers.server.alert],
    ] as const) {
      const items = (await read(cookie, `/problems?cluster=${cluster}`)).json().problems
        .items as Item[];
      const p = items.find((x) => x.alertId === alertId)!;
      const full = (
        await read(cookie, `/causes?cluster=${cluster}&subject=alert:${alertId}`)
      ).json();
      const top = full.causes.find((c: { strength: string }) => c.strength === 'likely');
      expect(p.causeState).toBe('likely');
      expect(p.likelyCause).toMatchObject({ rule: top.rule, code: top.code });
      expect(p.causeChain).toEqual(top.chain);
      expect(p.causeChain!.length).toBeGreaterThan(1);
      expect(p.causeChain!.length).toBeLessThanOrEqual(3);
      // The symptom first, where it starts last.
      expect(p.causeChain!.at(-1)!.next).toBeNull();
      expect(p.causeChain!.at(-1)!.object.name).toBe(top.chain.at(-1).object.name);
      expect(p.causeHeadline).toEqual(full.headline);
      expect(p.causeAbout).toEqual(full.subject);
      expect(p.causeAbout).toMatchObject({ kind: answer.subject.kind, ref: answer.subject.ref });
      const applied = (full.checks as { result: string }[]).filter(
        (c) => c.result !== 'not_applicable',
      ).length;
      expect(p.causeChecked).toBe(applied);
      expect(p.causeChecked).toBeGreaterThan(0);
      expect(p).not.toHaveProperty('possibleCauses');
    }
  });

  it("a possible cause: where it starts names its object's kind", async () => {
    const { cookie, kube, answers } = await seeded();
    const items = (await read(cookie, `/problems?cluster=${kube.id}`)).json().problems
      .items as Item[];
    const p = items.find((x) => x.object?.kind === 'Pod' && x.object.name === 'crashloop')!;
    const subject = formatSubject(problemSubject(p, 'kubernetes')!);
    const full = (await read(cookie, `/causes?cluster=${kube.id}&subject=${subject}`)).json();
    expect(p.causeState).toBe('possible');
    expect(p).not.toHaveProperty('likelyCause');
    expect(p).not.toHaveProperty('causeChain');
    expect(p.causeHeadline).toEqual(full.headline);
    expect(p.causeAbout).toEqual(full.subject);
    const first = answers.kubernetes.other.causes[0]!;
    const last = first.chain.at(-1)!;
    expect(p.possibleCauses![0]!.where).toEqual({
      code: last.code,
      facts: last.facts,
      name: last.object.name,
      kind: last.object.kind,
      // A pod names the workload that owns it, for the row's words (ADR-286).
      ...(last.object.workload ? { workload: last.object.workload } : {}),
    });
    expect(p.possibleCauses![0]!.where!.kind).toBe(full.causes[0].chain.at(-1).object.kind);
  });
});
