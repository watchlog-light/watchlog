---
title: Linux servers
description: Monitor Linux servers with WatchLog: every systemd service, every process group (PHP, Node, Go, Java, Python, anything) and every container, with exits, crashes and OOM kills from the kernel, alerts and probable cause. One command to install.
---

# Linux servers

A **Server fleet** is a group of Linux servers. On each one, WatchLog shows every workload
it runs, whatever it is and however it was started:

- **systemd services:** nginx, PostgreSQL, a Go binary with its own unit;
- **process groups:** a pm2 app, a PHP-FPM pool, a gunicorn app, a jar or a script started by
  hand, named by what they run, in any language;
- **containers:** Docker or Podman, with their Compose project.

No code changes, no exporters. Docker fleets from WatchLog 0.8 and earlier became Server
fleets in 0.9 and kept their history.

## Install

In WatchLog, **Settings → Clusters → Add**, choose **Servers**, then run the command it shows
on each server. Four ways, all with the same agent:

| Way         | Command                                                                          | For                                          |
| ----------- | -------------------------------------------------------------------------------- | -------------------------------------------- |
| One command | `curl -fsSL https://<your WatchLog>/install.sh \| sudo sh -s -- --token <token>` | Any distribution with systemd                |
| deb         | the package of your WatchLog's version, with the token in the environment        | Debian, Ubuntu                               |
| rpm         | the same, as an rpm                                                              | RHEL, Rocky, Alma, Fedora, Amazon Linux      |
| Docker      | `docker run … --pid host --cgroupns host …`                                      | When nothing should be installed on the host |

The script detects amd64 or arm64, checks the release's checksum (and its signature when
`cosign` is installed), installs two binaries in `/usr/bin` and their systemd units, and
starts them. The server shows in WatchLog within a minute; the page's checklist says when
its services, process groups and network map arrive.

```bash
# Upgrade to your WatchLog's version, keeping the configuration
curl -fsSL https://<your WatchLog>/install.sh | sudo sh -s -- --upgrade
# Remove everything: units, binaries, the watchlog user and /etc/watchlog
curl -fsSL https://<your WatchLog>/install.sh | sudo sh -s -- --uninstall
```

Supported: Ubuntu 20.04 and later, Debian 11 and later, RHEL, Rocky and Alma 8 and later,
Amazon Linux 2023, amd64 and arm64. Tested on Ubuntu 24.04, Debian 12 and Rocky 9 (SELinux
enforcing).

## Update the agents

When a server's agent is older than your WatchLog, its page shows **Agent 0.10.1 · update to
0.11.1**, and the fleet's Servers page says how many servers run an older agent. Either opens
the update command, filled in with your WatchLog's address and version:

- **Installed with the script:** `curl -fsSL https://<your WatchLog>/install.sh | sudo sh -s -- --upgrade`.
- **Installed from the deb or rpm:** the package of your WatchLog's version, installed over the old one.
- **Docker:** the container re-created with the token it already has (read with `docker inspect`
  on the server), so no new token is needed and the state volume is kept.

Agents from 0.11.1 report how they were installed, so the panel shows the one command that
fits; for older agents it shows every method, the script's first. A fleet with several
out-of-date servers also gets an SSH loop over them. Updates keep the configuration and never
need manual steps; after one, the version on the page changes within a minute. Each fleet's
**Settings** has an **Agents** section with the versions found and the same command, also when
everything is current: running it again repairs an install.

## What it runs as, and what it reads

- **Its own user, not root.** The agent runs as the user `watchlog` with exactly five
  capabilities: `CAP_BPF` and `CAP_PERFMON` (its eBPF programs), `CAP_SYS_PTRACE` (to see other
  users' processes), `CAP_DAC_READ_SEARCH` (their open sockets, pm2's files, the journal) and
  `CAP_SYS_RESOURCE` (eBPF maps on kernels before 5.11). The integrations collector has none.
