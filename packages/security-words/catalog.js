// SPDX-License-Identifier: AGPL-3.0-only
// The checks of the Security page (SPEC §4.20): which area each belongs to, how strong what it
// finds is, and on which side it has a form. Every count anywhere (the page, the docs, MCP) is
// computed from this list, never written by hand.

/** The areas, in the page's order. */
export const AREAS = ['ports', 'logins', 'programs', 'changes', 'network', 'containers', 'updates'];

/**
 * The checks. `level`: `break-in` is strong by itself, `odd` is new and may be yours, `fix` is
 * an open door. `sides`: `servers`, `kubernetes` or both. `part`: the parts of the agents'
 * reports it needs (the first one that couldn't be looked at says why).
 */
export const CHECKS = {
  docker_api_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  redis_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  postgres_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  mysql_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  mongodb_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  kafka_es_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  ssh_password: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  ssh_root: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  admin_page_open: { area: 'ports', level: 'fix', sides: ['servers', 'kubernetes'] },
  kube_api_open: { area: 'ports', level: 'fix', sides: ['kubernetes'] },
  service_db_public: { area: 'ports', level: 'fix', sides: ['kubernetes'] },
  port_new: { area: 'ports', level: 'odd', sides: ['servers', 'kubernetes'] },
  firewall_off: { area: 'ports', level: 'fix', sides: ['servers'] },
  login_guessing: { area: 'logins', level: 'fix', sides: ['servers', 'kubernetes'] },
  login_after_guessing: { area: 'logins', level: 'break-in', sides: ['servers', 'kubernetes'] },
  login_new_network: { area: 'logins', level: 'odd', sides: ['servers', 'kubernetes'] },
  login_root: { area: 'logins', level: 'odd', sides: ['servers', 'kubernetes'] },
  login_password_unusual: { area: 'logins', level: 'odd', sides: ['servers', 'kubernetes'] },
  ssh_key_new: { area: 'logins', level: 'odd', sides: ['servers', 'kubernetes'] },
  user_new: { area: 'logins', level: 'odd', sides: ['servers', 'kubernetes'] },
  user_admin: { area: 'logins', level: 'odd', sides: ['servers', 'kubernetes'] },
  run_from_tmp: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  run_deleted: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  run_memory_only: { area: 'programs', level: 'break-in', sides: ['servers', 'kubernetes'] },
  mining: { area: 'programs', level: 'break-in', sides: ['servers', 'kubernetes'] },
  server_shell: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  fake_kernel_name: { area: 'programs', level: 'break-in', sides: ['servers', 'kubernetes'] },
  reverse_shell: { area: 'programs', level: 'break-in', sides: ['servers', 'kubernetes'] },
  exec_not_in_image: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  container_shell: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  scan_tool: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  process_hidden: { area: 'programs', level: 'break-in', sides: ['servers'] },
  secrets_read: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  logs_wiped: { area: 'programs', level: 'odd', sides: ['servers', 'kubernetes'] },
  cron_downloads: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  service_new: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  ld_preload: { area: 'changes', level: 'break-in', sides: ['servers', 'kubernetes'] },
  kernel_module_new: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  system_file_replaced: { area: 'changes', level: 'break-in', sides: ['servers', 'kubernetes'] },
  sshd_config_changed: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  sudoers_changed: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  login_log_emptied: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  security_service_stopped: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  dns_changed: { area: 'changes', level: 'odd', sides: ['servers', 'kubernetes'] },
  mining_pool: { area: 'network', level: 'break-in', sides: ['servers', 'kubernetes'] },
  tor: { area: 'network', level: 'odd', sides: ['servers', 'kubernetes'] },
  raw_ip: { area: 'network', level: 'odd', sides: ['servers', 'kubernetes'] },
  large_upload: { area: 'network', level: 'odd', sides: ['servers', 'kubernetes'] },
  attacking_others: { area: 'network', level: 'break-in', sides: ['servers', 'kubernetes'] },
  database_calls_out: { area: 'network', level: 'odd', sides: ['servers', 'kubernetes'] },
  cloud_keys: { area: 'network', level: 'odd', sides: ['servers', 'kubernetes'] },
  container_privileged: { area: 'containers', level: 'fix', sides: ['servers', 'kubernetes'] },
  container_docker_socket: { area: 'containers', level: 'fix', sides: ['servers', 'kubernetes'] },
  container_host_disk: { area: 'containers', level: 'fix', sides: ['servers', 'kubernetes'] },
  container_root: { area: 'containers', level: 'fix', sides: ['servers', 'kubernetes'] },
  cluster_admin_new: { area: 'containers', level: 'odd', sides: ['kubernetes'] },
  image_unknown_source: { area: 'containers', level: 'odd', sides: ['servers', 'kubernetes'] },
  pod_host_network: { area: 'containers', level: 'fix', sides: ['servers', 'kubernetes'] },
  container_escape: { area: 'containers', level: 'break-in', sides: ['servers', 'kubernetes'] },
  kernel_exploited: { area: 'updates', level: 'fix', sides: ['servers', 'kubernetes'] },
  package_exploited: { area: 'updates', level: 'fix', sides: ['servers', 'kubernetes'] },
  reboot_pending: { area: 'updates', level: 'fix', sides: ['servers', 'kubernetes'] },
  os_end_of_life: { area: 'updates', level: 'fix', sides: ['servers', 'kubernetes'] },
};

