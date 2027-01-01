// SPDX-License-Identifier: AGPL-3.0-only
// What the Problems page says of a problem (ADR-334), in plain words: a short title for its row,
// one full sentence and a line under it for its card, and the two tiles (where it starts, where
// it shows). A likely cause picks the words by its headline's code; anything else is worded by
// its rule. The words are in i18n/problems.json under `problems.topic.<topic>`; this file only
// picks the topic and fills in the names and numbers. A rule nobody worded yet keeps the
// alert's own title.
import type { CauseObject } from '@watchlog/api-types';
import { causeValues } from '@watchlog/cause-words';
import { isBreakIn } from './alerts';
import { reasonLine } from './applications';
import { stepIcon, type ChainIcon } from './cause-chain';
import type { ProblemRowView, ProblemsItem } from './problem-groups';
import { workloadNames } from './problems';

export type ProblemKind = ProblemsItem['kind'];

/** vue-i18n's `t` and `te`, as the pure functions here use them. */
export interface Speak {
  t: (key: string, values?: Record<string, unknown>, plural?: number) => string;
  has: (key: string) => boolean;
}

export interface Tile {
  name: string;
  words: string;
  /** A thing's kind (its icon), or what a cause is about when it is no thing of its own. */
  icon: { kind: ProblemKind; type?: string | null } | { cause: ChainIcon };
}

export interface ProblemWords {
  topic: string;
  short: string;
  title: string;
  line: string | null;
  /** Where it starts and where it shows; null without a cause or a lead. */
  tiles: { from: Tile; to: Tile } | null;
  /** The values the sentences used: the fix's sentences take the same. */
  values: Record<string, unknown>;
}

type Facts = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const pct = (v: unknown) => (num(v) === null ? null : `${Math.round(num(v)! * 100)}%`);

// ---- names ----

/**
 * An application's or a caller's name without its place: "shop/postgres" is postgres, and the row
 * says shop. Only a lone "place/name": an address or an image path keeps its own.
 */
export const plainName = (name: string): string => /^[^/\s:]+\/([^/]+)$/.exec(name)?.[1] ?? name;
/** Where it is: its namespace, project or server; an application's is in its name. */
export const placeOf = (p: ProblemsItem): string | null =>
  p.about.where ??
  (p.kind === 'application' ? (/^([^/\s:]+)\/[^/]+$/.exec(p.about.name)?.[1] ?? null) : null);
/** The facts that name a thing by its place and name. */
const NAMES = new Set(['name', 'consumer', 'member', 'holder', 'who', 'target', 'backend']);
const plainNames = (facts: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(facts).map(([k, v]) => [
      k,
      NAMES.has(k) && typeof v === 'string' ? plainName(v) : v,
    ]),
  );

/**
 * How sure the cause is, for the card. A certificate that runs out needs none: the date is the
 * reason, and what else is wrong with its server is no lead to it.
 */
export const causeStateOf = (p: ProblemsItem) =>
  /cert(ificate)?[._]expiring$/.test(p.rule?.key ?? '') ? null : (p.causeState ?? null);

// ---- time, in words ----

/** "17 minutes", "3 hours", "11 days". */
export function span(s: Speak, seconds: number): string {
  const [unit, n] =
    seconds < 60
      ? ['s', Math.max(1, Math.round(seconds))]
      : seconds < 90 * 60
        ? ['min', Math.round(seconds / 60)]
        : seconds < 48 * 3600
          ? ['h', Math.round(seconds / 3600)]
          : ['d', Math.round(seconds / 86_400)];
  return s.t(`problems.span.${unit}`, { n });
}

