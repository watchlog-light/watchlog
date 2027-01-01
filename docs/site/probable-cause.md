---
title: Probable cause
description: How WatchLog names the likely cause of an alert or a problem on Kubernetes, Docker and Linux servers, the 50 rules it uses, where the answer shows up, and the Problems page that lists every open problem with its cause.
---

# Probable cause

When something breaks, WatchLog tells you why it most likely broke and shows the evidence. One
sentence first, then the chain behind it:

```text
Likely cause: web fails because api was scaled to 0: nothing answers its calls.

1. causes-e2e/web → causes-e2e/api   100% of its calls fail.        (service map)
      calls
2. causes-e2e/api                    It has no pods.                (Kubernetes)
      because
3. api                               Scaled from 1 to 0 replicas.   (change)   ← where it starts
```

It works the same on Kubernetes clusters and Linux servers, in every edition, with no setup. It
uses only what WatchLog already collects: the state of pods, containers and nodes, their events
and restarts, the metrics, the change markers (rollouts, image changes, scaling), the service
map's connections and HTTP calls, DNS lookups, and the findings of monitored applications.

**Fixed rules, the same answer.** The answer comes from fixed rules over that data. The same facts
give the same answer, there are no scores, and every step names the fact it rests on.

## Likely, Possible, No clear cause

| Answer             | Meaning                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Likely**         | One rule explains the symptom completely: every step of its chain is in the data, and the cause began before or with the symptom. At most one cause is likely.                            |
| **Possible**       | A rule fits part of the way: a step is missing, or the timing can't prove it. Treat it as a lead to check. Up to three causes are shown.                                                  |
| **No clear cause** | Nothing WatchLog checked explains it. "What we checked" lists each check (the object itself, its events, recent changes, the node or host, CPU, its dependencies, DNS) and what it found. |

There are no percentages: a cause is either proven by the data or it isn't.

A cause always adds a fact the problem doesn't already state. A container that exited once and
stays stopped, or a pod with one exit that runs again, is "No clear cause": the exit is the
problem itself. A restart caused by a node's or a host's reboot, or by the Docker daemon's
restart, is not a crash: the node or host is the cause. A container someone stopped is neither
(see "At 0 on purpose" below).

An old alert whose object is gone (a pod, container, service, process group or monitored
application that is no longer in the inventory) is also "No clear cause": "app-1 no longer
reports invoices.service, so WatchLog couldn't check what happened to it."

### At 0 on purpose

A workload whose desired replicas are 0 isn't broken: someone or something scaled it there
(staging, a maintenance window, an autoscaler that scales to zero). Its page says so in place of
"No clear cause", under the title **Scaled to 0**: since when, the change that did it when one was
recorded (a deploy your scripts report to `POST /api/v1/events`, with who sent it), and, when calls
to it fail since then, the callers that fail, each linked: "api is scaled to 0 since 10:00, so it
runs no pods: “Scaled api to 0 for a maintenance window”. Since then, calls to it from
traefik/traefik, shop/frontend fail." Nothing is guessed: no change is named unless one was
recorded within two minutes of the scale-down. It is a statement, not an alert or a problem:
nothing fires and nothing is counted because of it. The callers' own causes ("web fails because
api was scaled to 0", Traefik's "No server up") keep their words and open this page.

