// SPDX-License-Identifier: AGPL-3.0-only
// Probable cause (ADR-146 to ADR-148): the panel's sentences as i18n keys and values, and
// where each object of a chain or a check links to. Codes come from GET /causes; every
// sentence lives in en.json under `causes.` (ADR-147; the headlines come from
// @watchlog/cause-words, which the notifications render too, ADR-157), and
// web/test/cause-templates.test.ts renders each with its placeholders filled.
import type {
  Cause,
  CauseCheck,
  CauseObject,
  Causes,
  CauseStep,
  OverviewProblem,
  PossibleCause,
} from '@watchlog/api-types';
import type { RouteLocationRaw } from 'vue-router';
import { productText, reasonLine } from './applications';
import { causeValues } from '@watchlog/cause-words';

export interface Line {
  key: string;
  values: Record<string, unknown>;
  /** The count that picks the sentence's form ("1 restart | {n} restarts"): `t(key, values, plural)`. */
  plural?: number;
  /**
   * The object a step's sentence is about, for a line that stands alone (a possible cause on
   * Needs attention): named in front when the sentence doesn't name it, without the full stop.
   */
  about?: string;
}

/** Facts as the sentences show them: durations, bytes and cores (shared with the backend). */
const values = (facts: Record<string, string | number | null>) => causeValues(facts);

/**
 * The fact that picks a sentence's form when it isn't `n`: "1 request a second | {answered}
 * requests a second", "the only node | {n} of the {nodes} nodes". It goes in the values as
 * `count`, which vue-i18n reads before `n` and before the plural argument, so every caller
 * gets the right form.
 */
const COUNT_OF: Record<string, string> = {
  'causes.step.no_server_up': 'answered',
  'causes.step.no_server_up_unknown': 'answered',
  'causes.step.nxdomain': 'perMinute',
  'causes.step.scheduling_cpu': 'nodes',
  'causes.step.scheduling_memory': 'nodes',
  'causes.step.scheduling_resource': 'nodes',
  'causes.step.scheduling_selector': 'nodes',
  'causes.step.scheduling_taint': 'nodes',
  'causes.step.scheduling_cordoned': 'nodes',
};

/** One form for exactly one, the other for every other count (0.5 requests, 0 nodes). */
const pluralForm = (n: number) => (n === 1 ? 1 : 2);

const line = (key: string, facts: Record<string, string | number | null>): Line => {
  const count = facts[COUNT_OF[key] ?? ''];
  if (typeof count === 'number') {
    const form = pluralForm(count);
    return { key, values: { ...values(facts), count: form }, plural: form };
  }
  return {
    key,
    values: values(facts),
    ...(typeof facts.n === 'number' ? { plural: facts.n } : {}),
  };
};

/**
 * An application's finding (application_finding's `app_finding` step and headline): the
 * finding's own sentence from "What WatchLog sees" (finding-templates.test.ts), with
 * `facts.finding` as its code.
 */
function findingLine(facts: Record<string, string | number | null>): Line {
  const { finding, ...rest } = facts;
  const r = reasonLine(
    { severity: 'warning', code: String(finding), facts: rest },
    { id: '', name: '', kind: 'kubernetes' },
    (iso) => iso,
  );
  return { key: r.key, values: r.values };
}

/** The panel's first sentence. */
export function headlineLine(a: Pick<Causes, 'headline'>): Line {
  if (a.headline.code === 'app_finding') return findingLine(a.headline.facts);
  return line(`causes.headline.${a.headline.code}`, a.headline.facts);
}

/**
 * The headline in three parts, the cause's own words in the middle (ADR-286): `causes.key.<code>`
 * worded with the headline's values and found in the sentence, which the panel underlines. Null
 * when the code has no such words or a translation doesn't contain them: the sentence stays
 * whole. The headlines themselves are unchanged (the notifications send them too, ADR-157).
 */
