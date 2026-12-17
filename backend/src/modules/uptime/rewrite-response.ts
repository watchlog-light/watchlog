// SPDX-License-Identifier: AGPL-3.0-only
// The response time without the checker's own DNS lookups (ADR-305) for the checks stored
// before 1.16.6, which have only their whole time: each one's whole time less its lookups
// (both were stored with every check), written as the new series at the check's own time.
// Every store on its own (both tiers in Cloud), each org in its own scope, each monitor
// apart. A check that already has the new time is left alone, so a second run writes
// nothing. A store that got samples is flushed and its query cache reset: the summaries read
// at once, and a range it had cached would leave them out. Answers, for each org that got
// samples, the time of its oldest stored check, so its hours can be summarised again.
import type { Database } from '../../db/index.js';
import { authorisedScope, type VictoriaQueryClient } from '../../lib/victoria.js';
import { encodeWrite } from '../own-metrics/wire.js';
import { responseMs, UPTIME_SERIES } from './engine.js';

export interface RewriteDeps {
  systemDb: Database;
  victoria: VictoriaQueryClient | undefined;
  log: { info(obj: object, msg: string): void };
}

/** Looked at back this far: the longest retention (30 days) and a day. */
const LOOKBACK_S = 31 * 86_400;
/** Samples in one write. */
const CHUNK = 5_000;

interface Exported {
  metric: Record<string, string>;
  values: number[];
  timestamps: number[];
}

/** One series' samples from export lines, by time (ms). */
function samplesOf(lines: string[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of lines) {
    const x = JSON.parse(line) as Exported;
    x.timestamps.forEach((at, i) => {
      const v = x.values[i];
      if (typeof v === 'number' && Number.isFinite(v)) out.set(at, v);
    });
  }
  return out;
}

export async function rewriteResponse(
  deps: RewriteDeps,
  nowMs: number,
): Promise<Map<string, number>> {
  const oldest = new Map<string, number>();
  const { victoria } = deps;
  if (!victoria) return oldest;
  const monitors = await deps.systemDb
    .selectFrom('uptime_monitors')
    .select(['id', 'org_id', 'kind'])
    .execute();
  const end = Math.ceil(nowMs / 1000);
  const start = end - LOOKBACK_S;
  for (const store of victoria.stores()) {
    let written = 0;
    for (const m of monitors) {
      const scope = authorisedScope(m.org_id);
      const [totals, lookups, done] = await Promise.all([
        store.exportMatching(
          scope,
          { __name__: UPTIME_SERIES.total, monitor_id: m.id },
          start,
          end,
        ),
        store.exportMatching(
          scope,
          { __name__: UPTIME_SERIES.phase, monitor_id: m.id, phase: 'dns' },
          start,
          end,
        ),
        store.exportMatching(
          scope,
          { __name__: UPTIME_SERIES.response, monitor_id: m.id },
          start,
          end,
        ),
      ]);
      const total = samplesOf(totals);
      if (!total.size) continue;
      const dns = samplesOf(lookups);
      const has = samplesOf(done);
      const samples: (readonly [number, number])[] = [];
      for (const [at, v] of [...total].sort((a, b) => a[0] - b[0])) {
        if (has.has(at)) continue;
        const ms = responseMs(m.kind, { ok: true, total_ms: v, dns_ms: dns.get(at) });
        if (ms !== null) samples.push([at, Math.round(ms * 10) / 10] as const);
      }
      if (!samples.length) continue;
      const first = Math.min(...total.keys());
      oldest.set(m.org_id, Math.min(oldest.get(m.org_id) ?? Infinity, first));
      for (let i = 0; i < samples.length; i += CHUNK) {
        await store.write(
          scope,
          encodeWrite([
            {
              name: UPTIME_SERIES.response,
              labels: { monitor_id: m.id },
              samples: samples.slice(i, i + CHUNK),
            },
          ]),
        );
      }
      written += samples.length;
    }
    if (written) {
      // Searchable before the hours are summarised again, and no cached range without them.
      await store.settleWrites();
      deps.log.info({ samples: written }, 'uptime: stored response times rewritten without DNS');
    }
  }
  return oldest;
}
