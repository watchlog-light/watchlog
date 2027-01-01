---
title: Security checks
description: What WatchLog's Security page checks on Linux servers and Kubernetes (open ports, logins, programs, system changes, network, containers, updates), what each check means, how sure it is, what it can't see and what it sends.
---

# Security checks

The **Security** page (since 1.32) answers two questions for each cluster and each server fleet:
what would an attacker use here, and did somebody get in? It looks at **open ports**, **logins**,
**programs**, **system changes**, the **network**, **containers** and **updates**, says what it found
in plain words, and shows what to do. Nothing to configure, in every edition, on
[Linux servers](servers.md) and on Kubernetes. Logins and system changes came with 1.33, programs, the
network and [Someone is inside](#someone-is-inside) with 1.34; each needs agents of that version.

WatchLog only reads. It never closes a port, locks an account, stops a container or installs an
update. The commands under **How to fix it** are for you to read, and to run if you agree.

**This doesn't replace** a firewall, updates, backups or a security team. A page with nothing on
it means that these checks found nothing. It doesn't mean that a server is safe: a careful intruder
can stay unseen, and one who is root can stop the agent.

## What the page says

At the top, one of these:

- **Nobody got in:** logins, programs, system changes, the network and containers could be looked at
  on every machine shown, nothing was found there, and nothing waits for your answer.
- **No sign of a break-in:** nothing was found, but the page can't say more yet. Beside it stands
  why: it is still learning, or it couldn't look somewhere.
- **Nobody is inside now:** the same as "Nobody got in", but there was an attack in the last 30 days.
- **Someone is inside,** and **They are locked out** once they are
  ([what the page shows then](#someone-is-inside)).

And for each thing it found:

- **A sign of a break-in:** something that hardly ever happens on its own, such as a login after
  many wrong passwords. It is red, and it is the only thing here that [sends a message](#messages).
- **To fix:** an open door. The finding stays until the door is closed.
- **To check:** something that wasn't here before, such as a new port or a new SSH key. It may
  well be yours. Until somebody says so, the page doesn't claim that there is no sign of a
  break-in.
- **Fine:** we looked, and found nothing.
- **Nothing here to check:** there is no SSH or no container on it.
- **Learning:** for its first 7 days, WatchLog learns what is normal in a cluster or on a server:
  its ports, images and admins, where each account logs in from, its keys, users and services, and
  what its programs usually do. After that it says when one is new. A new container or workload has a
  day for itself. A new one that stays for 7 days counts as normal. A
  Kubernetes node learns for its first hour, because nodes come and go. What is normal is
  remembered for 90 days after it was last seen, an account's name for 30.
  ([How to change the 7 days](configuration.md): `alerting.securityLearningDays` or
  `WATCHLOG_SECURITY_LEARNING_DAYS`.) Signs of a break-in don't wait for the learning.
- **Couldn't look:** the check has no answer, with the reason and what helps. It is never shown
  as fine.

Agents look once a minute, and the page follows within another minute. A finding ends when a
look doesn't find it any more. While its server can't be looked at, it stays. A login can't be
undone, so its finding stays for 7 days, or until somebody answers it. A program that was a sign of a
break-in is shown for a day after it ended.

What was already there when we first looked is only ever something to check, even if it looks bad:
nobody knows how long it had been there, or who put it there. The page says so. What is a break-in
by itself, such as a mining program, counts from the first look on.

## The page, tab by tab

When nobody is inside, the page is one card with a tab for each thing it checks. Under a tab's name
stands the most serious thing there, or that all is fine. Press anything in a picture, and the box
beside it says what it is and what to do. **Everything we check in …** at the end lists every check by
name. What a picture can't show stands under it as a row. The pictures came with 1.35, and look as
described here since 1.36.

**Right now.** Your servers or nodes stand inside a sphere, and its openings are your ports. A light is a real
connection of the last half minute. When there are many, one light stands for several, and the page
says how many. A pale light comes from your own network. No connection, no light. **Pause** stops the
movement.

**The doors.** A door for each port, and how it stands says who can come in:

| The door                    | What it means                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| Wide open, green            | A website. It should be open.                                                                    |
| Open, amber                 | One to close, such as a Redis without a password, or SSH that strangers guess at.                |
| Ajar, amber                 | A new port, or one we can't judge alone: **Is it yours?** An Owner or Admin can answer it.       |
| Open, grey                  | Others reach it, and WatchLog doesn't know the program behind it.                                |
| Shut                        | It asks for a login or a key, or only your own network reaches it. The line under it says which. |
| A dashed frame with a **?** | We couldn't look. It is never drawn as shut.                                                     |

![Open ports on the demo's server: two websites and three programs WatchLog doesn't know stand open, and so does Docker's port 2375, in amber, with the box that says it asks for no password and how to close it](../images/security-open-ports.png)

After you have run the command, the door closes when the agent sees the change, usually within two
minutes, and not before.

**The login wall.** The wrong passwords of the last 24 hours, a column for each hour. One dot is one try, or as many as
the page says. Press an hour to see who tried last. A login worth a second look stands above its hour:
**Was this you?** After **No, that wasn't us** the page says so at the top and shows how to lock the
account out. That ends its sessions, and neither its password nor its keys work any more, so be sure
that you have another way in. Only your own browser remembers this answer, and you can undo it.

How many logins were right isn't shown: ordinary ones never leave your server.

**The containers.** Each large hexagon is a server or a node, and the small ones in it are its containers or pods. Press
one, and the colour spreads as far as somebody inside it would get: **They would control all of
web-2**. A dotted line leads to what it really talks to, from the service map.

![Containers on the demo's cluster: two nodes with all their pods, those that run as root in amber, and the box about the pressed one, analytics, with where it runs, why it is amber and what it talks to](../images/security-containers.png)

- **Amber** has more power than it needs. Red is only for a break-in.
- **Green** was looked at in full, and has only its own power.
- **Grey** means that we don't know everything. An ordinary pod is grey: WatchLog doesn't read what
  its service account may do, unless that is cluster admin.

At most seven machines are drawn, the ones with a risk first. The rest are counted in words.

## Someone is inside

When a sign of a break-in is found, the page puts everything that belongs to it together: how they
came in, what they run, whom it talks to, and what they left behind. In every edition.

- **The drawing** has a line only between things that share something WatchLog knows: a container, a
  process that started the other, an address, an account. What only happened at about the same time is
  asked about, apart: "Was it them?" When nobody knows how they came in, the first circle says so.
- **Stop them** gives the steps in order: stop what runs, close the door they used, take away what they
  left, change the passwords and keys they read, and move to a new server, or put the workload up again
  from a clean image. **You run each command.** WatchLog stops, blocks and deletes nothing. A
  container is paused instead of removed, and a pod's log is saved first, so that you can look at the
  traces later. When a program is back in the next pod, it comes with the workload itself: then the step
  is to take the whole workload offline.
- **A step gets its tick when the agent sees the change,** usually within two minutes. After five the page
  says that it doesn't see it yet. What an agent can't see, such as a password you changed somewhere
  else or a firewall in front of the server, an Owner or Admin ticks by hand. What it still sees running
  or in place can't be ticked.
- **What may be yours** has **Yes, it's ours** on its step: a new key from the same hour, for example.
- **They are locked out** means: nothing of theirs that we know of runs, nothing that they left is in
  place, and the door they used is closed. It is a good moment to move to a new server, because somebody
  who was in can leave things that nobody sees. When nobody knows how they came in, the page says
  **Nothing of theirs is running** instead: they may come back the same way.
- **It is over** when every step is done, when nothing of theirs was there for 24 hours, or when an
  Owner or Admin says **It was us**. That can be taken back, as every answer can.
- **A server that stops sending while somebody is inside** is said at the top. It may be them. Nothing on it
  counts as over because nobody can look; if it never comes back, its part ends after 8 days.

One attack is shown at a time for a cluster or a fleet; what is found later joins it.

**Replay** draws an attack again from its first minute, and lets you go back to any moment of it. That
and the **past attacks** of the last 30 days are part of
[Pro](https://watchlog.io/pricing). Without it you see how many there were.

## Yes, it's ours

Most new things are yours: a colleague on a train, a key for a new laptop. An Owner or an Admin
can say so with **Yes, it's ours**. The finding goes, and WatchLog remembers the answer: this
account from this network, this key, this service. The same thing doesn't come back.

- **It's on purpose** is the same answer for a door you leave open. It covers that door in the
  state it is in now. Missing updates have no such answer: only installing them ends the finding.
- **It wasn't us, and it's dealt with** is for a login after many wrong passwords that you have
  taken care of. The network it came from stays a stranger's.
- Every answer is listed at the end of the page with who gave it, and can be taken back. Then the
  finding is there again, with its first date.
- The audit log keeps which check it was, how many findings and which answer. It keeps no names.

## Messages

Security sends one kind of message: **Sign of a break-in**. There is one [alert](alerts.md) for a
whole cluster or fleet. You get a message when somebody seems to be inside, one more when something new
is found, and one when it is over. It never reminds you of the same thing. It goes where the
other critical alerts go, and you can change or turn it off on the **Alerts** page.

Things to fix or to check never send a message, and neither does password guessing: a port that has
been open for a year isn't an outage, and strangers try passwords on every server all day.

## How far a port reaches

The page never guesses that "the internet can read it". It knows three cases:

- **The internet reaches it:** a public address did connect to the port in the last 7 days. The machine's
  own address doesn't count: that is a program there calling itself.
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

The lights, the dots at the doors and the numbers of visits count connections by port: from a public address, or from your own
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

## Logins

Who logged in over SSH, and who was turned away. The agent reads the lines that SSH itself writes
to the system's log: systemd's journal, or `/var/log/auth.log` or `/var/log/secure`. The lines stay
on the server.

What it can't see, for every check here:

- **Only OpenSSH is looked at.** A login at the console, in your hosting company's panel, in Cockpit,
  or over Tailscale SSH or Dropbear leaves no such line.
- **Logins that give no shell aren't shown:** `git`, SFTP only, or a key that may only copy files.
- **A server without systemd's journal** has only the text file. Nobody can check who wrote a line
  there: root can add one, or take one out.
- **A Kubernetes node's** `auth.log` belongs to another user on Ubuntu and Debian, so the agent
  reads the journal there. Without one, the page says that it couldn't look.

**A network** means the first half of an IPv4 address (a /16), or the first 32 bits of an IPv6 one:
usually one provider in one region. It is learned for each account, in the whole cluster or fleet, so
a colleague who logs in to a second server isn't news.

### Password guessing

Strangers try passwords, and SSH takes passwords. This happens to every server on the internet. The
page shows it from 20 tries a day on, and only where a password could work. With keys only, all of
them are turned away and there is nothing to fix.

- **How sure:** very. It counts what SSH wrote. "None worked" is only said when every login with a
  password came from an account and a network that we know.
- **What you see of them:** the address, how often, and the name they tried if it is one that
  everybody tries (`root`, `admin`, `postgres` and 61 more). Any other is "another name": people
  sometimes type their password there.

### Logins after many wrong passwords

**A sign of a break-in.** After 10 or more wrong passwords from the same address, the right one
worked, and this account never logged in from that network before.

- **How sure:** that it happened, very. A colleague who forgot the password in a new place looks
  the same: then say that it's yours. From a network we know it is only something to check.
- **Can't see:** a guesser who comes from a new address each time, and one who had the password
  already.

### Logins from new networks

An account logged in from a network where it never logged in before. Often it is you, travelling or
with a new provider.

- **Can't see:** somebody who comes from your own network, or through a machine of yours.

### Logins as root

Somebody logged in as root. With a key this can be normal, but the log can't say which person it
was. Shown once for each network and server.

### Passwords where a key is usual

An account that always used a key logged in with a password this time.

### New SSH keys

An account has one more key in its `authorized_keys`. Whoever holds the other half can log in as that
account until the line is taken out. The page shows the key's type, its SHA-256 fingerprint and the
line's number, never the key or its comment.

- **How sure:** that it is new, very. A file written again with the same keys isn't news.
- **Can't see:** keys that come from a command (`AuthorizedKeysCommand`, as some clouds use it), and
  homes on a network disk. On a Kubernetes node only root's keys can be read, and the page says so.

### New users

An account that can get a shell was made. Accounts that programs make for themselves can't log in and
aren't shown, and neither are those that came with a package.

### New admin rights

An account got into a group that can do everything: `sudo`, `wheel`, `admin`, `docker` or `lxd`.

**A sign of a break-in** when it is a second account with root's number, 0. It can do everything root
can, under another name, and there is hardly ever a good reason for one.

- **Can't see:** groups of your own with rights in sudo's rules. A change of those rules
  [is shown](#changes-of-the-admin-rules).

## Programs

What runs, and what it does. The kernel tells the agent about every program that starts (eBPF, Linux
5.8 or newer); almost all of them are dropped at once, in the kernel, and only what is out of place is
looked at. The agent reads **where a program's file is, who started it, how much CPU it uses and whom it
connects to**. Of its command line it looks at the first word only, to see whether the program calls itself a
part of Linux, and sends nothing of it. What a program sends or receives isn't looked at.

What it can't see, for every check here:

- **A program that does nothing out of place,** such as a stolen password used in your own app.
- **What happened while the agent was off.** What still runs is found when it starts. What an agent that
  started anew can't know any more, such as who started a program, stays on the page from before, for 7 days
  at most.
- **More at once than it can look at.** When a machine starts far more than usual in one moment, the kernel
  lets some of it go. The page then says for ten minutes that it couldn't look everywhere.
- **Some things on ARM machines with a Linux older than 6.4,** such as Debian 12: who reads
  password files, who empties logs, who steps out of a container and which names are looked up. The
  page says so for each check. On such a Kubernetes node programs are seen only as they start.
- **Machines without eBPF** are looked at once a minute through the process list. That finds programs
  in temporary folders, deleted ones, ones in memory only, miners and false names. The other checks say
  that they couldn't look.

### Programs in temporary folders

A program runs from `/tmp`, `/var/tmp`, `/dev/shm` or `/run/user` for longer than a minute. Installers
and compilers do this for a moment; intruders do it because they can write there.

**A sign of a break-in** when it also talks to the internet and one more thing speaks against it: its
name or folder begins with a dot, it lies in `/dev/shm`, its file was deleted right after the start, a job,
a new service or a web server's shell started it, somebody did whose password had just been guessed, or it
talks to a mining pool or to Tor.

- **How sure:** that it runs there, very. A build server's tools and some installers look the same
  without the second sign, so that is only something to check. So is an installer that deletes itself, when
  the account that runs it logged in from where it always does.
- An AppImage's folder (`.mount_…`) and Rust's temporary ones (`.tmp…`) don't count as hidden.

### Programs whose file is gone

A program runs, and its file was deleted within ten minutes of its start. Intruders do this so that
nobody finds the file. **A sign of a break-in** when it was in a temporary folder and nobody of yours started
it in a login.

- **How sure:** the kernel knows when a file was deleted, so an update, which replaces the files of
  programs that have run for long, isn't a finding.

### Programs that exist only in memory

**A sign of a break-in.** The program was never a file: it was written into memory and started from
there. Nobody's web server does that. Container runtimes start a copy of themselves this way for a moment;
theirs are known by name and only something to check.

### Mining programs

**A sign of a break-in.** Somebody uses your CPU to earn money. The page says it when two of these three are
true: the program talks to a [mining pool](#connections-to-mining-pools), it has the name of a known
miner, or it has used a whole core ever since it started, for ten minutes or more.

- **Can't see:** a miner that hides its name, uses little CPU and talks to a pool through somebody
  else's address.

### Shells started by web servers, databases and apps

nginx, PHP, Node.js, a Java app, PostgreSQL or Redis started a shell. Some apps do this all day, to resize
a picture for example; it is learned for each of them. Others never do, and then it may be somebody who
found a hole in the app.

- **Can't see:** what the shell was told to do. What it starts and whom it talks to is shown.

### Programs that pretend to be part of Linux

**A sign of a break-in.** A program calls itself `[kworker/0:1]` or another of the kernel's own names, so
that you pass over it in the process list. The kernel's real threads have no program file; this one has.

### Shells tied to another machine

**A sign of a break-in** when that machine is on the internet: a shell takes its orders from a network
connection and sends its answers back there. That is how somebody works on a server after getting in
through a hole. It counts however short it was. With a machine on a private network it is only
something to check.

- **How sure:** very. The kernel shows what a shell's input and output are.
- **Can't see:** a shell behind a program that passes everything on, unless it is seen by another check.

### Programs their container's image never had

A container runs a program for longer than a minute that wasn't in its image: it came later. What a
package manager such as `apt` or `apk` installs there isn't shown. **A sign of a break-in** when a
[server's shell](#shells-started-by-web-servers-databases-and-apps) started it and it talks to the
internet.

- **Can't see:** a program that somebody put among the container's own (`/usr/bin`) while no agent was
  running there. It is taken for an installed one.

### Shells opened in containers

Somebody opened a shell with a terminal in a container, as `docker exec -it` or `kubectl exec -it` does.
Usually it is a colleague. **A sign of a break-in** when an address on the internet did it through a
[Docker port that takes orders from anyone](#docker-open-to-other-machines).

- **Can't see:** on Kubernetes, who it was. Your cluster's audit log knows.
- **If you deploy through such a port yourself,** from outside, WatchLog can't tell you from a stranger. Say
  **It was us**: that holds for this server and the network you came from. Better, close the port.

### Scanning tools

`nmap`, `masscan`, `zmap`, `hydra` or another tool that looks for open doors was started here. Is somebody of
yours testing?

### Programs hidden from the process list

Servers only. **A sign of a break-in.** The kernel runs a program that `/proc` doesn't show, so `ps` and `top`
don't either. It has to be hidden in three looks in a row.

- **How sure:** very. Don't trust such a server any more, not even what this page says about it.
- On Kubernetes this isn't checked: the agent sees its node's process list from inside a container.
- **Can't see:** a change of the kernel itself that also hides from eBPF.

### Programs that read passwords or private keys

A program opened a file with passwords or keys, and it never did so before: `/etc/shadow`, a private SSH
key, the keys of AWS, Google Cloud or Azure, a cluster's `kubeconfig`, or a pod's own token. Programs whose
work it is, such as `sshd` or `kubectl`, are known, and so is what an administrator does in a login that
isn't news. A Kubernetes job that reads its own token isn't shown: it got it to use it.

- **The agent never opens these files.** It knows them by their number and sees that they were opened,
  and by which program. What is in them is read by nobody here.
- **Can't see:** passwords that an app keeps in files of its own, and a Perl script that reads
  `/etc/shadow`: Perl opens that file by itself whenever it looks up an account.

### Programs that empty logs

A program cut or deleted one of the system's logs, and it isn't the daily clean-up. For the logs of who
logged in it is always said. For others, such as `syslog`, an administrator who does it in a known login
isn't news.

## System changes

What somebody who got in would change to come back. The agent remembers its own machine in a small
file on that machine, and says only what is new. An agent on a Kubernetes node loses this memory when
its pod is replaced, and starts again from what is there.

**A package explains itself:** what belongs to an installed package isn't news, and neither is the
account a package makes for its program. A change of sudo's rules or of SSH's settings counts as a
package's only when the file is as the package brought it, or when OpenSSH itself was just updated.
WatchLog's own files never count.

### New jobs that download something

A cron job downloads something. **A sign of a break-in** when it runs what it downloads
(`curl … | sh`), or runs a program from a temporary folder such as `/tmp`. When it only saves a file it
is something to check. In a cluster, CronJobs are looked at too, and are always something to check:
charts bring such jobs.

- **How sure:** very about the line. What it downloads isn't looked at.
- **Can't see:** a job that calls a script which downloads. On a Kubernetes node, other users' own
  crontabs can't be read.
- The page shows the job's [derived name](certificates-and-jobs.md) and where it stands, never its
  command.

### New services that start with the machine

A service, timer or socket that belongs to no package starts with the server. It stays after a
restart, which is why intruders like it, and why your own programs do it too.

- **Can't see:** the services of a single user (`systemctl --user`).

### Files that load themselves into every program

**A sign of a break-in.** `/etc/ld.so.preload` names a library that every program loads when it starts.
Intruders use it to hide their files and programs from `ls` and `ps`. If the library belongs to a
package or to a known monitoring agent, it is only something to check.

### New kernel modules

The kernel loaded a module that isn't its own: built outside its tree, or not signed. Drivers of
graphics cards, ZFS and VirtualBox are like that, so this is always something to check.

### Replaced system programs

**A sign of a break-in.** A program of the system isn't the one its package brought: it holds something
else, and no update did that. About 55 packages are compared, the ones an intruder would change to stay
unseen: `ls`, `ps`, `login`, `sshd`, PAM, the C library and the like.

- **How sure:** very that the file differs. It has to differ in two looks, two minutes apart, so an
  update that is being installed isn't a finding. Programs put aside with `dpkg-divert` aren't either.
- **Can't see:** programs outside those packages, and an intruder who also changes the package
  database. On systems with neither `dpkg` nor `rpm`, the page says that it couldn't look.

### Changes of SSH's settings

Something in `sshd_config`, or in a file it includes, says something else now. The page names the
settings that decide who gets in, such as `PasswordAuthentication`. Comments, spaces and a default
that is only written down don't count. The settings themselves stay on the server.

### Changes of the admin rules

sudo's rules changed, in `/etc/sudoers` or `/etc/sudoers.d`. The page says whether one more rule asks
for no password. The rules stay on the server.

### Lines gone from the login log

The log of logins got shorter, or was emptied. The daily cleanup of logs moves the old file away and is
recognised. Looked at are `wtmp`, `auth.log` or `secure`, and the journal.

- **Can't see:** a line that was changed, or taken out while new ones came in: only that the file got
  shorter.

### Stopped security services

A service that watches over the server ran here, and has been off for 5 minutes: fail2ban, CrowdSec,
SSHGuard, auditd, `ufw`, `firewalld`, `nftables`, AppArmor, SELinux, CSF, Falco, Wazuh, osquery, ClamAV,
Suricata, CrowdStrike or Microsoft Defender. A restart isn't a finding.

### Changes of the DNS servers

The machine asks somebody else for names now. Whoever answers can send your programs to other
addresses. Servers that your network hands out by itself (DHCP) don't count. The page names the
well-known ones, such as Cloudflare or Google, and else the network, not the address.

## Network

Whom your machines and workloads talk to. [Egress](egress.md) has all of it, and asks whether a new place is yours; here is what a
break-in would show. Two lists are compared **on your own machine**, and what was looked up there is
never sent.

### Connections to mining pools

**A sign of a break-in.** A program connects to a place where miners deliver their work. It is known by the
pool's name when your machine asks for its address. The list is our own, made from what each pool says on
its own pages; WatchLog never connects to a pool.

- **How sure:** very, for the pools on the list.
- **Can't see:** a pool that isn't on it, one behind somebody's own address, and names that a program asks
  for in an encrypted way.

### Connections to the Tor network

A program connects to a relay where people enter the Tor network. Intruders use it so that nobody sees
where they send things. Some people run Tor on purpose, so it is something to check.

- **How sure:** the address and the port both have to be on the Tor Project's own list. A list older than 30
  days isn't used, and then the page says that it couldn't look.

### Connections to addresses without a name

Something here talks to an address again and again without ever asking for a name. Most software uses names;
intruders' tools often don't. This is [Egress's](egress.md) own finding, shown here too. It sends no
second message.

### A lot of data to somewhere new

More than 100 MB went within an hour to a place that was first used less than a day ago. A new backup looks like this,
and so does somebody who copies your data. This is Egress's own finding too.

- Not on ARM machines with a Linux older than 6.4, where connections are counted but not their size.

### Attacks on others from here

**A sign of a break-in.** A program tried 60 or more different addresses on the internet within a minute, on a
port that attackers try (SSH, Telnet, Windows sharing, remote desktop, databases and others), and most of
them didn't answer. Your provider may switch the server off for it.

- Mail (25) and websites (80, 443) don't count: mail servers and crawlers do that all day.

### Databases that call the internet

PostgreSQL, MySQL, MongoDB, Redis or Elasticsearch connects to somewhere on the internet where it never did
before. Databases answer calls; they rarely make any. A backup to the cloud is the usual reason, and is
learned.

- **Can't see:** a database that runs under a name we don't know.

### Containers that ask the cloud for keys

A container asked the cloud's own address (169.254.169.254) for keys, and it never did so before. In a cloud,
whoever gets in asks there first: the answer can open much more than this one container.

- **Can't see:** whether it got an answer.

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

### Programs that step out of their container

**A sign of a break-in.** A program that runs in a container went into the machine's own space, outside the
container's walls. A container with [full power](#containers-with-full-power) is allowed to, so there it is only
something to check, and the cluster's own parts are left out.

- **How sure:** very that it happened. The kernel shows it.
- **Can't see:** somebody who uses the machine's disk through a folder that the container may write in. That is
  [a finding of its own](#containers-that-can-change-their-machines-disk).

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
- the system's name, its kernel, and its database of installed packages;
- SSH's lines in the system's log, and whether the logs of logins got shorter;
- `/etc/passwd`, `/etc/group`, sudo's rules and each account's `authorized_keys`;
- crontabs, what starts with the machine, `/etc/ld.so.preload`, the kernel's modules, the DNS
  servers, and the programs of about 55 system packages, to compare them with their checksums;
- from the kernel, which programs start, where their files are, who started them, whom they connect to,
  and whether they open a file with passwords or keys, empty a log or step out of a container.

It asks the programs named above, **only on its own machine**, whether they want a login. It
never sends a password and never asks another machine.

It sends the answers: the ports, "wants a login: yes or no", the settings that matter, what a
container may do, and the packages **that have a hole**, never the list of all packages. From a
cluster it also sends the names of the accounts that are cluster admins.

**Of logins** it sends:

- for each login that worked in the last 24 hours: the account's name, the address it came from, the
  time, whether it was a password, a key or a certificate, and the key's fingerprint;
- for those that were turned away: how many in each hour, and the 20 busiest addresses of an hour with
  how often they tried, and the names they tried if everybody tries them.

**Of system changes** it sends what is new: an account's name with a new key, a new user or new admin
rights; the name of a job, a service, a module or a file. Of everything that isn't new it sends no
names, only codes that mean nothing elsewhere.

**Of programs** it sends only those that are out of place, at most 60 for a machine: the path of the
program's file (a home directory's name is left out: `/home/***/`), the container, service or login it runs
in, since when, the names of the programs that started it, how much CPU it uses, and up to 10 addresses it
talks to. And, to tell what is new from what is only seen again: since when the agent itself is watching, and
when the machine and its containers started. For a mining pool it sends the list's own name of the pool. For a file with passwords or keys it
sends which kind it was. It never sends a process number.

**How long it is kept:** the addresses of guessers for one day. An account and the networks it uses
for 30 days after it was last seen. A finding as long as your plan keeps history, counted from its end.
An attack, with the accounts and addresses in it, as long as it is on and for 30 days after it is over, on
every plan. The words of a message stay with its alert, for 90 days after the alert is over.

**Never read:** `/etc/shadow` and private keys. **Never stored or sent:** passwords, keys, tokens,
environment values, command lines, what a stranger typed as a user name, and the contents of files.
The address of a visitor of your ports never leaves the machine.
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
| Where people enter the Tor network       | [Onionoo](https://metrics.torproject.org/onionoo.html), The Tor Project                                      | CC0 1.0      |
| Mining pools                             | our own list, from each pool's own pages                                                                     | WatchLog's   |

We changed them: only the holes in CISA's list, and only the version that fixed each. None of
these sources endorses WatchLog. The lists come with each release; WatchLog Cloud builds them
again every day, except the mining pools. A server fetches only the part for its own system, and compares
there.
