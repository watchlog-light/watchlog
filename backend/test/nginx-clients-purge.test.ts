// SPDX-License-Identifier: AGPL-3.0-only
// Nginx client addresses are kept 24 hours (ADR-251): the hourly purge's selector, and its
// deletion in both VictoriaMetrics tiers, across every org (no cluster_id).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TieredVictoriaClient } from '../src/lib/victoria-tiers.js';
import { VictoriaQueryClient } from '../src/lib/victoria.js';
import {
  nginxClientsPurgeMatcher,
  purgeNginxClients,
} from '../src/modules/settings/nginx-clients-purge.js';

const HOUR = 3_600_000;
const log = { warn: vi.fn() };

afterEach(() => {
  vi.unstubAllGlobals();
  log.warn.mockReset();
});

describe('the purge selector', () => {
  it('keeps the next hour, the current one and the 24 before it, and deletes every other hour', () => {
    const now = 490_000 * HOUR + 1_234_567; // inside hour 490000
    const m = nginxClientsPurgeMatcher(now);
    expect(m).toBe(
      `{__name__=~"watchlog_nginx_client_.+|watchlog_nginx_clients_seen",hour!="",hour!~"${Array.from(
        { length: 26 },
        (_, i) => 490_001 - i,
      ).join('|')}"}`,
    );
    const kept = /hour!~"([^"]+)"/.exec(m)![1]!.split('|');
    expect(kept).toHaveLength(26);
    expect(kept[0]).toBe('490001');
    expect(kept[1]).toBe('490000');
    expect(kept.at(-1)).toBe('489976');
    expect(m).not.toContain('cluster_id');
  });

  it('moves with the hour', () => {
    expect(nginxClientsPurgeMatcher(500_000 * HOUR - 1)).toMatch(
      /hour!~"500000\|499999\|.*\|499975"}$/,
    );
    expect(nginxClientsPurgeMatcher(500_000 * HOUR)).toMatch(
      /hour!~"500001\|500000\|.*\|499976"}$/,
    );
  });
});

describe('the purge task', () => {
  it('deletes with the selector, and a failure is logged, not thrown', async () => {
    const now = 490_000 * HOUR;
    const victoria = { deleteMatchingEverywhere: vi.fn(async () => {}) };
    expect(await purgeNginxClients({ victoria, log }, now)).toBe(true);
    expect(victoria.deleteMatchingEverywhere).toHaveBeenCalledWith(nginxClientsPurgeMatcher(now));

    victoria.deleteMatchingEverywhere.mockRejectedValueOnce(new Error('down'));
    expect(await purgeNginxClients({ victoria, log }, now)).toBe(false);
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('calls delete_series in both tiers, without a cluster label', async () => {
    const calls: { url: URL; method: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: URL | string, init?: RequestInit) => {
        calls.push({ url: new URL(String(u)), method: init?.method ?? 'GET' });
        return new Response(null, { status: 204 });
      }),
    );
    const client = new TieredVictoriaClient(
      { '3d': 'http://vm-3d:8428', '30d': 'http://vm-30d:8428' },
      async () => ({ current: '30d', previous: null }),
      log,
    );
    const now = 490_000 * HOUR;
    expect(await purgeNginxClients({ victoria: client, log }, now)).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url.host}${c.url.pathname}`).sort()).toEqual([
      'POST vm-30d:8428/api/v1/admin/tsdb/delete_series',
      'POST vm-3d:8428/api/v1/admin/tsdb/delete_series',
    ]);
    for (const c of calls) {
      expect(c.url.searchParams.get('match[]')).toBe(nginxClientsPurgeMatcher(now));
      expect(c.url.searchParams.has('extra_label')).toBe(false);
      expect(c.url.searchParams.has('extra_filters[]')).toBe(false);
    }
  });

  it('tries the other tier when one fails, and reports the failure', async () => {
    const hosts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (u: URL | string) => {
        const url = new URL(String(u));
        hosts.push(url.host);
        return url.host === 'vm-3d:8428'
          ? new Response('boom', { status: 500 })
          : new Response(null, { status: 204 });
      }),
    );
    const client = new TieredVictoriaClient(
      { '3d': 'http://vm-3d:8428', '30d': 'http://vm-30d:8428' },
      async () => null,
      log,
    );
    expect(await purgeNginxClients({ victoria: client, log }, 490_000 * HOUR)).toBe(false);
    expect(hosts.sort()).toEqual(['vm-30d:8428', 'vm-3d:8428']);
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('one VictoriaMetrics: one call', async () => {
    const fetched = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetched);
    const client = new VictoriaQueryClient('http://vm:8428');
    expect(await purgeNginxClients({ victoria: client, log }, 490_000 * HOUR)).toBe(true);
    expect(fetched).toHaveBeenCalledOnce();
  });
});
