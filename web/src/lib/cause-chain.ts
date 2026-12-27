// SPDX-License-Identifier: AGPL-3.0-only
// The probable cause drawn as a chain of circles (1.12.0, ADR-278): what each circle and
// each line between two circles says, worked out from an answer (GET /causes) for the panel
// and from a problem's short cause fields for the Problems page and Needs attention. Pure:
// the components only draw what these return. Each circle holds one icon that says what
// kind of thing it is (a failing connection, a workload, a node, a change, a limit…), never
// a number or a word.
import type {
  Cause,
  CauseCheck,
  CauseObject,
  Causes,
  CauseStep,
  OverviewProblem,
} from '@watchlog/api-types';
import {
  causeLine,
  connectorKey,
  likelyOf,
  panelState,
  possibleOf,
  stepLine,
  stepTime,
  type Line,
} from './causes';

/** What a circle's icon shows (components/causes/causeIcons.ts maps it to a lucide icon). */
export type ChainIcon =
  | 'connection'
  | 'slow'
  | 'link'
  | 'workload'
  | 'restart'
  | 'node'
  | 'change'
  | 'scale'
  | 'release'
  | 'memory'
  | 'cpu'
  | 'dns'
  | 'application'
  | 'image'
  | 'job'
  | 'certificate'
  | 'network'
  | 'config'
  | 'storage'
  | 'start'
  | 'user'
  | 'health'
  | 'late'
  | 'quota'
  | 'refused'
  | 'crash'
  | 'traffic'
  | 'loss'
  | 'port'
  | 'permission'
  | 'login'
  | 'table'
  | 'settings'
  | 'files'
  | 'heap'
  | 'timeout'
  | 'alert'
  | 'cluster'
  | 'checks';

/**
 * How a circle is drawn: the symptom (critical, or warning on a warning problem), a middle
 * step (dashed, neutral), where it starts (solid info), a possible cause (dashed warning),
 * the checks of an answer with no clear cause (neutral).
 */
export type NodeTone = 'symptom' | 'middle' | 'root' | 'possible' | 'checks';

export interface ChainNode {
  icon: ChainIcon;
  tone: NodeTone;
  /** The object's name, in mono; "6 checks" for the checks circle. */
  name: string | Line;
  /** The name is words, not an object's name ("its memory limit"): not in mono. */
  nameSans?: boolean;
  /** The object, for its platform logo and its "Open …" link. */
  object?: CauseObject;
  /** The step's fact in the product's own words. */
  fact?: Line;
  /** A second, quieter line: a possible cause's evidence. */
  detail?: Line;
  time?: Line | null;
  /** "Where it starts". */
  root?: boolean;
}

/**
 * The line from one circle to the next: a failing connection (dashed critical, with a small
 * ✕), into where it starts (ends in info), to the possible causes (dashed warning), a plain
 * neutral line, or none (possible causes side by side, as equals).
 */
export interface ChainLink {
  word: string | null;
  kind: 'failing' | 'toRoot' | 'possible' | 'neutral' | 'none';
}

export interface Chain {
  nodes: ChainNode[];
  /** links[i] joins nodes[i] and nodes[i + 1]. */
  links: ChainLink[];
}

const FAILING_EDGE = new Set(['edge_failed', 'edge_errors', 'edge_gone', 'edge_gone_dns']);
const SLOW = /slow/;
const MEMORY = /^(oom_|memory_|new_version_oom|node_ran_out|host_ran_out|node_memory|host_memory)/;
const RESTART =
  /^(restarts|exit_code|exited_code|new_version_crash|new_container_crash|restarted_by_node|container_stopped|stopped_with_host)/;
const RELEASE = new Set([
  'changed_image',
  'rolled_out',
  'recreated',
  'compose_up',
  'executable_changed',
]);

/** 1.28's causes (ADR-337): what each is about, as the approved design draws it. */
const ABOUT: [RegExp, ChainIcon][] = [
  [/^config_missing/, 'config'],
  [/^(claim_|volume_|mount_failed|evicted_storage)/, 'storage'],
  [/^start_command/, 'start'],
  [/^start_identity/, 'user'],
  [/^start_timeout/, 'late'],
  [/^(killed_by_)?probe|^watchdog_/, 'health'],
  [/^(quota_|limit_range)/, 'quota'],
  [/^admission_/, 'refused'],
  [/^signal_crash/, 'crash'],
  [/^dns_failing/, 'dns'],
  [/^(hpa_at_max|traffic_rose)/, 'traffic'],
  [/^packets_/, 'loss'],
  // 1.29 (ADR-338): what its last log lines said.
  [/^(said_port_|listens_on)/, 'port'],
  [/^said_permission_/, 'permission'],
  [/^said_auth_/, 'login'],
  [/^said_schema_/, 'table'],
  [/^said_file_/, 'config'],
  [/^said_(env|config)_/, 'settings'],
  [/^said_tls_/, 'certificate'],
  [/^said_fd_/, 'files'],
  [/^said_heap_/, 'heap'],
  [/^said_connect_/, 'timeout'],
  [/^said_refused/, 'connection'],
  [/^said_(no_space|io_error)/, 'storage'],
  // 1.30 (ADR-339): what its machine lacks.
  [/^(inodes_full|disk_read_only|disk_slow)/, 'storage'],
  [/^conntrack_/, 'connection'],
  [/^accept_queue_/, 'traffic'],
  [/^clock_/, 'late'],
  [/^fd_limit_/, 'files'],
];