export function headlineParts(
  t: Translate,
  has: (key: string) => boolean,
  a: Pick<Causes, 'headline'>,
  line: Line = headlineLine(a),
): [string, string, string] | null {
  const key = `causes.key.${a.headline.code}`;
  if (!has(key)) return null;
  const phrase = line.plural === undefined ? t(key, line.values) : t(key, line.values, line.plural);
  return splitPhrase(say(t, line), phrase);
}

/**
 * The one usage chart an alert on a state shows under its strip (ADR-287): memory when the
 * likely cause is the object's own memory at its limit, CPU when it is CPU throttling at its
 * limit; null for every other cause (a node, a host, a dependency, a consumer), which shows the
 * strip alone. Keyed by the headline's code, as the panel shows it.
 */
const USAGE_OF: Record<string, 'cpu' | 'memory'> = {
  oom_limit: 'memory',
  oom_limit_restarts: 'memory',
  oom_limit_last: 'memory',
  bad_change_oom: 'memory',
  cpu_throttled: 'cpu',
  cpu_throttled_share: 'cpu',
};
export function causeUsage(code: string | null | undefined): 'cpu' | 'memory' | null {
  return (code && USAGE_OF[code]) || null;
}

/** A sentence cut around its key phrase: before, the phrase, after; null when it isn't there. */
export function splitPhrase(text: string, phrase: string): [string, string, string] | null {
  const at = phrase ? text.indexOf(phrase) : -1;
  if (at < 0) return null;
  return [text.slice(0, at), phrase, text.slice(at + phrase.length)];
}

/** A cause in one line (the rules' own codes). */
export function causeLine(c: Pick<Cause, 'code' | 'facts'>): Line {
  return line(`causes.cause.${c.code}`, c.facts);
}

/** A step's fact. */
export function stepLine(s: Pick<CauseStep, 'code' | 'facts'>): Line {
  if (s.code === 'app_finding') return findingLine(s.facts);
  // Traefik's own 503s without the backend it lost (it left the configuration).
  if (s.code === 'no_server_up' && !s.facts.backend)
    return line('causes.step.no_server_up_unknown', s.facts);
  return line(`causes.step.${s.code}`, s.facts);
}

const WHAT: Record<string, string> = { self_no_object: 'alert', node_none: 'node_none' };

/** A line of "What we checked": what was looked at, and what was found. */
export function checkLine(c: Pick<CauseCheck, 'topic' | 'code' | 'facts'>): {
  what: Line;
  result: Line;
} {
  const v = values(c.facts);
  // A few codes are about something else than their topic's usual object.
  const what = WHAT[c.code] ?? c.topic;
  return {
    what: { key: `causes.check.what.${what}`, values: v },
    result: { key: `causes.check.result.${c.code}`, values: v },
  };
}

/** A check's short label, for "What we checked"'s strip of status icons (1.12.0). */
export function checkShort(c: Pick<CauseCheck, 'topic' | 'code' | 'facts'>): Line {
  return { key: `causes.check.short.${WHAT[c.code] ?? c.topic}`, values: values(c.facts) };
}

/** The hop word between two steps, or null on the last. */
export const connectorKey = (s: Pick<CauseStep, 'next'>) =>
  s.next ? `causes.connector.${s.next}` : null;

/** The source chip of a step. */
export const sourceKey = (s: Pick<CauseStep, 'source'>) => `causes.source.${s.source}`;

