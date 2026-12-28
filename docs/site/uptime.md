---
title: Uptime
description: Uptime monitoring in WatchLog Cloud. HTTP(S), keyword, TCP port and ping checks from WatchLog Cloud or from your own agent on Kubernetes and Linux servers, with response times, certificates, alerts and why a site is down.
---

# Uptime

Is my site up, how fast is it, and why is it down? Uptime answers all three. It checks an
address every 1, 5 or 15 minutes, from WatchLog Cloud or from your own agent, compares its
response time with its usual range, watches its certificate, and alerts when it stops answering.
A check needs no agent, so a new account sees its first result within a minute. With the agent
installed on what serves the address, a monitor that goes down also says why, from the same
[probable cause](probable-cause.md) as the rest of WatchLog.

**Uptime is part of [WatchLog Cloud](cloud.md)**, on Free and Pro, since 1.15.0. The self-hosted
Community edition and licensed self-hosted installs don't have it: their sidebar has no Uptime,
and its routes answer 404. The live demo shows it with checks from its own agents only. Each
organization can also publish one [public status page](status-pages.md) of its monitors.

## Add a monitor

**Uptime › Add monitor** asks what to check, from where, how often and what serves it.

| What to check     | Address                                         | Up when                                                                  |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------ |
| Website (HTTPS)   | `https://shop.example.com` (or `http://`)       | it answers a GET with a status from 200 to 399                           |
| Keyword on a page | `https://shop.example.com/health`, and the word | as above, and the word is in the page's first 1 MB (case doesn't matter) |
| TCP port          | `db.example.com:5432`                           | a connection to the port opens                                           |
| Ping              | `203.0.113.10` or a host name                   | one of up to three echo requests, sent a second apart, gets a reply      |

- **Name:** optional; the address's host when left empty.
- **How often:** every 1, 5 or 15 minutes, no more often than your plan allows (below).
- **Call it down after** 2, 3 or 5 failed checks in a row (2 by default). A failed check is
  repeated 30 seconds later, not at the next interval: with the default, a site that stops
  answering is down 30 seconds after its first failed check, and one bad answer never makes it
  down. Uptime is the share of time outside those down periods: one starts at the first of the
  failed checks that called it down and lasts until the next answer. The repeats aren't counted
  as checks. The status pages use the same figure.
