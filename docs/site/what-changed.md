---
title: What changed
description: Anomaly detection for Kubernetes, Docker and Linux servers in WatchLog Pro. Each metric learns its usual week; when something breaks, one list shows what left its range first, with the probable cause.
---

# What changed

When something breaks, the first question is what changed. What changed answers it for a
Kubernetes cluster and for a Server fleet: each metric WatchLog scores learns its own usual
week, and when something breaks, one list shows everything that left its usual range, in the
order it happened, with the [probable cause](probable-cause.md) underneath. Anomaly alerts fire
on "unusual for a Tuesday at 14:00 UTC", with no threshold to write.

It is statistics only, worked out inside WatchLog: a median and a spread for each hour of the
week. Nothing is sent to an AI, and the same data always gives the same answer.

**What changed is part of Pro** in [WatchLog Cloud](cloud.md), and on a self-hosted install with
an [Enterprise licence](license.md) key (since 0.15.0). Cloud Free and the self-hosted Community
edition see an upgrade page in its place (below); everything else is on every plan,
including alerts, the service map, probable cause and [Egress watch](egress.md).

## How the usual range is learned

For each series (a metric of one workload, node, container, host, service map connection or
application), WatchLog keeps a **baseline for each of the 168 hours of the week** (UTC): the
median and the median absolute deviation (MAD) of its one-minute values over the **last 14
days**. A bucket holds the same hour of two weeks, one after 7 days.

- **How unusual:** `score = |value − median| / spread`, where the spread is
  `1.4826 × MAD`, but never less than a floor for the kind of value, so a flat series doesn't
  turn every wobble into an anomaly. The floors are the larger of 5 % of the median and: 0.05
  cores, 32 MiB, 0.02 for ratios, 100 KiB/s, 0.5 a second for rates, 50 ms, and 2 for counts.
  So a series has to move at least about 0.2 cores, 128 MiB, 8 percentage points, 400 KiB/s, 2
  requests a second, 200 ms or 8 before it can be unusual.