/** Where an object of a chain or a check is shown. */
export function objectLink(o: CauseObject, clusterId: string): RouteLocationRaw | undefined {
  const parts = o.ref.split('/');
  const cluster = { cluster: clusterId };
  switch (o.kind) {
    case 'pod':
      return { name: 'pod', params: { namespace: parts[0], name: parts[1] }, query: cluster };
    case 'workload':
      return {
        name: 'workloads',
        query: { ...cluster, view: 'pods', wns: parts[0], wkind: parts[1], wname: parts[2] },
      };
    case 'container':
      return {
        name: 'docker-container',
        params: { host: parts[0], name: parts[1] },
        query: cluster,
      };
    case 'compose_service':
      return { name: 'containers', query: { ...cluster, project: parts[0], service: parts[1] } };
    case 'node':
      return { name: 'node', params: { name: o.ref }, query: cluster };
    case 'host':
      // One of its services, under its own name (ADR-213); a process group's kind isn't told.
      if (o.name !== o.ref && o.name.endsWith('.service'))
        return {
          name: 'server-workload',
          params: { server: o.ref, workload: `service:${o.name}` },
          query: cluster,
        };
      return { name: 'server', params: { server: o.ref }, query: cluster };
    case 'service':
    case 'process':
      return {
        name: 'server-workload',
        params: { server: parts[0], workload: `${o.kind}:${parts.slice(1).join('/')}` },
        query: cluster,
      };
    case 'edge':
      return { name: 'service-map', query: { ...cluster, edge: o.ref } };
    case 'application':
      return { name: 'application', params: { id: o.ref } };
    case 'alert':
      return { name: 'alert', params: { id: o.ref } };
    case 'change':
      // Kind/namespace/name, Node/name; Container/host/name, Compose/host/project.
      if (parts[0] === 'Node') return { name: 'node', params: { name: parts[1] }, query: cluster };
      // A server's service or process group (ADR-213): Service/host/unit, ProcessGroup/host/group.
      if ((parts[0] === 'Service' || parts[0] === 'ProcessGroup') && parts.length >= 3)
        return {
          name: 'server-workload',
          params: {
            server: parts[1],
            workload: `${parts[0] === 'Service' ? 'service' : 'process'}:${parts.slice(2).join('/')}`,
          },
          query: cluster,
        };
      if (parts[0] === 'Container' && parts.length === 3)
        return {
          name: 'docker-container',
          params: { host: parts[1], name: parts[2] },
          query: cluster,
        };
      if (parts[0] === 'Compose' && parts.length === 3)
        return { name: 'containers', query: { ...cluster, project: parts[2] } };
      if (parts.length === 3)
        return {
          name: 'workloads',
          query: { ...cluster, view: 'pods', wkind: parts[0], wns: parts[1], wname: parts[2] },
        };
      return undefined;
    default:
      return undefined;
  }
}

/** The page of an object that has its logs (a pod, a Docker container, a service), at its Logs panel. */
export function logsLink(o: CauseObject, clusterId: string): RouteLocationRaw | undefined {
  const unit = o.kind === 'host' && o.name !== o.ref && o.name.endsWith('.service');
  if (o.kind !== 'pod' && o.kind !== 'container' && !unit) return undefined;
  const to = objectLink(o, clusterId);
  return to && typeof to === 'object' ? { ...to, hash: '#logs' } : undefined;
}

// ---- The panel (v0.4 slice 6, ADR-148, ADR-156) ----

/** How sure the answer is, as the chip says: a resolved alert's likely cause "was likely". */
export type PanelState = 'likely' | 'possible' | 'none' | 'was';

export function panelState(a: Pick<Causes, 'state' | 'resolvedAt'>): PanelState {
  if (a.state === 'likely' && a.resolvedAt) return 'was';
  return a.state;
}

/**
 * The panel's title: an alert's answer kept while it fired says so (ADR-313), resolved
 * ("Cause when this was firing") or still firing with a cause that no longer shows now.
 */
export function panelTitleKey(
  a: Pick<Causes, 'state' | 'resolvedAt' | 'recorded'> & { atZero?: Causes['atZero'] },
): string {
  const r = a.recorded;
  if (r && !r.firing) {
    return r.at ? `causes.panel.recordedTitle.${a.state}` : 'causes.panel.notRecordedTitle';
  }
  if (r?.firing) return 'causes.panel.lastRecordedTitle';
  // At 0 on purpose (ADR-321): what it is, not "No clear cause".
  if (a.atZero) return 'causes.panel.title.scaled';
  return `causes.panel.title.${panelState(a)}`;
}

