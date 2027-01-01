// SPDX-License-Identifier: AGPL-3.0-only
// Types of index.js (plain JavaScript, so the backend's image runs it as it is).

export type SecuritySide = 'servers' | 'kubernetes';
export type SecurityArea =
  'ports' | 'logins' | 'programs' | 'changes' | 'network' | 'containers' | 'updates';
export type SecurityLevel = 'break-in' | 'odd' | 'fix';
export type SecurityCode =
  | 'docker_api_open'
  | 'redis_open'
  | 'postgres_open'
  | 'mysql_open'
  | 'mongodb_open'
  | 'kafka_es_open'
  | 'ssh_password'
  | 'ssh_root'
  | 'admin_page_open'
  | 'kube_api_open'
  | 'service_db_public'
  | 'port_new'
  | 'firewall_off'
  | 'login_guessing'
  | 'login_after_guessing'
  | 'login_new_network'
  | 'login_root'
  | 'login_password_unusual'
  | 'ssh_key_new'
  | 'user_new'
  | 'user_admin'
  | 'run_from_tmp'
  | 'run_deleted'
  | 'run_memory_only'
  | 'mining'
  | 'server_shell'
  | 'fake_kernel_name'
  | 'reverse_shell'
  | 'exec_not_in_image'
  | 'container_shell'
  | 'scan_tool'
  | 'process_hidden'
  | 'secrets_read'
  | 'logs_wiped'
  | 'cron_downloads'
  | 'service_new'
  | 'ld_preload'
  | 'kernel_module_new'
  | 'system_file_replaced'
  | 'sshd_config_changed'
  | 'sudoers_changed'
  | 'login_log_emptied'
  | 'security_service_stopped'
  | 'dns_changed'
  | 'mining_pool'
  | 'tor'
  | 'raw_ip'
  | 'large_upload'
  | 'attacking_others'
  | 'database_calls_out'
  | 'cloud_keys'
  | 'container_privileged'
  | 'container_docker_socket'
  | 'container_host_disk'
  | 'container_root'
  | 'cluster_admin_new'
  | 'image_unknown_source'
  | 'pod_host_network'
  | 'container_escape'
  | 'kernel_exploited'
  | 'package_exploited'
  | 'reboot_pending'
  | 'os_end_of_life';

export interface SecurityCheck {
  area: SecurityArea;
  level: SecurityLevel;
  sides: SecuritySide[];
}
export declare const AREAS: SecurityArea[];
/** The levels, the most serious first. */
export declare const LEVELS: SecurityLevel[];
/** How a finding may be answered: "Yes, it's ours", "It's on purpose", or not at all (null). */
export declare function answerOf(finding: {
  code: string;
  level: string;
}): 'ours' | 'purpose' | null;
export declare const CHECKS: Record<SecurityCode, SecurityCheck>;
/** What a program did once: it stays until somebody answers, 7 days at most. */
export declare const DEEDS: SecurityCode[];
/** Whether "It wasn't us, and it's dealt with" can be said of a check's findings. */
export declare function canBeDone(code: string): boolean;
/** The checks of one side, in the page's order; of one area with `area`. */
export declare function checksOf(side: SecuritySide, area?: SecurityArea): SecurityCode[];

/** What a finding says of its thing: codes, names and numbers, never a sentence. */
export type SecurityFacts = Record<string, unknown>;
export interface SecurityFinding {
  code: string;
  level: string;
  facts: SecurityFacts;
}

/** A template's key and its values; a moment (`at`) and a day (`date`) are ISO texts. */
export interface Phrase {
  key: string;
  values?: Record<string, PhraseValue>;
}
export type PhraseValue = string | number | Phrase | { at: string } | { date: string };

