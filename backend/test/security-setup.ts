// SPDX-License-Identifier: AGPL-3.0-only
// A cluster or fleet for the integration tests of Security: its agents' reports and heartbeats,
// the worker's round at a time of the test's choice, and the page.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { sql } from 'kysely';
import { expect } from 'vitest';
import { ensureDefaultRules } from '../src/modules/alerts/rules.js';
import { judgeCluster } from '../src/modules/security/task.js';
import { listsSource } from '../src/modules/security/lists/current.js';
import { DEFAULT_SYSTEM_NAMESPACES } from '../src/modules/settings/service.js';
import { createTestContext, setupAdmin } from './helpers.js';

export const MIN = 60_000;
export const DAY = 86_400_000;
type Report = Record<string, unknown> & { node: string };
export const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/security/${name}.json`, import.meta.url), 'utf8'),
  ) as Report;

export async function setup(
  kind: 'server' | 'kubernetes',
  {
    learningDays = 7,
    now,
    ...options
  }: { learningDays?: number; now?: () => number } & Parameters<typeof createTestContext>[0] = {},
) {
  const ctx = await createTestContext(options, now ? { now } : {});
  const { app, db } = ctx;
  const cookie = await setupAdmin(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/clusters',
    cookies: { wl_session: cookie },
    payload: { name: 'one', kind },
  });
  const id = created.json().cluster.id as string;
  const token = created.json().token.value as string;
  const headers = (agent: string) => ({
    authorization: `Bearer ${token}`,
    'x-watchlog-agent': agent,
  });
  const post = async (body: object, agent = 'web-1') => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/v1/objects',
      headers: {
        ...headers(agent),
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      },
      payload: gzipSync(JSON.stringify(body)),
    });
    return res.statusCode;
  };
  const beat = async (node: string, mode: string, version = '1.32.0', capabilities = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: '/ingest/v1/heartbeat',
      headers: headers(node),
      payload: { agent_version: version, mode, node, capabilities, series: 1 },
    });
    expect(res.statusCode).toBe(200);
  };
  const cluster = await db
    .selectFrom('clusters')
    .select(['id', 'org_id', 'kind'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  // The worker makes them in its first round.
  await ensureDefaultRules(db, cluster.org_id);
  const deps = {
    db,
    lists: listsSource(db),
    namespaces: async () => ({ system: DEFAULT_SYSTEM_NAMESPACES, watchlog: true }),
    learningDays,
    orgs: async () => [cluster.org_id],
    log: { warn: (o: object, m: string) => expect.fail(`${m} ${JSON.stringify(o)}`) },
  };
  /** A round `later` ms from now, with every agent and report as fresh as now. */
  const round = async (later = 0) => {
    if (later) {
      const at = new Date(Date.now() + later);
      await db.updateTable('agent_instances').set({ last_seen_at: at }).execute();
      await db.updateTable('clusters').set({ last_seen_at: at }).execute();
      await db.updateTable('security_reports').set({ received_at: at }).execute();
      await db.updateTable('security_tries').set({ received_at: at }).execute();
    }
    return judgeCluster(deps, cluster, new Date(Date.now() + later + 1));
  };
  const page = async (url = '/security', cluster = id) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1${url}?cluster=${cluster}`,
      cookies: { wl_session: cookie },
    });
    return { status: res.statusCode, body: res.json() };
  };
  const found = async () =>
    (await page()).body.findings.map((f: { code: string }) => f.code).sort() as string[];
  /** As if everything here had begun so many days earlier. */
  const age = async (days: number) => {
    const by = sql`${days} * interval '1 day'`;
    await sql`UPDATE security_state SET started_at = started_at - ${by},
              logins_at = logins_at - ${by}, changes_at = changes_at - ${by},
              programs_at = programs_at - ${by}`.execute(db);
    await sql`UPDATE security_reports SET first_at = first_at - ${by},
              logins_at = logins_at - ${by}, changes_at = changes_at - ${by},
              programs_at = programs_at - ${by}`.execute(db);
    await sql`UPDATE security_seen SET first_seen = first_seen - ${by}, last_seen = last_seen - ${by},
              known_at = known_at - ${by}`.execute(db);
    await sql`UPDATE security_findings SET first_seen = first_seen - ${by}`.execute(db);
  };
  /** What a member sends to the API. */
  const send = async (url: string, payload: object, as = cookie) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1${url}`,
      cookies: { wl_session: as },
      payload,
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
  return {
    ctx,
    cookie,
    id,
    cluster,
    token,
    headers,
    post,
    beat,
    round,
    page,
    found,
    age,
    send,
    deps,
  };
}
