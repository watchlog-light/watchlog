---
title: Vitals
description: Every Kubernetes cluster and Linux server fleet on one page in WatchLog Pro. A living map of everything you run with the problem to fix first, a line to where its cause starts and a replay of the last 24 hours, or the list of every cluster and fleet as tiles, problems grouped by cause, and What changed across all of them.
---

# Vitals

One WatchLog holds as many Kubernetes clusters and Server fleets as you run. **Vitals** shows all
clusters and fleets on one page: as a map of everything you run, with the problem to fix first
selected, or as a list of tiles.

**It is part of Pro** in [WatchLog Cloud](cloud.md), with [What changed](what-changed.md), and
on a self-hosted install with an [Enterprise licence](license.md). It is the first page of the
live demo. Cloud Free and the self-hosted Community edition see the page drawn with example data
under an upgrade card; the cluster switcher keeps working on every plan.

Open it from the first item in the sidebar, or from the top of the cluster switcher. When your
organization has two or more clusters and fleets, Pro opens on this page after you sign in. Its
address is `/vitals`; the old `/all` still leads there. (Until 1.14.0 it was called All clusters
and fleets. **Overview** is the page of one cluster or fleet.)

**Map** and **List**, at the top right, switch between the two views. WatchLog remembers your
choice in this browser. On a screen narrower than 900 px the page opens as the list.

## The map

- **Everything you run** at the top: how many clusters and fleets, and how many problems are
  open. It links to one **cell** per cluster or fleet.
- **A cell** has the cluster or fleet in its middle, with its kind and its critical and warning
  counts. Around it, a circle for each kind of thing in it, with how many there are:
  - Kubernetes: **Nodes**, **Applications**, **Workloads**, **Jobs**, **Certificates**, and
    **Wi-Fi** when Pro monitors access points there.
  - Server fleets: **Servers**, **Applications**, **Services** (systemd services, process groups
    and containers), **Jobs** and **Certificates**.
- **Healthy things** are small green dots, at most 12 per circle; the circle's number is the
  real count.
- **Things with a problem** come out of their circle by name: red for critical, amber for a
  warning. Workloads are named without their pod hash. Past 12 in one circle, the last says how
  many more there are and opens the list.
- **The first problem is selected** when the page opens, the same one the list calls "Fix this
  first": its path from the cell's middle is drawn in its colour, and its card is open at the
  bottom left. The card has the probable cause's sentence, with the cause's own words underlined,
  the chain as two chips ("orders because …"), **Open the problem** and **Next problem**, which
  selects the next one in the same order. Select another problem by its circle.
- **Because:** when WatchLog has a probable cause for the selected problem and it starts somewhere
  else, a dashed line labelled **because** runs from the problem to **where it starts**: the same
  object as the second chip and the Probable cause panel's last step. A pod is shown as its
  workload, and a change as what it changed. When that thing isn't named on the map, it gets its
  own white circle, "where it starts", which opens its page. There is no line when the cause
  starts at the problem itself, when there is only a possible cause, or when the cause is
  something the map has no circle for, such as a connection.
- **Problems only** or **Everything**, at the top right of the map: Everything also names the
  healthy things the list shows as tiles (up to six for each kind), as green circles. WatchLog
  remembers your choice in this browser.
- **Nothing wrong:** when nothing has a problem, the cells show their circles, counts and green
  dots, and the card says **Nothing needs you now**, with how many things are watched and a
  button for Everything.
- **It moves**, slowly: the cells' edges change shape, healthy dots float, critical problems
  pulse, light runs along the selected problem's path and the because line runs towards where
  it starts. It stops while the tab is hidden or the map is scrolled out of view, and nothing
  moves when your system asks for reduced motion.
- **Moving around:** the wheel or the **+** and **−** buttons zoom, dragging moves the map, and
  the third button fits it again. With the map focused, **+**, **−**, **0** and the arrow keys do
  the same. Every circle can be reached with Tab: a problem selects itself; the middle of a cell
  opens its Overview, a kind's circle opens its list.

## The last 24 hours

Under the map, a bar replays the last 24 hours from the alerts' history:

- **The line** runs from 24 hours ago on the left to now on the right. Its bars are the day's
  pulse: in each 10 minutes, how many things had a problem, the critical ones in red at the
  foot and the warnings in amber above them.
- **Drag the handle**, or click the line, to see the map as it was then. With the handle
  focused, the arrow keys move it by 5 minutes, Shift with an arrow or Page Up and Page Down by
  an hour, Home to 24 hours ago and End to now.
- **Play the last 24 hours** runs the day in about 16 seconds and stops at now. When your system
  asks for reduced motion, it steps an hour at a time instead. **Pause** holds it.
- **At a moment**, the map names every thing that had a problem during the day, each in the same
  place all day: red or amber when it had an alert open then, a green tick when it had none. The
  cells keep today's order and the counts under each cell are those of that moment. The card
  shows the selected thing's alert open then, with when it fired and resolved and **Open the
  alert**, then its other alerts nearest that moment. While it plays, the card follows the newest
  problem until you select a thing yourself.
- **Back to now**, or the handle at the right end, shows the live map again.

