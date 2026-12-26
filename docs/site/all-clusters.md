---
title: Vitals
description: Every Kubernetes cluster and Linux server fleet on one page in WatchLog Pro. A living map of everything you run with the problem to fix first and a line to where its cause starts, a replay of how one problem spread, or the list of every cluster and fleet as tiles, problems grouped by cause, and What changed across all of them.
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

![Vitals as a map: everything you run at the top, a cell for each cluster and fleet with its problems named, and the card of the problem to fix first](../images/vitals-map.png)

- **Everything you run** at the top: how many clusters and fleets, nodes and servers, and how
  many problems are open. It links to one **cell** per cluster or fleet.
- **A cell** has the cluster or fleet in its middle, with its kind and its critical and warning
  counts. Around it, a circle for each kind of thing in it, with how many there are:
  - Kubernetes: **Nodes**, **Applications**, **Workloads**, **Jobs**, **Certificates**, and
    **Wi-Fi** when Pro monitors access points there.
  - Server fleets: **Servers**, **Applications**, **Services** (systemd services, process groups
    and containers), **Jobs** and **Certificates**.
- **Healthy things** are small green dots: each one is a healthy thing WatchLog names, up to six
  per circle and the same ones every time. When a circle has more, its last dot is hollow and
  stands for the rest ("38 more healthy"): it switches the map to **Everything**, zoomed on that
  circle. In Everything that dot opens the list. The circle's number is the real count.
- **Things at rest** are grey dots: a Deployment or StatefulSet scaled to 0 ("Scaled to 0") and, on
  a Server fleet, a container somebody stopped ("Stopped"). They are not a problem by themselves; when
  something still calls them, the alert says so. A stopped systemd service isn't listed.
- **Things with a problem** come out of their circle by name: red for critical, amber for a
  warning. Workloads are named without their pod hash. Past 12 in one circle, the last says how
  many more there are and opens the list.
