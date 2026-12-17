// SPDX-License-Identifier: AGPL-3.0-only
// A Cloud app with Uptime and the Cloud admin's internal API, for the measurement tests
// (ADR-296): staff act through the internal API as the panel does; the report and the claim
// page through the app. The clock is injected; DNS (the target's and the claim's TXT record)
// never leaves the test.
import { sql } from 'kysely';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Config } from '../../src/config.js';
import type { TxtLookup } from '../../src/modules/measurements/claim.js';
import { STAFF_HEADER } from '../../src/modules/internal/admin.js';
import { buildInternalApp } from '../../src/modules/internal/app.js';
import { closeTestContext, createTestContext, TEST_VM_URL, type TestContext } from '../helpers.js';
import { TEST_SMTP_URL } from './mock-providers.js';

export const PUBLIC_URL = 'https://cloud.watchlog.test';
export const STAFF = 'grace@watchlog.test';
const TOKEN = 'a'.repeat(48);
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export const CLOUD: Partial<Config> = {
  edition: 'cloud',
  cookieSecure: 'always',
  publicUrl: PUBLIC_URL,
  ingestUrl: 'https://ingest.watchlog.example',
  smtp: { url: TEST_SMTP_URL, from: 'WatchLog <alerts@watchlog.test>' },
  accounts: {
    turnstile: {},
    supportEmail: 'support@watchlog.io',
    sampleUrl: 'https://demo.watchlog.io',
  },
  uptime: { enabled: true, deny: [], proberPlace: 'Germany', measurementsMax: 50 },
};

export interface World {
  ctx: TestContext;
  internal: FastifyInstance;
  /** The injected clock: move it with `clock.now = …`. */
  clock: { now: number };
  /** The TXT records the claim's lookup finds: name → values; `dnsDown`: no resolver answers. */
  txt: Map<string, string[]>;
  dns: { down: boolean };
  staff(method: string, url: string, body?: object): Promise<LightMyRequestResponse>;
  /** Starts a measurement through the admin API; its id and its report's token. */
  start(body: Record<string, unknown>): Promise<{ id: string; token: string; domain: string }>;
  close(): Promise<void>;
}

export async function measurementWorld(
  overrides: Partial<Config> = {},
  start = Date.now(),
): Promise<World> {
  const clock = { now: start };
  const txt = new Map<string, string[]>();
  const dns = { down: false };
  const lookup: TxtLookup = async (name) =>
    dns.down ? { answered: false, records: [] } : { answered: true, records: txt.get(name) ?? [] };
  const ctx = await createTestContext(
    { ...CLOUD, ...overrides, uptime: { ...CLOUD.uptime!, ...(overrides.uptime ?? {}) } },
    {
      now: () => clock.now,
      resolve: async () => [{ address: '93.184.215.14', family: 4 }],
      txtLookup: lookup,
    },
  );
  // Not under orgs: the domains' lists and the opt-out list outlive createTestContext.
  await sql`TRUNCATE measurement_domains CASCADE`.execute(ctx.db);
  await sql`DELETE FROM uptime_blocked_hosts WHERE host LIKE '%.example'`.execute(ctx.db);
  // The prober's gaps are the installation's; none here, so stretches count as they are.
  await sql`DELETE FROM uptime_prober_gaps`.execute(ctx.db);
  const internal = await buildInternalApp(
    { token: 'b'.repeat(48), adminToken: TOKEN, host: '127.0.0.1', port: 0 },
    {
      systemDb: ctx.db,
      entitlements: ctx.app.entitlements!,
      measurements: ctx.app.measurements,
      logLevel: 'silent',
      now: () => clock.now,
    },
  );
  await internal.ready();
  const staff = (method: string, url: string, body?: object) =>
    internal.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${TOKEN}`, [STAFF_HEADER]: STAFF },
      ...(body ? { payload: body } : {}),
    });
  return {
    ctx,
    internal,
    clock,
    txt,
    dns,
    staff,
    async start(body) {
      const res = await staff('POST', '/internal/admin/measurements', body);
      if (res.statusCode !== 201) throw new Error(`start: ${res.statusCode} ${res.body}`);
      const m = res.json() as { id: string; domain: string };
      const link = await staff('POST', `/internal/admin/measurements/${m.id}/link`, {
        why: 'copy',
      });
      const url = (link.json() as { url: string }).url;
      return { id: m.id, domain: m.domain, token: url.split('/measurement/')[1]! };
    },
    async close() {
      await internal.close();
      await sql`TRUNCATE measurement_domains CASCADE`.execute(ctx.db);
      await sql`DELETE FROM uptime_blocked_hosts WHERE host LIKE '%.example'`.execute(ctx.db);
      await closeTestContext(ctx);
    },
  };
}

/**
 * Checks straight into VictoriaMetrics, as the engine writes them (cluster_id: the org). With
 * `repeat`, a failed check is tried again 30 s later, as the checker does: one more sample,
 * answered unless `failed` says otherwise for its time.
 */
export async function writeChecks(
  orgId: string,
  monitorId: string,
  from: number,
  to: number,
  everyMs: number,
  failed: (t: number) => boolean = () => false,
  repeat = false,
): Promise<{ checks: number; answered: number; samples: number }> {
  const lines: string[] = [];
  const l = `{monitor_id="${monitorId}",cluster_id="${orgId}"}`;
  let checks = 0;
  let answered = 0;
  let samples = 0;
  const sample = (t: number) => {
    const bad = failed(t);
    samples++;
    lines.push(`watchlog_uptime_up${l} ${bad ? 0 : 1} ${t}`);
    if (!bad) lines.push(`watchlog_uptime_response_no_dns_ms${l} ${180 + (t % 7) * 3} ${t}`);
    return bad;
  };
  for (let t = from; t <= to; t += everyMs) {
    checks++;
    const bad = sample(t);
    if (!bad) answered++;
    if (bad && repeat && t + 30_000 <= to) sample(t + 30_000);
  }
  for (let i = 0; i < lines.length; i += 5000) {
    const r = await fetch(`${TEST_VM_URL}/api/v1/import/prometheus`, {
      method: 'POST',
      body: lines.slice(i, i + 5000).join('\n'),
    });
    if (!r.ok) throw new Error(`import: ${r.status}`);
  }
  await fetch(`${TEST_VM_URL}/internal/force_flush`);
  return { checks, answered, samples };
}