/** Something at 0 on purpose (ADR-321): how it went to 0, and who fails because of it. */
export function atZeroLines(
  z: NonNullable<Causes['atZero']>,
  format: (iso: string) => string,
): { key: string; values: Record<string, unknown> }[] {
  const out: { key: string; values: Record<string, unknown> }[] = [];
  if (z.since)
    out.push(
      z.from !== null
        ? {
            key: 'causes.panel.atZero.scaledFrom',
            values: { from: z.from, time: format(z.since) },
          }
        : { key: 'causes.panel.atZero.scaledAt', values: { time: format(z.since) } },
    );
  if (z.change?.source)
    out.push({ key: 'causes.panel.atZero.source', values: { source: z.change.source } });
  return out;
}

/** The likely cause, whose chain the panel draws; null when there is none. */
export const likelyOf = (a: Pick<Causes, 'causes'>) =>
  a.causes.find((c) => c.strength === 'likely') ?? null;

/** The other causes ("Also possible"), or all of them when none is likely. */
export const possibleOf = (a: Pick<Causes, 'causes'>) =>
  a.causes.filter((c) => c.strength === 'possible');

/** A step's or a cause's time: a moment ("at 10:00:12") or a state ("since 10:01"). */
export function stepTime(
  s: Pick<CauseStep, 'at' | 'since'>,
  format: (iso: string) => string,
): Line | null {
  if (s.at) return { key: 'causes.panel.at', values: { time: format(s.at) } };
  if (s.since) return { key: 'causes.panel.since', values: { time: format(s.since) } };
  return null;
}

/** What an object is, next to its name: "Deployment", "Pod", "Compose service on docker-01". */
export function objectKind(o: CauseObject): Line {
  if (o.kind === 'workload' && o.workloadKind) return { key: '', values: { text: o.workloadKind } };
  if (o.kind === 'compose_service' && o.host)
    return { key: 'causes.object.compose_service_on', values: { host: o.host } };
  // The product the collector found (MariaDB, Valkey), else the type's own name.
  if (o.kind === 'application' && o.type)
    return productText({ type: o.type, version: null, product: o.product ?? null });
  return { key: `causes.object.${o.kind}`, values: {} };
}

/** "Open workload", "Open in service map": the link under a step. */
export const openKey = (o: Pick<CauseObject, 'kind'>) => `causes.panel.open.${o.kind}`;

/** The parts of "What we checked · 7 checks, 1 explains it". */
export function checksSummary(checks: Pick<CauseCheck, 'result'>[], resolved = false): Line[] {
  const n = (r: CauseCheck['result']) => checks.filter((c) => c.result === r).length;
  // Counted as the headline counts them ("We checked 5 things"): what applies.
  const total = checks.length - n('not_applicable');
  const out: Line[] = [{ key: 'causes.panel.checksSummary', values: { n: total }, plural: total }];
  const explains = n('explains');
  const possible = n('possible');
  const notRun = n('not_run');
  if (explains)
    out.push({
      key: resolved ? 'causes.panel.summary.explained' : 'causes.panel.summary.explains',
      values: { n: explains },
      plural: explains,
    });
  if (possible) out.push({ key: 'causes.panel.summary.possible', values: { n: possible } });
  if (notRun) out.push({ key: 'causes.panel.summary.notRun', values: { n: notRun } });
  if (!explains && !possible) out.push({ key: 'causes.panel.summary.none', values: {} });
  return out;
}

/** The MCP tool that gives the same answer (ADR-148): explain_alert for an alert. */
export const mcpTool = (subject: string) =>
  subject.startsWith('alert:') ? 'explain_alert' : 'explain_problem';

type Translate = (key: string, values?: Record<string, unknown>, plural?: number) => string;

/** A Line in words; a Line with no key is its `text` as is (a Kubernetes kind, a product). */
export function say(t: Translate, l: Line): string {
  if (!l.key) return String(l.values.text ?? '');
  const text = l.plural === undefined ? t(l.key, l.values) : t(l.key, l.values, l.plural);
  if (l.about === undefined) return text;
  const fact = text.replace(/\.$/, '');
  return fact.includes(l.about) ? fact : t('causes.line.where', { name: l.about, fact });
}