/** The icon of an object by its kind alone (a subject with no step). */
export function objectIcon(kind: CauseObject['kind'] | string): ChainIcon {
  switch (kind) {
    case 'edge':
      return 'connection';
    case 'node':
    case 'host':
      return 'node';
    case 'change':
      return 'change';
    case 'application':
      return 'application';
    case 'alert':
      return 'alert';
    case 'cluster':
      return 'cluster';
    default:
      return 'workload';
  }
}

/** A step's icon: what its fact is about (a limit, a release, DNS), else its object's kind. */
export function stepIcon(s: { code: string; object: { kind: string } }): ChainIcon {
  const c = s.code;
  const about = ABOUT.find(([re]) => re.test(c));
  if (about) return about[1];
  if (s.object.kind === 'edge' || c.startsWith('edge_')) {
    if (c === 'edge_gone_dns') return 'dns';
    if (FAILING_EDGE.has(c)) return 'connection';
    return SLOW.test(c) ? 'slow' : 'link';
  }
  if (c === 'scaled') return 'scale';
  if (RELEASE.has(c)) return 'release';
  if (c === 'changed_external') return 'change';
  if (c === 'nxdomain') return 'dns';
  if (c.startsWith('cpu_throttled')) return 'cpu';
  if (MEMORY.test(c)) return 'memory';
  if (c.startsWith('pull_')) return 'image';
  if (c.startsWith('job_') || c.startsWith('scheduled_run')) return 'job';
  if (c.startsWith('cert_')) return 'certificate';
  if (c.startsWith('network_')) return 'network';
  if (SLOW.test(c)) return 'slow';
  if (RESTART.test(c)) return 'restart';
  return objectIcon(s.object.kind);
}

/** The icon of a problem's symptom when no step tells it: by the problem's type. */
export function problemIcon(p: Pick<OverviewProblem, 'type'>, about?: { kind: string }): ChainIcon {
  switch (p.type) {
    case 'crashloop':
      return 'restart';
    case 'oom':
      return 'memory';
    case 'connections':
      return 'connection';
    case 'nodes':
      return 'node';
    default:
      return about ? objectIcon(about.kind) : 'alert';
  }
}

const stepNode = (
  s: CauseStep,
  tone: NodeTone,
  format: (iso: string) => string,
  root = false,
): ChainNode => ({
  icon: stepIcon(s),
  tone,
  name: s.object.name,
  object: s.object,
  fact: stepLine(s),
  time: stepTime(s, format),
  ...(root ? { root: true } : {}),
});

/** A likely cause's chain: the symptom first, where it starts last (a lone step is the root). */
export function likelyChain(steps: CauseStep[], format: (iso: string) => string): Chain {
  const last = steps.length - 1;
  const nodes = steps.map((s, i) =>
    stepNode(s, i === last ? 'root' : i === 0 ? 'symptom' : 'middle', format, i === last),
  );
  const links = steps.slice(0, -1).map((s, i): ChainLink => ({
    word: connectorKey(s),
    kind: FAILING_EDGE.has(s.code) ? 'failing' : i === last - 1 ? 'toRoot' : 'neutral',
  }));
  return { nodes, links };
}

/** A possible cause as a circle: where it would start, the cause in one line, its evidence. */
function possibleNode(c: Cause, format: (iso: string) => string, fallback: string): ChainNode {
  const where = c.chain[c.chain.length - 1];
  return {
    icon: where ? stepIcon(where) : 'alert',
    tone: 'possible',
    name: where?.object.name ?? fallback,
    ...(where ? { object: where.object } : {}),
    fact: causeLine(c),
    ...(where ? { detail: stepLine(where) } : {}),
    time: c.since ? { key: 'causes.panel.possibleSince', values: { time: format(c.since) } } : null,
  };
}

/**
 * The symptom's circle when no step tells it: what the answer is about (an alert's
 * workload, pod or container), else its subject. An alert names its rule, in words.
 */
function subjectNode(a: Causes, format: (iso: string) => string): ChainNode {
  const o = a.object ?? a.subject;
  const alert = o.kind === 'alert';
  return {
    icon: objectIcon(o.kind),
    tone: 'symptom',
    name: o.name,
    ...(alert ? { nameSans: true } : { object: o }),
    time: a.symptomSince
      ? { key: 'causes.panel.since', values: { time: format(a.symptomSince) } }
      : null,
  };
}

