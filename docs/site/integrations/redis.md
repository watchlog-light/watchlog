---
title: Redis
description: Monitor Redis and Valkey on Kubernetes and Linux servers with WatchLog: what fills the memory, which command keeps the main thread busy and who sends it, clients against their buffer limits, streams and their groups, persistence and replication, with a read-only user that never reads a value.
---

# Redis

WatchLog finds Redis and Valkey servers from the images and ports your agents already see,
on Kubernetes clusters and on Linux servers (systemd services, process groups and
containers). Open **Applications**, press **Monitor** on the one you want, and choose how
WatchLog logs in. Versions 6.2 and later are supported, and Valkey 7.2 and later; WatchLog
is tested on Redis 6.2, 7.2 and 8 and on Valkey 8, standalone, with replicas, with
Sentinel and as a cluster.

The page answers four questions: **what fills the memory**, **what keeps the main thread
busy**, **which service sends it**, and **what changed**.

## What WatchLog reads, and what it never reads

WatchLog reads `INFO` (memory, commands and their latency percentiles, the main thread's
CPU, persistence, replication, keyspace), named settings with `CONFIG GET`, `MEMORY STATS`,
`SLOWLOG GET`, `LATENCY HISTOGRAM` and `LATENCY LATEST`, `CLIENT LIST`, a cluster's
`CLUSTER INFO` and `CLUSTER SHARDS`, and a Sentinel's masters from its `INFO`.

