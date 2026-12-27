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