/**
 * "Copy as text": the headline and the chain in plain words, for an AI chat or a ticket.
 * The possible causes follow when none is likely.
 */
export function causesText(
  a: Causes,
  t: Translate,
  format: (iso: string) => string,
  /** What the page read beside the answer (ADR-338): the last error line, where to look. */
  beside: { lastError?: string | null; leads?: { head: string; say: string }[] } = {},
): string {
  const lines = [
    t('causes.text.header', {
      state: t(panelTitleKey(a)),
      headline: say(t, headlineLine(a)),
    }),
  ];
  const top = likelyOf(a);
  if (top) {
    top.chain.forEach((s, i) => {
      const time = stepTime(s, format);
      let line = t('causes.text.step', {
        n: i + 1,
        name: s.object.name,
        kind: say(t, objectKind(s.object)),
        source: t(sourceKey(s)),
        fact: say(t, stepLine(s)),
      });
      if (time) line += t('causes.text.time', { time: say(t, time) });
      if (i === top.chain.length - 1) line += t('causes.text.root');
      lines.push(line);
      const hop = connectorKey(s);
      if (hop && i < top.chain.length - 1) lines.push(`   ↓ ${t(hop)}`);
    });
  }
  for (const c of possibleOf(a)) {
    const where = c.chain[c.chain.length - 1]?.object;
    lines.push(
      t('causes.text.possible', {
        name: where?.name ?? a.subject.name,
        cause: say(t, causeLine(c)),
      }),
    );
  }
  if (beside.leads?.length)
    for (const l of beside.leads) lines.push(t('causes.text.lead', { head: l.head, say: l.say }));
  else if (beside.lastError) lines.push(t('causes.text.lastError', { line: beside.lastError }));
  if (a.recorded?.at) lines.push(t('causes.panel.recordedAt', { time: format(a.recorded.at) }));
  if (a.resolvedAt) lines.push(t('causes.panel.resolved', { time: format(a.resolvedAt) }));
  lines.push(t('causes.text.footer'));
  return lines.join('\n');
}

/**
 * Lines on an alert's chart where the cause's moments are (a change, a kill): the chain's
 * steps that have a time `at`, in seconds, with the step's sentence.
 */
export function causeMarkers(
  a: Causes,
  t: Translate,
  format: (iso: string) => string,
): { ts: number; label: string; colorToken: string }[] {
  const top = likelyOf(a) ?? possibleOf(a)[0];
  if (!top) return [];
  return top.chain
    .filter((s): s is CauseStep & { at: string } => !!s.at)
    .map((s) => ({
      ts: Math.floor(Date.parse(s.at) / 1000),
      label: t('causes.panel.marker', {
        what: say(t, stepLine(s)).replace(/\.$/, ''),
        at: format(s.at),
      }),
      // Neutral (ADR-286): a cause's moment is evidence, not a status.
      colorToken: '--text',
    }));
}

/**
 * A possible cause in a line that stands alone: where it starts, by its step's sentence and
 * the object it is about ("hot is throttled 98% of the time at its 20m CPU limit"); the
 * rule's one-line cause when the answer has no step.
 */
export function possibleLine(c: PossibleCause): Line {
  if (!c.where) return causeLine(c);
  return { ...stepLine(c.where), about: c.where.name };
}

/**
 * A Needs-attention problem's line (ADR-156): the chip's state and the sentence. "No clear
 * cause" is the chip alone: the panel says what was checked (ADR-159).
 */
export function problemCause(p: OverviewProblem): { state: PanelState; line: Line[] } | null {
  if (p.likelyCause) return { state: 'likely', line: [headlineLine(p.likelyCause)] };
  if (p.causeState === 'possible' && p.possibleCauses?.length)
    return { state: 'possible', line: p.possibleCauses.map(possibleLine) };
  if (p.causeState === 'none') return { state: 'none', line: [] };
  return null;
}