- **The first problem is selected** when the page opens, the same one the list calls "Fix this
  first": its path from the cell's middle is drawn in its colour, and its card is open at the
  bottom left. The card says the probable cause as the alert page does: its sentence, with the
  cause's own words underlined, and the chain as two chips ("orders because …"). When WatchLog
  only has possible causes, the sentence says so and the card lists them under it (up to two),
  each with what it is about. Then **Open the problem**, **How it spread** (see
  [How it spread](#how-it-spread)) and **Next problem**, which selects the
  next one in the same order and takes the map to it in half a second, in another cluster if
  that's where it is: the whole cluster or fleet is fitted into the part of the panel the card and
  the buttons leave free, nothing cut off, and its circle pulses once. Neighbours that would be cut
  at the edge appear when you move the map. A link to
  the page keeps the problem selected (`?problem=` in the address), and opens the map on it.
  Select another problem by its circle: the map then moves only as far as it has to. On a screen less than 820 px
  high the card leaves out the chips, shows one possible cause and keeps it to two lines; the
  alert page has all of it.
- **The map fits your window:** its panel is as tall as the window below the page's title (at
  least 420 px), so the page doesn't scroll, and the map pans and zooms inside it. The card, the
  zoom buttons and the legend stay pinned to the panel, in view at any zoom. The map opens
  fitted, then moves to the first problem as **Next problem** does; with no problem it stays
  fitted, and the fit button always shows everything. A selected circle is never left under the
  card or the buttons. On a screen narrower than 760 px the card sits under the map. When the
  panel is at least 560 px high, the map also keeps its bottom band clear for the boxes of
  [How it spread](#how-it-spread).
- **Full screen:** the fourth button puts the map's panel in full screen, with the card, **Next
  problem**, the legend, **Problems only / Everything** (top left) and the problem drawer inside
  it. The same button, or Esc, brings it back. The point in the middle of the map stays there and
  the zoom follows the new size. Where the browser can't show a part of a page in full screen
  (Safari on iPhone), the panel covers the whole window instead.
- **Point at anything:** a circle or a green dot (or Tab to it) shows a small tooltip with its
  name, its kind and state, one line about it (a problem's description, or for a healthy thing
  two of its facts) and **Click for details**.
- **Click anything:** a problem's circle selects it. A healthy thing (a green circle in
  Everything, or a dot) gets a ring and the **Healthy** card: its kind and cluster, its name, two
  or three facts, **Open this …** and **Back to "Fix this first"**. The facts come from the thing's
  own page, asked when you point at it or click it and kept for a minute:
  - a node or server: CPU, memory, and how long it has been up;
  - a workload, service, process group or container: its replicas or state, restarts in the last
    24 hours, CPU and memory;
  - an application: whether its members are up, and the first two numbers its page shows;
  - a job: its last run and how long it took, its next run, and how many runs succeeded in the
    last 24 hours;
  - a certificate: days left and its issuer;
  - an access point: its state and clients.

  A thing with none of these shows its state, and since when when known.

- **Because:** when WatchLog has a probable cause for the selected problem and it starts somewhere
  else, a dashed line labelled **because** runs from the problem to **where it starts**: the same
  object as the second chip and the Probable cause panel's last step. A pod is shown as its
  workload, and a change as what it changed. When that thing isn't named on the map, it gets its
  own white circle, "where it starts", which opens its page. There is no line when the cause
  starts at the problem itself, when there is only a possible cause, or when the cause is
  something the map has no circle for, such as a connection.
- **Problems only** or **Everything**, at the top right of the page next to **Map** and **List**
  (on the map only): Everything also names the healthy things the list shows as tiles (up to six
  for each kind), as green circles. WatchLog remembers your choice in this browser.
- **Nothing wrong:** when nothing has a problem, the cells show their circles, counts and green
  dots, and the card says **Nothing needs you now**, with how many things are watched and a
  button for Everything.
- **Nothing connected yet:** an organization with no cluster or fleet sees **Nothing is
  connected yet** and **Add a cluster or servers**.
- **It's alive**, slowly: each cell's edge breathes, calm when all is well and faster and less
  even with a critical problem, and its inner ring drifts the other way. When fresh data comes in
  from a cell's agents, a soft ripple runs from its middle to its edge. When none of its agents
  has reported for a few minutes, the cell goes still and dims, and its line says **No data since
  14:05**: motion means live, stillness means not reporting. Healthy dots float, critical problems
  pulse, light runs along the selected problem's path and the because line runs towards where it
  starts. It stops while the tab is hidden or the map is scrolled out of view; when your system
  asks for reduced motion, the edges keep a still shape and nothing moves.
- **Moving around:** the wheel, a pinch or the **+** and **−** buttons zoom, dragging moves the
  map, and the third button fits it again. While the pointer is over the map the page doesn't
  scroll, even at the zoom's limits (3× in, a little under the whole map out), and the map can't
  be zoomed or dragged off into the empty space around it. With the map focused (a green ring
  inside the panel shows it when you reach it with Tab), **+**, **−**, **0** and the arrow keys do
  the same. Every circle and dot can be reached with Tab: Enter selects it; the middle of a cell
  opens its Overview, a kind's circle opens its list.

Under the map, **Then these** lists the next problems and **What changed** what left its usual
range, as in the list. The map is drawn from the same answer as the list; if it can't be drawn,
the page shows the list.

## How it spread

**How it spread** replays one problem: where it started, what it reached, and why each thing is
part of it. Open it from the problem's card on the map, or from **How it spread** on the problem's
alert page, which opens `/vitals?replay=` followed by the problem's id (the same address scheme
as `?problem=`, so you can share it).

