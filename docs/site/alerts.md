---
title: Alerts and notifications
description: Where WatchLog sends alerts, what a message says (including the likely cause), and the webhook's JSON payload.
---

# Alerts and notifications

WatchLog evaluates its alert rules every 30 seconds and sends a message when an alert fires,
escalates, keeps firing past the reminder interval, flaps, and when it resolves. Default rules
cover crash loops, OOM kills, pods stuck pending, image pull errors, unavailable deployments,
node pressure and NotReady nodes, unhealthy or restarting Docker containers, containers
throttled at their CPU limit more than 25% of the time for 15 minutes, until it falls below
12% (pods, Docker containers and services), failing connections between services, agents that stop reporting, new or unusual
external destinations ([Egress watch](egress.md)), and, on Kubernetes and Server fleets alike,
certificates that expire within 14 days or are served wrong, scheduled jobs that fail, miss
a run or run far longer than usual ([Certificates and scheduled jobs](certificates-and-jobs.md)), and
[a sign of a break-in](#a-sign-of-a-break-in). In WatchLog Cloud Pro, one more rule, "Unusual for
this hour", fires when a metric stays far outside its usual range for that hour of the week
([What changed](what-changed.md#anomaly-alerts)). In WatchLog Cloud, three more watch your
[Uptime](uptime.md#alerts) monitors: an address that is down, one slower than usual, and its
certificate. Each rule sends to the channels you pick for it. Rules on the numbers your own apps report are made under [Your metrics](your-metrics.md#alerts) and are listed here with the rest.

## How often you hear about an alert

Since 1.8.1 a warning that goes on for days no longer sends a message every 4 hours:

| Severity | First message                   | Reminders                                  | When it resolves |
| -------- | ------------------------------- | ------------------------------------------ | ---------------- |
| Warning  | once it has fired for 5 minutes | **one**, after 24 hours, if it still fires | one message      |
| Critical | at once                         | every 4 hours until it resolves            | one message      |

- **The first message of a warning waits 5 minutes.** A warning that resolves within 5 minutes
  of firing sends nothing at all, neither the firing nor the resolve message; it is still
  listed on the Alerts page and in its history. Critical alerts are never held.
- **Quiet.** After its one reminder a warning is **quiet**: it stays on the Alerts page with
  "Quiet since …" and in the weekly summary, and sends nothing more of its own until it
  resolves. A quiet alert speaks again at once if it gets worse: when its severity rises to
  critical it sends a new firing message, and from then on reminds every 4 hours like any
  critical alert.
- **Per rule.** Each rule has a **Reminders** setting under Alerts › Rules: _Every 4 hours_,
  _Once after 24 hours_ or _Never_ (a warning on _Never_ is quiet right after its first
  message). New warning rules start at _Once after 24 hours_, critical ones at _Every 4
  hours_. An alert whose severity is critical never goes quiet, whatever its rule says.
- **One alert, one stream.** The alerts of one rule on one cluster or fleet share their
  reminders: when one is due, the others due within the same interval go in the same message,
  so an alert is never both in a grouped message and in one of its own.

**At the upgrade to 1.8.1** rules still at the old default (a reminder every 4 hours) move to
the new default for their severity; a rule you had set to another interval, or to none, keeps
it. Nothing is sent at the upgrade: a warning already firing for more than 24 hours counts as
reminded and is quiet at once. To keep reminders every 4 hours for a warning rule, open it
under Alerts › Rules and set **Reminders** to _Every 4 hours_ (or `PATCH
/api/v1/alert-rules/:id` with `{"reminder": "repeat", "renotifySeconds": 14400}`).

### A sign of a break-in

Since 1.33, one default rule speaks for the [Security page](security-checks.md): **Sign of a break-in**,
on Kubernetes and on Server fleets, critical. It fires when [someone seems to be
inside](security-checks.md#someone-is-inside), which needs a sign that hardly ever happens on its own:

- a login that worked after 10 or more wrong passwords, from a network that account never used;
- a second account with root's number;
- a job that runs what it downloads, or runs a program from a temporary folder;
- a library that loads itself into every program, or a system program that was replaced;
- since 1.34: a mining program, a program only in memory, one that is hidden or calls itself a part of
  Linux, a shell tied to an address on the internet, a program that steps out of its container, one that
  attacks others, and one from a temporary folder that talks to the internet when more speaks against it.

There is **one alert for the whole cluster or fleet**, whatever is found. You get a message when it
begins, one more when something new is found (at the earliest 15 minutes after the last message), and one
when it is over. It has no reminders: the same thing is never told twice. The message says
what was found, where and when, and leads to the Security page, where the steps are. No cause is guessed
beside it, and **It was us** on the page ends it.

Password guessing, open ports, things to check and everything else on the Security page never send a
message.

**At the upgrade to 1.33** every organisation gets this rule, and it sends to the channels of your
other critical default rules that are on, because an alert about a break-in that nobody receives helps
nobody. Pick other channels, or turn it off, under Alerts › Rules.

### Defaults changed in 1.11.2

MongoDB's **application threads evicting from the cache** fired on any eviction at all. MongoDB
8.0 counts the time application threads spend evicting, and a healthy server spends a few
microseconds a second on it, so the alert fired on servers with no cache pressure (and showed
its value as "0/s"). It is now two rules:

| Default rule                                                    | Until 1.11.1             | Since 1.11.2                                                                  |
| --------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| MongoDB application threads evicting from the cache             | Fires above 0, 5 min     | MongoDB 8.0 and later: fires above **5% of the time** (50 ms a second), 5 min |
| MongoDB application threads evicting pages from the cache (new) | (part of the rule above) | Before 8.0: fires above **1 page a second**, 5 min                            |

- **At the upgrade** a rule still at the old default gets the new threshold; one you edited
  keeps its own. Every MongoDB that had the rule gets the pages rule beside it, on or off as the
  first one was, with the same channels. An open alert below the new threshold resolves at the
  next evaluation.

Values read in their own unit everywhere since 1.11.2 (an alert's title and why line, the
messages, the API and MCP, and the rule drawer): a duration in seconds reads as milliseconds,
seconds, minutes, hours or days (**5 min**, not 300 s); a certificate's expiry as what is left
and the day (**5.9 days left, expires 14 Dec**); a value that isn't zero is never shown as 0.
In the rule drawer a duration is typed in its own unit: a certificate's expiry in days, an
oplog window or a time to fill in hours, a long query, blocked session or open transaction in
minutes, a replication lag in seconds, a latency in milliseconds.

### Defaults changed in 1.8.2

Two groups of default rules changed in 1.8.2:

| Default rule                                                                                                                                                                                                                        | Until 1.8.1                         | Since 1.8.2                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| MySQL and PostgreSQL query running over 5 minutes; MySQL and PostgreSQL session blocked over 1 minute; Kafka consumer group lost its members; RabbitMQ queue growing with no consumers; Redis stream group with lag and no consumer | Critical: a reminder every 4 hours  | **Warning**: one reminder, then the weekly summary |
| Container CPU throttling (Kubernetes); Docker container CPU throttling and Service CPU-throttled (servers)                                                                                                                          | Fires above 25%, resolves below 25% | Fires above 25%, **resolves below 12%**            |

- **Why.** The seven application rules fire on ordinary work as well as on trouble: a backup
  or a nightly report runs a long query, a migration blocks sessions, a consumer that runs on a
  schedule leaves its group or queue without one between runs. As critical alerts they reminded
  every 4 hours for as long as that work went on. Their thresholds and durations stay as they
  were. Throttling that hovers around 25% fired and resolved each time it dipped: on one
  cluster, one container fired 46 times in 14 days, 25 of them for less than 30 minutes. With
  the resolve level it is one alert while the container stays busy: 7 in the same 14 days,
  covering every alert of the old rule that lasted 30 minutes or more.
- **At the upgrade** only rules still at the old default move. A rule you edited (its
  threshold, duration, severity, reminders or name) keeps its own values. Nothing is sent at
  the upgrade: an alert of a moved rule that has been open for more than 24 hours becomes a
  quiet warning at once; a younger one gets its one reminder a day after its last message.
- **To set a rule back.** For one of the seven, open it under Alerts › Rules and fill in its
  **Critical threshold** (a query over 10 minutes, say, is then critical and reminds every 4
  hours), or make the whole rule critical over the API: `PATCH /api/v1/alert-rules/:id` with
  `{"severity": "critical", "reminder": "repeat", "renotifySeconds": 14400}`. For throttling,
  `PATCH` its condition back to `{"op": ">", "value": 0.25}`. Editing a rule's threshold in
  the drawer keeps its resolve level. **Reset to default** brings back the 1.8.2 default.

### The weekly summary

On Mondays at 09:00 UTC, while at least one quiet alert is open, every email, Telegram and Slack
channel gets one summary: the alerts still open (oldest first, with a link to each and, for a
destination, "It's expected"), the ones that resolved that week, and how many messages were sent.
WatchLog has no organization time zone yet, so the hour is 09:00 UTC for everyone. A week with no
quiet alert sends nothing. Critical alerts are never held back for the summary: they keep their
own messages. Turn it off per channel with the **Weekly summary** switch under Settings › Alert
channels. Webhooks never get a summary.

### When nobody is told

An organization with open alerts and no alert channel sees a banner on the Alerts and Overview
pages: "N alerts are open and nobody is told." **Add a channel** opens Settings › Alert
channels; **Not now** hides it for 7 days on that browser.

### What people did

WatchLog records who acted on an alert: a message's link opened by a signed-in member, an alert
marked expected, a silence made, a rule changed or switched off, each with who and when. Every
link in a message carries the message's id, so opening it can be counted. The Alerts page shows
it as the **Opened from a message** tile ("2 of 5, last 7 days"), and an alert's page says who
marked it expected or made its silence. There is no audit-log page for it.

## Held back

Some alerts wait instead of sending, and the Alerts page counts them under **Held back**
(**Show held alerts** lists them):

- **While a cluster or fleet stops reporting**, its other alerts are held: their data is stale.
  One alert stands for the cluster until data comes back.
- **One story per workload** (since 0.12.1). "Has N of M replicas ready" waits while "is
  crash-looping" fires for the same workload, and a crash loop waits while the OOM kills that
  cause it fire, for Kubernetes pods and for a server's systemd services and process groups.
  The waiting alert is kept up to date and sends no message. Its page says which alert it
  waits under, and that alert's page lists it under "Held back under this alert". If it outlasts
  the other one, it sends its message then.

A custom rule on pod restarts counts the restarts in the last 15 minutes, so it resolves once
the pod stops restarting (since 0.12.1; it counted the total before, which never went down).

## Channels

| Channel  | What you set                                           | Format                                |
| -------- | ------------------------------------------------------ | ------------------------------------- |
| Slack    | An incoming webhook URL                                | Block Kit, coloured by severity       |
| Telegram | A bot token; you connect the chat with a one-time link | HTML                                  |
| Email    | Recipients; the server's SMTP settings                 | HTML and plain text, threaded         |
| Webhook  | A URL, and a signing secret (made for you if empty)    | JSON, signed with HMAC-SHA256 (below) |

**Alert emails** start their subject with `[Critical]`, `[Warning]` or `[Resolved]` and name the
thing and the place: `[Critical] api is crash-looping in prod`. The resolve keeps the same words and
lands in the same thread, under the firing email. Each email shows where, since when, the rule, the
value against its limit, the likely cause when there is one and, on Cloud Pro, one line of what
changed around it, with one button to the alert. Every email has a plain-text part, no images and
no tracking.

"Send test" on a channel sends one message at once. If it does not arrive, the channel says what
failed and what to do, with the provider's status code: "Telegram refused the message: the bot was
blocked in the chat (403). Unblock the bot in Telegram, or connect another chat." The same sentence
is shown under a channel whose last alert could not be delivered; the channel then reads "Failing"
until a message gets through. The provider's raw answer is never shown or logged. Slack, Telegram
and webhooks go through `HTTPS_PROXY` when it is set.

A message that could not be delivered is tried again with a growing pause (30 seconds up to an
hour, 8 tries), and after a rate limit not sooner than the provider asks. A refusal that a retry
cannot fix (a wrong token, a removed bot, an address that answers 404) fails at once.

## What a message says

What is wrong, why, where and since when, with a link to the object in WatchLog:

```text
🟠 WARNING · web cannot reach api

100% of connections failed · threshold 5%
causes-e2e/web (Deployment) · cluster kind · since 23:31 UTC (5 min)
Likely cause: web fails because api was scaled to 0: nothing answers its calls.
https://watchlog.example.com/workloads?cluster=…&ns=causes-e2e
```

### The likely cause

When an alert fires, WatchLog works out its probable cause (the same answer as the alert's
page and `GET /api/v1/causes`) and adds one line when one cause is **likely**:

- `Likely cause: …` on the firing message, the escalation and the reminders;
- `Was likely: …` on the resolve message, repeating what the firing message said.

A message gets no line when the causes are only possible, when no cause is clear, or when the
answer isn't ready within 2 seconds: the message is never held back longer for it. The cause
is worked out once, as the alert fires, and kept with the alert; the alert's page always shows
today's answer, and its timeline marks the messages that carried the line ("with the likely
cause"). It works the same for Kubernetes clusters and Linux servers.

## Webhook payload

Webhooks follow the same reminder setting as the other channels, so they get fewer `renotify`
events: a warning sends one reminder after 24 hours (or none), and only a critical alert repeats
every 4 hours. They never get the weekly summary, which goes only to email, Telegram and Slack.
Each `link` carries `m=<message id>`, so the alert's page can count it as opened from a message.

A `POST` with `content-type: application/json` and these headers:

- `x-watchlog-event`: `firing`, `escalated`, `renotify`, `flapping`, `resolved` or `test`;
- `x-watchlog-delivery`: the message's id, the same on every retry (use it to deduplicate);
- `x-watchlog-signature`: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">` with the
  channel's signing secret.

```json
{
  "version": 1,
  "event": "firing",
  "severity": "warning",
  "rule": {
    "id": "…",
    "key": "network.connections.failed",
    "name": "Service-to-service failed connections",
    "metric": null
  },
  "cluster": {
    "id": "…",
    "name": "kind"
  },
  "alerts": [
    {
      "id": "…",
      "severity": "warning",
      "labels": {
        "namespace": "causes-e2e",
        "workload": "web",
        "workload_kind": "Deployment",
        "dst_kind": "workload",
        "dst_namespace": "causes-e2e",
        "dst_workload": "api",
        "dst_workload_kind": "Deployment",
        "dst_service": "api"
      },
      "title": "web cannot reach api",
      "why": "100% of connections failed · threshold 5%",
      "summary": "100 % of connections failed",
      "started_at": "2026-11-10T23:31:48.906Z",
      "fired_at": "2026-11-10T23:36:48.917Z",
      "resolved_at": null,
      "link": "https://watchlog.example.com/workloads?cluster=…&ns=causes-e2e",
      "likelyCause": {
        "rule": "dependency_down",
        "code": "dependency_down",
        "facts": {
          "name": "web",
          "target": "api",
          "platform": "kubernetes",
          "ready": 0,
          "desired": 0
        },
        "since": "2026-11-10T23:30:50.628Z",
        "headline": {
          "code": "dependency_down_scaled",
          "facts": {
            "name": "web",
            "target": "api"
          }
        },
        "subject": "alert:…",
        "text": "web fails because api was scaled to 0: nothing answers its calls.",
        "chain": [
          {
            "subject": "edge:w:causes-e2e/Deployment/web>w:causes-e2e/Deployment/api:9898",
            "name": "causes-e2e/web → causes-e2e/api",
            "fact": "edge_failed",
            "facts": {
              "pct": 99.3,
              "port": 9898
            },
            "since": "2026-11-10T23:31:00.000Z"
          },
          {
            "subject": "workload:causes-e2e/Deployment/api",
            "name": "causes-e2e/api",
            "fact": "no_pods",
            "facts": {},
            "since": "2026-11-10T23:30:50.628Z"
          },
          {
            "subject": "change:Deployment/causes-e2e/api",
            "name": "api",
            "fact": "scaled",
            "facts": {
              "from": 1,
              "to": 0
            },
            "at": "2026-11-10T23:30:50.628Z"
          }
        ]
      }
    }
  ],
  "total": 1,
  "alerts_link": "https://watchlog.example.com/alerts?rule=…&cluster=…",
  "sent_at": "2026-11-10T23:36:50.576Z"
}
```

A message lists at most five alerts (`total` counts them all). `likelyCause` is optional and
appears only on an alert that had a likely cause when it fired, on its firing, escalation,
reminder and resolve messages:

| Field            | Meaning                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `rule`, `code`   | The rule that found it (one of twelve, such as `dependency_down`, `oom_limit`) and its finding                     |
| `facts`, `since` | The facts behind it, and when the cause began (or `null`)                                                          |
| `headline`       | The answer's first sentence as a code with facts                                                                   |
| `text`           | That sentence in English: the message's line                                                                       |
| `subject`        | Ask `GET /api/v1/causes?cluster=<cluster.id>&subject=<subject>` for the whole answer                               |
| `chain`          | The evidence, symptom first: each step's object (`subject`, `name`), `fact` (a code), `facts`, and `since` or `at` |

New fields may be added to the payload; `version` changes only when a field changes meaning or
goes away.
