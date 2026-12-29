// SPDX-License-Identifier: AGPL-3.0-only
// Security's one message (ADR-352, ADR-357): "Sign of a break-in", a default rule of every
// organisation. It is about the open incident of a cluster or fleet (incidents.ts), whatever was
// found there; what is odd and what is to fix stays on the page. A message when it begins, one
// more when something new is found, at the earliest a quarter of an hour after the last, and one
// when it is over (every step done, nothing of theirs for a day, or somebody said it was them).
import { renderTemplate } from '@watchlog/cause-words';
import {
  rowsOf,
  sayLine,
  sayPhrase,
  storyOf,
  templateOf,
  type AttackItem,
  type SecurityFinding,
  type SecuritySide,
} from '@watchlog/security-words';
import type { Database } from '../../db/index.js';
import type { DefaultRule } from '../alerts/defaults.js';
import type { RuleEvaluator } from '../alerts/engine.js';
import type { Observation, Severity } from '../alerts/state-machine.js';
import { openIncident } from './task.js';

export const BREAK_IN_RULE = 'security.break_in';
/** Something new is told at the earliest this long after the last message. */
export const BREAK_IN_AGAIN_SECONDS = 15 * 60;
/** A message has this many signs; the page has them all. */
const SIGNS = 3;
/** The names a message sets as code: whatever the monitored side, or the visitor, chose. */
const NAMES = new Set([
  'user',
  'addr',
  'name',
  'file',
  'package',
  'container',
  'print',
  'path',
  'by',
  'pod',
  'image',
  'namespace',
  'project',
  'destination',
]);
const NAMES_MAX = 60;
/** The names in a finding's facts, also of who did it and whom it talks to. */
function namesOf(facts: unknown): string[] {
  if (typeof facts !== 'object' || facts === null) return [];
  return Object.entries(facts).flatMap(([k, v]) =>
    typeof v === 'string' ? (v !== '' && NAMES.has(k) ? [v] : []) : namesOf(v),
  );
}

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

type Signs = (SecurityFinding & { firstSeen: Date })[];
interface Told {
  side: SecuritySide;
  machines: number;
  /** The machines that stopped sending. */
  silent?: string[];
}

/** An incident as a message says it: its story's headline, and the signs it is made of. */
export function attackText(items: AttackItem[], ctx: Told & { name: string }): BreakInText {
  const story = storyOf(items, ctx);
  const its = items
    .filter((i) => i.link === 'sign' || i.link === 'linked')
    .map((i) => ({ code: i.code, level: i.level, facts: i.facts, firstSeen: new Date(i.found) }));
  const { signs, why, code, title } = breakInText(its, ctx);
  const head = [story.text, ...[story.way, story.silent].flatMap((x) => (x ? [x] : []))];
  return {
    title: sayPhrase(story.title, render, dates),
    why: [sayLine(head, render, dates), signs === 1 ? `${title}. ${why}` : why].join('\n'),
    code,
    signs,
  };
}

/** The signs as a message says them, the newest first. */
export function breakInText(findings: Signs, ctx: Told): BreakInText {
  const newest = (its: { firstSeen: Date }[]) => Math.max(...its.map((f) => +f.firstSeen));
  const rows = rowsOf(findings, ctx).sort((a, b) => newest(b.findings) - newest(a.findings));
  const said = rows.slice(0, SIGNS).map((r) => ({
    title: sayPhrase(r.title, render, dates),
    line: sayLine(r.line, render, dates),
  }));
  const shown = rows.slice(0, SIGNS).flatMap((r) => r.findings);
  const code = shown.flatMap((f) => namesOf(f.facts));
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
  async evaluate({ db, cluster, rule }) {
    const incident = await openIncident(db, cluster.id);
    // Before the first look of a version that knows incidents, its findings speak for themselves.
    const findings = incident ? [] : await openSigns(db, cluster.id);
    if (!incident && findings.length === 0) return [];
    const state = await db
      .selectFrom('security_state')
      .select('machines')
      .where('cluster_id', '=', cluster.id)
      .executeTakeFirst();
    const machines = (state?.machines ?? []) as { node: string; blind?: string }[];
    const ctx = {
      side: cluster.kind === 'kubernetes' ? ('kubernetes' as const) : ('servers' as const),
      name: cluster.name,
      machines: machines.length,
      silent: machines.flatMap((m) => (m.blind === 'silent' ? [m.node] : [])),
    };
    const text = incident ? attackText(incident.items, ctx) : breakInText(findings, ctx);
    const its = incident ? incident.items.filter((i) => i.link === 'sign') : findings;
    const nodes = [...new Set(its.map((f) => f.facts.node))];
    const observation: Observation = {
      // One alert for the whole cluster or fleet: whatever is found next belongs to it.
      fingerprint: 'security',
      severity: rule.severity as Severity,
      labels: nodes.length === 1 && typeof nodes[0] === 'string' ? { node: nodes[0] } : {},
      details: {
        title: text.title,
        why: text.why,
        code: text.code,
        signs: text.signs,
        checks: [...new Set(its.map((f) => f.code))].sort(),
      },
      since: +(incident?.openedAt ?? findings.at(-1)!.firstSeen),
      changedAt: +(incident?.changedAt ?? findings[0]!.firstSeen),
    };
    return [observation];
  },
};

/** The open findings that are a break-in by themselves, the newest first. */
async function openSigns(db: Database, clusterId: string): Promise<Signs> {
  const rows = await db
    .selectFrom('security_findings')
    .select(['code', 'level', 'facts', 'first_seen'])
    .where('cluster_id', '=', clusterId)
    .where('level', '=', 'break-in')
    .where('ended_at', 'is', null)
    .orderBy('first_seen', 'desc')
    .orderBy('id')
    .execute();
  return rows.map((f) => ({
    code: f.code,
    level: f.level,
    facts: f.facts as Record<string, unknown>,
    firstSeen: new Date(f.first_seen),
  }));
}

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
