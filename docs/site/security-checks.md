---
title: Security checks
description: What WatchLog's Security page checks on Linux servers and Kubernetes (open ports, containers, updates), what each check means, how sure it is, what it can't see and what it sends.
---

# Security checks

The **Security** page (since 1.32) answers one question for each cluster and each server fleet:
what would an attacker use here? It looks at **open ports**, **containers** and **updates**,
says what it found in plain words, and shows how to fix it. Nothing to configure, in every
edition, on [Linux servers](servers.md) and on Kubernetes.

WatchLog only reads. It never closes a port, stops a container or installs an update. The
commands under **How to fix it** are for you to read, and to run if you agree.

**This doesn't replace** a firewall, updates, backups or a security team. A page with nothing to
fix means that these checks found nothing. It doesn't mean that a server is safe. And the page
doesn't look for break-ins yet: it says what is open, not who came in.

## What the page says

- **To fix:** an open door. The finding stays until the door is closed.
- **To check:** something that wasn't here before, such as a new port. It may well be yours.
- **Fine:** we looked, and found nothing.
- **Learning:** for its first 7 days, WatchLog learns which ports, images and admins are normal
  in a cluster or on a server. After that it says when one is new. A new one that stays for 7
  days counts as normal. What is normal is remembered for 90 days after it was last seen, an
  admin's name for 30. ([How to change the 7 days](configuration.md): `alerting.securityLearningDays`
  or `WATCHLOG_SECURITY_LEARNING_DAYS`.)
- **Couldn't look:** the check has no answer, with the reason and what helps. It is never shown
  as fine.

Agents look once a minute, and the page follows within another minute. A finding ends when a
look doesn't find it any more. While its server can't be looked at, it stays.

Security's findings aren't [problems](alerts.md) and send no messages: a port that has been open
for a year isn't an outage.

## How far a port reaches

The page never guesses that "the internet can read it". It knows three cases:

- **The internet reaches it:** a public address did connect to the port in the last 7 days.
- **Open to every network the firewall lets in:** the port listens on a public address, or on
  every address of a machine that has a public one. Nobody was seen yet.
- **Closed to outside:** the port listens on the machine itself only, or on private addresses,
  or the machine's own `ufw` or `firewalld` closes it. This is never a finding.

A firewall at your provider, or a router in front, **can't be seen from the server**. If one
closes the port, the finding still says "every network the firewall lets in", and that is all it
claims. WatchLog doesn't scan your servers from outside.

`ufw` and `firewalld` don't close a port that Docker publishes: Docker's own rules come first.
Rules written by hand with `iptables` or `nftables` can't be read without more rights, so a port
they close still shows as open. Only "no password" and "takes orders from anyone" end with such a
rule too, because the agent asks the program again and gets no answer.

## Visitors

The dots and the bars count connections by port: from a public address, or from your own
network. **Who connected is never kept or sent.** They count connections, not people. Behind a
load balancer or a proxy that puts its own address in, visitors look like your own network.
Counting needs Linux 5.8 or newer and the agent's eBPF part; without it the page says that it
can't count.

## Open ports

On a server, the agent sees which program, service or container listens on a port. On a
Kubernetes node it sees the port, not the program: what runs on the node's own network is known
by its answer, or only by its usual port, and then the page says so. What runs in a pod behind a
Service is known by its image. An agent from `docker run` on Ubuntu or Debian is like a node's
here: Docker's AppArmor profile hides the programs of the server from it, but not the containers.

### Docker open to other machines

Docker takes orders over the network without asking who sends them. Whoever reaches the port can
start a container that owns the server.

- **How sure:** very. The agent asks the port on its own server whether Docker is there, and it
  answers without a certificate.
- **Can't see:** a firewall in front of the server.

### Redis without a password

Anybody who reaches the port can read and change everything in Redis, and often take over the
server. The same for Valkey and KeyDB.

- **How sure:** very. The agent asks Redis on its own server (`PING`) without a password. In a
  cluster, a Redis behind a public Service is known when it is one of your
  [applications](integrations/redis.md).
- **Can't see:** whether the password is a good one. No password is ever tried.

### PostgreSQL open to the internet

Two findings: PostgreSQL that lets people in without a password ("trust"), and one that wants a
login but can be reached from outside, where passwords can be guessed all day.

