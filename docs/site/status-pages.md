---
title: Status pages
description: A public status page for your users in WatchLog Cloud, at status.watchlog.io, built from your Uptime monitors, with a page for each service. What it shows and never shows, its settings, the logo, and how to report a page.
---

# Status pages

A status page tells your users whether your services work, without them writing to you to ask.
Each organization in [WatchLog Cloud](cloud.md) can publish one, built from its
[Uptime](uptime.md) monitors: the ones you choose, under the names you give them, with their
uptime over 90 days and past outages, and since 1.15.1 a page for each with its response time.
It is at `https://status.watchlog.io/<address>`, where you
choose the address, and has been part of Uptime since 1.15.0, on Free and Pro.

Like Uptime, it is WatchLog Cloud only: self-hosted installs have no status pages. The live demo
shows the settings, read only, and no public page. WatchLog's own status page, built the same way, is at
[status.watchlog.io](https://status.watchlog.io/).

## What it shows

Everything on the page comes from the checks:

- **The page's name** ("Acme status"), your logo or, without one, the name's first letter, and
  when it was last updated.
- **The overall state,** in one sentence: "All services are operational", "Checkout is down" or
  "2 services are down" with how many work and since when, "Checkout is slow", or "Status
  unknown" when none of the shown monitors has a recent check.
- **Services:** each shown monitor's public name, its uptime over the last 90 days, its usual
  response time over the last 24 hours (unless the page keeps them to itself, see Settings), its
  state and a bar for each of those 90 days. The whole row is a link to
  [the service's own page](#a-services-page).

  | State       | When                                                   |
  | ----------- | ------------------------------------------------------ |
  | Operational | the monitor is up                                      |
  | Slow        | it is slower than usual                                |
  | Down        | it is down                                             |
  | No data     | it is waiting for its first checks, or not checked now |

  A day's bar is green if the service answered all day, amber if it went without an answer for
  up to 4 hours, red for more, and grey before the monitor existed or without data. Slow checks
  don't colour a day. Point at a bar for its box: the date, "No downtime" or "Down for 20
  minutes", then how many stretches and how much of the day it answered. On a phone a tap on the
  row opens the service's page, where a tap on a bar shows its box. A paused monitor is left off
  the page until it is resumed.

  Uptime is the share of time the service answered: the time outside stretches with no answer.
  A stretch starts with the failed checks that call the monitor down and lasts until it answers
  again. A failed check is tried again 30 seconds later, so a single miss that answers then is
  not downtime, and the second try isn't counted as a check.

- **Past outages:** the down periods that ended in the last 90 days, newest first, at most 20,
  each with its day and length ("Checkout was down for 12 minutes, from 14:02 to 14:14."). One
  that hasn't ended is the page's headline instead.

Times are shown in the visitor's own time zone. The page reads its data again every 60 seconds.
It follows the visitor's light or dark setting.

**When WatchLog itself can't be reached**, a cached copy of the page may still be served. The
page knows how old its data is: once it is more than 5 minutes old, it says "Status unknown since
14:02. We can't reach our monitoring right now." and greys out the states and bars, so an old
copy never claims that all is well.

### What it never shows

Never an address, a kind of check, an error, a cause, a cluster, server or workload
name, a log line, your organization's id or a person. A monitor's real name stays inside
WatchLog: the page shows only the public name you give it. There are no cookies, no tracking
and no subscribe button. A service's own page says how often it is checked, and nothing
else about the check.

The same data is at `https://status.watchlog.io/<address>/status.json`, for your own scripts.
Each service there also has its `id` (the one in its page's address), how often it is checked
(`checkedEveryS`), its uptime over 24 hours, 7 and 30 days (`uptime24h`, `uptime7d`,
`uptime30d`), when its last outage ended (`lastOutageEndedAt`), its usual response time
(`responseMs`, left out when the page keeps response times to itself) and its 90 days as the
page colours them (`dayFacts`, oldest first: each day's `kind`, `clean`, `some`, `long`, `none`
before it began or `unchecked`, its time without an answer in `downMs`, its `stretches` and
the share of the day it `answered`).

## A service's page

Each service on the page has its own, at `https://status.watchlog.io/<address>/<id>` (on
WatchLog's own page, `https://status.watchlog.io/<id>`). The id is eight random letters and
digits, made when the monitor is put on the page and kept while it stays there: it is not the
monitor's id and says nothing about its address. An id that isn't on the page answers the same
"not found" as an address nobody has.

- **All services** goes back to the list.
- **The state in a sentence:** "Checkout is working", "Checkout is down", "Checkout is slow" or
  "Checkout has no recent checks", how long since its last outage, and how often it is checked.
- **Uptime** over the last 24 hours, 7 days, 30 days and 90 days.
- **Response time** over the last 24 hours, 7 days or 30 days (plain links): "Usually" (the
  median), "Fastest" and "Slowest" for that range, and a chart. The checker's own DNS lookup
  isn't counted (since 1.16.6), and the chart says so. Where the service gave no
  answer, the line stops and the stretch is a red band named "No answer" with its times. A
  service added more recently than the range starts where it was added: nothing is drawn
  before it existed. On a phone the chart is narrower, with fewer labels, so they stay
  readable. Point at the chart, or tap it on a phone, to read it: a line and a dot mark the
  point, and a small box gives its time and milliseconds, or "No answer" in red.
  - Over 24 hours each point is one check, with its own time, when the day has at most about
    300 of them (a service checked every 5 minutes or less often, or one added since).
  - Otherwise each point is a step's median, and the box gives the step's times and its median:
    over 24 hours a step is a few minutes, over 7 days under an hour, over 30 days three hours.
  - Where no check ran (the checks were paused, say), the line breaks and nothing is shown.
- **Day by day:** the 90 days, larger. Point at a bar, or tap it on a phone, for its box.
- **Past outages:** this service's own, with their times.

The page runs no script at all, so its times are in UTC and it says so; the chart is drawn by
WatchLog as an image with a text description for screen readers. It is rebuilt at most every
30 seconds, like the list.

## Settings

Under **Uptime › Status page**. Viewers see the settings; Owners and Admins change them.

- **Public:** the switch. When it is off, the address answers "not found".
- **Name:** shown as "Acme status", 1 to 80 characters, plain text.
- **Address:** `status.watchlog.io/` and 3 to 40 lowercase letters, digits and hyphens, starting
  and ending with a letter or digit. It follows the name until you change it. Addresses are
  unique across WatchLog Cloud; reserved words, and anything starting with "watchlog", are
  refused. A taken address is refused without saying whose it is.
- **Monitors on the page:** tick the ones to show, give each a public name (1 to 60 characters),
  and move them up or down for their order. A monitor you delete leaves the page with it.
- **Show response times:** on by default. When it is off, the list shows no milliseconds, a
  service's page has no response time section, and the JSON carries no response times.
- **Keep out of search engines:** asks search engines not to list the page (a `noindex` header
  and meta tag). Off by default.
- **Show "Status page by WatchLog · Get your own, free":** always on with Cloud Free. On Pro you
  can remove the line; it comes back if the organization moves to Free.
- **Logo:** a PNG or JPEG of at most 256 KB, no SVG. Save the page first, then upload it.
  WatchLog checks the file by its contents and its size before opening it, scales it to fit 256 ×
  96 pixels and saves it as a new PNG, without the file's metadata; the file you send isn't kept.

**Open the page**, at the top, opens the public address while the page is public. A saved
change is on the page within about a minute: the page itself is rebuilt at once, and caches in
front of it keep a copy for 30 seconds or a little more.

## A page that answers "not found"

The same plain "not found" answers for an address nobody has, a page whose **Public** switch is
off, a page WatchLog took down after a report, and the page of a suspended organization.

**Taken down after a report:** WatchLog staff can take a page down after a report. Its settings
then say so and point to [abuse@watchlog.io](mailto:abuse@watchlog.io), where its Owners can talk
about it with us, and switching it on doesn't bring it back.

## Reporting a page

Every status page has a **Report this page** link at its foot. It writes to
[abuse@watchlog.io](mailto:abuse@watchlog.io) with the page's address in the subject. Staff
can take a page down by its address.

## Security

- The pages have their own host, `status.watchlog.io`, which serves the status pages and nothing
  else: the dashboard and the API can't be reached through it, it sets no cookies, and your
  WatchLog sign-in is never sent to it.
- Each page is built from one snapshot of the shown monitors' states and public names, checked
  against a fixed list of fields before it is shown. WatchLog's tests fill an organization with
  addresses, cluster and workload names, causes, log lines and errors, and find none of them on
  its page or in its JSON.
- A strict Content-Security-Policy, no inline script, and every value escaped; a service's page
  has no script at all. See
  [Security](security.md#uptime-checks-and-status-pages).

## API

For a signed-in user, under `/api/v1/uptime/`: `GET` and `PUT status-page` read and change the
settings; `PUT status-page/logo` uploads a logo (the file as base64 in JSON) and `DELETE
status-page/logo` removes it. Viewers read, Owners and Admins change; personal API tokens get
`403` `token-scope`. Removing the WatchLog line on Free answers `409` `plan-limit`, with `limit:
"status-page-line"`.

## Not yet

- **Your own domain**, such as `status.example.com`: pages are at `status.watchlog.io/<address>`
  only.
- **Written incident updates and subscriptions:** the page shows what the checks see; there is
  no way to post a message on it, and visitors can't subscribe to changes.
- **More than one page** per organization.