/**
 * What a program did once: it stays on the page for 7 days, or until somebody answers, though it
 * may be over by the time anybody looks.
 */
export const DEEDS = [
  'server_shell',
  'reverse_shell',
  'container_shell',
  'scan_tool',
  'secrets_read',
  'logs_wiped',
  'attacking_others',
  'cloud_keys',
  'container_escape',
];

/** Whether "It wasn't us, and it's dealt with" can be said: of what happened, not of what is. */
export const canBeDone = (code) => code === 'login_after_guessing' || DEEDS.includes(code);

/** The checks of one side, in the page's order; of one area with `area`. */
export function checksOf(side, area) {
  return Object.keys(CHECKS).filter(
    (code) => CHECKS[code].sides.includes(side) && (!area || CHECKS[code].area === area),
  );
}

/**
 * How a finding may be answered by who runs the machines: `ours` ("Yes, it's ours") for what is
 * new or odd, `purpose` ("It's on purpose") for an open door. null: a missing update is nobody's
 * purpose.
 */
export function answerOf(finding) {
  if (finding.level !== 'fix') return 'ours';
  return CHECKS[finding.code]?.area === 'updates' ? null : 'purpose';
}

/**
 * The order rows are shown in: the lowest first number is the most urgent. A break-in before
 * what is odd or open; then what gives somebody the whole machine, then data, then the rest.
 */
const FIRST = [
  'mining',
  'mining_pool',
  'attacking_others',
  'reverse_shell',
  'container_escape',
  'docker_api_open:used',
  'container_shell:used',
  'run_memory_only',
  'fake_kernel_name',
  'process_hidden',
  'run_from_tmp',
  'run_deleted',
  'exec_not_in_image',
  'login_after_guessing',
  'system_file_replaced:now',
  'ld_preload',
  'user_admin:root',
  'cron_downloads:runs',
  'cron_downloads:temp',
  'logs_wiped',
  'secrets_read',
  'server_shell',
  'tor',
  'scan_tool',
  'docker_api_open',
  'cluster_admin_new:anyone',
  'redis_open',
  'mongodb_open',
  'postgres_open:login',
  'kafka_es_open:elasticsearch',
  'kafka_es_open:kafka',
  'service_db_public',
  'kube_api_open',
  'admin_page_open',
  'login_log_emptied',
  'large_upload',
  'database_calls_out',
  'raw_ip',
  'cloud_keys',
  'container_shell',
  'login_root',
  'login_new_network',
  'login_password_unusual',
  'ssh_key_new',
  'user_admin:group',
  'user_new',
  'cron_downloads:saves',
  'service_new',
  'sshd_config_changed',
  'sudoers_changed',
  'security_service_stopped',
  'dns_changed',
  'kernel_module_new',
  'system_file_replaced:before',
  'login_guessing',
  'cluster_admin_new:new',
  'cluster_admin_new:namespace',
  'ssh_password',
  'ssh_root',
  'postgres_open:public',
  'mysql_open',
  'kernel_exploited',
  'package_exploited',
  'port_new',
  'image_unknown_source',
  'container_docker_socket',
  'container_host_disk',
  'container_privileged',
  'firewall_off',
  'os_end_of_life',
  'reboot_pending',
  'pod_host_network',
  'container_root',
];
/** The levels, the most serious first. */
export const LEVELS = ['break-in', 'odd', 'fix'];

/** Sorts two rows (`id` as rowsOf writes it, `level`). */
export function byUrgency(a, b) {
  const breakIn = (r) => (r.level === 'break-in' ? 0 : 1);
  const place = (r) => {
    const i = FIRST.indexOf(r.id);
    return i < 0 ? FIRST.length + LEVELS.indexOf(r.level) : i;
  };
  return breakIn(a) - breakIn(b) || place(a) - place(b);
}