- **What it reads:** `/proc`, the cgroups, systemd's unit states over D-Bus, pm2's pid and log
  files in each account's home (the home directories from `/etc/passwd`, nothing else of
  them), supervisord's configuration, and the Docker socket read-only when `watchlog` is in
  the `docker` group (the script adds it, and says so: that group can control Docker;
  `--no-docker` leaves it out, and containers don't show). With Podman, which has no `docker`
  group, the script and the packages give Podman's API socket to the group `watchlog` (a
  drop-in, `podman.socket.d/watchlog.conf`, removed on uninstall), with the same warning and
  the same `--no-docker`. Since 0.10, also the crontabs (`/etc/crontab`, `/etc/cron.d`, the
  users' crontabs), the names of the certificate stores' directories (Let's Encrypt, acme.sh,
  Caddy; no file in them), and what each listening TCP port presents in a TLS handshake
  ([Certificates and scheduled jobs](certificates-and-jobs.md)). Since 1.32, for the
  [Security page](security-checks.md), also the settings of SSH, `ufw` and `firewalld` and the
  database of installed packages; and it asks Redis, PostgreSQL, MongoDB, Elasticsearch, Kafka
  and Docker on this server whether they want a login, never with a password. Since 1.33 also
  SSH's lines in the system's log, the accounts, their groups and `authorized_keys`, sudo's rules,
  what starts with the server, its kernel modules and DNS servers, and the checksums of the
  system's core programs. Since 1.34 its eBPF programs also see which programs start, whom they
  connect to, and whether they open a file with passwords, empty a log or step out of a container;
  what isn't out of place is dropped in the kernel.
- **What never leaves the server:** command lines, arguments, environment values, passwords, keys
  and process ids. A process group is sent as its derived name only, with secrets redacted,
  and the base name of the executable it runs (`node`, never a path, except for a program that
  [Security](security-checks.md#programs) finds out of place); a cron job the same way
  (`pg_dump`, `artisan schedule:run`), never its crontab line. Of a service that can't start, the
  one path in its unit file that is missing on the server is sent (its command, folder
  or mount), never what is in it. Of the installed packages only those with a hole that is
  used in attacks are sent, and of a connection to a port only that there was one, never from
  whom.
- **What Security sends about people,** since 1.33: the name of an account and the address it came
  from when somebody logs in over SSH, the name of an account that is new or has a new key or new
  admin rights, and the addresses of those who were turned away. Since 1.34 also the addresses that a
  program talks to when that program is out of place.
  [The whole list, and how long it is kept](security.md#what-security-sends-about-people).
- The token is kept in `/etc/watchlog/agent.env`, mode 0640, owned by root and the `watchlog`
  group.

## Services, process groups and containers

**systemd services** are the units that run or failed: their state, CPU, memory against
`MemoryMax`, CPU throttling at `CPUQuota`, tasks, I/O, restarts, and every exit of their main
process with its code. The OS's own services (ssh, cron, journald…) are collected and folded
under **Show system services** on the server page.

**Process groups** are named by the first of these that applies:

1. your own rules (below);
2. pm2's apps, from pm2's pid files;
3. supervisord's programs;
4. PHP-FPM's pools (`pool www`);
5. gunicorn and uwsgi apps;
6. Java jars and main classes;
7. an interpreter's script (`python3 sync.py` is `sync.py`);
8. the executable.

A server shows at most 50 groups and 100 services; the rest are summed as "other processes".
A group inside a service (pm2's apps in `pm2-app.service`) is shown under it.

**Containers** are as on 0.8's Docker fleets, with their Compose project.

### Your own rules

**Settings → Clusters → your fleet → Process groups.** A rule matches on the executable's
name (a glob, `python*`), the systemd unit (a glob, `legacy-*.service`) and a pattern over the
arguments, and names the group; `$1`…`$9` are the pattern's captures:

| Executable | Unit               | Arguments  | Name     |
| ---------- | ------------------ | ---------- | -------- |
| `python*`  |                    | `-m (\w+)` | `py $1`  |
|            | `legacy-*.service` |            | `legacy` |

Rules come first, in order. **Try a process** previews a command line against them in the
browser; the agents evaluate them on the server, so command lines still never leave it. The
agents pick up a change within a minute.

## The Workloads page

The fleet's **Workloads** page reads like the Kubernetes one. It is grouped by server, each
saying how many workloads need attention. Under a server, every service has its process groups
nested under it; apps that pm2 or supervisord started outside systemd sit under pm2's or
supervisord's own row; containers sit under their Compose project. Each row shows its status
(Failing, Degraded or healthy), instances (running out of expected, where systemd knows), its
restarts in 24 hours, CPU and memory against `CPUQuota` and `MemoryMax`, a CPU trend, what it
runs (the executable's name, such as `node` or `php-fpm8.3`, or a container's image) and when
it last changed (a new executable, or the service restarted). Filter by source, by Failing or
by name.

**Hide system** is on by default and says how many workloads it hid: the OS's own (systemd,
ssh, cron, journald, containerd and its shims, shells, sudo, apt and dpkg, needrestart,
unattended-upgrades) and WatchLog's own agent and collector. WatchLog knows its own by their
units and binaries (`watchlog-agent.service` running `/usr/bin/watchlog-agent`, and the same
for `watchlog-integrations`) or, with `docker run`, by the image, never by a process's name:
another program called `watchlog-agent` stays visible. A process group whose processes have
all ended leaves the list after 10 minutes; its history stays, and the server's events keep it.

A workload's page has its charts over the top bar's time range: CPU and memory against its
limits, instances, threads and open files (a process group) or tasks and disk I/O (a
service), and its exits, starts, restarts and OOM kills with its releases marked.

A service that was stopped leaves the list; its page stays and says "stopped since 10:00. It
didn't fail." A container someone stopped (`docker stop`) says the same and is no problem,
whatever code it exited with ([At 0 on purpose](probable-cause.md#at-0-on-purpose)).

## Crashes, exits and OOM kills

WatchLog sees every process exit from the kernel (eBPF, `sched_process_exit`): its exit code
or signal, and whether the OOM killer chose it, for services and process groups alike, with
or without systemd. A **crash loop** is three failed exits or restarts in ten minutes. A
**release** is the executable replaced on disk: it is marked on the workload's timeline and
checked as a cause.

## Events

From agent 0.9.2, a server sends its own events, and the fleet's **Events** page lists them
next to its containers' events:

| Workload      | Events                                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service       | Failed (systemd's result and exit code), Started, Stopped, Restarted, UnitChanged (its unit file changed), OOMKilled (with its MemoryMax), Release  |
| Process group | FailedExit (its exit code or signal), CrashLoop and CrashLoopEnded, Appeared, Gone, OOMKilled (with the limit it hit, or the kernel's own), Release |
| Container     | As before: started, died, OOM-killed, health changes                                                                                                |

Repeated events are grouped like Kubernetes events: one row per workload and reason per day,
with how many times it happened and when it first and last did. An event names its unit or
its process group, never a pid or a command line.

The top bar filters by server and by workload. The facets are Kind (Service, Process,
Container), Server, Workload and Reason; once you tick Container, the Compose project is a
facet too. **Hide system** is on by default and works like the Workloads page's: the OS's own
workloads and WatchLog's own agent and collector are hidden, and their events are still kept.
Each row opens its workload's page. A server's page lists its last 24 hours of events, without the system ones, and
links to the rest, and a workload's page lists its own.

An agent older than 0.9.2 sends only its containers' events. Its server page still shows
failed exits, kills and releases worked out from the counters, and says that the agent needs
upgrading.

## Alerts and probable cause

Every Server fleet has these default rules, which you can tune or turn off in **Alerts**:

| Rule                            | When                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| Service failed                  | systemd marks a service failed, for 1 minute                                               |
| Service crash-looping           | more than 2 crashes or restarts in 10 minutes                                              |
| Process group crash-looping     | more than 2 failed exits in 10 minutes                                                     |
| Service / process OOM-killed    | an OOM kill                                                                                |
| Process group gone              | no process left of a group that ran at least 10 minutes in the last hour; see below        |
| Service near its memory limit   | above 90 % of `MemoryMax` for 5 minutes                                                    |
| Service CPU-throttled           | throttled more than 25 % of the time at `CPUQuota` for 15 minutes; resolves below 12 %     |
| Server memory high              | above 90 % for 10 minutes                                                                  |
| Node CPU high, disk usage       | as on Kubernetes nodes                                                                     |
| Disk almost out of inodes       | more than 90 % of a disk's inodes in use for 5 minutes                                     |
| Disk turned read-only           | a disk that could be written to is read-only, or gives errors, for 1 minute                |
| Connection table almost full    | above 90 % for 2 minutes                                                                   |
| Clock is wrong                  | 1 minute or more off for 2 minutes                                                         |
| Certificate expiring            | 14 days left (warning); 3 days left or expired (critical)                                  |
| Certificate name or chain wrong | a name it is served for isn't covered, or the chain is incomplete, for 10 minutes          |
| Scheduled job failed            | its last run failed (a warning however many fail); a job every 5 minutes or more only at 3 |
| Scheduled job missed            | a run was due and none started, with the server and the agent up                           |
| Scheduled job slow              | running, or ran, 3 times its usual duration and 5 minutes more                             |
| Sign of a break-in              | [Security](alerts.md#a-sign-of-a-break-in) found one; one alert for the whole fleet        |

**Process group gone** stays open while the group has no process, however long that is: also
after the agent stops listing the group (an hour after it died, or when the agent restarts). It
ends when a process of the group runs again, or when you stop the group's systemd service. For a
group with no service that you retired on purpose, silence the alert.

A workload's page answers **why**: likely the release (its executable changed just before
the first crash), memory (OOM-killed at its limit, or the server ran low), a dependency whose
connections fail, or its CPU limit, with what was checked. It is drawn as everywhere else: the
sentence, the symptom joined to its cause, and the five checks as a strip. The fleet's
[Problems page](probable-cause.md#the-problems-page) lists every open problem of its services,
process groups and containers with its cause.

## Logs on demand

The workload page reads a service's journal (`journalctl -u <unit>`), a pm2 app's or
supervisord program's log files, or a container's log, only when you ask. Lines are redacted
on the server and never stored. A process started by hand has no log WatchLog can read: run it
as a systemd service to get its logs here.

## Applications

Services installed with apt or dnf (PostgreSQL, MariaDB, MySQL, Redis, MongoDB, RabbitMQ,
Kafka, nginx, Traefik and [PHP-FPM](integrations/php-fpm.md)) are offered under
**Applications → Found N services** by their unit's name. The server's own collector reads them
on `127.0.0.1`. Nothing is contacted until you press **Monitor**.

A service shows **Healthy** only when at least one of its key numbers has data, on servers and
Kubernetes alike. One the collector reaches but that sends no numbers shows **No metrics**,
with the one step that fixes it: the integration's own (stub_status for an HTTPS-only nginx,
for example), else the collector's log on that server
(`journalctl -u watchlog-integrations -n 50`). The first five minutes after **Monitor** read as
waiting.

The **Certificates** and **Scheduled jobs** tabs list every server's TLS certificates and its
systemd timers and cron jobs, problems first, with default alerts for a certificate close to
expiry and a job that fails, misses a run or runs far longer than usual
([Certificates and scheduled jobs](certificates-and-jobs.md)).

## Network map, Egress and What changed

Connections are attributed to the service or process group that opens them, with HTTP
requests and latency for plain HTTP/1.x. They need Linux 5.8 or newer with BTF (Ubuntu 20.10,
Debian 11 and RHEL 8.2 on). Egress and What changed include services and process groups.
[Egress](egress.md) also knows your servers' own public addresses, and joins containers that run once and are
gone under their image.

## The switch port

With [network devices](network.md) (Pro and Enterprise), a server's page shows the switch port
it is on, for example `sw-access-2 · Gi1/0/14 · 1 Gb/s`, linked to that port. The agent reports
each network card's name, MAC address and addresses; the switches' MAC tables say which port
that MAC is behind. A port going down, an uplink dropping packets or the switch rebooting shows
in the server's Events and in its probable cause.

## Troubleshooting

```bash
systemctl status watchlog-agent watchlog-integrations
journalctl -u watchlog-agent -n 50 --no-pager
```

- **"No eBPF" on the map:** the kernel is older than 5.8 or has no BTF. Everything else works.
- **No services, only processes:** the server doesn't run systemd (Alpine, OpenRC). Use the
  `docker run` command; crashes still show from the kernel.
- **Some processes are "other processes":** add a rule to name the ones you care about.
- **An old cgroup v1 server (CentOS 7, Ubuntu 18.04):** best effort; per-service CPU
  throttling doesn't show.
- **Behind a proxy:** add `HTTPS_PROXY=http://proxy:3128` to `/etc/watchlog/agent.env`, then
  `systemctl restart watchlog-agent`.
