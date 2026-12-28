// SPDX-License-Identifier: AGPL-3.0-only
// Security's one message (ADR-352): "Sign of a break-in", a default rule of every organisation.
// Only findings of the level `break-in` count; what is odd and what is to fix stays on the page.
// One alert for a cluster or fleet, whatever was found there: a message when it begins, one more
// when something new is found, at the earliest a quarter of an hour after the last, and one when
// no sign is left (gone, or somebody said it was them).
import { renderTemplate } from '@watchlog/cause-words';
import {
  rowsOf,
  sayLine,
  sayPhrase,
  templateOf,
  type SecurityFinding,
  type SecuritySide,
} from '@watchlog/security-words';
import type { DefaultRule } from '../alerts/defaults.js';
import type { RuleEvaluator } from '../alerts/engine.js';
import type { Observation, Severity } from '../alerts/state-machine.js';

export const BREAK_IN_RULE = 'security.break_in';
/** Something new is told at the earliest this long after the last message. */
export const BREAK_IN_AGAIN_SECONDS = 15 * 60;
/** A message has this many signs; the page has them all. */
const SIGNS = 3;
/** The names a message sets as code: whatever the monitored side, or the visitor, chose. */
const NAMES = ['user', 'addr', 'name', 'file', 'package', 'container', 'print'] as const;
const NAMES_MAX = 40;

const MOMENT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
/** "28 Dec at 03:12 UTC": a message is read in any time zone, and later. */
function moment(iso: string): string {
  const parts = Object.fromEntries(
    MOMENT.formatToParts(new Date(iso)).map((p) => [p.type, p.value]),
  );
  return `${parts.day} ${parts.month} at ${parts.hour}:${parts.minute} UTC`;
}
const render = (key: string, values: Record<string, unknown>) =>
  renderTemplate(templateOf(key) ?? key, values);
const dates = { at: moment, date: (iso: string) => iso.slice(0, 10) };

export interface BreakInText {
  title: string;
  why: string;
  /** The names from outside in it: code in the channels, never a link. */
  code: string[];
  signs: number;
}

/** The signs as a message says them, the newest first. */
export function breakInText(
  findings: (SecurityFinding & { firstSeen: Date })[],
  ctx: { side: SecuritySide; machines: number },
): BreakInText {
  const newest = (its: { firstSeen: Date }[]) => Math.max(...its.map((f) => +f.firstSeen));
  const rows = rowsOf(findings, ctx).sort((a, b) => newest(b.findings) - newest(a.findings));
  const said = rows.slice(0, SIGNS).map((r) => ({
    title: sayPhrase(r.title, render, dates),
    line: sayLine(r.line, render, dates),
  }));
  const shown = rows.slice(0, SIGNS).flatMap((r) => r.findings);
  const code = shown.flatMap((f) =>
    NAMES.map((k) => f.facts[k]).filter((v): v is string => typeof v === 'string' && v !== ''),
  );
  const more = rows.length - said.length;
  return {
    title: said.length === 1 ? said[0]!.title : `${rows.length} signs of a break-in`,
    why:
      said.length === 1
        ? said[0]!.line
        : [
            ...said.map((s) => `${s.title}. ${s.line}`),
            ...(more > 0 ? [`And ${more} more.`] : []),
          ].join('\n'),
    code: [...new Set(code)].slice(0, NAMES_MAX),
    signs: rows.length,
  };
}

const breakIn: RuleEvaluator = {
  kinds: ['kubernetes', 'server'],
  async evaluate(ctx) {
    const found = await ctx.db
      .selectFrom('security_findings')
      .select(['code', 'level', 'facts', 'first_seen'])
      .where('cluster_id', '=', ctx.cluster.id)
      .where('level', '=', 'break-in')
      .where('ended_at', 'is', null)
      .orderBy('first_seen', 'desc')
      .orderBy('id')
      .execute();
    if (!found.length) return [];
    const findings = found.map((f) => ({
      code: f.code,
      level: f.level,
      facts: f.facts as Record<string, unknown>,
      firstSeen: new Date(f.first_seen),
    }));
    const nodes = [...new Set(findings.map((f) => f.facts.node))];
    const state = await ctx.db
      .selectFrom('security_state')
      .select('machines')
      .where('cluster_id', '=', ctx.cluster.id)
      .executeTakeFirst();
    const text = breakInText(findings, {
      side: ctx.cluster.kind === 'kubernetes' ? 'kubernetes' : 'servers',
      machines: Array.isArray(state?.machines) ? state.machines.length : 0,
    });
    const observation: Observation = {
      // One alert for the whole cluster or fleet: whatever is found next belongs to it.
      fingerprint: 'security',
      severity: ctx.rule.severity as Severity,
      labels: nodes.length === 1 && typeof nodes[0] === 'string' ? { node: nodes[0] } : {},
      details: {
        title: text.title,
        why: text.why,
        code: text.code,
        signs: text.signs,
        checks: [...new Set(findings.map((f) => f.code))].sort(),
      },
      since: Math.min(...findings.map((f) => +f.firstSeen)),
      changedAt: Math.max(...findings.map((f) => +f.firstSeen)),
    };
    return [observation];
  },
};

export const SECURITY_RULES: DefaultRule[] = [
  {
    key: BREAK_IN_RULE,
    name: 'Sign of a break-in',
    severity: 'critical',
    forSeconds: 0,
    renotifySeconds: BREAK_IN_AGAIN_SECONDS,
    withCritical: true,
    evaluator: breakIn,
  },
];