- **Send alerts to:** any of your alert channels, besides the channels of the Uptime alert
  rules ([below](#alerts)).
- **Served by** (optional): what serves the address, so a failure opens with its cause
  ([below](#served-by-and-why)).

The page uses a 10-second timeout and, for HTTP(S), the status range 200 to 399. The [API](#api)
can set a timeout of 1 to 30 seconds and another range.

**Tried as you type.** The address is tried once from the checker you picked as you type it, so
you know the check works before you save it: "Tried it just now", with the time of each phase
(DNS, connect, TLS, first byte), the certificate and whether the keyword was found; or "It didn't
answer", with the reason. A try stores nothing. An organization can try 10 addresses a minute.

Your account's email address must be confirmed before the first monitor; WatchLog asks for the
emailed code in place when it isn't.

## Who checks

**Check it from** offers two checkers, chosen for each monitor:

- **WatchLog Cloud**, for public addresses. It works right away, with no agent. The checks come
  from one place, WatchLog Cloud's own server, under the rules in
  [What WatchLog Cloud won't check](#what-watchlog-cloud-wont-check). The list shows "WatchLog
  Cloud" as the monitor's checker.
- **Your own agent**, for addresses inside your network: an internal API, a database port, an
  admin panel that is never public. You pick a Kubernetes cluster, or a Server fleet and one of
  its servers. The check runs from that cluster's or server's integrations collector (1.15.0 or
  later), the same one that reads your applications, so it reaches what that cluster or server
  reaches, private addresses included. The list shows "agent in prod" for a cluster and "agent
  on app-1" for a server.

Agent checks work the same on Kubernetes clusters and on Server fleets. They need no extra
permission, read no Secret or ConfigMap, and use no environment value. Ping uses an unprivileged ICMP
socket; where the host doesn't allow those, the check says "this checker isn't allowed to ping"
and you can use a TCP monitor instead.

## States

| State       | When                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| Waiting     | no result yet                                                                                                           |
| Up          | the last check passed                                                                                                   |
| Slow        | 3 checks in a row took longer than twice its usual p75 and longer than p75 + 500 ms; it ends after 3 checks back inside |
| Down        | it failed as many checks in a row as "Call it down after" says; one passing check brings it back up                     |
| Paused      | paused by a person, by the plan after a downgrade, or because the address's owner asked not to be checked               |
| Not checked | the checker can't vouch for its results right now                                                                       |

**What fails a check:** no answer within the timeout ("timeout after 10 s"), a refused or reset
connection, a name that doesn't resolve, a failed TLS handshake or a certificate a browser would
refuse (expired, wrong name, untrusted chain), a status outside the range ("HTTP 503"), a
missing keyword, no echo reply, or a redirect the checker won't follow.

**The response time** is how long the address took to answer, without the checker's own DNS
lookup (since 1.16.6): for an HTTP or keyword check, connecting, TLS and the first byte (a
keyword check also reads the page up to the keyword); for a TCP check, the connect; for ping,
the round trip. The same number is in the charts, the usual range, "Slow" and its alert, status
pages and measurement reports, so a slow resolver never makes a site look slow. The lookup is
not dropped: a monitor's page draws it as its own line, "DNS lookup", because a slow DNS of
your own is worth seeing.

**The usual range** is the middle half (p25 to p75) of the last 7 days of passing checks. Slow
starts once a monitor has 24 hours of checks. The response-time chart shows the range as a band
and stops its line where there was no answer.

**Not checked is never down.** Every 30 seconds, WatchLog Cloud's checker also connects to three
well-known addresses on the internet, run by three different companies. When two of them don't
answer, the checker has lost its own network: its results from that time change nothing, and
Uptime says "WatchLog Cloud's checks are paused: the checker lost its own network. No monitor is
called down meanwhile." The same holds when the checker hasn't reported for 2 minutes, and for a
monitor whose agent stops reporting (the "agent not reporting" alert covers that). A check
skipped because one host was checked too often is not checked too. Not-checked and paused time
count neither as up nor as down.

**An incident** runs from the first failed check of the run that made a monitor down to the next
passing one. It keeps the check's error and, when there is one, the Why.

## Served by and Why

**Served by** links a monitor to the one thing that serves its address: a Kubernetes workload or
Service, a server's service, process group or container, or an application, in any of your
clusters and fleets. While the monitor is down, WatchLog asks [probable cause](probable-cause.md)
about that thing, again each minute, and a likely or possible cause becomes the monitor's
**Why**: on its row in the list, on its page with the cause panel ("Why it's down"), in the alert
message and on the incident, which keeps it after it ends. A resolved alert's page shows that
kept Why as "Cause when the monitor was down", never the monitor's state now. With no link, or no
cause found, the monitor shows the check's own error.

The add page suggests the link from the address's host, says where it found it, and picks the
first suggestion until you pick another or remove it. Anything else can be found by name
("Search workloads, services, containers, applications…").

- **On Kubernetes**, from the cluster's Ingress records: an Ingress that names the host leads to
  the Service its rules send to, and to the workload behind that Service. Shown as "matched from
  its Ingress". Traefik counts when it is the Ingress controller; its IngressRoute objects aren't
  read.
- **On Server fleets**, from nginx server names and Traefik router rules, which each server's
  agent already reads:
  - **nginx:** a `server` block's exact names, followed through its `proxy_pass` (directly or
    through an `upstream`) to the service, process group or container listening there on the same
    server; the nginx itself when nothing there is. Shown as "matched from nginx".
  - **Traefik on Docker:** the `Host()` values of a container's
    `traefik.http.routers.<name>.rule` labels name that container. No other label is read. Shown
    as "matched from Traefik".

Suggestions need the 1.15.0 agents, and only ever come from your own organization's clusters and
fleets. A linked thing that no longer exists shows "(not found any more)", and the monitor keeps
checking.

The Why is worked out as on the thing's own page: a Kubernetes Service through the workload
behind its ready endpoints; a server's service or process group through its firing alert; a
workload, container or application as itself.

## Certificates

The certificate of every HTTPS monitor is watched with no setup, from the check's own TLS
handshake: its names, issuer, dates and chain. The monitor's page shows the days it has left,
and the "Uptime certificate expiring" rule alerts as the
[certificate alerts](certificates-and-jobs.md#default-alerts) do: 14 days before it expires
(warning), 3 days before or once it has expired (critical). When one of your clusters or fleets
already reports the same certificate, that alert stands and the monitor's is skipped, so one
certificate is one alert.

## Alerts

Three default rules, on from the start and editable under **Alerts › Rules** like the others:

| Rule                        | Severity                                     | When                                                        |
| --------------------------- | -------------------------------------------- | ----------------------------------------------------------- |
| Uptime monitor down         | critical                                     | a monitor is down: at once, since the rechecks confirmed it |
| Uptime monitor slow         | warning                                      | a monitor has been slow for 10 minutes                      |
| Uptime certificate expiring | warning at 14 days; critical at 3 or expired | as above                                                    |

Each alert goes to the rules' channels and to the monitor's own (**Send alerts to**). The
message names the monitor ("Shop is down"), its Why when there is one, the check's error and
where it was checked from, with a link to the alert. Reminders, quiet warnings and the weekly
summary work as for every alert ([Alerts and notifications](alerts.md)). While a monitor's
checker isn't reporting, its alerts are held.

A monitor belongs to the organization, not to a cluster, so its alerts show "Uptime" where other
alerts name their cluster. An Uptime alert's page opens with the cause of what serves its
monitor.

## Where it shows

The sidebar has two scopes. **Everything** is your organization: Vitals, Uptime, Problems and
Alerts, then your clusters and fleets. Inside a cluster or fleet: Vitals, Overview, Uptime,
Problems and Alerts, then Infrastructure, Checks and Investigate. **Uptime** is in the main menu
in both, with the number of monitors down.

- **Uptime** opens with one sentence ("All 4 are up.", or which are down, "and WatchLog knows
  why." when each down one has its Why), the month's figures (uptime over the last 30 days,
  typical response, incidents this month, down right now), then every monitor, worst first,
  with its checker, its last 24 hours, its last 30 days, its response time and its state.
  **Inside a cluster or fleet**, Uptime shows the monitors linked to it first ("Served from
  prod"): those served from it (Served by) and those checked by an agent there. A switch shows
  **All monitors**, with the month's figures, which are the organization's.
- **A monitor's page:** its state and since when, the cause panel while it is down, the last
  hour's response time against its usual range with its DNS lookups as a line of their own,
  the last 90 days, its incidents each with its
  Why, and the check itself, with Pause, Resume, Edit and Delete.
- **Problems:** a down monitor is a critical problem in the Problems of each cluster or fleet it
  is linked to, Kubernetes and Server fleets alike, with its Why. Problems in Everything lists
  every cluster's and fleet's problems, and the down monitors linked to none.
- **Alerts:** in Everything, every alert; inside a cluster or fleet, its own alerts and its
  linked monitors'.
- **Overview's "Seen from outside":** when monitors are linked to a cluster or fleet, its
  Overview starts with them (at most eight, worst first) and their last 24 hours, with **Open
  Uptime**.
- **[Vitals](all-clusters.md)** (Pro) counts the monitors and lists the ones down. A down
  monitor counts as critical in the pills of its clusters, and the MCP tool `get_all_clusters`
  names the down ones in its status sentence.

## The first monitor, at sign-up

In WatchLog Cloud the setup wizard's first choice, selected by default, is **A website or API**:
"Nothing to install: type an address and WatchLog starts checking it." The address is tried as
you type. **Start checking** makes the first monitor with the plan's defaults: an HTTP(S) check
(`https://` is added when you type no scheme), as often as the plan allows, from WatchLog Cloud,
down after 2 failed checks, and email alerts to your address. If your address isn't confirmed
yet, the wizard asks for the emailed code there.

Then "shop.example.com is being watched", with three next steps: install the agent behind the
address, so an alert names what broke; add more addresses; choose where alerts go. An account
with monitors and no cluster is complete: it opens on Uptime. The Kubernetes and Servers choices
work as before, and their waiting page offers "Meanwhile, watch a website or API: no install".

## Plans and history

|                                | Cloud Free                | Cloud Pro                  |
| ------------------------------ | ------------------------- | -------------------------- |
| Monitors                       | 5                         | 50                         |
| Shortest interval              | 5 minutes                 | 1 minute                   |
| [Status page](status-pages.md) | 1, with the WatchLog line | 1, the line can be removed |
| Incidents and daily history    | 90 days                   | 13 months                  |
| Each check's response time     | 3 days                    | 30 days                    |

Monitors are never billed: no charge per monitor on any plan. A sixth monitor on Free, or a
1-minute interval, is refused with the reason (the API answers `409` `plan-limit`, with `limit:
"monitors"` or `"interval"`).

**Moving to Free** keeps everything for 14 days, as for clusters and nodes. Before they end, the
Owners get an email and Uptime names the monitors that will pause and the day. After that the
newest monitors beyond 5 are paused ("Paused by the plan") and shorter intervals become 5
minutes. Nothing is deleted before its history runs out.

**Across every organization**, one host can have at most 20 monitors (`409` `uptime-target`), and
WatchLog Cloud's checker sends at most 60 checks a minute to one address, in bursts of 10 at most.

## What WatchLog Cloud won't check

WatchLog Cloud's checker treats every address as hostile, so it can't be pointed at WatchLog's
own network, yours or anyone's private one. It refuses:

- **Addresses that aren't public:** private, loopback, link-local, carrier-grade NAT (CGNAT),
  multicast, unspecified, documentation, benchmarking and reserved addresses, and the cloud
  metadata addresses (such as 169.254.169.254), in IPv4 and IPv6; WatchLog's own addresses; and
  names such as `localhost`, single-label names and `.local`, `.internal`, `.home.arpa` names.
  Every address a name resolves to must be public, and the check connects to the exact address
  it checked.
- **Redirects:** at most 3, each checked like the first address. A redirect to an internal
  address isn't followed: the check fails with "redirected to an internal address".
- **Schemes and ports:** `http` and `https` only, with no user name or password in the URL.
  Ports that would read as an attack or reach a mail server are refused: 0, 7, 9, 13, 17, 19,
  23, 25, 111, 135, 137 to 139, 445 and 2323 (465 and 587 stay open).
- **Requests:** a plain GET, with no custom headers, body or credentials in 1.15.0; cookies
  are never kept.
- **Responses:** a monitor without a keyword reads only the headers; a keyword monitor reads at
  most 1 MB of the page, then stops. Bodies are never stored, sent or logged: only the status,
  the timings, the certificate's facts, whether the keyword matched and a one-line error are
  kept.

Your own agent's checks follow the same response limits, but no address or port rules: they run
inside your network, by your choice. More in
[Security](security.md#uptime-checks-and-status-pages).

**If you run a site WatchLog checks** and want it to stop: the checks send the User-Agent
`WatchLog-Uptime/<version> (+https://watchlog.io/uptime-checks/)`. Write to
[abuse@watchlog.io](mailto:abuse@watchlog.io) with the host name. Once it is blocked, WatchLog
Cloud stops checking it at once and refuses new monitors of it. The monitors that checked it
from WatchLog Cloud show "Paused: this address may not be checked", and nobody can resume them.

## API

Under `/api/v1/uptime/`, for a signed-in user: Viewers read, Owners and Admins change.

| Route                                                      | What                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET`, `POST monitors`                                     | the list, with the month's figures in `summary`; add one                                          |
| `GET`, `PATCH`, `DELETE monitors/:id`                      | one monitor                                                                                       |
| `POST monitors/:id/pause`, `…/resume`                      | pause it, or check it again                                                                       |
| `GET monitors/:id/checks?minutes=`                         | its response times over the last 10 to 1,440 minutes (60 by default), and its DNS lookups (`dns`) |
| `GET monitors/:id/incidents?days=`                         | its incidents over the last 1 to 400 days (90 by default)                                         |
| `POST trials`, `GET trials/:id`                            | try an address once, as the add page does; stores nothing                                         |
| `GET served-by?host=&q=`                                   | Served by's suggestions for a host, or a search by name                                           |
| `GET`, `PUT status-page`; `PUT`, `DELETE status-page/logo` | the [status page](status-pages.md)'s settings and logo                                            |

A monitor's body has `kind` (`http`, `keyword`, `tcp` or `ping`), `target`, `intervalS` (60,
300 or 900) and `checker` (`{"kind": "cloud"}`, or `{"kind": "agent", "clusterId": …}` with
`"host"` for a server), and optionally `name`, `keyword`, `timeoutS`, `downAfter`, `expectMin`
and `expectMax`, `channelIds` and `servedBy`. Personal API tokens and the [MCP server](mcp.md)
can't call these routes in 1.15.0 (`403` `token-scope`). On Pro,
[`GET /api/v1/overview/all`](all-clusters.md#api-and-ai-assistants) and the MCP tool
`get_all_clusters` include the monitors that are down.

## What isn't covered

Checks from several regions, browser journeys and multi-step API tests, real-user monitoring,
DNS and domain-expiry monitors, custom headers and credentials on checks, and written incident
updates or subscriptions on the status page.