export interface FixStep {
  text: Phrase;
  /** The command that does it, and where it is run; none when words are all there is. */
  cmd?: string;
  where?: Phrase;
}
export interface Fix<F extends SecurityFinding = SecurityFinding> {
  /** What this fix is for, when a row has several. */
  place: Phrase;
  findings: F[];
  steps: FixStep[];
}
export interface SecurityRow<F extends SecurityFinding = SecurityFinding> {
  id: string;
  code: SecurityCode;
  area: SecurityArea;
  level: SecurityLevel;
  findings: F[];
  title: Phrase;
  line: Phrase[];
  fixes: Fix<F>[];
}
export interface RowContext {
  side: SecuritySide;
  /** How many servers or nodes there are. */
  machines: number;
}
/** The rows of a cluster's findings, the most urgent first. */
export declare function rowsOf<F extends SecurityFinding>(
  findings: F[],
  ctx: RowContext,
): SecurityRow<F>[];
/** How many rows are to fix in each area. */
export declare function toFix(
  rows: { area: SecurityArea }[],
): Partial<Record<SecurityArea, number>>;
/** The row a finding belongs to. */
export declare function rowId(finding: {
  code: string;
  level?: string;
  facts: SecurityFacts;
}): string;
export declare function byUrgency(
  a: { id: string; level: string },
  b: { id: string; level: string },
): number;
/** The steps of one finding. */
export declare function stepsOf(
  finding: { code: string; level?: string; facts: SecurityFacts },
  side: SecuritySide,
): { text: Phrase; cmd?: string; where?: string }[];
/** What talks to a place that isn't theirs, by the names the agent sent. */
export interface Stranger {
  kind: 'container' | 'compose' | 'service' | 'group' | 'workload' | 'image';
  name: string;
  project?: string;
  namespace?: string;
  workloadKind?: string;
}
/** The three steps after "No, it isn't ours" on the Egress page. */
export declare function strangerSteps(
  source: Stranger,
): { text: Phrase; cmd?: string; where?: string }[];
/** The first step about a login that wasn't theirs: its sessions end and it can't come back. */
export declare function lockOut(facts: SecurityFacts): {
  text: Phrase;
  cmd?: string;
  where?: string;
};
/** "a", "a and b", "a, b and c", "a, b and 4 more". */
export declare function listOf(names: string[]): string | Phrase;
/** What a check is called in a list. */
export declare function checkName(code: SecurityCode, side: SecuritySide): Phrase;
/** The word for what answers on a port; null for a kind without one. */
export declare function kindKey(kind: string | null | undefined): string | null;

/** Whether a name may stand in a command. */
export declare function isPlain(name: unknown): name is string;
/** The name in quotes; null when it may not stand in a command. */
export declare function quoted(name: unknown): string | null;
export declare function quotedAll(names: string[] | null | undefined): string | null;
/** A file's path in quotes; null when it may not stand in a command. */
export declare function quotedPath(path: unknown): string | null;
/** The same as a pattern of `find`, for whoever's home it is in. */
export declare function quotedPattern(path: unknown): string | null;
export declare function quotedAddress(address: unknown): string | null;
/** An image's name without its tag, in quotes; null for anything else. */
export declare function quotedImage(image: unknown): string | null;
export declare function portOf(n: unknown): number | null;

type Tree = { [key: string]: string | Tree };
/** Every template, by section and key; the dashboard's `security.words`. */
export declare const SECURITY_WORDS: Tree;
export declare function templateOf(key: string): string | undefined;
export interface PhraseDates {
  at: (iso: string) => string;
  date: (iso: string) => string;
}
type Render = (key: string, values: Record<string, unknown>) => string;
export declare function sayPhrase(
  phrase: PhraseValue | null | undefined,
  render: Render,
  dates: PhraseDates,
): string;
/** Phrases as sentences on one line, each with its full stop. */
export declare function sayLine(phrases: Phrase[], render: Render, dates: PhraseDates): string;

// -------------------------------------------------------------- when nothing was found (quiet.js)

/** One check of the answer of GET /security, and the answer as far as the rule needs it. */
export interface LookedCheck {
  code: string;
  area: string;
  state: string;
  blind?: { why: string; nodes: string[] }[];
}
export interface Looked {
  checks: LookedCheck[];
  machines: unknown[];
  findings: unknown[];
}
/** Whether a check would see a break-in. */
export declare function hunts(check: { code: string; area: string }): boolean;
/** A check that saw nothing anywhere. */
export declare function sawNothing(check: LookedCheck, answer: Pick<Looked, 'machines'>): boolean;
/** Whether anything at all could be looked at. */
export declare function couldLook(answer: Looked): boolean;
/** Whether a sign of a break-in could be seen anywhere. */
export declare function canHunt(answer: Looked): boolean;
/** What may be said about somebody having got in when no sign of it is there. */
export type Quiet = 'nobody' | 'learning' | 'partly' | 'unseen' | 'blind';
export declare function quietOf(answer: Looked): Quiet;

// ------------------------------------------------------------------ an attack (links.js, story.js)

/** Where something runs, as a finding's facts hold it. */
export interface PlaceFacts {
  kind?: string;
  name?: string;
  namespace?: string;
}
/**
 * One finding of an attack. `sign`: it is a break-in by itself, or half of a pair that is;
 * `linked`: it shares something with one that is; `door`: a port that stands open there; `time`:
 * it only came at about the same time.
 */
export interface AttackItem {
  /** Its check and its key: the same finding has the same. */
  id: string;
  code: string;
  key: string;
  level: string;
  link: 'sign' | 'linked' | 'door' | 'time';
  facts: SecurityFacts;
  /** When it happened, and when WatchLog saw it. */
  at: string;
  found: string;
  /** Since when it is gone, or the container it ran in stands still. */
  over?: string;
  frozen?: string;
  /** Since when nothing of the app it was done in runs any more. */
  away?: string;
  /** It can't be looked at now: nobody knows whether it is still there. */
  unseen?: boolean;
}
/** The steps somebody said are done, by their ids; of the last one also which machines they left. */
export type AttackMarks = Record<string, { at: string; nodes?: string[] }>;

