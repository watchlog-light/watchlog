// SPDX-License-Identifier: AGPL-3.0-only
// Uptime's alerts (ADR-290): three default rules through the existing engine, state rules
// read from PostgreSQL (ADR-072), one alert per monitor. A monitor belongs to the
// organisation, so they are evaluated once per org and their alerts have no cluster. Each
// alert also goes to its monitor's own channels (`details.channelIds`).
//   - uptime.down: critical, no hold (the rechecks already confirmed it);
//   - uptime.slow: warning, held 10 minutes;
//   - uptime.cert_expiring: as cert.expiring (14 days, critical at 3), from the check's own
//     handshake; skipped when one of the org's clusters already reports that certificate.
// A monitor whose checker isn't reporting (the prober cut off, its collector silent) is held:
// its alert stays as it is, and none starts (ADR-094).
import { counted } from '@watchlog/cause-words';
import { sql } from 'kysely';
import type { Condition, DefaultRule } from '../alerts/defaults.js';
import type { OrgEvalContext, OrgEvaluation, RuleEvaluator } from '../alerts/engine.js';
import type { Observation, Severity } from '../alerts/state-machine.js';
import { refreshWhys, shownWhy, storedWhy, type WhyAsk } from './why.js';

export const UPTIME_DOWN = 'uptime.down';
export const UPTIME_SLOW = 'uptime.slow';
export const UPTIME_CERT = 'uptime.cert_expiring';
export const UPTIME_RULE_KEYS = [UPTIME_DOWN, UPTIME_SLOW, UPTIME_CERT] as const;

const DAY = 86_400;

let whyAsk: WhyAsk | null = null;
/**
 * How the down rule asks Probable cause for a linked monitor's Why: the alert worker's
 * in-process causes (Cloud and the demo). Without it, alerts carry the check's error only.
 */
export function useUptimeWhy(ask: WhyAsk | null): void {
  whyAsk = ask;
}

interface MonitorRow {
  id: string;
  name: string;
  kind: string;
  target: string;
  host: string;
  state: string;
  state_since: Date;
  state_error_kind: string | null;
  state_error: string | null;
  checker: string;
  checker_cluster_id: string | null;
  checker_host: string;
  cluster_name: string | null;
  channel_ids: string[];
  served_by: unknown;
  /** The open incident's Why (down), when one was asked. */
  why: unknown;
}

/** The org's monitors that are checked (not paused), with what holds them. */
async function load(ctx: OrgEvalContext): Promise<{ monitors: MonitorRow[]; held: Set<string> }> {
  const monitors = (await ctx.db
    .selectFrom('uptime_monitors as m')
    .leftJoin('clusters as c', 'c.id', 'm.checker_cluster_id')
    .leftJoin('uptime_incidents as i', (j) =>
      j.onRef('i.monitor_id', '=', 'm.id').on('i.kind', '=', 'down').on('i.ended_at', 'is', null),
    )
    .select([
      'm.id',
      'm.name',
      'm.kind',
      'm.target',
      'm.host',
      'm.state',
      'm.state_since',
      'm.state_error_kind',
      'm.state_error',
      'm.checker',
      'm.checker_cluster_id',
      'm.checker_host',
      'c.name as cluster_name',
      'm.channel_ids',
      'm.served_by',
      'i.why',
    ])
    .where('m.org_id', '=', ctx.orgId)
    .where('m.paused_at', 'is', null)
    .execute()) as MonitorRow[];
  const held = new Set<string>();
  if (!monitors.length) return { monitors, held };
  const [proberCut, silent] = await Promise.all([
    monitors.some((m) => m.checker === 'cloud')
      ? ctx.systemDb
          .selectFrom('uptime_prober_gaps')
          .select('id')
          .where('ended_at', 'is', null)
          .executeTakeFirst()
      : Promise.resolve(undefined),
    ctx.db
      .selectFrom('uptime_gaps')
      .select('monitor_id')
      .where('org_id', '=', ctx.orgId)
      .where('reason', '=', 'not_checked')
      .where('ended_at', 'is', null)
      .execute(),
  ]);
  const notChecked = new Set(silent.map((g) => g.monitor_id));
  for (const m of monitors) {
    const cut =
      (m.checker === 'cloud' && proberCut !== undefined) ||
      (m.checker === 'agent' && (!m.checker_cluster_id || notChecked.has(m.id)));
    if (cut) held.add(m.id);
  }
  return { monitors, held };
}

const fingerprint = (rule: string, id: string) =>
  rule === UPTIME_CERT ? `uptimecert:${id}` : `uptime:${id}`;

/** Where it is checked from, as the message says it. */
function checkerOf(m: MonitorRow): string {
  if (m.checker === 'cloud') return 'WatchLog Cloud';
  const where = m.checker_host ? `${m.cluster_name ?? '?'} (${m.checker_host})` : m.cluster_name;
  return `your agent in ${where ?? 'a cluster that is gone'}`;
}

function labelsOf(m: MonitorRow): Record<string, string> {
  return { monitor_id: m.id, monitor: m.name };
}