- **How sure:** very for "lets anyone in": the agent begins a login and reads which kind
  PostgreSQL asks for. It never finishes it.
- **Can't see:** rules in `pg_hba.conf` for other addresses than the server's own.

### MySQL open to the internet

MySQL or MariaDB can be reached from outside, where passwords can be guessed all day.

- **How sure:** of the port, very. MySQL isn't asked whether it wants a password: it counts such
  questions as failed logins and would block the agent's address. On a Kubernetes node that
  leaves only its usual port, 3306, and the page says so.

### MongoDB without a login

Anybody who reaches the port can read, change and delete the data.

- **How sure:** very. The agent asks for a list that matches nothing; MongoDB answers without a
  login. No data is read.

### Kafka or Elasticsearch without a login

Anybody who reaches the port can read and write the topics or indexes. The same for OpenSearch
and Redpanda.

- **How sure:** very. Elasticsearch answers its greeting without a login. Kafka is asked to begin
  a login with a method that doesn't exist, and answers differently when it has none.

### SSH with passwords

SSH takes passwords, so they can be guessed. Keys can't.

- **How sure:** very about the settings: the agent reads them as sshd does, with every included
  file. "Some users" means a `Match` block allows it for some.
- **Can't see:** whether an account has a password at all, or how good it is. The agent never
  opens `/etc/shadow`.

### root with a password over SSH

The account that may do everything can log in with a password, if it has one. The settings are
read as above.

### Admin pages open to the internet

A page made for administrators can be reached from outside: Portainer, phpMyAdmin, Adminer,
pgAdmin, mongo-express, Redis Commander, Redis Insight, Kibana, OpenSearch Dashboards, Jenkins,
Kafka UI, RabbitMQ's management page, Cockpit, Webmin and the Kubernetes Dashboard.

- **How sure:** of the program and the port, very: known by its program, service or image. If
  only the usual port tells it, the page says so.
- **Can't see:** whether it wants a login, and pages that aren't in this list.

### A kubelet that answers strangers

Kubernetes only. The kubelet, which runs a node's containers, answers without a login, or has
its old read-only port open. Whoever reaches it learns what runs there, and may run commands in
the containers.

- **How sure:** very. The agent asks its own node's kubelet without a login and looks only at
  whether it is let in.

### Databases behind a public service

Kubernetes only. A LoadBalancer, a node port, a host port or an Ingress leads from outside to a
database: PostgreSQL, MySQL, MongoDB, Redis, Elasticsearch, Kafka, RabbitMQ, Memcached or etcd.

- **How sure:** of the way in, very: it is what the Service says. A load balancer that your
  cloud marks as internal, or one limited to some addresses, isn't a finding.
- **Can't see:** a NetworkPolicy or a cloud firewall that closes the way.

### New open ports

A port that nobody used here before listens for other machines. Is it yours? A deploy of that
container or workload in the last 10 minutes explains it, and then nothing is said.

- **How sure:** that it is new, very, after the 7 days of learning. What it is for, only you know.

### Servers without a firewall

Servers only. The server has a public address, something other than SSH and a website is open,
and no firewall that we know is on: `ufw`, `firewalld`, `nftables`, `iptables`, CSF, Shorewall,
FERM or awall.

- **How sure:** of what runs on the server. A firewall at your provider can't be seen from
  here, and the page says so.
- On Kubernetes this isn't checked: there the cluster's network plugin filters.

## Containers

What a container may do to its machine. The cluster's own parts are left out, because it is
their job: network and storage drivers, the namespaces of the system, and well-known collectors
such as node-exporter, cAdvisor or Fluent Bit. An image's name is all that tells them, so this
is a list of what to tidy up, not proof of anything.

### Containers with full power

The container runs `privileged`. Whoever gets into it has the whole machine.

### Containers that control Docker

The container holds the socket of Docker, containerd, CRI-O or Podman. With it, it can start
another container that owns the machine. Mounting it read-only doesn't help.

### Containers that can change their machine's disk

The container can write in one of the system's folders, such as `/etc`, `/root`, `/usr` or
`/var/lib/docker`. An app's own folder isn't a finding.

### Containers that run as root