The replay shows what alerts recorded, and nothing else. A problem found without an alert (a
pod's state, a disk filling up) has no past here, and the circles' counts are today's, so the
replay doesn't show them. A silenced alert, or one held back, is left out, as on the live map.
At most the 1,000 newest alerts of the day are replayed; the bar says so when there were more.

Under the map, **Then these** lists the next problems and **What changed** what left its usual
range, as in the list. The map is drawn from the same answer as the list; if it can't be drawn,
the page shows the list.

## The list

The list is the page as it was before 1.14.0.

![Vitals as a list: Fix this first, Across everything, the clusters as tiles, Then these and What changed](../images/all-clusters.png)

From the top, for the last hour, 6 hours or 24 hours:

- **Fix this first:** the single most urgent problem: critical before warning, and the newest
  within each. Its sentence is the probable cause WatchLog already writes for it (the same words
  as the alert's page and an application's "Right now"), and its chart is the metric behind the
  alert over the range you picked, the same chart as the alert's page. **Open the problem** shows
  it in a drawer; **Go to …** opens what it is about. When nothing is open, the card says
  everything is running, with when the last problem resolved.
- **Across everything:** nodes and servers reporting, the applications WatchLog monitors (and
  how many are down or degraded: with an open critical or warning problem), and the open
  problems, critical and warning, with how many alerts they hold: "20 alerts, grouped by cause
  into 14 problems".
- **Your clusters and fleets:** one panel each, with its critical and warning problems, CPU and
  memory, and a row of tiles for each kind of thing in it:
  - Kubernetes: **Nodes**, **Applications**, **Workloads**, **Jobs**, **Certificates**, and
    **Wi-Fi** when Pro monitors access points there ([Network devices](network.md)).
  - Server fleets: **Servers**, **Applications**, **Services** (systemd services, process groups
    and containers), **Jobs** (timers and cron jobs), **Certificates**.

  Each thing is one tile: those with a problem first, then up to six healthy ones, then "N
  more, healthy" (or "All workloads →"). Hover a tile for its problem in one line; click it to
  open its page. A row with nothing in it isn't shown. Clusters and fleets with problems come
  first; with more than four, the healthy ones fold into one line each.

- **Then these:** the next five problems, in the same order, and a link to all of them on the
  Alerts page.
- **What changed:** the three biggest changes of the last 24 hours across every cluster and
  fleet that has finished learning, each with its usual range for that hour, its value now and
  how many times its usual top that is. See [What changed](what-changed.md).

A badge is a plain pill with one small coloured icon: an octagon for critical, a triangle for
warning, a circle with a check for healthy. The shape says the state too, so it reads without
colour.

## Problems, not alerts

One fault often raises several alerts: a lock that blocks other sessions also makes a query run
long; two workloads killed for memory in one cluster are one memory problem. The page counts
**problems**, and says how many alerts they hold. A problem is one or more open alerts that
have:

- the **same probable cause** (the same sentence: the same cause about the same thing); or
- the **same alert rule**: two OOM-killed workloads, two missed timers, both nodes above their
  memory line, two access points that overlap; or
- the **same application**: its page writes one probable-cause sentence ("Right now") for it, so
  PostgreSQL's blocked session and its long query are one problem. Its certificate is apart.

Both hold inside one cluster or fleet: a cause names something in its own cluster, so the same
fault in staging and production is two problems, one in each panel.

The drawer of a problem lists its alerts, where to look, and the button to open it. Silenced
alerts are left out. Findings no alert covers (a pod pending, a volume filling up that no rule
watches) stay on each cluster's own Overview.

## Certificates

The Certificates row counts every certificate WatchLog watches: those it finds on your nodes,
servers and ingresses, and those an application reports, such as Nginx's. An "Nginx certificate
expires within 14 days" alert shows as a certificate tile with its warning, and counts as
expiring. See [Certificates and scheduled jobs](certificates-and-jobs.md).

## API and AI assistants

The page is one call, for scripts and dashboards:

```bash
curl -H "Authorization: Bearer $WATCHLOG_TOKEN" \
  "https://<your WatchLog>/api/v1/overview/all?range=86400"
```

`range` is 3600, 21600, 86400 (the default), 604800 or 2592000 seconds; `kind` (`all`,
`kubernetes` or `server`) narrows the answer. On Cloud Free it answers 403 `pro-feature`; a
self-hosted Community install answers 404, and one whose licence ended 403 `license-ended`. See
the [API](api.md).

The replay is one call too: `GET /api/v1/overview/all/replay` answers the last 24 hours as
`episodes`, each alert with its `subjects` (as `tiles` name them), `severity`, `title`, `from`
and `to` (null while it is still open), the newest first, with `truncated` past 1,000. It takes
the same `kind` and the same plans.

`problems` are grouped as above, each with its `alerts`, its `subject` and `where` to look;
`totals` has the alerts and problems counted; each cluster has its `tiles`. The fields the page
showed before 1.9.0 (the alerts sent, housekeeping, the certificate and job counts) are still in
the answer.

The `get_all_clusters` tool of the [MCP server](mcp.md) answers with the same problems: ask your
assistant "what needs attention across all my clusters?"