/** "7 November", with its year when it isn't this one; `short`: "7 Nov". */
export function dayWords(iso: string | number, now: number, short = false): string {
  const d = new Date(iso);
  const month = new Intl.DateTimeFormat('en', { month: short ? 'short' : 'long' }).format(d);
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${month}${year}`;
}

export const clock = (iso: string | number) =>
  new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    new Date(iso),
  );

const sameDay = (a: string | number, b: number) =>
  new Date(a).toDateString() === new Date(b).toDateString();

/** "23:35" today, "22 Dec" on another day. */
export const whenShort = (iso: string | number, now: number) =>
  sameDay(iso, now) ? clock(iso) : dayWords(iso, now, true);

/** Rules about one moment, not a state: "Killed 8 minutes ago". */
const MOMENT: Record<string, 'killed' | 'failed'> = {
  'k8s.container.oomkilled': 'killed',
  'docker.container.oom': 'killed',
  'server.unit.oom': 'killed',
  'server.process.oom': 'killed',
  'job.failed': 'failed',
};

const keyOf = (p: ProblemsItem): string | null => {
  const finding = str(p.facts.finding);
  return p.rule?.key ?? (finding ? (FINDING_TOPIC[finding] ?? null) : null);
};

/** Seconds until the thing ends or fills up; negative once it has. */
export function secondsLeft(p: Pick<ProblemsItem, 'facts' | 'rule' | 'kind'>, now: number) {
  const f = p.facts;
  if (str(f.notAfter)) return (Date.parse(str(f.notAfter)!) - now) / 1000;
  if (num(f.fullInSeconds) !== null) return num(f.fullInSeconds);
  if (/(certificate_expiring|fills_disk|watermark_soon)$/.test(p.rule?.key ?? ''))
    return num(f.value);
  return null;
}

/** The card's first line: "Now, for 17 minutes", "Killed 8 minutes ago", "In 11 days". */
export function whenWords(s: Speak, r: ProblemRowView, now: number): string {
  const p = r.head;
  if (r.group === 'soon') {
    const left = secondsLeft(p, now);
    if (left !== null && left > 0) return s.t('problems.when.in', { d: span(s, left) });
  }
  if (r.group === 'unknown') return s.t('problems.when.unknown');
  if (!p.since) return s.t('problems.when.now');
  const age = (now - Date.parse(p.since)) / 1000;
  if (r.group === 'question')
    return s.t('problems.when.newSince', { date: dayWords(p.since, now) });
  if (age > 86_400) return s.t('problems.when.since', { date: dayWords(p.since, now) });
  if (age < 60) return s.t('problems.when.justNow');
  const moment = MOMENT[p.rule?.key ?? ''];
  return s.t(moment ? `problems.when.${moment}` : 'problems.when.nowFor', { d: span(s, age) });
}

// ---- which words ----

type Picked = { topic: string; values?: Record<string, unknown>; plural?: number };

const PULL: Record<string, string> = {
  pull_not_found: 'imageNotFound',
  pull_denied: 'imageDenied',
  pull_unreachable: 'imageUnreachable',
  pull_invalid: 'imageInvalid',
};

/** A likely cause's topic by its headline's code; the rest of the code's facts are its values. */
const CAUSE_TOPIC: Record<string, string> = {
  oom_limit: 'memLimit',
  oom_limit_restarts: 'memLimit',
  oom_limit_last: 'memLimitOnce',
  bad_change_oom: 'memRelease',
  server_oom: 'memServer',
  node_or_host_oom_no_limit: 'memServer',
  node_or_host_oom_host: 'memServer',
  node_or_host_oom_pressure: 'memServerLimit',
  node_or_host_oom_host_full: 'memServerLimit',
  crash_exit: 'crash',
  crash_exit_every: 'crashEvery',
  crash_exit_once: 'crashOnce',
  bad_change_crash: 'releaseCrash',
  bad_change: 'releaseBad',
  bad_change_slow: 'releaseSlow',
  bad_change_errors: 'releaseErrors',
  unschedulable_cpu: 'noRoomCpu',
  unschedulable_memory: 'noRoomMemory',
  unschedulable_resource: 'noRoom',
  unschedulable_selector: 'noNodeRule',
  unschedulable_taint: 'noNodeTaint',
  unschedulable_cordoned: 'noNodeCordoned',
  unschedulable_other: 'noNodeOther',
  node_or_host_held_cordoned: 'nodeCordoned',
  node_or_host_held_not_ready: 'nodeHeldNotReady',
  node_or_host_held_pressure: 'nodeHeldPressure',
  job_failed_exit: 'jobRunExit',
  job_failed: 'jobRun',
  job_failed_oom: 'jobRunOom',
  // 1.28 (ADR-337), worded as the approved design says them.
  config_missing: 'needRef',
  config_missing_key: 'needKey',
  config_missing_item: 'needItem',
  config_missing_file: 'needFile',
  config_missing_file_any: 'needFileAny',
  claim_no_class: 'storageClass',
  claim_no_volume: 'storageNone',
  claim_failed: 'storageFailed',
  claim_missing: 'storageMissing',
  volume_attached: 'volumeTaken',
  volume_not_mounted: 'volumeMount',
  mount_failed: 'mountUnit',
  evicted_storage: 'storageLimit',
  volume_full: 'volumeFull',
  start_command_missing: 'startMissing',
  start_command_denied: 'startDenied',
  start_command_arch: 'startArch',
  start_command_interpreter: 'startInterpreter',
  start_command_refused: 'startRefused',
  start_identity_root: 'userRoot',
  start_identity_named: 'userNamed',
  start_identity_user: 'userMissing',
  start_identity_group: 'groupMissing',
  start_identity_directory: 'folderMissing',
  signal_crash: 'codeCrash',
  signal_crash_once: 'codeCrashOnce',
  signal_crash_memory: 'codeMemory',
  signal_crash_memory_once: 'codeMemoryOnce',
  // 1.29 (ADR-338): what its last log lines said.
  port_in_use_by: 'portTaken',
  port_in_use: 'port',
  port_in_use_any: 'portAny',
  permission_denied: 'denied',
  permission_denied_read_only: 'readOnly',
  permission_denied_read_only_any: 'readOnlyAny',
  permission_denied_port: 'deniedPort',
  permission_denied_any: 'deniedAny',
  auth_failed: 'login',
  schema_missing: 'noTable',
  schema_missing_column: 'noColumn',
  schema_missing_database: 'noDatabase',
  schema_missing_any: 'noSchema',
  file_missing: 'noFile',
  file_missing_module: 'noModule',
  file_missing_any: 'noFileAny',
  env_missing: 'noVariable',
  env_missing_any: 'noVariableAny',
  config_invalid: 'badConfig',
  config_invalid_line: 'badConfigLine',
  config_invalid_any: 'badConfigAny',
  tls_error_expired: 'tlsExpired',
  tls_error_expired_any: 'tlsExpiredAny',
  tls_error_authority: 'tlsAuthority',
  tls_error_authority_any: 'tlsAuthorityAny',
  tls_error_name: 'tlsName',
  tls_error_name_any: 'tlsNameAny',
  fd_exhausted: 'files',
  heap_exhausted: 'heap',
  heap_exhausted_limit: 'heapLimit',
  connect_timeout: 'noAnswer',
  connect_timeout_any: 'noAnswerAny',
  tls_error_early: 'tlsEarly',
  tls_error_early_any: 'tlsEarlyAny',
  // 1.30 (ADR-339): what its machine has run out of or waits for.
  inodes_full: 'noInodes',
  inodes_full_claim: 'noInodesClaim',
  disk_read_only: 'diskReadOnly',
  conntrack_full: 'tableFull',
  accept_queue_full: 'notAccepting',
  clock_ahead: 'clockAhead',
  clock_behind: 'clockBehind',
  disk_slow: 'diskSlow',
  fd_limit_near: 'filesNear',
  memory_thrash: 'memoryWait',
  volume_full_host: 'hostFull',
  liveness_killed: 'healthKilled',
  watchdog_killed: 'watchdog',
  start_timeout: 'startSlow',
  start_timeout_unit: 'startSlowUnit',
  readiness_failing: 'notReady',
  readiness_failing_container: 'unhealthy',
  quota_exceeded: 'quota',
  quota_unset: 'quotaUnset',
  limit_range: 'limitRange',
  admission_denied_level: 'ruleLevel',
  admission_denied_policy: 'rulePolicy',
  admission_denied_webhook: 'ruleWebhook',
  admission_webhook_down: 'ruleDown',
  dns_failing_others: 'dnsServer',
  hpa_at_max: 'atMax',
  hpa_at_max_surge: 'atMaxTraffic',
  traffic_rose: 'traffic',
  traffic_rose_connections: 'trafficConns',
  scheduled_job_failed: 'jobTimer',
  scheduled_job_failed_exit: 'jobTimerExit',
  network_port_down: 'netPort',
  network_device_rebooted: 'netReboot',
  network_uplink_errors: 'netUplink',
  node_or_host_not_ready: 'nodeNotReady',
  node_or_host_evicted: 'nodeEvicted',
  node_or_host_evicted_node: 'nodeEvictedPlain',
  node_or_host_pressure: 'nodePressure',
  node_or_host_node_restarted: 'hostRestarted',
  node_or_host_host_restarted: 'hostRestarted',
  node_or_host_docker_restarted: 'hostDocker',
  node_or_host_silent: 'hostSilent',
  node_or_host_never: 'hostNever',
  node_or_host_host_disk: 'hostDisk',
  node_or_host_host_memory: 'hostMemory',
  cpu_throttled: 'cpuLimit',
  cpu_throttled_share: 'cpuLimitPlain',
  cpu_throttled_dependency: 'cpuDependency',
  cpu_throttled_dependency_share: 'cpuDependency',
  dependency_down: 'dep',
  dependency_down_unit: 'dep',
  dependency_down_scaled: 'depScaled',
  dependency_down_scaled_back: 'depWas',
  dependency_down_oom: 'depOom',
  dependency_down_crash: 'depCrash',
  dependency_down_change: 'depChange',
  dependency_down_pull: 'depPull',
  dependency_down_stopped: 'depStopped',
  dependency_down_node: 'depNode',
  dependency_down_host: 'depNode',
  certificate_expired: 'certClient',
  certificate_mismatch: 'certClientName',
  connection_refused: 'refused',
  connection_refused_noport: 'refusedPlain',
  dns_nxdomain: 'dns',
  dns_nxdomain_change: 'dnsChange',
  app_consumer_oom: 'queueOom',
  app_consumer_crash: 'queueCrash',
  app_consumer_ended: 'queueEnded',
  app_consumer_change: 'queueChange',
  app_group_oom: 'groupOom',
  app_group_crash: 'groupCrash',
  app_group_ended: 'groupEnded',
  app_group_change: 'groupChange',
  app_pg_held: 'pgHeld',
  app_lock_held: 'lock',
  app_lock_held_any: 'lockAny',
  app_collscan: 'collscan',
  app_no_server: 'noServer',
  app_no_server_scaled: 'noServerScaled',
  app_redis_held: 'redisHeld',
  app_redis_filling: 'redisFilling',
  app_finding_caller: 'findingCaller',
};
export const CAUSE_CODES = Object.keys(CAUSE_TOPIC);

/** An application's finding, as the rule that watches the same thing. */
const FINDING_TOPIC: Record<string, string> = {
  unreachable: 'unreachable',
  login_failed: 'unreachable',
  replica_down: 'redis_replica_down',
  save_failed: 'redis_save_failed',
  main_thread_saturated: 'redis_main_thread_busy',
  client_buffer_near_limit: 'redis_client_buffer',
  no_primary: 'mongodb_no_primary',
  broker_down: 'kafka_broker_down',
  offline_partitions: 'kafka_offline_partitions',
  under_replicated: 'kafka_under_replicated',
  group_lag_growing: 'kafka_group_lag_growing',
  no_server_up: 'traefik_no_server_up',
  phpfpm_max_children: 'phpfpm_max_children_reached',
  config_reload_failed: 'traefik_config_reload_failed',
  nginx_reload_failed: 'nginx_reload_failed',
};

const PRESSURE = new Set(['DiskPressure', 'MemoryPressure', 'PIDPressure']);
const pressure = (s: Speak, condition: unknown) =>
  s.t(`problems.pressure.${PRESSURE.has(String(condition)) ? String(condition) : 'other'}`);

type Obj = CauseObject & { workload?: string };
const chainOf = (p: ProblemsItem) => p.causeChain ?? [];

/** The words of a likely cause, by its headline. */
function causeWords(s: Speak, p: ProblemsItem): Picked | null {
  const h = p.causeHeadline ?? p.likelyCause?.headline;
  if (!h || p.causeState !== 'likely') return null;
  const names = workloadNames(p);
  const facts = Object.fromEntries(
    Object.entries(h.facts).map(([k, v]) => [k, typeof v === 'string' ? (names.get(v) ?? v) : v]),
  );
  const values: Record<string, unknown> = { ...causeValues(plainNames(facts) as never) };
  const chain = chainOf(p);
  const root = chain.at(-1);
  // When the new version went live: the headline has no time, the chain's change has.
  // A version that came after the problem began (the last of several) gets no time: it would read
  // as if the problem were older than its cause.
  const late = !!root?.at && !!p.since && Date.parse(root.at) > Date.parse(p.since) + 600_000;
  if (late && /^(release|memRelease)/.test(CAUSE_TOPIC[h.code] ?? '')) delete values.time;
  else if (!values.time && root?.at) values.time = clock(root.at);
  if (values.condition !== undefined) values.pressure = pressure(s, values.condition);
  if (h.code.startsWith('image_pull'))
    return { topic: PULL[root?.code ?? ''] ?? 'imageFailed', values };
  if (h.code === 'app_finding') return null;
  let topic = CAUSE_TOPIC[h.code];
  if (!topic) return null;
  if (topic === 'hostRestarted') values.host ??= values.node;
  if (topic.startsWith('memServer')) {
    values.host = values.host ?? values.node ?? p.labels.node ?? p.labels.host ?? p.about.where;
    if (!values.host) topic = 'memLimitOnce';
  }
  // A release whose moment isn't known can't say when it went live.
  if (topic === 'memLimit' && values.n === 1) topic = 'memLimitOnce';
  const need = NEEDS[topic];
  if (need && need.some((k) => values[k] === undefined || values[k] === null)) return null;
  return { topic, values, ...(num(values.n) !== null ? { plural: num(values.n)! } : {}) };
}
/** Values a topic can't be said without. */
const NEEDS: Record<string, string[]> = {
  memLimit: ['limit'],
  memLimitOnce: ['limit'],
  memRelease: ['limit'],
  jobRunOom: ['limit'],
  crash: ['exitCode'],
  crashEvery: ['exitCode'],
  crashOnce: ['exitCode'],
  releaseCrash: ['exitCode'],
};

/** Whether the workload is at 0 on purpose: nobody's fault, and said so. */
const AT_ZERO = /^(scaled_to_zero|stopped)/;

/** Rules that count how many times slower something is than it usually is. */
const AGAINST_USUAL = /(vs_usual|statement_slower)$/;
/** A service rule's number as a sentence says it: "91%", "17 minutes", "2.7", "13,700". */
function ruleValue(s: Speak, p: ProblemsItem): string | null {
  const f = p.facts;
  // An application's finding carries its sentence, not a number.
  if (str(f.finding)) return num(f.pct) === null ? null : `${num(f.pct)}%`;
  const v = num(f.value);
  if (v === null) return str(f.summary);
  if (AGAINST_USUAL.test(p.rule?.key ?? '')) return String(Math.round(v * 10) / 10);
  if (f.unit === 'ratio') return pct(v);
  if (f.unit === 'seconds' && v >= 1) return span(s, v);
  if (f.unit === 'count') return Math.round(v).toLocaleString('en');
  return str(f.summary);
}

/** The words of a problem without a likely cause: by its rule, or its finding. */
function ruleWords(s: Speak, p: ProblemsItem, now: number): Picked | null {
  const f = p.facts;
  const h = p.causeHeadline;
  if (h && AT_ZERO.test(h.code))
    return { topic: h.code.startsWith('stopped') ? 'stopped' : 'switchedOff' };
  if (f.own === true && str(f.title)) return null;
  // Security's (ADR-352): what was found, in the words of its own page.
  if (isBreakIn(p)) return null;
  const finding = str(f.finding);
  const key = keyOf(p);
  const left = secondsLeft(p, now);
  const v: Record<string, unknown> = {
    value: ruleValue(s, p),
    ...(left !== null ? { left: span(s, Math.abs(left)) } : {}),
  };
  if (finding) {
    v.reason = findingSentence(s, p);
    if (!key) return { topic: 'appLook', values: v };
  }
  if (!key) return null;
  const topic = `r_${key.replaceAll('.', '_')}`;
  switch (key) {
    case 'k8s.deployment.unavailable':
      return { topic, values: { ready: num(f.ready) ?? 0, desired: num(f.desired) ?? 0 } };
    case 'k8s.node.pressure':
      return { topic, values: { pressure: pressure(s, p.labels.condition) } };
    case 'docker.container.unhealthy':
      return { topic, values: { output: str(f.output) } };
    case 'docker.container.exited':
      return { topic, values: { exitCode: num(f.exitCode) } };
    case 'docker.container.restarts':
    case 'server.unit.crashloop':
    case 'server.process.crashloop':
      return { topic, values: { count: num(f.value) === null ? null : Math.round(num(f.value)!) } };
    case 'network.connections.failed':
      return {
        topic,
        values: {
          value: pct(f.value),
          target: p.labels.dst_workload ?? p.labels.dst_service ?? p.labels.dst ?? 'the Internet',
        },
      };
    // Somebody said that the way is shut, and it no longer is (ADR-370).
    case 'egress.shut_open': {
      const port = str(f.port) ?? num(f.port) ?? p.labels.port;
      const to = str(f.destination) ?? p.labels.destination;
      return { topic, values: { target: to && port ? `${to}:${port}` : (to ?? 'the outside') } };
    }
    case 'uptime.down':
      return {
        topic,
        values: { error: str((f.error as Facts | undefined)?.text) ?? str(f.summary) },
      };
    case 'node.disk.usage':
    case 'k8s.pvc.usage':
      return left !== null && p.class === 'soon'
        ? { topic: `${topic}_soon`, values: { ...v, value: pct(f.value) } }
        : { topic, values: { value: pct(f.value) } };
    case 'node.inodes.usage':
    case 'node.conntrack.usage':
      return { topic, values: { value: pct(f.value) } };
    case 'node.disk.readonly':
      return { topic, values: { mount: p.labels.mount ?? '/' } };
    case 'node.clock.wrong': {
      const off = num(f.offsetSeconds) ?? 0;
      return { topic: off > 0 ? `${topic}_ahead` : topic, values: { off: span(s, Math.abs(off)) } };
    }
    case 'job.failed': {
      const n = Math.max(num(f.failedRuns) ?? 1, num(f.streak) ?? 1);
      if (n < 2) return { topic };
      const good = str(f.lastGood);
      return good
        ? { topic: 'jobFailedMany', values: { n, good: agoWords(s, good, now) } }
        : { topic: 'jobFailedNever', values: { n } };
    }
    case 'job.missed': {
      const n = Math.round(num(f.missed) ?? num(f.value) ?? 1);
      const at = str(f.expectedAt);
      const expected = at ? agoWords(s, at, now) : null;
      return { topic: n > 1 ? 'jobMissedMany' : topic, values: { n, expected } };
    }
    case 'job.slow': {
      const took = num(f.seconds);
      const usual = num(f.usualSeconds);
      return {
        topic: f.running === false ? 'jobSlowDone' : topic,
        values: {
          took: took === null ? null : span(s, took),
          usual: usual === null ? null : span(s, usual),
        },
      };
    }
    case 'cert.expiring':
    case 'uptime.cert_expiring': {
      const at = str(f.notAfter);
      if (!at || left === null) return null;
      return {
        topic: left < 0 ? 'certExpired' : 'r_cert_expiring',
        values: { ...v, date: dayWords(at, now) },
      };
    }
    case 'cert.problem': {
      const asked = Array.isArray(f.mismatch) ? str(f.mismatch[0]) : null;
      return p.labels.problem === 'name' && asked
        ? { topic: 'certName', values: { asked } }
        : { topic };
    }
    case 'unreachable':
      return { topic, values: { reason: v.reason ?? str(f.reason) } };
    default: {
      // The platform's thresholds are shares; a service rule's value comes in words already.
      if (/^(node|server|k8s|docker)\./.test(key)) v.value = pct(num(f.value));
      return { topic, values: v };
    }
  }
}

/** "14:37 today", "3 days ago": a moment in the past, as a sentence ends with it. */
function agoWords(s: Speak, iso: string, now: number): string {
  const age = (now - Date.parse(iso)) / 1000;
  return s.t('problems.ago', { d: span(s, Math.max(0, age)) });
}

/** The application's own sentence ("What WatchLog sees"); `from`: a problem's facts or a lead's. */
function findingSentence(s: Speak, p: ProblemsItem, from: Facts = p.facts): string | null {
  const code = str(from.finding);
  if (!code) return null;
  const facts = Object.fromEntries(
    Object.entries(from).filter(
      ([k]) => !['finding', 'summary', 'health', 'product', 'type'].includes(k),
    ),
  );
  const l = reasonLine(
    { severity: p.severity, code, facts: plainNames(facts) } as never,
    { id: '', name: '', kind: 'kubernetes' },
    (iso) => clock(iso),
  );
  return s.has(l.key) ? s.t(l.key, l.values) : null;
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A sentence's first letter, big; a name at its start stays as it is written. */
const sentence = (text: string, values: Record<string, unknown>) =>
  Object.values(values).some((v) => typeof v === 'string' && v !== '' && text.startsWith(v))
    ? text
    : upper(text);

// ---- the tiles ----

const KIND_OF: Record<string, ProblemKind> = {
  pod: 'workload',
  workload: 'workload',
  container: 'container',
  compose_service: 'container',
  application: 'application',
  node: 'node',
  host: 'server',
  cluster: 'cluster',
};
export function objectKind(o: { kind?: string; ref?: string }): ProblemKind | null {
  if (o.kind === 'change') {
    const kind = o.ref?.split('/')[0];
    if (kind === 'Service') return 'service';
    if (kind === 'ProcessGroup') return 'process';
    if (kind === 'Container' || kind === 'Compose') return 'container';
    return kind === 'Node' ? 'node' : 'workload';
  }
  return KIND_OF[o.kind ?? ''] ?? null;
}
const nameOf = (o: Obj) => (o.kind === 'pod' && o.workload ? o.workload : o.name);

/** The problem's own tile: its name, its kind and what is wrong with it. */
const ownTile = (p: ProblemsItem, name: string, words: string): Tile => ({
  name,
  words,
  icon: { kind: p.kind, type: p.about.type },
});

function objectTile(o: Obj, words: string, p: ProblemsItem): Tile {
  if (nameOf(o) === p.about.name) return ownTile(p, plainName(p.about.name), words);
  const kind = objectKind(o);
  return {
    name: plainName(nameOf(o)),
    words,
    icon: kind ? { kind, type: o.type ?? null } : { cause: 'alert' },
  };
}

const LEAD_ICON: Record<string, ChainIcon> = {
  oom_limit: 'memory',
  server_oom: 'memory',
  crash_exit: 'restart',
  bad_change: 'release',
  image_pull: 'image',
  unschedulable: 'node',
  job_failed: 'job',
  cpu_throttled: 'cpu',
  dns_nxdomain: 'dns',
  certificate_bad: 'certificate',
  node_or_host: 'node',
  connection_refused: 'connection',
  dependency_down: 'connection',
  application_finding: 'application',
  config_missing: 'config',
  volume_pending: 'storage',
  volume_mount: 'storage',
  volume_full: 'storage',
  start_command: 'start',
  start_identity: 'user',
  start_timeout: 'late',
  liveness_killed: 'health',
  readiness_failing: 'health',
  quota_exceeded: 'quota',
  admission_denied: 'refused',
  signal_crash: 'crash',
  dns_failing: 'dns',
  hpa_at_max: 'traffic',
  traffic_surge: 'traffic',
  packet_loss: 'loss',
  inodes_full: 'storage',
  disk_read_only: 'storage',
  conntrack_full: 'connection',
  accept_queue_full: 'traffic',
  clock_wrong: 'late',
  disk_slow: 'storage',
  fd_limit_near: 'files',
  memory_thrash: 'memory',
};

function likelyTiles(s: Speak, p: ProblemsItem, w: ProblemWords): ProblemWords['tiles'] {
  const chain = chainOf(p);
  const first = chain[0];
  const root = chain.at(-1);
  const at = `problems.topic.${w.topic}`;
  if (!first || !root || !s.has(`${at}.from`) || !s.has(`${at}.to`)) return null;
  // "went live 23:45" only when that is known.
  const from =
    w.values.time === undefined && /^(release|memRelease)/.test(w.topic)
      ? s.t('problems.card.changed')
      : s.t(`${at}.from`, w.values);
  const to = s.t(`${at}.to`, w.values);
  const names = { first: nameOf(first.object as Obj), root: nameOf(root.object as Obj) };
  const own = s.has(`${at}.fromName`) ? s.t(`${at}.fromName`, w.values) : null;
  return {
    // A cause inside the thing itself (its limit, its new version) has no name of its own.
    from:
      own !== null || names.first === names.root
        ? {
            name: own ?? plainName(names.root),
            words: from,
            icon: { cause: stepIcon({ code: root.code, object: root.object }) },
          }
        : objectTile(root.object as Obj, from, p),
    to: objectTile(first.object as Obj, to, p),
  };
}

function leadTiles(s: Speak, p: ProblemsItem, w: ProblemWords): ProblemWords['tiles'] {
  const lead = p.possibleCauses?.[0];
  if (!lead || causeStateOf(p) !== 'possible') return null;
  const name =
    lead.where?.kind === 'pod' ? (lead.where.workload ?? lead.where.name) : lead.where?.name;
  const known = s.has(`problems.lead.other.${lead.rule}`) ? lead.rule : 'other';
  const selfRule = s.has(`problems.lead.self.${lead.rule}.name`) ? lead.rule : 'other';
  const self = !name || name === p.about.name || lead.where?.kind === 'container';
  const kind = lead.where ? objectKind(lead.where) : null;
  const facts = (lead.where?.facts ?? {}) as Facts;
  // What the application says of itself, or how the run ended, instead of "needs a look".
  const seen = lead.rule === 'application_finding' ? findingSentence(s, p, facts) : null;
  const words = seen
    ? seen.replace(/\.$/, '')
    : lead.rule === 'job_failed' && facts.reason === 'OOMKilled'
      ? s.t('problems.lead.oom')
      : null;
  const from: Tile = self
    ? {
        name: s.t(`problems.lead.self.${selfRule}.name`),
        words: words ?? s.t(`problems.lead.self.${selfRule}.words`),
        icon: { cause: LEAD_ICON[lead.rule] ?? 'alert' },
      }
    : {
        name: plainName(name),
        words: words ?? s.t(`problems.lead.other.${known}`),
        icon: kind ? { kind } : { cause: LEAD_ICON[lead.rule] ?? 'alert' },
      };
  const to = `problems.topic.${w.topic}.to`;
  return {
    from,
    to: ownTile(
      p,
      plainName(p.about.name),
      s.has(to) ? s.t(to, w.values) : s.t('problems.topic.appLook.to'),
    ),
  };
}

/** A rule people wrote has their words, which may not say what it is about. */
const unnamed = (p: ProblemsItem) =>
  !p.rule?.key && p.kind !== 'cluster' && !p.title.includes(plainName(p.about.name));

/** Everything the row and the card say of a problem; in the past once it is `solved`. */
export function problemWords(s: Speak, p: ProblemsItem, now: number, solved = false): ProblemWords {
  const cause = causeWords(s, p);
  const picked = cause ?? ruleWords(s, p, now);
  const known = picked && s.has(`problems.topic.${picked.topic}.title`) ? picked : null;
  if (!known) {
    // The alert's own words: a rule people wrote, an Enterprise module's, or one with no words.
    const out: ProblemWords = {
      topic: 'own',
      short: p.title,
      title: p.title,
      line:
        [
          unnamed(p) ? plainName(p.about.name) : null,
          // Security's line can begin with an account's name: it stays as it is written.
          p.why ? (isBreakIn(p) ? p.why : upper(p.why)) : null,
        ]
          .filter(Boolean)
          .join(' · ') || null,
      tiles: null,
      values: { name: plainName(p.about.name) },
    };
    out.tiles = leadTiles(s, p, out);
    return out;
  }
  const values: Record<string, unknown> = {
    name: plainName(p.about.name),
    ...(known.values ?? {}),
  };
  const at = `problems.topic.${known.topic}`;
  const say = (part: string) => {
    const key = solved && s.has(`${at}.past.${part}`) ? `${at}.past.${part}` : `${at}.${part}`;
    if (!s.has(key)) return null;
    const text = s.t(key, values, known.plural).trim();
    return text || null;
  };
  const title = say('title')!;
  const line = say('line');
  const out: ProblemWords = {
    topic: known.topic,
    title: sentence(title, values),
    short: sentence(say('short') ?? title, values),
    line: line ? sentence(line, values) : null,
    tiles: null,
    values,
  };
  if (cause) out.tiles = likelyTiles(s, p, out);
  else out.tiles = leadTiles(s, p, out);
  return out;
}

/** "2 alerts, one cause"; "problems" when some of them have no alert. */
export const mergedWords = (s: Speak, r: Pick<ProblemRowView, 'head' | 'others'>): string =>
  s.t(
    [r.head, ...r.others].every((x) => x.alertId)
      ? 'problems.card.merged'
      : 'problems.card.mergedThings',
    { n: r.others.length + 1 },
  );

/** The row's muted line: how long, one thing worth knowing, and its cluster in Everything. */
export function subWords(
  s: Speak,
  r: ProblemRowView,
  w: ProblemWords,
  now: number,
  cluster?: string | null,
): string {
  const p = r.head;
  const f = p.facts;
  const parts: string[] = [];
  const at = str(f.notAfter);
  if (at && p.kind !== 'job')
    parts.push(
      s.t(Date.parse(at) < now ? 'problems.sub.expired' : 'problems.sub.expires', {
        date: dayWords(at, now, true),
      }),
    );
  else if (p.since) {
    const age = (now - Date.parse(p.since)) / 1000;
    parts.push(
      age > 86_400
        ? s.t('problems.sub.since', { date: dayWords(p.since, now, true) })
        : age < 60
          ? s.t('problems.when.justNow')
          : shortSpan(age),
    );
  } else if (r.group === 'unknown') parts.push(s.t('problems.sub.unknown'));
  if (r.others.length) parts.push(mergedWords(s, r));
  else if (p.kind === 'job' && num(f.exitCode))
    parts.push(s.t('problems.sub.exit', { code: num(f.exitCode) }));
  else if (w.tiles && p.causeState === 'likely') parts.push(w.tiles.to.words);
  else if (w.topic === 'own' && unnamed(p)) parts.push(plainName(p.about.name));
  else if (placeOf(p)) parts.push(placeOf(p)!);
  if (cluster) parts.push(cluster);
  return parts.join(' · ');
}

/** "17 min", "3 h": the row has little room. */
export const shortSpan = (seconds: number) =>
  seconds < 90 * 60
    ? `${Math.max(1, Math.round(seconds / 60))} min`
    : `${Math.round(seconds / 3600)} h`;