![How it spread on the demo, step 5 of 6: orders.service got a new release and crash-loops; nginx.service, demo-load.service and nginx's upstream can no longer reach it, each numbered on the map with a dashed line to it](../images/vitals-replay.png)

- **The story has 2 to 6 steps**, in time order:
  - **Change**, when there was one: the last change to the problem's subject in the 30 minutes
    before it started, such as a rollout, a new image, a scale to 0, a new binary, a unit file
    change or a change event your deploy sent. On a Server fleet, a service's or process group's
    events (a start, a restart, a new binary, a unit file change) are kept once a day for each
    kind, at their latest time: when the same one has the same kind of change again later that
    day (a rollback, for example), the earlier one no longer shows, here or in Recent changes.
  - **Started here:** its first alert, with the probable cause's sentence.
  - **Reached**, one step for each thing whose alert fired after it, while it was still open, and
    that WatchLog can link to it or to a thing it reached before. The step says the link and its
    fact:
    - it **calls** the other, or the other calls it, on the service map ("calls orders.service;
      62% of those calls failed"), from the connections of that time;
    - an **Nginx or Traefik routes** a host to it on the same server ("nginx routes shop.demo to
      orders.service"), from [Uptime's Served by](uptime.md);
    - a **process group runs inside** a systemd service;
    - it runs on the **same node** (Kubernetes) or the **same server** (Server fleets).
  - **Still open** or **Resolved:** how many things it reached and for how long. "Fixing
    orders.service should clear the others" appears only when every thing reached depends on it
    by calls, routes or running inside it.

  Only facts WatchLog already stores link two things. A problem that started at the same time
  but has no such link isn't part of the story, and stays dimmed. With nothing linked, the story
  is **Started here** and "Nothing else was affected".

- **The map doesn't move.** Nothing changes size or place while it plays: only colours, the
  numbered rings (red once their step has come, grey before), a **Changed** or **Started here**
  tag over the current one, and a dashed line to each thing reached, which runs once its step
  comes. Everything else is dimmed. A thing the map doesn't draw at the moment (its alert has
  resolved and it is one of many healthy services) gets no ring; the step box and **This problem
  reached** still name it. The page header shows **Replay of** the problem's subject, from
  when it started to now (or to when it resolved), with **Back to live**. At the bottom, the
  step box and **This problem reached** (the things with their times) take the card's place.
- **Playing it:** the replay opens on step 1. **Play** shows each step for about 2.6 seconds and
  stops on the last one. **←** and **→** (the buttons or the keys) move one step, **Space** plays or
  pauses, and a mark on the timeline jumps to its step. **Esc** or **Back to live** ends it. While it
  plays the page doesn't refresh; it does once you're back. When your system asks for reduced
  motion, nothing pulses and the dashes stand still.
- **On a phone** the step box sits under the map, full width, and **This problem reached** folds
  into one line under it ("Reached 3: orders.service, demo-load.service, nginx").
- **Kubernetes and Server fleets alike:** workloads, pods and nodes on a cluster; services,
  process groups, containers and servers on a fleet, each named as the rest of WatchLog names
  them.

It is part of Pro, as Vitals is. API tokens can't read it: it is not part of the public API.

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
  problems, critical and warning, with how many alerts they hold: "20 alerts, one problem for
  each rule on each thing". The count is the one the sidebar's **Problems** shows.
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

## One problem for each thing

A problem is one rule on one thing: a workload, a service, a queue, an application, a monitor.
Two services that fail under the same rule are two problems, each with its own probable cause
and its own replay, so orders.service crash-looping after its release never opens the replay of
invoices.service failing at the same time. A pod's health alerts (killed for memory, then
crash-looping) are one problem, as on its cluster's Problems page. An application's alerts are
one problem each: PostgreSQL's blocked session and its long query both name the lock behind
them as their cause. (Before 1.22.0 the page joined the alerts of one rule, of one application,
or with the same cause into one problem.)

The page counts what the sidebar's **Problems** holds, for the same scope: its alerts'
problems, the findings no alert covers (a pod pending, a volume filling up that no rule watches),
certificates, scheduled jobs and applications that need a look, and each down
[Uptime](uptime.md) monitor once. The findings have no card here; they are on each cluster's
Problems page. A question there ("Is this right?") isn't counted here, because nothing is wrong,
and alerts with one cause, which are one row there, are counted one by one. A down monitor counts
as critical in the clusters and fleets it is linked to.

The drawer of a problem lists its alerts, where to look, and the button to open it. Silenced
alerts are left out. A link to a problem from before 1.22.0 still opens: it names the problem's
worst alert (the oldest of those), which is now a problem of its own.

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

`problems` are grouped as above, each with its `alerts`, its `subject` and `where` to look;
`totals` has the alerts and problems counted; each cluster has its `tiles`. The fields the page
showed before 1.9.0 (the alerts sent, housekeeping, the certificate and job counts) are still in
the answer.

The `get_all_clusters` tool of the [MCP server](mcp.md) answers with the same problems: ask your
assistant "what needs attention across all my clusters?"