On a Server fleet, a service that was stopped (`systemctl stop`) is no longer one of the
server's workloads, and its page says "reports.service is stopped since 10:00. It didn't fail."
instead of "not found". A container someone stopped (`docker stop`, Compose's `stop`) says the
same and is no problem, whatever code it exited with (137 and 143 are how a process takes a
stop). WatchLog tells it from a crash by Docker's own "stop" event, which agents send from 1.23.0
on; a container whose process ended by itself sends none. A process group whose service was
stopped keeps its "gone" mark for its last 10 minutes on the list; "Process group gone" never
fires for it. Callers aren't named on Server fleets yet.

## How the answer looks

The sentence comes first, large: it is the answer, with its key phrase underlined ("fails since
_its last change_"). Under it, the evidence chain is a row of circles joined by short lines, the
symptom first and where it starts last. Each circle holds an icon
for the kind of thing it is (a failing connection, a workload or container, a node or host, a
change, a memory or CPU limit, a release, an application, a DNS lookup), and under it its name,
the fact, the time and a link to open it. The word on each line says how one leads to the next:
_calls_, _because_, _consumed by_, _looks up_, _after_.

- **Likely:** the symptom in the alert's colour, the steps between dashed, and where it starts
  a solid circle in the text's colour, marked "Where it starts". A failing connection's line is
  dashed red with a small ✕. Green is kept for what is healthy, so where it starts is never green.
- **Possible:** the symptom and the possible causes side by side as equals, each a dashed amber
  circle. None is drawn as the answer.
- **No clear cause:** the symptom and one grey circle with how many checks ran. On a pod or
  container, "Open its logs" goes to its logs.
- **Cause when this was firing** (a resolved alert): the cause WatchLog recorded while the
  alert was firing, toned down, with when it was recorded and when the alert resolved. A
  resolved alert's cause is never worked out again from what WatchLog sees now: the pod may be
  gone, or the release rolled back. An alert that resolved before anything was recorded says
  so in one line.
- **Last recorded cause** (an alert still firing whose cause no longer shows, such as a bad
  release rolled back before the alert resolved): the cause recorded while it fired, with when.

While an alert fires, WatchLog asks for its cause about a minute after it fires, then every 5
minutes for 6 hours, then hourly, and keeps the surest answer (likely over possible over none).
This runs on every install. An alert older than the metrics WatchLog keeps says so under its
chart, in place of empty charts.

Beside a likely cause, a weaker one is listed under the chain as **Also possible**.

**What we checked** is always in view, on one line: small round icons, one per check (explains
it: a filled circle; a lead: amber; fine: green; couldn't run or doesn't apply: grey), and the MCP
call that gives your AI the same evidence. **Show what each found** opens the full list. On a
phone the chain runs down the page instead of across.

On the alert page the alert's chart sits in the same card, under the chain, with the cause's
moments marked on it. **Ask your AI** in the card's header shows the MCP call that gives the same
answer (`explain_alert` or `explain_problem`).

### Two causes drawn, with what to do

On the alert page, two likely causes are drawn as what they are, in place of the circles:

- **A RabbitMQ queue that lost its consumer to an OOM kill:** who publishes, the queue filled to
  scale (the line under it says how many messages one envelope is), the cut link and the consumer.
  The publisher is named only when a single client publishes to the broker.
- **A PostgreSQL session blocked by a row lock:** who waits, the table with one locked row, and who
  holds it.

It moves only while the alert fires. Under it, **What to do** gives at most two steps, each with a
command that has your names filled in and a Copy button, for where it runs: Kubernetes, Docker (the
container or its Compose file) or a systemd service. **WatchLog only reads. You run these.** Read a
command before you run it:

- Doubling a memory limit is a first step, not a measured need. On Kubernetes it restarts the pods.
  A limit that Helm, GitOps or a Compose file manages has to be changed there too.
- Ending a PostgreSQL session rolls back what it hasn't committed. WatchLog suggests it only when the
  session sits idle in its transaction; otherwise you get a query to look first.

Beside the steps you see what shows that they worked, and how often the alert has fired before. When
the alert has resolved, the page names a recorded change to the object where it started, between
firing and resolving, as **This changed just before it ended**. It doesn't say that the change
fixed it. Without such a change it says so.

For an alert on a state (a failed service, a crash loop, a process group that is gone, a
container that keeps restarting), a thin **state strip** takes the chart's place: the last hour,
or the range you pick, with running and failed stretches, a tick at each restart, the cause's
moment marked ("new release · 23:15"), and one line such as "Running 46m · Failed 14m, 5
restarts". The strip stands alone, unless the cause is about a resource: when the object is
out of memory at its limit, its memory chart sits under the strip with the limit line; when its
CPU is throttled, its CPU chart does. The same holds for pods, containers, systemd services and
process groups. An alert on a number keeps its chart, shorter, with an axis that fits the data
and the threshold.

Under the card, **What changed around it** and the **Timeline** sit side by side. When other
alerts fire with the same cause on the same subject, a line under the title names them: "Same
cause: also firing …".

## The rules

Each rule looks at the object, at what is under it (its node or host), or across the service map
(what it calls). The walk follows up to two hops: a frontend failing because its API has no pods,
because the API was scaled to 0. It looks at the last 60 minutes. The name in small type is what the
API and MCP call the rule. On Server fleets a rule covers systemd services, process groups and
containers, unless its row says which.

| Rule                                                     | Kubernetes                                                                                                                                                                                                                | Servers                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Out of memory at its limit** (`oom_limit`)             | A container is killed when it reaches its memory limit, again and again. A Job's run too                                                                                                                                  | A container or a service with a memory limit is killed at it, or the server ran out of memory and killed it                    |
| **Crashes** (`crash_exit`)                               | A container exits with a non-zero code and restarts with back-off                                                                                                                                                         | A container, service or program ends with an error code, and it is started again or stays failed                               |
| **An error in its own code** (`signal_crash`)            | A container ended by a crash signal (segmentation fault, abort, illegal instruction)                                                                                                                                      | The same, for a container, a service or a program. A kill sent from outside is not one                                         |
| **A bad change** (`bad_change`)                          | It fails since a rollout, an image change or a config change; or a dependency got slow or failing right after its own change                                                                                              | The same, after a new release of a service or program, or a container re-created with a new image or settings                  |
| **Its start command can't run** (`start_command`)        | The command isn't in the image, may not be run, or is built for another processor                                                                                                                                         | The same for a container; for a service, systemd couldn't run its `ExecStart`                                                  |
| **Its user or folder** (`start_identity`)                | It must not run as root, and its image does                                                                                                                                                                               | The user, group or working folder that a service or container runs with doesn't exist                                          |
| **Something it needs isn't there** (`config_missing`)    | The ConfigMap, Secret, key or service account it names doesn't exist                                                                                                                                                      | An environment file its service needs doesn't exist, as systemd's own log line says (needs log reading on)                     |
| **It isn't up in time** (`start_timeout`)                | Its startup check fails until Kubernetes restarts it                                                                                                                                                                      | systemd ends the service because it didn't say that it is ready within its start limit                                         |
| **Its health check fails** (`liveness_killed`)           | Kubernetes keeps restarting it because its liveness check fails, and it shows what the check got                                                                                                                          | systemd restarts it because it stopped answering its watchdog. Docker restarts nothing for a failed health check               |
| **Not ready** (`readiness_failing`)                      | It runs, but its readiness check fails, so it gets no traffic                                                                                                                                                             | A container's health check fails while it runs                                                                                 |
| **Image can't be pulled** (`image_pull`)                 | New pods can't pull their image (no such image or tag, no access)                                                                                                                                                         | (Kubernetes only: Docker reports a failed pull to whoever ran it)                                                              |
| **Can't be scheduled** (`unschedulable`)                 | It requests more CPU or memory than any node has free, or no node tolerates it                                                                                                                                            | (Kubernetes only: there is no scheduler)                                                                                       |
| **Its volume isn't there** (`volume_pending`)            | Its volume claim waits: no such storage class, no volume that fits, or the claim doesn't exist                                                                                                                            | (Kubernetes only: nothing makes volumes on demand)                                                                             |
| **Its volume can't be mounted** (`volume_mount`)         | The node can't attach or mount its volume: another node holds it, or the path or server isn't there                                                                                                                       | A mount that the service needs failed                                                                                          |
| **Its volume or disk is full** (`volume_full`)           | A volume it writes to has no space left while it fails, or it was evicted for writing more than its limit                                                                                                                 | The disk that it writes to is full while it fails                                                                              |
| **Its namespace's limits** (`quota_exceeded`)            | A quota or limit range refuses its new pods                                                                                                                                                                               | (Kubernetes only: there are no namespaces)                                                                                     |
| **A cluster rule refuses it** (`admission_denied`)       | Pod Security, an admission policy or a webhook refuses its new pods, or the webhook doesn't answer                                                                                                                        | (Kubernetes only: nothing reviews what starts)                                                                                 |
| **A Job failed** (`job_failed`)                          | A Job's pods exited with an error until it reached its backoff limit                                                                                                                                                      | A systemd timer's run ended with an error                                                                                      |
| **A dependency is down** (`dependency_down`)             | Something it calls has no ready pods, or had none while its calls failed: scaled to 0, crashing, out of memory                                                                                                            | A container, service or program it calls is stopped or failing                                                                 |
| **Connections fail** (`connection_refused`)              | Its connections to a running target fail: nothing accepts connections on that port                                                                                                                                        | The same                                                                                                                       |
| **A name doesn't exist** (`dns_nxdomain`)                | Its DNS lookups get NXDOMAIN (no such name)                                                                                                                                                                               | The same                                                                                                                       |
| **The DNS server fails** (`dns_failing`)                 | Its lookups time out or get an error, and those of others do too in the same minutes                                                                                                                                      | The same                                                                                                                       |
| **Packets get lost** (`packet_loss`)                     | Its connections send much again. Always a lead, never the answer                                                                                                                                                          | The same                                                                                                                       |
| **More traffic than usual** (`traffic_surge`)            | It gets several times its usual requests or connections, and slows since. Likely only when it is held at its own CPU limit                                                                                                | The same                                                                                                                       |
| **It runs its maximum of pods** (`hpa_at_max`)           | It is slow and its autoscaler already runs the most pods it may. Likely only when its pods are held at their CPU limit, or it reached the maximum just before                                                             | (Kubernetes only: there is no autoscaler)                                                                                      |
| **CPU throttling** (`cpu_throttled`)                     | It, or what it calls, is throttled at its CPU limit at least 25% of the time while calls to it slowed, or its own throttling alert fired                                                                                  | The same, at the container's or service's CPU limit                                                                            |
| **A bad certificate** (`certificate_bad`)                | The certificate where a failing connection arrives has expired or is for another name                                                                                                                                     | The same                                                                                                                       |
| **An application finding** (`application_finding`)       | A monitored application explains it: a queue with no consumer (and why the consumer is gone), PostgreSQL out of connections (and who holds them), Traefik answering 503 (and why its backend has no server), Redis, Nginx | The same                                                                                                                       |
| **The node or server** (`node_or_host`)                  | Its node is NotReady, cordoned, under memory, disk or PID pressure, or evicted its pods; a node reboot                                                                                                                    | The server stopped reporting, is out of memory or disk, or restarted                                                           |
| **The network under it** (`network_port`)                | The switch port, uplink or device its node is behind went down, restarted or drops packets ([Network devices](network.md))                                                                                                | The same                                                                                                                       |
| **A change before new traffic** (`change_before_egress`) | For [Egress](egress.md) alerts: what changed just before it first talked to that destination                                                                                                                              | The same                                                                                                                       |
| **Its port is taken** (`port_in_use`)                    | Its last error says that the port it wants is in use                                                                                                                                                                      | The same. For a service or a program it names who listens on that port                                                         |
| **It isn't allowed to** (`permission_denied`)            | Its last error says that it may not use a file, a folder or a port, or that the place is read-only                                                                                                                        | The same                                                                                                                       |
| **Its login is refused** (`auth_failed`)                 | Its last error says that PostgreSQL, MySQL or Redis refuses its login. A change of that database just before is named after it                                                                                            | The same                                                                                                                       |
| **Its database isn't ready for it** (`schema_missing`)   | Its last error says that a table, a column or the database it asks for doesn't exist                                                                                                                                      | The same                                                                                                                       |
| **A file it needs isn't there** (`file_missing`)         | Its last error says that a file or a module doesn't exist                                                                                                                                                                 | The same                                                                                                                       |
| **A variable isn't set** (`env_missing`)                 | Its last error names an environment variable it needs. Only the name is shown; WatchLog never stores or sends its value                                                                                                   | The same                                                                                                                       |
| **Its settings can't be read** (`config_invalid`)        | Its last error says that its settings file isn't right, with the file and line when it names them                                                                                                                         | The same                                                                                                                       |
| **A certificate it refuses** (`tls_error`)               | Its last error says that the certificate of what it calls has expired, isn't trusted or is for another name                                                                                                               | The same                                                                                                                       |
| **Too many open files** (`fd_exhausted`)                 | Its last error says that it reached its limit of open files                                                                                                                                                               | The same                                                                                                                       |
| **Its runtime's own memory limit** (`heap_exhausted`)    | Node.js, Java or PHP says that it used all the memory it allows itself, below the container's limit                                                                                                                       | The same                                                                                                                       |
| **What it calls doesn't answer** (`connect_timeout`)     | Its last error says that a connection timed out. When that service has a cause of its own, the chain goes on to it                                                                                                        | The same                                                                                                                       |
| **No file can be made** (`inodes_full`)                  | Its last error says that no space is left, while the disk of its node, or its volume, has used all its inodes (each file takes one)                                                                                       | The same, for the server's disk                                                                                                |
| **The disk is read-only** (`disk_read_only`)             | Its last error says that it can't write, while a disk of its node turned read-only or gives errors                                                                                                                        | The same, for the server's disk                                                                                                |
| **The connection table is full** (`conntrack_full`)      | (Servers only: a pod's node counts apart, and WatchLog's agent there may not look)                                                                                                                                        | Its last error says that a connection got no answer, while the server's connection table is full, so the kernel drops new ones |
| **It doesn't accept fast enough** (`accept_queue_full`)  | Its check, or the calls to it, get no answer while the kernel drops connections it didn't accept. Likely only when its CPU limit, more traffic, what it calls, a slow disk or a machine short of memory isn't the reason  | The same                                                                                                                       |
| **A wrong clock** (`clock_wrong`)                        | It refuses a certificate as expired or not valid yet, while the clock of its node is wrong that way. Always a lead                                                                                                        | The same, for the server's clock                                                                                               |
| **A slow disk** (`disk_slow`)                            | It is slow or its check gets no answer while a disk of its node takes 50 ms or more a request. Always a lead                                                                                                              | The same                                                                                                                       |
| **Close to its open files** (`fd_limit_near`)            | It is slow or its check gets no answer with 80% of the files open that it may. Always a lead                                                                                                                              | The same                                                                                                                       |
| **Short of memory, and slow** (`memory_thrash`)          | It is slow or its check gets no answer while programs on its node wait for memory. Always a lead                                                                                                                          | The same                                                                                                                       |

### What it wrote before it stopped

When an alert says that something crashed, failed or keeps restarting, WatchLog reads its last
lines once: the last run of a pod's container, a container's log, a service's journal, or the log
files of pm2 and supervisord. Fixed patterns look for eleven failures (from `port_in_use` to
`connect_timeout` in the table), in what Node.js, Python, Java, Go, PHP, nginx, PostgreSQL, MySQL,
Redis and others really write.

- **Likely** only when the line is the run's last error and the program ended by itself right after
  it, or when a second fact agrees: who listens on the port, the certificate WatchLog knows, the
  failing connection. Otherwise it is **Possible**.
- **Three more lines help other rules.** "No space left on device" backs a full disk or one without
  inodes, "input/output error" a disk that fails, and "connection refused" leads on to what it calls.
- **The line isn't kept.** WatchLog keeps which failure it was and at most a few facts: a port, a
  path (without the person's name in a home directory), a variable's name, a host, a table. Never
  the line, a value or a password.
  [What is kept](logs.md#what-a-cause-keeps) has the whole list.
- **At most two reads per alert:** one when it fires, one more if the first proved nothing and it
  still fires. The alert message never waits longer for it than the 2 seconds it always had.
- **Off when log reading is off,** and when it is limited to Owners and Admins, because everybody
  sees a cause. The agent has to be 0.5.0 or newer.

### The machine under it

The last eight rules in the table look at the node or server itself (1.30.1). They need an agent
from 1.30.1 on: an older one doesn't send these numbers, and nothing is said.

- **Four of them have an alert of their own,** all warnings that remind you only once: a disk with
  over 90% of its inodes used, a disk that turned read-only, a server's connection table over 90%
  full, and a clock that is a minute or more off.
- **Likely only when the machine's trouble and the failure are tied together:** the program's last
  error says so, and it began to fail after the machine did.
- **A disk's own trouble needs the node's file systems.** Nodes that are containers themselves (kind,
  k3d, LXC) report none by default ([Node metrics](configuration.md)).

The rules that follow the service map need network flows (the agent's eBPF collector). With flows
off, the answer says so, and those rules can't run.

## Where you see it

- **Problems:** every open problem of the cluster or fleet, grouped by what to do first (see
  [the Problems page](#the-problems-page) below).
- **Alert detail:** the card at the top: the sentence, the chain, the alert's chart under it and
  what was checked.
- **Overview, Needs attention:** under each problem, the small chain and the sentence, pods
  named by their workload.
- **Pods, workloads, Docker containers and Compose services:** the card on their pages when they
  have a problem.
- **Server fleets:** the same card on a service's, process group's or container's page.
- **Service map:** for a failing or slow connection, in the side panel, as the sentence and a
  short list of the steps.
- **Applications:** beside a finding.
- **What changed** (Pro): under the list of what left its usual range, for the alert or the first
  workload or container that moved ([What changed](what-changed.md)).

**Copy as text** copies the sentence and the chain, for a ticket or a chat, with the last error
line or the places to look when the page shows them.

On an alert that fires, the card also shows **The last error it wrote**, when it has a log and a
line in it reads like an error. The line is read when you open the page and kept nowhere.
**Without a proven cause**, the card shows the three best places to look instead: that line, what
else broke in the same minutes, and the last change before it began. They are leads. WatchLog
says "none" only for what it could look at.

Times in the sentences are in your browser's time zone in the dashboard and in UTC in alert
messages. A moment on another day carries its date ("restarted at Nov 10, 10:33").

## The Problems page

**Problems** in the sidebar lists everything that needs you in a Kubernetes cluster or a Server
fleet (its systemd services, process groups and containers alike), with the number of open rows
beside it. A list is on the left, and the picked problem's card on the right. On a phone the list
is the page, and a row opens its card with a way back. The address keeps the picked problem, so
you can send a link to it. In **Everything**, each row names its cluster or fleet.

![The Problems page: the list grouped by what to do first, and the card of a lock in PostgreSQL with the service that holds it, how long queries wait, how often it came back and the command that ends it](../images/problems.png)

The list holds the firing alerts, and what needs a look without one: pods, containers, volumes and
nodes, [certificates and scheduled jobs](certificates-and-jobs.md),
monitored applications, and every [Uptime](uptime.md) monitor that is down. An alert and
the thing it is about are one row, and so are alerts with the same cause: "2 alerts, one cause".
A RabbitMQ queue, Kafka group or Redis stream group that lost its consumer is in that consumer's
row, when both come from the same failure: fix the consumer, and the queue is read again. This can
take two minutes to show. If the queue still isn't read after that, it gets a row of its own.

The groups say what to do first, not how sure WatchLog is. An empty one is hidden:

| Group                      | What is in it                                                                   |
| -------------------------- | ------------------------------------------------------------------------------- |
| **Broke in the last hour** | Something stopped or fails, and it began less than an hour ago                  |
| **Broke today**            | The same, up to a day ago                                                       |
| **Broken, start unknown**  | Something stopped or fails, and WatchLog didn't see when it began               |
| **Works, but slower**      | A number is past its limit while the thing still works                          |
| **Runs out soon**          | A date is ahead: a certificate expires, a disk or a volume fills up             |
| **Broken for days**        | Something stopped or fails, and it began more than a day ago                    |
| **Is this right?**         | Nothing is broken: a program talks to an address directly, or to a new one      |
| **Solved, last 30 days**   | Pro: every cause that is over, the most frequent first. Click **Show N** to see |

Only a container that runs can be unhealthy: a stopped one that failed its last health check is
not on the list for it.

### A problem's card

- **When it began**, was killed, failed or ends, and how many alerts share the cause.
- **One sentence** that names the cause when it is likely.
- **The last error it wrote,** for a crash or a failed run: read from its log when you open the
  card, and not stored. There is no box where no line reads like an error, or where reading logs
  is turned off.
- **How sure it is.** A likely cause is two tiles: where it starts and where it shows. A possible
  one says "A lead to check, not confirmed." With no
  proven cause, the card shows the three best places to look: the last error it wrote, what broke
  at the same time and the last change before it. **See what was checked** opens the checks.
- **One chart**, over the last hour when it began within it, else the last 24 hours. A number is a
  line, orange while it is past its limit. Something that runs or stops is a strip, green while it
  runs, and even a crash of a few seconds shows on it. A job shows its last runs, and a
  certificate its whole life. A problem without data for any of them has no chart.
- **Has this happened before?** Pro says how often in the last 30 days, on which days, and when it
  last began.
- **What to do:** a first step, with a command to copy when one is certain. It is built from the
  real names, for `kubectl`, `docker`, `systemctl`, `journalctl` or the database's own client.
  WatchLog runs none of it. When it can't say what to do, it shows only the buttons: **Ask your
  AI**, and **Snooze**, which silences the alert for that one thing.

### Is this right?

A program that talks to an address without looking up a name, or to a destination it never used
before, isn't broken. [Egress](egress.md) alerts about it are a question here. **Yes, that's
right** marks the destinations as expected for that source, and **Undo** takes it back.
For a large upload, it silences that alert for the source for
a day, as long as the destination counts as new. **No, show me more** opens the source in Egress, where the steps to stop it are. Something you shut on purpose that is open again is no question: it stands under "Broke in the last hour". Several destinations of one source are one
question, and well-known resolvers go by name, such as Google DNS, Quad9 and Cloudflare DNS.

With nothing broken, slower or running out, the page says "Nothing is broken right now", with any
questions under it. It refreshes every 30 seconds.

## Has this happened before? (Pro)

A problem's card says how often its cause came back in the last 30 days, and the list's last
group, **Solved, last 30 days**, holds the causes that are over. It tells a one-off from a
pattern.

WatchLog keeps one row for each alert that resolved with a likely cause, for 30 days, whatever the
alert history's retention is. Every firing alert's cause counts, whether or not its rule sends a
message. Two alerts have the same cause when the rule, the object it names and its target match. A
pod is named by its workload, so a crash that comes back in a new pod counts as the same cause.

On Cloud Free and on a self-hosted install without a Pro licence, both are one line that says it is
part of Pro.

## In alert messages

When an alert fires and its cause is likely, Slack, Telegram and email get one more line,
`Likely cause: …`, and the webhook gets a `likelyCause` field. The resolve message says
`Was likely: …`. A possible cause or no clear cause adds nothing, and the message never waits more
than 2 seconds for it. See [Alerts and notifications](alerts.md#the-likely-cause).

## Ask your AI

Over [MCP](mcp.md), your assistant gets the same evidence: `explain_alert` includes the causes,
`explain_problem` answers for any workload, pod, container, Compose service, connection or
application, and `get_problems` carries each problem's likely cause.

## API

`GET /api/v1/causes?cluster=<cluster id>&subject=<subject>` returns the whole answer: the state,
the sentence as a code with its facts, the causes with their chains, and the checks. A subject is
`alert:<id>`, `pod:<namespace>/<pod>`, `workload:<namespace>/<name>`, `container:<host>/<name>`,
`service:<host>/<unit>`, `process:<host>/<name>`,
`compose_service:<project>/<service>`, `edge:<edge id>` or `application:<id>`. The alert detail,
the overview's problems and the applications carry a short `likelyCause` when one cause is likely.
See [API](api.md).

## Limits

- It explains from the last 60 minutes and up to two hops along the service map.
- It names a cause only from data WatchLog has: it can't see inside your code, and it doesn't
  guess.
- A cause that started after the symptom is at most possible.
