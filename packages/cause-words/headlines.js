// SPDX-License-Identifier: AGPL-3.0-only
// The first sentence of a probable-cause answer (causes.headline.<code>, ADR-147), in
// vue-i18n's message format: `{fact}` placeholders, "singular | plural" picked by `n`. The
// dashboard's panel and Needs attention and the notifications' "Likely cause:" line render
// these same templates (ADR-157), so the two can't drift. Facts that need formatting are
// formatted by causeValues() in index.js first.
/** @type {Record<string, string>} */
export const HEADLINES = {
  none_no_changes:
    "We checked one thing around {name} and it doesn't explain it. Nothing changed in the {minutes} minutes before. | We checked {n} things around {name} and none of them explains it. Nothing changed in the {minutes} minutes before.",
  none_found:
    'No rule explains what happens to {name}. We checked one thing. | No rule explains what happens to {name}. We checked {n} things; {found} of them found something to look at.',
  none_gone: "{host} no longer reports {name}, so WatchLog couldn't check what happened to it.",
  none_not_recorded:
    'No cause was recorded while this alert was firing, and WatchLog never works one out afterwards from what it sees now.',
  // ADR-321: at 0 on purpose. A statement, not a cause: a workload scaled to 0 and the callers
  // whose calls fail since then, when any; on a Server fleet, a service or container stopped,
  // not failed.
  scaled_to_zero: '{name} is scaled to 0: it wants no pods, so it runs none.',
  scaled_to_zero_at: '{name} is scaled to 0 since {time}, so it runs no pods.',
  scaled_to_zero_change: '{name} is scaled to 0 since {time}, so it runs no pods: “{change}”.',
  scaled_to_zero_callers:
    '{name} is scaled to 0: it wants no pods, so it runs none. Calls to it from {callers} fail.',
  scaled_to_zero_at_callers:
    '{name} is scaled to 0 since {time}, so it runs no pods. Since then, calls to it from {callers} fail.',
  scaled_to_zero_change_callers:
    '{name} is scaled to 0 since {time}, so it runs no pods: “{change}”. Since then, calls to it from {callers} fail.',
  stopped: "{name} is stopped. It didn't fail.",
  stopped_at: "{name} is stopped since {time}. It didn't fail.",
  none_flows_off:
    "Nothing on {name} itself explains it. Without network flows we couldn't check the services it calls.",
  possible:
    'Nothing proves one cause for {name}. This one could explain it. | Nothing proves one cause for {name}. These {n} could explain it.',
  oom_limit:
    '{name} is OOM-killed when it reaches its {limit} memory limit: once in the last hour. | {name} is OOM-killed when it reaches its {limit} memory limit: {n} times in the last hour.',
  oom_limit_restarts:
    '{name} is OOM-killed when it reaches its {limit} memory limit; it restarted once in the last hour. | {name} is OOM-killed when it reaches its {limit} memory limit; it restarted {n} times in the last hour.',
  oom_limit_last: '{name} was OOM-killed when it reached its {limit} memory limit.',
  server_oom:
    '{name} is OOM-killed: it has no memory limit of its own, so the server ran low on memory. Once in the last hour. | {name} is OOM-killed: it has no memory limit of its own, so the server ran low on memory. {n} times in the last hour.',
  crash_exit:
    '{name} keeps exiting with code {exitCode}: {n} restart in the last hour. | {name} keeps exiting with code {exitCode}: {n} restarts in the last hour.',
  crash_exit_every: '{name} exits with code {exitCode} about every {every}.',
  crash_exit_once: '{name} exited with code {exitCode}.',
  bad_change_crash:
    '{name} fails since its last change: the new version exits with code {exitCode}.',
  bad_change_oom:
    '{name} fails since its last change: the new version is OOM-killed at its {limit} memory limit.',
  bad_change: '{name} fails since its last change.',
  image_pull: "{name} can't start: it can't pull its image {image}.",
  image_pull_change:
    "{name}'s new pods can't start: they can't pull {image}, the image it was changed to.",
  unschedulable_cpu:
    "{name} can't be scheduled: it requests {request} CPU, and no node has that much free.",
  unschedulable_memory:
    "{name} can't be scheduled: it requests {request} of memory, and no node has that much free.",
  unschedulable_resource: "{name} can't be scheduled: no node has enough {resource} free.",
  unschedulable_selector:
    "{name} can't be scheduled: no node matches its node selector or affinity.",
  unschedulable_taint: "{name} can't be scheduled: the nodes have taints it doesn't tolerate.",
  unschedulable_cordoned:
    "{name} can't be scheduled: the node it may run on is cordoned. | {name} can't be scheduled: the nodes it may run on are cordoned.",
  unschedulable_other: "{name} can't be scheduled. The scheduler says: {message}.",
  job_failed_exit:
    "{name}'s run {job} failed: its pods exited with code {exitCode} until it gave up.",
  // ADR-337: its runs end OOM-killed at the memory limit.
  job_failed_oom: "{name}'s runs are killed when they reach their {limit} memory limit.",
  job_failed: "{name}'s run {job} failed.",
  // 1.28 (ADR-337): what the platform itself says, load and the network.
  config_missing: "{name} needs the {kind} {ref}, and it isn't there.",
  config_missing_key: "{name} needs the key {key} from the {kind} {ref}, and it isn't there.",
  config_missing_item: "{name} needs the key {key} from a {kind}, and it isn't there.",
  config_missing_file: "{name} needs its environment file {path}, and it isn't there.",
  config_missing_file_any: "{name} needs an environment file that isn't there.",
  claim_no_class:
    "No storage was made for {name}: its volume claim {claim} asks for the storage class {storageClass}, which doesn't exist.",
  claim_no_volume:
    'No storage was made for {name}: no volume fits its claim {claim}, and the cluster has no default storage class to make one.',
  claim_failed: 'No storage was made for {name}: its volume claim {claim} fails with “{said}”.',
  claim_missing: "{name} can't start: the volume claim {claim} it uses doesn't exist.",
  claim_pending: '{name} waits for storage: its volume claim {claim} has no volume yet.',
  claim_unbound: '{name} waits for storage: a volume claim it uses has no volume yet.',
  volume_attached: "{name} can't get its volume {volume}: another node still has it, for {pods}.",
  volume_not_mounted: "{name} can't use its volume {volume}: “{said}”.",
  mount_failed: "{name} failed: {path} couldn't be mounted.",
  evicted_storage: '{name} was evicted: it wrote more than its {limit} storage limit.',
  volume_full: '{name} fails while its volume {claim} is {pct}% full.',
  start_command_missing: "{name} can't start: its start command {command} doesn't exist.",
  start_command_denied: "{name} can't start: it isn't allowed to run its start command {command}.",
  start_command_arch:
    "{name} can't start: this machine can't run its start command {command} (another processor, or not a program).",
  start_command_interpreter:
    "{name} can't start: the program that should run {command} doesn't exist (its first line names it).",
  start_command_refused: "{name} can't start: “{said}”.",
  start_command_exit_missing:
    "{name} exits with code {exitCode}, which a shell uses for a command it can't find.",
  start_command_exit_denied:
    "{name} exits with code {exitCode}, which a shell uses for a command it can't run.",
  start_identity_root: "{name} can't start: it may not run as root, and its image does.",
  start_identity_named:
    "{name} can't start: it may not run as root, and its image names the user {user} without a number, so nothing proves it isn't root.",
  start_identity_user: "{name} can't start: the user it should run as doesn't exist.",
  start_identity_group: "{name} can't start: the group it should run as doesn't exist.",
  start_identity_directory:
    "{name} can't start: the folder it should run in, {path}, doesn't exist.",
  signal_crash: '{name} keeps crashing on an error in its code ({signal}).',
  signal_crash_once: '{name} crashed on an error in its code ({signal}).',
  signal_crash_memory: '{name} keeps crashing on a memory error in its code ({signal}).',
  signal_crash_memory_once: '{name} crashed on a memory error in its code ({signal}).',
  // 1.29 (ADR-338): what its last log lines said.
  port_in_use_by: "{name} can't start: {owner} already listens on port {port}.",
  port_in_use: "{name} can't start: port {port} is already in use.",
  port_in_use_any: "{name} can't start: the port it wants is already in use.",
  permission_denied: "{name} fails because it isn't allowed to use {path}.",
  permission_denied_read_only:
    "{name} fails because it can't write to {path}: that place is read-only.",
  permission_denied_read_only_any: '{name} fails because it writes to a place that is read-only.',
  permission_denied_port: "{name} can't start: it isn't allowed to open port {port}.",
  permission_denied_any: "{name} fails because it isn't allowed to do something it needs.",
  auth_failed: '{name} fails because {app} refuses its login.',
  schema_missing: "{name} fails because the table {table} doesn't exist.",
  schema_missing_column: "{name} fails because the column {column} doesn't exist.",
  schema_missing_database: "{name} fails because the database {database} doesn't exist.",
  schema_missing_any: "{name} fails because something it needs in its database doesn't exist.",
  file_missing: "{name} fails because {path} isn't there.",
  file_missing_module: "{name} fails because the module {module} isn't there.",
  file_missing_any: "{name} fails because a file it needs isn't there.",
  env_missing: "{name} fails because {variable} isn't set.",
  env_missing_any: "{name} fails because a variable it needs isn't set.",
  config_invalid: "{name} fails because it can't read its settings: {path}, line {line}.",
  config_invalid_line: "{name} fails because it can't read line {line} of its settings.",
  config_invalid_any: "{name} fails because it can't use its settings.",
  tls_error_expired: '{name} fails because the certificate of {host} has expired.',
  tls_error_expired_any: '{name} fails because the certificate of a service it calls has expired.',
  tls_error_authority: "{name} fails because it doesn't trust the certificate of {host}.",
  tls_error_authority_any:
    "{name} fails because it doesn't trust the certificate of a service it calls.",
  tls_error_name: '{name} fails because the certificate of {host} is for another name.',
  tls_error_name_any:
    '{name} fails because the certificate of a service it calls is for another name.',
  fd_exhausted: '{name} fails because it has too many files open.',
  heap_exhausted: '{name} fails because it fills the memory that {runtime} allows it.',
  heap_exhausted_limit:
    '{name} fails because it fills the {limit} of memory that its runtime allows it.',
  connect_timeout: "{name} fails because {target} doesn't answer in time.",
  connect_timeout_any: "{name} fails because a service it calls doesn't answer in time.",
  tls_error_early: "{name} fails because the certificate of {host} isn't valid yet.",
  tls_error_early_any:
    "{name} fails because the certificate of a service it calls isn't valid yet.",
  // 1.30 (ADR-339): what the machine under it has run out of or waits for.
  inodes_full:
    '{name} fails because the disk of {host} has no inode left: no new file can be made on {mount}.',
  inodes_full_claim:
    '{name} fails because its volume {claim} has no inode left: no new file can be made on it.',
  disk_read_only:
    '{name} fails because the disk of {host} is read-only: nothing can be written to {mount}.',
  conntrack_full:
    '{name} fails because the connection table of {host} is full: the kernel drops new connections.',
  accept_queue_full:
    "{name} doesn't accept connections as fast as they arrive, so the kernel drops some.",
  clock_ahead: '{name} may refuse a valid certificate: the clock of {host} is {off} ahead.',
  clock_behind: '{name} may refuse a valid certificate: the clock of {host} is {off} behind.',
  disk_slow: '{name} may wait for the disk of {host}: a request to {dev} takes {ms} ms.',
  fd_limit_near: '{name} has {pct}% of the files open that it may.',
  memory_thrash: '{name} may wait for memory: programs on {host} wait for it {pct}% of the time.',
  volume_full_host: '{name} fails because {host} has no space left: its disk is {pct}% full.',
  liveness_killed: '{name} is restarted because its health check fails.',
  watchdog_killed:
    'systemd stopped {name}: it no longer reported that it was alive (its watchdog).',
  start_timeout: "{name} is restarted because it isn't up in time: its startup check fails.",
  start_timeout_unit: '{name} took too long to start, so systemd stopped it.',
  readiness_failing: "{name} runs, but it isn't ready for traffic: its readiness check fails.",
  readiness_failing_container: '{name} runs, but its health check fails.',
  quota_exceeded:
    "{name} can't get new pods: the quota {quota} allows {limited} for {resource}, {used} is in use and one more pod asks for {requested}.",
  quota_unset: "{name} can't get new pods: the quota {quota} only takes pods that set {resource}.",
  limit_range: "{name} can't get new pods: the namespace says “{rule}”, and it asks for {asked}.",
  admission_denied_level:
    "A cluster rule refuses the new pods of {name}: Pod Security “{level}” doesn't allow {said}.",
  admission_denied_policy:
    'A cluster rule refuses the new pods of {name}: the policy {policy} says “{said}”.',
  admission_denied_webhook:
    'A cluster rule refuses the new pods of {name}: {webhook} says “{said}”.',
  admission_webhook_down:
    "{name} can't get new pods: the cluster must ask {webhook} first, and calling it fails.",
  dns_failing:
    "{name}'s DNS lookups fail {perMinute} [[time/times]] a minute: no answer, or an error from the DNS server.",
  dns_failing_others:
    "The DNS server doesn't answer {name} and {others} others: their lookups fail in the same minutes.",
  hpa_at_max: '{name} is slow and already runs its maximum of {max} [[pod/pods]].',
  hpa_at_max_surge:
    '{name} is slow and already runs its maximum of {max} [[pod/pods]], with {times} [[time/times]] its usual traffic.',
  traffic_rose:
    '{name} is slow because it gets {times} [[time/times]] its usual traffic: {now} requests a second instead of {usual}.',
  traffic_rose_connections:
    '{name} is slow because it gets {times} [[time/times]] its usual traffic: {now} new connections a second instead of {usual}.',
  packet_loss: 'Packets get lost between {name} and {target}: {pct}% are sent again.',
  packet_loss_all: 'Packets get lost on the connections of {name}: {pct}% are sent again.',
  oom_limit_near: '{name} is close to its {limit} memory limit.',
  // 0.16 (ADR-233): the network under the node or server.
  network_port_down: '{name} fails since the switch port of {host} went down ({device} · {port}).',
  network_device_rebooted: '{name} fails since {device}, the switch {host} is behind, rebooted.',
  network_uplink_errors:
    'The uplink of {device} is dropping packets, and {host} is behind it; that can slow {name}.',
  // ADR-187: the egress alerts' rule; `n` is the minutes from the change to the first connection.
  change_before_egress_image:
    'Started 1 minute after {name} was changed to image {image}. | Started {n} minutes after {name} was changed to image {image}.',
  change_before_egress_rollout:
    'Started 1 minute after {name} rolled out revision {to}. | Started {n} minutes after {name} rolled out revision {to}.',
  change_before_egress_recreate:
    'Started 1 minute after {name} was re-created from {image}. | Started {n} minutes after {name} was re-created from {image}.',
  change_before_egress_compose:
    'Started 1 minute after Compose project {project} was brought up. | Started {n} minutes after Compose project {project} was brought up.',
  node_or_host_held_cordoned:
    "{name} can't be scheduled: node {node}, where it may run, is cordoned and takes no new pods.",
  node_or_host_held_not_ready:
    "{name} can't be scheduled: node {node}, where it may run, isn't Ready.",
  node_or_host_held_pressure:
    "{name} can't be scheduled: node {node}, where it may run, is under {condition}.",
  node_or_host_not_ready: "{name} runs on node {node}, which isn't Ready ({status}).",
  node_or_host_evicted: '{name} was evicted: node {node} ran low on {resource}.',
  node_or_host_evicted_node: '{name} was evicted: its node ran low on {resource}.',
  node_or_host_oom_no_limit:
    '{name} is OOM-killed because node {node} runs out of memory: it has no memory limit of its own.',
  node_or_host_oom_pressure:
    '{name} is OOM-killed below its {limit} memory limit while node {node} is short of memory.',
  node_or_host_pressure: '{name} fails on node {node}, which is under {condition}.',
  node_or_host_node_restarted: '{name} restarted when node {node} restarted at {time}.',
  node_or_host_host_restarted: '{name} stopped when host {host} restarted at {time}.',
  node_or_host_docker_restarted: '{name} stopped when Docker on host {host} restarted at {time}.',
  node_or_host_silent:
    'Host {host} has sent nothing for {minutes} min: what WatchLog shows of {name} is from before.',
  node_or_host_never: 'Host {host} has never reported: WatchLog has nothing current about {name}.',
  node_or_host_oom_host:
    '{name} is OOM-killed because host {host} runs out of memory: it has no memory limit of its own.',
  node_or_host_oom_host_full:
    '{name} is OOM-killed below its {limit} memory limit while host {host} is nearly out of memory.',
  node_or_host_host_disk: '{name} fails on host {host}, whose disk is {pct}% full.',
  node_or_host_host_memory: '{name} fails on host {host}, whose memory is {pct}% used.',
  cpu_throttled: '{name} is CPU-throttled {pct}% of the time at its {cpuLimit} CPU limit.',
  cpu_throttled_share: '{name} is CPU-throttled {pct}% of the time at its CPU limit.',
  dependency_down: '{name} fails because {target} is down: none of its pods is ready.',
  dependency_down_unit: '{name} fails because {target} is down.',
  dependency_down_scaled:
    '{name} fails because {target} was scaled to 0: nothing answers its calls.',
  dependency_down_scaled_back:
    '{name} failed because {target} was scaled to 0: nothing answered its calls until it was scaled up again.',
  dependency_down_oom:
    '{name} fails because {target} is down: it is OOM-killed at its {limit} memory limit.',
  dependency_down_crash:
    '{name} fails because {target} is down: it keeps exiting with code {exitCode}.',
  dependency_down_change: '{name} fails because {target} is down since its last change.',
  dependency_down_pull: "{name} fails because {target} is down: it can't pull its image {image}.",
  dependency_down_stopped:
    '{name} fails because {target} was stopped (exit code {exitCode}): nothing answers its calls.',
  dependency_down_node:
    '{name} fails because {target} is down: node {node} under it keeps it from running.',
  dependency_down_host:
    '{name} fails because {target} is down: host {node} under it keeps it from running.',
  certificate_expired:
    "{name} can't connect securely to {target}: its certificate for {cert} expired a day ago. | {name} can't connect securely to {target}: its certificate for {cert} expired {n} days ago.",
  certificate_mismatch:
    "{name} can't connect securely to {target}: its certificate for {cert} doesn't cover {asked}.",
  scheduled_job_failed: '{name} is run by the scheduled job {job}, whose last run failed.',
  scheduled_job_failed_exit:
    '{name} is run by the scheduled job {job}, whose last run failed with exit code {exitCode}.',
  connection_refused:
    "{name}'s connections to {target} on port {port} fail: {target} runs, but nothing accepts connections on that port.",
  connection_refused_noport:
    "{name}'s connections to {target} fail: {target} runs, but nothing accepts them.",
  dns_nxdomain:
    "{name}'s lookups fail: a name it looks up doesn't exist (NXDOMAIN {perMinute} [[time/times]] a minute).",
  dns_nxdomain_change:
    "{name}'s lookups fail since its last change: a name it looks up doesn't exist (NXDOMAIN {perMinute} [[time/times]] a minute).",
  bad_change_slow:
    "{name} is slow since {target}'s last change: its calls to {target} take {p95} at p95.",
  bad_change_errors:
    "{name} fails since {target}'s last change: {pct}% of its calls to {target} answer 5xx.",
  cpu_throttled_dependency:
    '{name} is slow because {target} is CPU-throttled {pct}% of the time at its {cpuLimit} CPU limit: its calls to {target} take {p95} at p95.',
  cpu_throttled_dependency_share:
    '{name} is slow because {target} is CPU-throttled {pct}% of the time at its CPU limit: its calls to {target} take {p95} at p95.',
  app_consumer_oom:
    '{queue} is filling up because its consumer {consumer} is OOM-killed at its {limit} memory limit.',
  app_consumer_crash:
    '{queue} is filling up because its consumer {consumer} keeps exiting with code {exitCode}.',
  app_consumer_ended: '{queue} is filling up because its consumer {consumer} ended ({how}).',
  app_consumer_change:
    '{queue} is filling up because its consumer {consumer} fails since its last change.',
  app_group_oom:
    'Consumer group {group} falls behind because its member {member} is OOM-killed at its {limit} memory limit.',
  app_group_crash:
    'Consumer group {group} falls behind because its member {member} keeps exiting with code {exitCode}.',
  app_group_ended: 'Consumer group {group} falls behind because its member {member} ended ({how}).',
  app_group_change:
    'Consumer group {group} falls behind because its member {member} fails since its last change.',
  app_pg_held:
    '{name} is at {pct}% of max_connections: {holder} holds one of them. | {name} is at {pct}% of max_connections: {holder} holds {n} of them.',
  app_lock_held:
    "{name}'s writes wait on a row lock in {table}: {holder} holds it, its transaction open for {held}.",
  app_lock_held_any:
    "{name}'s writes wait on a row lock: {holder} holds it, its transaction open for {held}.",
  app_collscan:
    '{name} runs slow collection scans on {ns} ({perMin} a minute): {holder} sends them.',
  app_no_server: '{name} answers 503 itself ({answered}/s): {backend} has no server up.',
  app_no_server_scaled: '{name} answers 503 itself ({answered}/s): {backend} was scaled to 0.',
  app_redis_held:
    '{name} is evicting keys ({evictPerMin} a minute): keys under {prefix} hold {pct}% of its memory, and {noTtl}% of them never expire.',
  app_redis_filling:
    '{name} is evicting keys ({evictPerMin} a minute): keys under {prefix} grew from {from}% to {pct}% of its memory in two hours.',
  app_finding_caller:
    "{name}'s calls to {app} fail or slow down, and WatchLog sees a problem on {app}.",
};
