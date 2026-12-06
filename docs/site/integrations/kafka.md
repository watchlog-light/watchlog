---
title: Kafka
description: Monitor Kafka on Kubernetes, Docker and Linux servers with WatchLog: brokers up, offline and under-replicated partitions, consumer-group lag per topic, and the consumer group that lost its members, read-only through the Kafka protocol, with no JMX agent and default alerts.
---

# Kafka

WatchLog finds Kafka from the images and ports your agents already see
(`apache/kafka`, `apache/kafka-native`, `bitnami/kafka`, `confluentinc/cp-kafka` and
Strimzi's, port 9092), on Kubernetes clusters and Linux servers. Open **Applications**,
press **Monitor** on the one you want, and choose how WatchLog logs in (on a PLAINTEXT
listener, nothing). Kafka 3.0 and later is supported, with ZooKeeper or KRaft; WatchLog is
tested on Kafka 4.1 (KRaft), 3.9 (KRaft) and 3.9 with ZooKeeper.

WatchLog reads Kafka through the Kafka protocol's admin API, the way a client does, and
never your messages. It doesn't need a Java agent in the broker (no JMX). What it asks,
all read-only:

- `Metadata`: the brokers, the controller, every partition with its leader, replicas and
  in-sync replicas;
- `ListOffsets`: each partition's end offset;
- `ListGroups`, `DescribeGroups` and `OffsetFetch`: each consumer group's state, its
  members (client id, the host they connect from, the partitions assigned) and its
  committed offsets;
- `DescribeLogDirs`: the size of each topic on each broker, and the disk under each
  broker's log directories (Kafka 3.3 and later);
- `DescribeConfigs`: each topic's retention and `min.insync.replicas`, when allowed;
- `DescribeQuorum`: the KRaft controllers, when allowed.

No call that changes anything is in WatchLog's code. The collector bootstraps from the
broker it discovered and learns the others from `Metadata`; every request stops after 2
seconds, and it asks every 15 seconds (sizes and configurations every 30).

Between two looks the collector compares what it read: a group whose members changed
rebalanced, a partition's leader moved, an in-sync replica set shrank or grew back, another
broker became the controller. Each is counted, so the page marks when it happened, and the
last day's changes (100 at most) say who: which member left which group, which leaders
moved from which broker to which.

**Time behind.** "audit is 22 minutes behind" is not in the protocol, and WatchLog reads no
message to know it. It keeps each topic's end offset over time, and a group is as far behind as
the time since the topic's end was where the group's committed offset is now. Offsets are summed
over a topic's partitions, so a partition that never committed can make it read longer.

**What it costs.** Measured against Kafka 4.1 and 3.9: one look takes 100 to 300 ms, almost all
waiting for the brokers. At the caps below (200 topics of 12 partitions, 100 groups), working
out what it read takes the agent about 3 ms and 1.4 MB of short-lived memory every 15 seconds.

## Connecting

- **Nothing (a PLAINTEXT listener):** no user, no password. The test says the cluster lets
  anyone in.
- **A user WatchLog creates (recommended with SASL):** WatchLog writes the commands with a
  new password, for your cluster or host: a SCRAM-SHA-512 user, and ACLs for `Describe` on
  the cluster, every topic and every group, plus `DescribeConfigs` on topics (for
  retention). For example:

  ```bash
  kubectl exec -it -n shop statefulset/kafka -- /opt/kafka/bin/kafka-configs.sh \
    --bootstrap-server localhost:9092 --alter --entity-type users --entity-name watchlog \
    --add-config 'SCRAM-SHA-512=[password=…]'
  kubectl exec -it -n shop statefulset/kafka -- /opt/kafka/bin/kafka-acls.sh \
    --bootstrap-server localhost:9092 --add --allow-principal User:watchlog \
    --operation Describe --cluster --topic '*' --group '*'
  kubectl exec -it -n shop statefulset/kafka -- /opt/kafka/bin/kafka-acls.sh \
    --bootstrap-server localhost:9092 --add --allow-principal User:watchlog \
    --operation DescribeConfigs --topic '*'
  ```

  On Docker it is `docker exec -it <container> …`. If your listener on 9092 itself needs
  a login, add `--command-config` with an admin's client properties. The `apache/kafka-native`
  image ships the broker only, without these tools: run them from an `apache/kafka`
  container on the same network, with `--bootstrap-server` set to the broker. WatchLog tries to log
  in every 5 seconds and the drawer turns green once it has checked what the user may
  describe.

- **An existing user:** its name and password, stored encrypted.
- **Your own Secret or file:** on Kubernetes, a Secret in the collector's namespace that
  WatchLog may read once you run the two `kubectl create role/rolebinding` lines it shows;
  on Docker, a file under `/etc/watchlog/secrets/` on the host.

With a password, WatchLog logs in with SASL and picks the first mechanism the broker
offers of SCRAM-SHA-512, SCRAM-SHA-256 and PLAIN. If the listener wants TLS, WatchLog uses
it; the certificate is not verified, as for MongoDB and PostgreSQL's `sslmode=prefer`.

Each missing ACL costs only its panels, and the page names it: `Describe` on groups
(consumer groups and lag), `Describe` on the cluster (topic sizes, the KRaft quorum),
`DescribeConfigs` on topics (retention).

### Advertised listeners

A Kafka client connects to the address each broker **advertises**, not to the one it
started from. In Compose that is often a service name (`kafka:9092`) that the host, where
the collector runs, can't resolve; on Kubernetes it is usually the pod's DNS name, which
resolves. When an advertised name doesn't resolve, or names `localhost`, WatchLog connects
to the address of the pod or container it discovered instead. Nothing to change on your
side.

## What you see

The page is one scroll (1.7), top to bottom:

- **Right now.** One sentence ("Group audit is 22 minutes behind and has no members.", "Group
  billing is 4 minutes behind and keeps rebalancing.", "Broker 2 doesn't answer." or "Every
  consumer group keeps up."), the cause in a line ("audit-7c9f…, its last member, was
  OOMKilled at 14:02"), **See what broke**, **Open** the workload that ended, and four numbers:
  messages in and read a second, the largest lag, and partitions in trouble.
- **The chart**, with four views: **Messages in and out** (end offsets against committed
  offsets), **Lag** (one line per group, by name, the groups that lag most), **Bytes** (from a
  JMX exporter when there is one, else from the agents' network flows) and **Partition health**
  (without a leader, under `min.insync.replicas`, under-replicated, stacked). Members that left,
  leaders and the controller moving, rollouts and your change events are pills on it. Drag to
  choose a period; everything below follows it.
- **Producers, topics, consumer groups**, in three columns. Ribbons go from each topic to the
  groups that read it (from their committed offsets), as wide as they read. Kafka doesn't say
  which client writes which topic, so producers are a ranked list: the clients that mostly send,
  by the bytes they send. Click a topic, a group or a client to open it.
- **Consumer groups**, worst first: no members, a partition without a leader, rebalancing,
  falling behind, each with its members, lag and time behind. **All N groups** opens the whole
  list.
- **Why it lags**: a group with no members (and the member that ended, and how), a topic it
  reads with partitions without a leader, a group that keeps rebalancing, members too slow for
  what comes in, a broker down, partitions under `min.insync.replicas`. Each with its share of
  the lag, in plain words.
- **Everything else:** Brokers (answering, and produce and fetch p99 from a JMX exporter),
  Partitions, Disk (the logs, the disk under them and when it is full at the last hour's
  growth) and Controller (which broker, the KRaft quorum, how often it moved).

**Drawers.** A **group** (the cause first; its state, members, lag and time behind; lag and
reads by topic over time; the 50 partitions lagging most with the member that has each; its
members now and those that ended; its joins and leaves and rebalances), a **topic** (messages in,
size against retention, the groups that read it, its partitions in trouble), a **broker** (its
logs and free disk, partitions and leaders over time, the leaders that moved) and a **client**.

Everything the earlier tabs showed is in a drawer of its own, with the same panels:

| View             | What it shows                                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview         | Brokers up of those known, offline and under-replicated partitions, messages in per second, consumer groups (and how many have no members), the largest lag; messages in by topic; lag per group; the groups: state, members, topics, lag and lag in time |
| Topics           | The largest topics; the busiest by messages in; every topic: partitions, replication factor, offline and under-replicated partitions, retention, size                                                                                                     |
| Consumer groups  | Lag per group and topic; messages consumed per second per group; the members: client id, the workload or container they run in, the partitions assigned                                                                                                   |
| Brokers          | The brokers: id, host, rack, controller, reachable (and the KRaft quorum when allowed); partitions and leaders per broker; log size per broker                                                                                                            |
| Broker internals | Bytes in and out, messages in and requests per second, from your Prometheus endpoint (only when there is one, see below)                                                                                                                                  |
| Setup            | What WatchLog reads, which ACL is missing and the one step that adds it                                                                                                                                                                                   |

WatchLog keeps the 200 largest topics and the 100 groups that lag most, whatever the size
of the cluster, and the 50 partitions that lag most one by one. Only offline and
under-replicated partitions are listed one by one (the first 50).

### Broker internals

If your brokers already expose a Prometheus endpoint (the JMX exporter, Strimzi's or
Bitnami's), WatchLog finds it on its own on port 9404 (Strimzi), 5556 (Bitnami) or 7071,
at `/metrics`, and reads it into the **Broker internals** view (in the list under the cards), and the median and 99th
percentile of Produce and consumer Fetch requests into the Brokers card. Nothing else
depends on it, and WatchLog never asks you to install it.

## What WatchLog tells you

- **A consumer group lost its members** while its lag grows, and which member it lost:
  WatchLog remembers each group's members (their client id and the host they connected
  from), maps that address to a workload or container, and says how it ended: OOM-killed,
  crash-looping, exited, or gone. When the address is no longer known, the clients
  connected to the broker port in the last 24 hours that ended since stand in (seen by the
  agents' network flows), as for RabbitMQ.
- Offline partitions (no leader: nobody can write to or read from them), with the topic.
- Under-replicated partitions (an in-sync replica is missing), with the topic.
- A broker gone from the cluster.
- A group whose lag keeps growing although it has members (they're slower than the
  producers).

When a group stops consuming, **probable cause** follows the finding to the member it
lost and that member's own cause: "group audit is falling behind because its member
shop/audit is OOM-killed at its 64 MiB memory limit".

## Default alerts

Created when you start monitoring; the drawer's ticks decide which start on.

- Offline partitions for a minute (critical)
- Under-replicated partitions for 5 minutes (warning)
- A broker down for a minute (critical)
- A group's lag grows for 10 minutes (warning)
- A group lost its members while its lag grows, for 5 minutes (warning; critical until
  1.8.2: a consumer that runs on a schedule loses its members between runs)
- The service unreachable, or slow to connect (every service has these)

Each can be changed, and reset to its default, in the rule editor.

## Ask your cluster (MCP)

`get_application` returns the Kafka service's brokers, partitions, groups with their lag
and state, and its findings with the member a group lost; `list_applications` lists it
with its health. Metrics such as `kafka.group.lag` can be read and used in rules like any
other.

## Not available

- **Request latency and request handler idle time** are JMX metrics, outside the Kafka
  protocol. Without a Prometheus endpoint they aren't shown; bytes in and out then come from
  the agents' network flows.
- **Which producer writes which topic.** The protocol doesn't say it (`DescribeProducers`
  sees idempotent producers only, without their address), so producers are listed by the
  bytes they send, not tied to topics.
- **Messages in per second** is the growth of the end offsets, labelled "offsets/s":
  transaction markers and compaction make it approximate.
- **Lag in time** isn't in the protocol: WatchLog works it out from the end offsets it kept
  (see Time behind above), up to 6 hours back; further, it says "> 6 h".
- **ZooKeeper's own health** isn't read; on a ZooKeeper cluster WatchLog reads the
  brokers.
- **Redpanda** speaks the protocol and may work, but isn't tested.