**What fills the memory** comes from a bounded sample of key names: `SCAN` with
`COUNT 100` and a short pause between calls, at most 20,000 names every 10 minutes, then
for each name its size (`MEMORY USAGE`, with Redis's default sampling), its type (`TYPE`)
and whether it has a TTL (`PTTL`), and for a collection its number of elements (`HLEN`,
`LLEN`, `SCARD`, `ZCARD`, `XLEN`). The sample stops early when Redis answers more slowly
than when it began. Only each prefix (`session:`), its size, keys, share with a TTL and
type leave the collector; a key's full name only if you turn **Show key names** on in the
service's settings. A pass picks up where the last one stopped, so on a large instance
every key is seen, a window at a time; a small one is sampled again every minute or two
within the same budget.

**Streams** are found by that sample. For each stream WatchLog reads `XLEN`, `XINFO GROUPS`,
`XINFO CONSUMERS` and the summary form of `XPENDING` (counts and the oldest pending
entry's id, which is its time). It never runs `XINFO STREAM`, which returns entries.

It **never reads a value**: no `GET`, no `KEYS`, no `MONITOR`, no `XINFO STREAM`. It never
changes state: no `CONFIG SET`, no `CLIENT KILL`, no `FLUSH`, no `DEBUG`. `CONFIG GET` is
only ever asked for named settings (`maxmemory`, `save`, `appendonly`, `bind`,
`protected-mode`, `latency-monitor-threshold`, `client-output-buffer-limit`), never a
pattern that could return `requirepass` or `masterauth`. Every call stops after 2 seconds.

### What it costs

Measured on Step 0's instances under load, between two snapshots of each instance's own
`commandstats` 150 s apart (the commands only the collector sends):

| Instance                                   | Calls a second | Redis time a second | Share of the main thread |
| ------------------------------------------ | -------------- | ------------------- | ------------------------ |
| Redis 6.2, 150 k keys (sampler at its cap) | 100            | 0.12 ms             | 0.012 %                  |
| Redis 7.2, 300 k keys (sampler at its cap) | 100            | 0.21 ms             | 0.021 %                  |
| Valkey 8, 220 k keys (sampler at its cap)  | 102            | 0.20 ms             | 0.020 %                  |
| Redis 8 cluster node, 1 k keys             | 0.3            | 0.05 ms             | 0.005 %                  |

Almost all of it is the key sampler, which reads at most 20,000 names every 10 minutes:
on a small instance it finishes in seconds and rests until the next window. Server status
is read every 15 seconds; clients, the slow log and streams every 30 seconds. The collector
took 12 MB of memory watching eight services.

## Connecting

- **No password:** nothing to set up. WatchLog tests the connection when the drawer opens.
  It tells you that the default user can run every command; a dedicated user is safer.
- **A read-only user WatchLog creates (recommended):** WatchLog writes the command with a
  new password, for your cluster or host, for example:

  ```bash
  kubectl exec -n shop statefulset/redis -- redis-cli ACL SETUSER watchlog reset on '>…' '~*' \
    +info +ping '+slowlog|get' '+slowlog|len' '+latency|latest' '+latency|histogram' \
    '+config|get' '+client|list' '+memory|stats' '+memory|usage' +scan +type +pttl \
    +hlen +llen +scard +zcard +xlen '+xinfo|groups' '+xinfo|consumers' +xpending \
    '+cluster|info' '+cluster|shards' '+acl|whoami'
  ```

  On a server it is `redis-cli …`, or `docker exec <container> redis-cli …` for a
  container. If your Redis needs a password for the admin connection, add `-a` (or set
  `REDISCLI_AUTH`). WatchLog tries to log in every 5 seconds and the drawer turns green
  when it can.

- **An existing user:** its name and password, stored encrypted. WatchLog checks which of
  the commands above it can run and says which panel needs what, with the `ACL SETUSER`
  line that adds it.
- **Your own Secret or file:** on Kubernetes, a Secret in the collector's namespace that
  WatchLog may read once you run the two `kubectl create role/rolebinding` lines it shows;
  on a server, a file under `/etc/watchlog/secrets/`.

Each command is named: the user gets no category (`+@read`), and only the reading
subcommands of `SLOWLOG` and `LATENCY` (their `RESET` writes). `~*` lets the sampler's
commands see key names; none of them returns a value. On a cluster, run it on every node.
On a Sentinel, which has its own users, the default user is enough: WatchLog reads only its
`INFO`.

### Managed services

**Amazon ElastiCache and MemoryDB** rename or drop `CONFIG`; WatchLog takes `maxmemory`
and its policy from `INFO` instead, and the panels that need another setting say "not
available on this server". **Upstash** answers only part of these commands; the same note
marks what it lacks, and the rest works. Their process isn't visible, so CPU and memory come
from Redis's own counters, and "does the next save fit" isn't said.

## What you see

The page is one scroll (1.7), top to bottom:

- **Right now.** One sentence ("Keys are being evicted.", "Redis is saturated by one command.",
  "The next save may not fit in memory." or "Everything is answering."), the cause in a line
  ("cart:* holds 58% of the memory, 92% of its keys without a TTL; catalog-import sends 71% of
  the bytes Redis receives"), **See what broke** (it scrolls to the cause), **Open** the
  workload behind it, and four numbers: memory used against `maxmemory`, the hit rate, commands
  a second and keys evicted a minute.
- **The chart**, with four views: **Memory** (used, the largest prefix, `maxmemory`),
  **Commands** (the busiest commands by name, stacked, the rest as one), **Hit rate** (with
  evictions a second on its own scale) and **Clients** (connected, blocked). Rollouts of the
  workloads that connect to Redis and the change events your scripts send to
  `POST /api/v1/events` are pills on it. Hover for each series; drag to choose a period, and
  every section and drawer below follows it.
- **Who uses what:** the busiest clients on the left (the workloads and containers whose
  network flows reach Redis, with the bytes each way; `CLIENT LIST` when there are no flows)
  and the heaviest commands on the right, by their share of Redis's time. Redis doesn't say
  which client sends which command, so these are two lists, not ribbons.
- **What fills the memory:** the key prefixes worst first, each with its share of the memory,
  its keys and the share with a TTL, a pill ("no TTL", "grows 2 MB a minute") and a sparkline.
  **All N prefixes** opens the whole Memory view.
- **Why it is slow or full**, from Redis's own numbers: a prefix that fills the memory, Redis
  full and evicting, one command taking the main thread, a stream group falling behind, a save
  that failed or may not fit, a replica down, clients refused. Each with its share, in plain
  words, with the field it comes from under it (`evicted_keys`, `commandstats`, the slow log).
  The hero, this section and the drawers say the same thing with the same shares.
- **Everything else:** Persistence, Replication, Clients and buffers, and Streams (only when
  there are streams), each with one number, one sentence and a bar.

**Drawers.** Every row and card opens a drawer, cause first: a **prefix** (its memory and keys
over time, its largest keys), a **command** (calls, failures and latency over time, its slow
log entries), a **client** (how it ended when it did, the bytes each way, the connections it
opened, its `CLIENT LIST` entries) and a **stream group** (lag and pending over time, its
consumers). The drawer is in the address, so you can send the link; Esc closes it.

Everything the earlier tabs showed is in a drawer of its own, with the same panels:

| View        | What it shows                                                                                                                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview    | The finding, the command flow, six tiles with what is usual, memory against `maxmemory`, evicted and expired keys, eight health checks                                                             |
| Memory      | Dataset, overhead and fragmentation; `maxmemory`, its policy, and when it fills at the last hour's growth; every prefix with its share, keys, TTL share, growth and type; the largest sampled keys |
| Commands    | The main thread's share of one core; each command's calls, mean, p50, p99 and p99.9 (7.0+) and failures; latency; the slow log, each entry with the workload that sent it                          |
| Clients     | Each workload's connections, blocked ones, subscribers, idle time, output buffer against its limit, connections opened and its last command; churn and refusals over time; `maxclients`            |
| Streams     | Only when there are streams: each group's consumers, lag, pending entries and the oldest pending; each consumer and when it last read                                                              |
| Persistence | The last save, how long it and its fork took; does the next save fit in the memory left; AOF size, rewrites and delayed fsyncs; changes since the last save                                        |
| Replication | Role, the link to the primary, how many seconds of writes the backlog holds; each replica's offset lag; role changes; a Sentinel's masters; a cluster's state, slots and nodes                     |
| Setup       | What WatchLog reads, what is missing and the one step that adds it; the service's settings                                                                                                         |

Links from before 1.7 (`?tab=memory`) open the same drawer, and a prefix's, a command's and a
stream group's pages keep their addresses.

## What WatchLog tells you

The finding puts the cause first:

- **What fills the memory:** "keys under session:\* grew to 58% of memory, and 92% of them
  have no TTL: keys are being evicted".
- **The main thread saturated:** busy most of one core whatever the memory says, with the
  costliest command in the slow log and who sends it ("KEYS, sent by report-cron").
- **A group nobody serves:** "group billing on orders is falling behind: its consumer
  billing-worker-1 has read nothing for 18 min", linked to its workload.
- **The next save may be killed for memory:** its copy-on-write against the memory left
  under the process's limit.
- Memory near `maxmemory`, keys evicted, a client near its output-buffer limit, a replica
  disconnected, a backlog too short to ride out a disconnect, a failed save, a cluster with
  failing slots, a master a Sentinel considers down, connections refused, blocked clients.
- Settings that hurt: no password while listening beyond the host, no `maxmemory`, the
  `noeviction` policy on an instance used as a cache, no persistence at all on one used as
  a store (with how many keys a restart loses), and on a server transparent huge pages set
  to always and `vm.overcommit_memory` 0.

When the main thread is saturated by a client's command or a stream group loses its
consumer, **probable cause** follows the finding to that workload or container.

## Default alerts

Created when you start monitoring; the drawer's ticks decide which start on. The Alerts
view offers the ones a service monitored before 1.4 doesn't have yet.

- Keys evicted where none were the day before (warning)
- The main thread saturated for 5 minutes (critical)
- The last RDB or AOF save failed (critical)
- A replica disconnected (critical)
- A stream group with lag and no consumer for 2 minutes (warning; critical until 1.8.2: a
  consumer that runs on a schedule leaves its group without one between runs)
- A client near its output-buffer limit for a minute (warning)
- Memory above 90 % of `maxmemory` for 5 minutes, keys being evicted, clients blocked for
  2 minutes (warning)
- The service unreachable, or slow to connect (every service has these)

Each can be changed, and reset to its default, in the rule editor.

## Not available

- **Which service writes a prefix:** without `MONITOR`, Redis doesn't say who wrote a key.
  `CLIENT LIST` shows each connection's last command, not its key, so the Clients view
  shows what each workload runs, and the prefixes show what fills the memory.
- **Latency percentiles on 6.2:** `INFO latencystats` comes with Redis 7.
- **Stream lag on 6.2:** `XINFO GROUPS` reports lag from Redis 7; on 6.2 the pending
  entries are shown.
- **Latency events with the monitor off:** the Persistence card says so and gives
  `CONFIG SET latency-monitor-threshold 100`.
- **Replication lag in seconds:** Redis reports offsets, not time. WatchLog shows how many
  bytes a replica is behind, and how many seconds of writes the backlog holds.
- **Slot imbalance on 6.2:** `CLUSTER SHARDS` comes with Redis 7; on 6.2 the cluster's
  state and slot counts are shown.