/** Whether a check is about a login that worked. */
export declare function isLogin(code: string): boolean;
/** Whether a finding is about a program: what it is, or what it did. */
export declare function isProgram(item: { facts: SecurityFacts }): boolean;
/** Whether an address is one of the internet. */
export declare function isOutside(address: unknown): boolean;
/** The checks of the ports that take orders from anyone. */
export declare const ORDERS: SecurityCode[];
/** The container, workload, service or process something runs in; null when it is nobody's own. */
export declare function placeKey(node: string, where: PlaceFacts | null | undefined): string | null;
/** When a finding's thing happened, as far as anybody knows. */
export declare function whenOf(item: { facts: SecurityFacts; found: string }): string;
/** The ids of the findings that hang together with those of `seeds`, theirs included. */
export declare function linkedWith(
  items: Pick<AttackItem, 'id' | 'code' | 'key' | 'level' | 'facts' | 'found'>[],
  seeds: string[],
): Set<string>;

export interface StoryContext {
  side: SecuritySide;
  /** The cluster's or fleet's name. */
  name: string;
  marks?: AttackMarks;
  /** When WatchLog said it, and when it ended. */
  told?: string;
  ended?: string;
  /** The machines that stopped sending; the story says it of its own. */
  silent?: string[];
  /** The story as it was at this moment. */
  now?: string;
}
/** `before`: at that moment of its past nothing of it had happened. */
export type StoryState = 'before' | 'inside' | 'got_in' | 'was' | 'signs' | 'out' | 'stopped';
export interface StoryCircle {
  id: string;
  kind:
    | 'who'
    | 'door'
    | 'login'
    | 'app'
    | 'box'
    | 'program'
    | 'key'
    | 'user'
    | 'job'
    | 'service'
    | 'file'
    | 'log'
    | 'secret'
    | 'machine'
    | 'pool'
    | 'tor'
    | 'others'
    | 'address';
  /** Outside on the left, inside, or outside on the right. */
  side: 'left' | 'inside' | 'right';
  /** How far in it stands: 0 outside, 1 what they came in through, to 4 on the right. */
  depth: number;
  state: 'bad' | 'odd' | 'frozen' | 'fixed' | 'gone';
  title: string | Phrase;
  sub: Phrase;
  at?: string;
  /** Its findings and its steps, by their ids. */
  items: string[];
  steps: string[];
}
export interface StoryLine {
  from: string;
  to: string;
  /** A connection that is known to be open. */
  live: boolean;
}
export interface StoryStep {
  id: string;
  kind: 'stop' | 'close' | 'undo' | 'secret' | 'maybe' | 'move';
  title: Phrase;
  text: Phrase[];
  cmd?: string;
  where?: Phrase;
  node?: string;
  /** The machines a last step leaves. */
  nodes?: string[];
  circle?: string;
  items: string[];
  /** Whether the agent can see that it is done, and whether somebody may say so. */
  sees: boolean;
  mark: boolean;
  /** Whether it may be theirs who run the machines: "Yes, it's ours" is an answer to it. */
  ours: boolean;
  done: boolean;
  at?: string;
  how?: 'seen' | 'marked';
}
export interface StoryMoment {
  at: string;
  /** What it is about: a circle's kind, `told`, `done` or `over`. */
  kind: string;
  tone: 'bad' | 'told' | 'good';
  text: Phrase;
  id: string;
}
export interface Story {
  state: StoryState;
  began: string;
  title: Phrase;
  text: Phrase;
  /** Said when nobody knows how they came in. */
  way: Phrase | null;
  silent?: Phrase;
  frame: { title: string | Phrase; sub: Phrase };
  nodes: string[];
  circles: StoryCircle[];
  /** The ones that don't fit into the drawing. */
  more: StoryCircle[];
  lines: StoryLine[];
  /** What only came at about the same time. */
  around: { id: string; title: string | Phrase; at: string }[];
  steps: StoryStep[];
  done: number;
  moments: StoryMoment[];
}
/** The most circles a drawing has. */
export declare const CIRCLES: number;
export declare function storyOf(items: AttackItem[], ctx: StoryContext): Story;
/** What is known of one circle: what it is, and its facts by name. */
export declare function circleFacts(
  circle: StoryCircle,
  story: Story,
  items: AttackItem[],
  ctx: StoryContext,
): { text: Phrase[]; rows: { name: Phrase; value: PhraseValue }[] };
/** What an attack that is over is called. */
export declare function pastTitle(items: AttackItem[], ctx: StoryContext): Phrase;