/** The Why kept on the open incident, as the alert's details carry it. */
function whyOf(m: MonitorRow) {
  const w = shownWhy(storedWhy(m.why));
  return w ? { text: w.text, state: w.state, subject: w.subject, clusterId: w.clusterId } : null;
}

function stateEvaluator(state: 'down' | 'slow', key: string): RuleEvaluator {
  return {
    kinds: [],
    evaluate: async () => [],
    async orgWide(ctx): Promise<OrgEvaluation> {
      const { monitors, held } = await load(ctx);
      // A linked monitor that is down: its Why, asked again a minute later (why.ts).
      if (state === 'down' && whyAsk) {
        const down = monitors.filter((m) => m.state === 'down' && !held.has(m.id));
        const fresh = await refreshWhys(ctx.db, whyAsk, ctx.orgId, down, ctx.now);
        for (const m of down) if (fresh.has(m.id)) m.why = fresh.get(m.id);
      }
      const observations: Observation[] = [];
      const heldFps = new Set<string>();
      for (const m of monitors) {
        const fp = fingerprint(key, m.id);
        if (held.has(m.id)) {
          heldFps.add(fp);
          continue;
        }
        if (m.state !== state) continue;
        const why = state === 'down' ? whyOf(m) : null;
        observations.push({
          fingerprint: fp,
          severity: ctx.rule.severity as Severity,
          labels: labelsOf(m),
          since: m.state_since.getTime(),
          details: {
            summary:
              state === 'down'
                ? (m.state_error ?? m.state_error_kind ?? 'down')
                : 'slower than usual',
            target: m.target,
            kind: m.kind,
            checker: checkerOf(m),
            ...(state === 'down' && m.state_error_kind
              ? { error: { kind: m.state_error_kind, text: m.state_error } }
              : {}),
            ...(why ? { why } : {}),
            channelIds: m.channel_ids,
          },
        });
      }
      return { observations, held: heldFps };
    },
  };
}

const certEvaluator: RuleEvaluator = {
  kinds: [],
  evaluate: async () => [],
  async orgWide(ctx): Promise<OrgEvaluation> {
    const { monitors, held } = await load(ctx);
    const heldFps = new Set([...held].map((id) => fingerprint(UPTIME_CERT, id)));
    if (!monitors.length) return { observations: [], held: heldFps };
    const c = ctx.rule.condition as unknown as Condition;
    const byId = new Map(monitors.map((m) => [m.id, m]));
    const certs = await ctx.db
      .selectFrom('uptime_certificates as u')
      .select([
        'u.monitor_id',
        'u.fingerprint',
        'u.names',
        'u.issuer',
        'u.issuer_org',
        'u.not_after',
      ])
      .where('u.org_id', '=', ctx.orgId)
      .where('u.current', '=', true)
      .where('u.monitor_id', 'in', [...byId.keys()])
      .where('u.not_after', '<', new Date(ctx.now + c.value * 1000))
      // One certificate, one alert: one of the org's clusters already reports it (ADR-225).
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('certificates as k')
              .select(sql<number>`1`.as('one'))
              .where('k.org_id', '=', ctx.orgId)
              .where('k.current', '=', true)
              .whereRef('k.fingerprint', '=', 'u.fingerprint'),
          ),
        ),
      )
      .execute();
    const observations: Observation[] = [];
    for (const cert of certs) {
      const m = byId.get(cert.monitor_id)!;
      if (held.has(m.id)) continue;
      const left = Math.round((cert.not_after.getTime() - ctx.now) / 1000);
      const critical = c.critical !== undefined && left < c.critical;
      observations.push({
        fingerprint: fingerprint(UPTIME_CERT, m.id),
        severity: critical ? 'critical' : (ctx.rule.severity as Severity),
        labels: { ...labelsOf(m), certificate: cert.names[0] ?? m.host },
        details: {
          summary: left < 0 ? 'expired' : `expires in ${counted(Math.round(left / DAY), 'day')}`,
          value: left,
          threshold: c.value,
          ...(c.critical !== undefined ? { critical: c.critical } : {}),
          notAfter: cert.not_after.toISOString(),
          names: cert.names.slice(0, 5),
          issuer: cert.issuer_org || cert.issuer,
          servedAt: [m.target],
          target: m.target,
          channelIds: m.channel_ids,
        },
      });
    }
    return { observations, held: heldFps };
  },
};

/** The rules every org with Uptime gets (Cloud and the demo). */
export const UPTIME_RULES: DefaultRule[] = [
  {
    key: UPTIME_DOWN,
    name: 'Uptime monitor down',
    severity: 'critical',
    forSeconds: 0,
    evaluator: stateEvaluator('down', UPTIME_DOWN),
  },
  {
    key: UPTIME_SLOW,
    name: 'Uptime monitor slow',
    severity: 'warning',
    forSeconds: 600,
    evaluator: stateEvaluator('slow', UPTIME_SLOW),
  },
  {
    key: UPTIME_CERT,
    name: 'Uptime certificate expiring',
    severity: 'warning',
    forSeconds: 0,
    condition: { op: '<', value: 14 * DAY, critical: 3 * DAY },
    evaluator: certEvaluator,
  },
];