- **The usual range** shown on the page, in alerts and in the API is `median ± 2 × spread`
  for that hour (never below 0 for values that can't be negative). A value inside it scores 2
  or less.
- **Incidents aren't learned as normal.** A minute is left out of a series' baseline while
  another alert was firing on its subject: from the moment the alert's condition first held
  until it resolved. On Kubernetes that is the workload (a pod's alert counts for its
  workload) or the node; on servers the service (with the process groups in it), the process
  group, the container or its Compose service; for an application, the monitored service. A
  failed connection's destination is left out too. Only an alert about the server itself, such
  as its memory or a full disk, covers everything on it: one failed service never stops the
  others from being learned.
  Anomaly alerts' own minutes stay in, so a lasting change becomes the new usual within two
  weeks instead of alerting for good.
- **A routine alert gives an hour a second range** (since 1.31.0). Some alerts come back every
  day as part of the work: a queue that fills whenever a batch job runs. If those minutes were
  only left out, the metric would be "unusual" every time the job runs. So when the same alert
  was on for the same subject at that hour of the day on at least **5 of the last 7 days**, each
  time for **2 hours or less**, its minutes make a second usual range for that hour, the
  **busy** one, beside the ordinary one. A value is unusual only when it is outside both, and
  its score is the one from the nearer range. The page, the alert, the API and the MCP tool
  show both: "usually 2.9–6.4 /s or 24–44 /s". An alert that comes less often, stays longer or
  is still open is an incident, and nothing is learned from its minutes.

### The 10-minute rule

Something is **unusual** when its score stays above **4 for 10 minutes in a row**. It ends
after 10 minutes at 4 or less (or 10 minutes after the series stops reporting). One odd minute
is never listed: only a change that lasts.

A value is **far above** its usual when it scores more than **8** and is at least **1.5 times**
the top of its ranges. After 10 minutes in a row of that, its alert doesn't wait any longer
([below](#anomaly-alerts)).

### The metrics it scores

The curated metrics of WatchLog's catalog, per object, never raw queries:

| Kubernetes                                                                    | Servers                                                                                        |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Workloads: CPU, memory, and the requests, errors and p95 response time served | Services and process groups: CPU and memory                                                    |
|                                                                               | Containers: CPU, memory, network, and the requests, errors and p95 response time served        |
| Nodes: CPU, memory, network and disk I/O                                      | Servers: CPU, memory, network and disk I/O                                                     |
| Service map connections: connections, requests and p95 between workloads      | Service map connections between containers, the destination named as its Compose service       |
| Monitored applications: rates, ratios, latency, connections, lag, queue depth | The same for applications on the servers (Redis, PostgreSQL, MySQL, MongoDB, Nginx, and so on) |

Left out on purpose: pods (they come and go; their workload carries them), restarts, OOM kills,
throttling and node conditions (default alert rules already cover them as events), and
up/down, certificate or size metrics. On a server a container is followed by its name, which a
Compose re-create keeps, and shown with its Compose project and service.

Your own metrics join it when you [watch them](your-metrics.md#the-usual-range-and-what-changed), and a deploy your CI [tells WatchLog about](your-metrics.md#change-events) is listed under **Changed around then** with the changes WatchLog saw itself.

## The learning period

A series is used once it has **7 days** of its own data: every hour of the week learned
once. Until then, What changed is "learning":

- **Learning starts when your organization gets Pro:** at the 0.8.0 update for organizations
  already on Pro, or the minute you upgrade. The baselines read only the data from then on,
  never the history before it.
- **Nothing is listed for the first 7 days,** and no anomaly alert fires. After that, each
  series with 7 days of data is used; a cluster, workload, server or container added later
  starts learning when it first reports.
- **7 days of data, not 7 days on the calendar.** An hour in which your organization was not
  on Pro, or your agents sent nothing, is not learned. The list turns on when that hour of the
  week has come round and been learned, so a week with a two-day gap takes nine days. Without
  a gap it is exactly 7 days. (An hour that never has data, such as a fleet switched off every
  night, is settled after the second week.)
- **After 14 days** each hour of the week has two weeks behind it.
- **A downgrade** stops the scoring at once. The baselines are kept for 30 days, so upgrading
  again within that time picks up where it stopped: what was learned before still counts, only
  the hours in between are still to learn, and the page says "Learning resumed on <date>". A
  cluster that had finished learning lists again at once. After 30 days learning starts over.

### What the first week looks like

For those 7 days the page shows the learning week instead of the list:

![The learning page on day 3: a ring of seven days around a brain, the ready date, the metrics watched, and the hours of the week learned so far](../images/what-changed-learning.png)

- **Which day it is and when it is ready:** "Learning · day 3 of 7" and "Ready on Wed 25 Nov,
  about 14:10", in your own time zone, with the time to go. The day counts the hours really
  learned (one day for every 24), and the date is when WatchLog will start listing by the
  same rule it scores with, so the ring, the bar and the grid below always agree.
- **What it is reading:** the number of metrics, and what they are in your platform's words
  (nodes, workloads and applications; or servers, services, process groups, containers and
  applications).
- **The week it is learning:** one square for each of the week's 168 hours: learned, this
  hour, or not seen yet. What changed compares "now" with the same hour on the same weekday,
  so it needs to see every square once. An hour in which your agents sent nothing stays empty,
  and so does one in which an alert was firing on everything.
- **Email me when it's ready:** one email to your own address the minute the list turns on,
  for that cluster or fleet. Every member can ask, Viewers too, and pressing the button again
  undoes it. Nothing is sent if the organization has left Pro by then.
- **What already works:** alerts, probable cause, Egress watch and the service map don't wait
  for the learning week.

Elsewhere the same is said in small: an alert's "What changed around it" card is one line with
the ready date, and the navigation shows "day 3/7" beside What changed.

Later, when the list is on and a server or workload that joined afterwards is still inside its
own 7 days, the page says how many metrics are still learning and when the last is ready
(under "Everything else", or above the quiet page).

On Cloud Free the page shows the same picture waiting, labelled "Not learning yet": nothing is
learned on Free, and the date on it is when What changed would be ready if you upgraded today.

**The live demo is the exception.** It learns from the 7 days of history it keeps when it
starts, so its page lists changes right away. It also has a scenario of its own for What
changed: every 2 hours, at 50 minutes past every odd hour UTC (01:50, 03:50, … 23:50), `search`'s
response time drifts from about 10 ms to a second over 20 minutes and back, on the demo cluster
and on its Server fleet. [Open What changed on the live demo](https://demo.watchlog.io/demo?redirect=/what-changed)
and choose the **Last 6 hours** window.

## The What changed page

**What changed** is in the navigation of every cluster and fleet, under Investigate. After the
learning week the page answers one question first: is anything outside its usual range? When
something is, the page tells that episode from the top down; when nothing is, it says so and
shows everything against its usual range right now.

![What changed with an episode selected: the verdict with its likely cause, what moved and when on one clock, why WatchLog thinks so and what changed around then](../images/what-changed.png)

### The header

The cluster or fleet, its kind, and a live line: "Comparing 251 metrics with their usual week ·
checked 12 s ago". Then the window: around an alert (from an hour before it started to 15
minutes after it, or now), the last hour, the last 6 hours, or a custom range of up to 24 hours.
The page reads again every minute while it is visible.

**Hide WatchLog's own parts (3)** is on by default and remembered in your browser. It hides the
metrics of WatchLog itself, so your own services aren't crowded out by the tool watching them:

- **Kubernetes:** WatchLog's pods and the agent's chart (`watchlog-agent`).
- **Server fleets:** the `watchlog-agent` and `watchlog-integrations` services and process
  groups, containers of WatchLog's images, and the Compose project that runs WatchLog.

Turn it off to see them too; it applies to every card on the page, and to the changes
(WatchLog's own updates and restarts are hidden with its parts). When a place has none of
WatchLog's parts, the toggle isn't shown.

### The verdict

An **episode** is a stretch where one metric or more was outside its usual range (periods less
than 5 minutes apart count as one). The newest one in the window is selected; **‹ 2 of 3 ›**
steps through the others. The verdict card says:

- **How many and when:** "3 things are outside their usual range · Today since 14:31 · 68 min so
  far", or "3 things were outside…" with "Today 14:31 – 15:39" once it ended.
- **One sentence about the first thing that moved**, from fixed templates by metric: "backend
  started using 14× its usual CPU", "search is answering 14× slower than it usually does at
  this hour", "checkout is getting 14× its usual requests", "api is failing 14× more requests
  than usual"; below the range, "…a third of its usual…". With a linked change it adds one
  phrase: ", right after it was rolled out", ", right after it restarted", ", right after
  backup.timer ran".
- **A second sentence for the others**, in order, with the minutes after the first, and "backend
  calls postgres" only where the service map has calls between them. Alone: "Nothing else moved
  with it."
- **The cause box:** green **Likely cause** with the change or the cause [probable
  cause](probable-cause.md) found and one line of why, or grey **No clear cause** with how many
  checks ran. **Open the evidence** and **Go to backend**.

**A change is linked** when it started at most 15 minutes before the first metric moved, on that
thing itself, on its node or server, or on something it calls or is called by on the service
map. The latest such change is the one named.

### What moved, and when

One card, one row for each thing, all on the same clock: from 30 minutes before the first metric
moved to now (or 5 minutes after the episode ended).

- **The row:** its place in the order, the thing and its metric, the time it left its range and
  "+8 min" after the first, and "→ backend calls postgres" when the service map joins it to an
  earlier row.
- **The chart:** the shaded band is the usual range for that hour of the week; the line is blue
  while it is inside and amber from the minute it left. The linked change is a dashed line
  through every row, with its label above the clock; another change on that row's own thing is
  an unlabelled faint dashed line in that row only (every change nearby is listed in Changed around
  then).
- **Against usual:** how many times its usual top it is ("14×", or "÷3" below the range; "to 0"
  for a drop to nothing, and "back in range" while it lasts with its value inside again), the
  value now, or once it came back the furthest it went ("at most", "as low as"), and its usual
  range.

Sort by **First to move** (the default) or **Furthest out**. Six rows show, then "and N more"
opens the rest in place. A row opens that metric (below). The order is not proof: it shows what
moved first, and "calls" only where the service map has calls between two things.

### Why WatchLog thinks so, and Changed around then

Side by side under it:

- **Why WatchLog thinks so:** every check probable cause ran, the ones that found something
  first (a rollout just before, a spread along real calls, node pressure, more traffic, restarts
  or OOM kills), with **Open the evidence**, **Copy as text** and **Ask your AI**.
- **Changed around then:** every change from 30 minutes before the first metric moved to 5
  minutes after, newest first, with its time; six show, then **Show all**. The linked change
  carries a **linked** pill and is always shown; the others say they aren't connected to
  anything that moved.
  - **Kubernetes:** rollouts, image changes, scaling, node changes, and deploys your CI reports.
  - **Server fleets:** scheduled runs (timers and cron jobs that don't run every few minutes),
    services that started, restarted or failed, new executables and releases, containers and
    images, Compose changes, and deploys your CI reports.

### Everything else

One line under the episode: "248 of 251 metrics are inside their usual range for a Tuesday at
15:00. 4 more are still learning, ready Thu 10 Dec.", a pill for each kind of thing with its
count, and **Show them all**, which opens the list below.

### When everything is as usual

![What changed on a Server fleet with nothing outside: As usual, the last 7 days, every thing against its usual range right now, the last times something changed and what happened on the servers](../images/what-changed-quiet.png)

- **As usual:** "Everything is behaving the way it usually does.", with how many metrics match
  what this hour of the week usually looks like. On the right, the **last 7 days**: one cell a
  day, an amber mark for each episode at its time of day, how many and how many minutes in all,
  and when the last one was. With none: "Nothing left its usual range in the last 7 days."
- **Right now, against usual:** one row for each thing (Kubernetes: nodes, workloads,
  connections, applications; Server fleets: servers, services, process groups, containers,
  applications), with a gauge for each metric: its value now, a track with the usual range as a
  blue stretch and a dot for now, and "usually 0.1 – 0.4 cores" under it. The dot is green inside
  the range, amber at half strength near its edge, amber outside, and grey while the metric is
  still learning. Things with something outside come first, then near the edge, then the rest.
  Five show, then **Show all 41 metrics on 9 things**. A gauge opens that metric.
- **The last times something changed:** the last 7 days' episodes (when, how many things, the
  sentence, the likely cause), each opening its episode.
- **On the cluster / On the servers, last 6 hours:** what WatchLog saw happen in the window,
  grouped by kind with counts; a timer that ran six times is one "cron.hourly ×6", and a kind
  with none says so.

### One metric, opened

A row or a gauge opens the metric in a drawer (a full sheet on a phone), with its own link
(`?metric=`). It says, in one sentence, what is usual and what it is doing: "On a Tuesday at
14:00, backend usually uses 0.1 to 0.3 cores. Since 14:31 it has been using about 2.9 cores:
14× usual." Then **Now**, **Usual range** and **Outside for**; the chart with its axis, the band,
the change and the moment it left; the likely cause, the open **Unusual for this hour** alert
when there is one, and how "usual" was learned. **Go to backend** and **Open the alert**. For a
metric that is inside, the sentence says so and the pill reads **As usual**.

### The colours

Each colour means one thing. **Blue** is the usual range (and the line while it is inside).
**Amber** is anything outside: the line from the minute it left, the multiple, the marks of the
last 7 days, a gauge's dot. **Green** is as usual. Pills are neutral; only their small icon has
a colour, and its shape says the state too.

### In each platform's words

- **Kubernetes:** `shop/checkout · p95 response time`, `node-3 · memory`,
  `reports-worker · connections to postgres`; changes are rollouts, images and scaling.
- **Server fleets:** `db-1 · CPU`, `postgresql.service · db-1`, `api (pm2) · app-1`,
  `storefront-checkout-1` with its Compose project and service; changes are scheduled runs,
  service starts and restarts, and image changes.

The sentences, the order and the cause come from fixed rules. Nothing is sent to an AI.

### On every alert

Every alert's page has a **What changed around it** card: the first three rows around the
alert and a link to the page in alert mode. On Cloud Free the card is one locked line that
opens the upgrade page; a Community install shows no card.

## Anomaly alerts

Pro organizations get one more default rule, **Unusual for this hour** (`anomaly.unusual`),
severity warning. It can be turned off, and its severity and channels changed, like any default
rule; the score of 4 and the 10 minutes aren't editable in 0.8.0.

- **One alert per subject and metric,** opened when a period has been unusual for **25
  minutes** (since 1.8.1; 10 before), resolved when it ends. Silences, reminders and held
  clusters work as for every rule. It opens only while the value is outside its usual range
  (since 1.30.2): one that is back to normal by then opens nothing.
- **A value far above its usual alerts without that wait** (since 1.31.0), after its 10 minutes.
  If the metric was already outside its ordinary range for 25 minutes, busy but as usual, it
  alerts at once.
- **Back within a day, same alert:** if the same subject and metric is unusual again within 24
  hours of its alert resolving, that alert reopens with no new message, and its next resolve
  sends none either. The alert shows when it opened this time, and its timeline when it first
  did (since 1.30.2). A metric that wanders out and back all day costs one firing and one
  resolve message, not one pair each time.
- **Quiet after a change:** no anomaly alert opens on a subject within **30 minutes** of a
  change to it. On Kubernetes that is a rollout or image change of its workload; on Docker a
  re-created container, an image change or a Compose change of its service or project. If it
  is still unusual when the quiet ends, the alert opens then, and the change is usually its
  likely cause. The page lists the period all along.
- **No second alert for the same incident:** while another alert is firing on the same
  subject (its workload, container, Compose service or monitored service), no anomaly alert
  opens for it. The period is still listed, on the page and in the other alert's card, and the
  anomaly alert opens if the period outlasts the other alert. A routine alert (above) explains
  only the values it usually comes with, so a value far above them alerts beside it (since 1.31.0).
- **Service map connections don't alert by default;** their change shows on the destination's
  own metrics, which do. They are still listed.

### What a message says

```text
🟠 WARNING · checkout (shop): p95 response time unusual for a Tuesday at 14:00 UTC

usual for Tuesday 14:00 UTC: 120–180 ms; now 2.4 s
shop/checkout (Deployment) · cluster acme-prod · since 14:00 UTC (12 min)
Likely cause: Connections are at 97% of max_connections (97 of 100). Most are held by reports-worker.
https://watchlog.example.com/alerts/…
```

A Docker message names the container and its host (`docker-01/storefront-checkout-1`), with
the Compose project and service in the details. The `Likely cause:` line comes only when
probable cause finds one ([alerts](alerts.md#the-likely-cause)). Slack, Telegram, email and the
webhook get the same words; messages say UTC, the dashboard your own time zone.

The alert's page shows the metric against its usual band for each hour of the day, the What
changed around it, and the probable cause.

### "Was this worth an alert?"

Under an anomaly alert, Owners and Admins answer:

- **Yes, keep alerting:** kept, so this kind of change keeps alerting.
- **No, this is normal for us:** widens that series' usual range for that hour of the week, so
  the value it reached scores 4 or less there, and ends the alert. With two ranges, the nearer one is widened. A larger change still
  alerts. The metric then says "Widened on <date> by <name>".

Every answer is audited and can be undone. Viewers see the answer, not the buttons.

## The upgrade page (Cloud Free and Community)

On Cloud Free and on a self-hosted Community install, **What changed** opens an upgrade page:
an example from the live demo, labelled as such, your own last alerts each marked "What
changed: Pro", the three reasons, and the price ($5 per node a month,
[paid in advance](cloud.md#how-a-month-is-paid) on the 95th percentile of your hourly nodes). On Cloud Free an Owner upgrades from there; Admins
and Viewers see who the Owners are. A Community install links to WatchLog Cloud's sign-up and
sends nothing anywhere: your install keeps everything it has, with no limits.

## API and MCP

- **REST:** `GET /api/v1/what-changed?cluster=…&alert=…` or `…&from=…&to=…` (Unix seconds, at
  most 24 hours), `sort=first|furthest`: at most 50 rows with the learning state (`learning`: whether it is
  learning, `since`, `until`, `day`, `hoursLearned` of 168, the `week` as 168 characters and
  the `series`) and the
  probable cause's short form. Since 0.14.0 it also gives the window's `episodes`, the
  selected `episode` (choose one with `episode=<unix seconds of its start>`), its `story` (the
  clauses as codes and facts, the chain, the cause box, the checks, changed around then and
  the sparklines; since 1.10.0 also the `calls` between its rows on the service map and their
  open `alerts`) and the window's `changes`. `own=show` includes WatchLog's own parts (hidden
  by default). API tokens with the read scope can call it. See [API](api.md#for-both-kinds).
- **`GET /api/v1/what-changed/live?cluster=…`:** right now: every scored series with its latest
  value, usual range, score, state (`inside`, `near` or `outside`) and whether it is WatchLog's
  own, plus when it was checked and how many series are still learning.
- **`GET /api/v1/what-changed/recent?cluster=…`:** the last 7 days' episodes (at most 5), for
  the quiet page, and since 1.10.0 `marks`: every episode of the 7 days, for its week strip.
- **`GET /api/v1/what-changed/series?cluster=…&id=…`** (1.10.0): one series of the live read,
  minute by minute over the last hour (`minutes=` up to 360), for the opened metric's chart.
- **Two usual ranges** (1.31.0): where a series has a busy range at that hour, its rows and
  points carry `busyLow` and `busyHigh` beside `usualLow` and `usualHigh`; elsewhere they are
  left out or `null`.
- **MCP:** `get_what_changed` with the same arguments, at most 30 rows and 16 KB, each row in
  its platform's words, and since 0.14.0 the newest episode's `story`: its clauses, its chain,
  the cause box's state and change, and what changed around then. A second usual range comes
  as `usualBusy` beside `usual` (1.31.0). Names and labels come back
  as data. See [MCP](mcp.md).

On Cloud Free the route answers `403` with `urn:watchlog:problem:pro-feature` and the tool says
What changed is part of Pro; on a Community install the route answers `404` and the tool isn't
listed. The anomaly alert's page and "Was this worth an alert?" need a browser session.

## Configuration

Nothing to set in Cloud: the anomaly-worker runs there, and agents send nothing new. A
self-hosted install with an [Enterprise licence](license.md) runs it with `COMPOSE_PROFILES=enterprise`
(Docker Compose) or `anomalyWorker.enabled=true` (Helm); learning starts when the key is added.

- **`anomalyWorker.enabled`** (Helm chart `watchlog`, default `false`; requests 50m and 128Mi,
  memory limit 512Mi): the separate process that learns the baselines and records unusual
  periods. It runs in Cloud mode, with `demoMode` (the live demo) or with a licence key, and
  exits at start anywhere else, so a Community install needs nothing here. See
  [Configuration](configuration.md).
- **`WATCHLOG_ANOMALY_ALERT_KEYS`** (the alert worker, Cloud mode): which metrics may raise an
  anomaly alert, as a comma-separated list with `*` as a wildcard and `!` to leave out. The
  default is `*,!edge.*`: everything but the service map's connections. The page lists every scored
  metric either way.

## Limits

- **Pro only,** in WatchLog Cloud, the live demo, and self-hosted with an
  [Enterprise licence](license.md). A Community install doesn't run it.
- **Not correlation:** the episode is ordered by time, and an arrow means only that a call or a
  node or server joins two series. The one cause it names is a change linked by the rule above,
  or probable cause's own.
- **Package updates** aren't among the changes yet: the agent doesn't report them.
- **10 minutes:** a change shorter than 10 minutes past a score of 4 isn't listed.
- **UTC hours:** a daylight-saving change moves a local pattern by an hour for up to two
  weeks.
- **Windows** are at most 24 hours; the page keeps unusual periods for your plan's history.