The program in the container runs as root. If somebody gets in and finds a hole in the kernel,
root makes it easier to get out. One finding for each Compose project or namespace.

- **How sure:** very: read from the running process, so an image that starts as root and then
  changes its user isn't a finding.

### New cluster admins

Kubernetes only. A person, group or service account got `cluster-admin`, which may do
everything. Installing some tools does this too, so it is something to check. When everybody is
admin, even without a login, it is something to fix.

- **Can't see:** roles of your own that allow as much as `cluster-admin`.
- It needs the chart of 1.32 or newer, which brings a right to read role bindings.

### Images from new places

A container runs an image from a registry or an owner that nothing here used before. Docker's
official images and Kubernetes' own registry are never new.

- **Can't see:** what is in the image. WatchLog doesn't scan images.

### Containers on their machine's own network

The container uses the machine's own network instead of its own. It sees the machine's traffic
and can open any port. A cluster's own parts are left out here too.

## Updates

### Kernel holes attackers use

The running kernel has a hole that is known to be used in attacks, and your distribution has a
fixed version.

- **How sure:** very. The version that runs is compared with the one your distribution fixed it
  in, never with a number from somewhere else.
- **Can't see:** a kernel that is patched while it runs (Canonical Livepatch, kpatch): the page
  says that it couldn't look.

### Package holes attackers use

The same for an installed package. Only holes that attackers are known to use are shown, not
every CVE: a list of thousands helps nobody.

- **Can't see:** packages inside images, programs that weren't installed as a package, and holes
  nobody was seen using.

### Fixes waiting for a restart

An update is installed, but the old version still runs until the machine restarts.

### Linux versions without updates

The system's updates have ended. New holes stay open.

- **How sure:** very about the date. Free long-term support counts, such as Debian's LTS. For
  systems with longer updates you pay for, the page says "unless you pay for longer ones".

Holes are known for Ubuntu, Debian, Red Hat Enterprise Linux, Rocky Linux and AlmaLinux. On
other systems the page says that it couldn't look.

## What the agent reads and sends

On its own machine, an agent reads:

- which TCP ports listen, and on a server which program, service or container is behind each;
- the settings of SSH, `ufw` and `firewalld`, and which firewall services run;
- how containers are set up, from Docker or the Kubernetes API;
- the system's name, its kernel, and its database of installed packages.

It asks the programs named above, **only on its own machine**, whether they want a login. It
never sends a password and never asks another machine.

It sends the answers: the ports, "wants a login: yes or no", the settings that matter, what a
container may do, and the packages **that have a hole**, never the list of all packages. From a
cluster it also sends the names of the accounts that are cluster admins.

**Never read:** `/etc/shadow` and private keys. **Never stored or sent:** passwords, keys, tokens,
environment values, command lines and the contents of files. The address of a visitor never leaves
the machine.
[What the agent can and cannot access](security.md) has the whole list.

## Turn it off

- **Servers:** `WATCHLOG_SECURITY=false` in `/etc/watchlog/agent.env`, or `-e WATCHLOG_SECURITY=false`
  with `docker run`, then restart the agent.
- **Kubernetes:** `--set security.enabled=false` with the chart.

The page then says that Security is turned off there, not that all is fine.

## Where the lists come from

| List                                     | From                                                                                                         | Licence      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------ |
| Holes that attackers use                 | [CISA's Known Exploited Vulnerabilities](https://github.com/cisagov/kev-data)                                | CC0 1.0      |
| Versions that fix them, Ubuntu           | [Ubuntu Security Notices](https://github.com/canonical/ubuntu-security-notices), © Canonical Ltd.            | CC BY-SA 4.0 |
| Versions that fix them, Red Hat's family | [Red Hat Security Data](https://docs.redhat.com/en/documentation/red_hat_security_data_api), © Red Hat, Inc. | CC BY 4.0    |
| Versions that fix them, Debian           | the [changelogs](https://metadata.ftp-master.debian.org/changelogs/) of Debian's packages                    | facts only   |
| When a system's updates end              | [endoflife.date](https://endoflife.date)                                                                     | MIT          |

We changed them: only the holes in CISA's list, and only the version that fixed each. None of
these sources endorses WatchLog. The lists come with each release; WatchLog Cloud builds them
again every day. A server fetches only the part for its own system, and compares there.
