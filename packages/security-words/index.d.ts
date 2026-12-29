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