/** The checks that applied ("We checked 6 things"). */
export const checksApplied = (checks: Pick<CauseCheck, 'result'>[]) =>
  checks.filter((c) => c.result !== 'not_applicable').length;

/** The circle that stands for what was checked, when no cause is clear. */
export const checksNode = (n: number): ChainNode => ({
  icon: 'checks',
  tone: 'checks',
  name: { key: 'causes.chain.checks', values: { n }, plural: n },
  nameSans: true,
  fact: { key: 'causes.panel.summary.none', values: {} },
});

/**
 * The panel's chain for an answer: the likely cause's steps; else the symptom and the
 * possible causes side by side; else the symptom and what was checked.
 */
export function answerChain(a: Causes, format: (iso: string) => string): Chain {
  const top = likelyOf(a);
  if (top && top.chain.length) return likelyChain(top.chain, format);
  const possible = possibleOf(a);
  if (possible.length) {
    // The symptom is the first step of a lead's chain, when its chain has one.
    const first = possible[0]!.chain;
    const symptom =
      first.length > 1 ? stepNode(first[0]!, 'symptom', format) : subjectNode(a, format);
    const ends = possible.map((c) => possibleNode(c, format, a.subject.name));
    return {
      nodes: [symptom, ...ends],
      links: ends.map((_, i): ChainLink => ({ word: null, kind: i === 0 ? 'possible' : 'none' })),
    };
  }
  if (panelState(a) === 'none') {
    return {
      nodes: [subjectNode(a, format), checksNode(checksApplied(a.checks))],
      links: [{ word: null, kind: 'neutral' }],
    };
  }
  return { nodes: [], links: [] };
}

/** A problem's short cause fields (GET /problems, the overview's Needs attention). */
type ProblemCause = Pick<
  OverviewProblem,
  | 'type'
  | 'title'
  | 'object'
  | 'causeState'
  | 'possibleCauses'
  | 'causeChain'
  | 'causeAbout'
  | 'causeChecked'
>;

/**
 * A problem's small chain: its likely cause's steps; else its symptom and the possible
 * causes; else its symptom and the checks; else its symptom alone.
 */
export function problemChain(p: ProblemCause, format: (iso: string) => string): Chain {
  if (p.causeState === 'likely' && p.causeChain?.length) return likelyChain(p.causeChain, format);
  // An alert's own subject is the alert: name its object instead, else its title in words.
  const about = p.causeAbout?.kind === 'alert' ? undefined : p.causeAbout;
  const name = about?.name ?? p.object?.name;
  const symptom: ChainNode = {
    icon: problemIcon(p, about),
    tone: 'symptom',
    name: name ?? p.title,
    ...(name ? {} : { nameSans: true }),
    ...(about ? { object: about } : {}),
  };
  if (p.causeState === 'possible' && p.possibleCauses?.length) {
    const ends = p.possibleCauses.map((c): ChainNode => ({
      icon: c.where
        ? stepIcon({
            code: c.where.code,
            object: { kind: c.where.kind ?? '' },
          })
        : 'alert',
      tone: 'possible',
      name: c.where?.name ?? symptom.name,
      fact: c.where ? stepLine(c.where) : causeLine(c),
    }));
    return {
      nodes: [symptom, ...ends],
      links: ends.map((_, i): ChainLink => ({ word: null, kind: i === 0 ? 'possible' : 'none' })),
    };
  }
  if (p.causeState === 'none' && p.causeChecked !== undefined) {
    return {
      nodes: [symptom, checksNode(p.causeChecked)],
      links: [{ word: null, kind: 'neutral' }],
    };
  }
  return { nodes: [symptom], links: [] };
}

const STRIP_MARK = new Set<ChainIcon>(['release', 'change', 'memory', 'restart', 'image', 'scale']);

/**
 * The cause's moments on a state strip (ADR-286): each step of the likely cause (else the
 * first lead) that happened at a moment, in a few words: "new release · 23:15". Where it
 * starts comes first; a second moment of the same kind (two restarts) is left out.
 */
export function stripMarks(
  a: Causes,
  t: (key: string, values?: Record<string, unknown>) => string,
  format: (iso: string) => string,
): { ts: number; label: string }[] {
  const top = likelyOf(a) ?? possibleOf(a)[0];
  if (!top) return [];
  const seen = new Set<string>();
  return [...top.chain]
    .reverse()
    .filter((s): s is CauseStep & { at: string } => !!s.at)
    .flatMap((s) => {
      const icon = stepIcon(s);
      const kind = STRIP_MARK.has(icon) ? icon : 'default';
      if (seen.has(kind)) return [];
      seen.add(kind);
      const what = t(`causes.panel.strip.mark.${kind}`);
      return [
        {
          ts: Math.floor(Date.parse(s.at) / 1000),
          label: t('causes.panel.strip.markAt', { what, at: format(s.at) }),
        },
      ];
    });
}
