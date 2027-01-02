---
title: WatchLog Cloud
description: WatchLog run for you: signing up, the setup wizard, plans and limits, what Pro costs and how it is billed, export and deletion, staff support sessions and security.
---

# WatchLog Cloud

WatchLog Cloud is the same WatchLog as the self-hosted Community edition, run for you at cloud.watchlog.io. You install the agents on your Kubernetes clusters or Linux servers; we run the backend, keep the data, upgrade it and back it up. Cloud is new, and it may change.

If you'd rather run everything yourself, the [Community edition](install.md) is free, open source and has no limits.

## Signing up

Anyone can sign up at [cloud.watchlog.io](https://cloud.watchlog.io/signup), with a password, GitHub or Google. There is no invite and no waiting list.

**Your password** needs at least 10 characters and must not be in a list of leaked passwords. The sign-up page checks both as you type and says under the field what is wrong; there are no rules about symbols or capitals. The check never sends your password anywhere: the page sends the first 5 characters of its hash and compares the rest itself. Your browser or password manager can suggest a strong one and save it for you.

Signing up needs no card and no company details. You get an organization named after your email address (rename it in Settings) with you as its Owner, on the Cloud Free plan.

**If you chose "Start with Pro" on the website,** the page after signing up asks how many servers you have and opens Stripe's page to pay for them. **Not now** on that page starts you on Free, and nothing asks again on its own.

We send an email with a 6-digit code and a link to confirm your address: type the code where WatchLog asks for it (it works for 15 minutes), or open the link (24 hours). You can start before you confirm, but after 7 days an unconfirmed account can only confirm.

**Two-factor sign-in** (an authenticator app, TOTP, with 10 recovery codes) is optional for every account and can be turned on in Settings › Security. It is required for the Owners of an organization that pays for Pro: after your first payment, WatchLog asks you to set it up before you go on.

## Your first minutes

Creating a cluster, a fleet or a website check needs a verified email address: the code or link in the email you get after signing up. Then the welcome page asks what to watch first:

- **A website or an API** needs no install: type an address, **Check it now**, and the first check's answer shows within seconds ([Uptime](uptime.md)).
- **A Kubernetes cluster** or **Linux servers and Docker**: **Show the command** creates the cluster or fleet with a name you can change later, and shows three steps:
  1. **Copy the command.** It carries the cluster's token (it starts with `wl_ct_`): Helm for Kubernetes, one shell command for servers. The page links the script, or the chart, so you can read it first.
  2. **Paste it in a terminal:** where you have `kubectl` access to the cluster, or on the server as root or with sudo.
  3. **Watch it connect.** The page moves on by itself when the first agent reports. If nothing has connected 2 minutes after you copied the command, it lists the usual causes and a way to ask us for help.

  Under the command, **Other ways** opens the full setup for the same cluster or fleet: a `kubectl` manifest without Helm (fetched with a one-time install code, so the token never appears in a URL), a deb, an rpm or `docker run`.

Not at a terminal? **Email the steps** to yourself or to a teammate (a link to the install page, which needs a sign-in, never the command itself), or **Remind me tomorrow**: one email about a day later, only if nothing has connected.

**Take me in, I'll set it up later** opens the app on **Get started**, first in the sidebar until its steps are done: check a website or an API, install the agent, and choose where alerts go. Without Uptime it has the last two.

Everything after that works as in the [Community edition](install.md): the same views, [alerts](alerts.md), [probable cause](probable-cause.md), [logs](logs.md), the applications ([Redis](integrations/redis.md), [PostgreSQL](integrations/postgres.md) and the others) and [MCP](mcp.md).

## Plans and limits

|                                      | Cloud Free | Cloud Pro                                                     |
| ------------------------------------ | ---------- | ------------------------------------------------------------- |
| Clusters or Server fleets            | 1          | Unlimited                                                     |
| Nodes (Kubernetes nodes and servers) | 3          | Unlimited                                                     |
| History                              | 3 days     | 30 days                                                       |
| Users                                | 1          | Up to 10                                                      |
| Applications monitored               | 10         | Unlimited                                                     |
| [Uptime](uptime.md) monitors         | 5          | 50                                                            |
| Shortest Uptime interval             | 5 minutes  | 1 minute                                                      |
| [Status page](status-pages.md)       | 1          | 1                                                             |
| Status page without WatchLog's line  |            | ✓                                                             |
| What changed and anomaly alerts      |            | ✓                                                             |
| Has this happened before?            |            | ✓                                                             |
| Support                              |            | Email, within 2 business days                                 |
| Price                                | Free       | $5 a month for each node or server, or $50 a year; no minimum |

**An organization that was on WatchLog Cloud before version 1.37.0 keeps 5 nodes on Free,** also after a time on Pro.

Every monitoring feature is in both plans, and so are the [security checks](security.md) and finding a break-in. Pro adds [What changed](what-changed.md): anomaly detection that learns each metric's usual week, lists what left its range first when something breaks, and raises anomaly alerts; [Vitals](all-clusters.md): every cluster and Server fleet on one page, with what needs attention anywhere; and [Has this happened before?](probable-cause.md#has-this-happened-before-pro) on the Problems page: which causes came back in the last 30 days. SLO reports are **coming to Pro**; they are not built yet.

**When you reach a limit,** nothing that already works stops:

- **A second cluster** on Free can't be added: the dashboard says the plan allows one and how to change plan. (The API answers `409` with the problem type `plan-limit`.)
- **A fourth node** on Free isn't accepted: its agent's data is refused, and the dashboard shows a banner with the count. The nodes that were already sending in the last 24 hours keep sending; a new node is refused only while the plan is full. (Ingest answers `402` for that node only.)
- **A second user** on Free can't be invited. (The API answers `409` `plan-limit`.)
- **An eleventh application** on Free can't be added: the Monitor dialog says the plan monitors 10 and links to Plan & billing. The ones already monitored keep working, also after a move from Pro to Free; stopping one makes room for another. (The API answers `409` `plan-limit` with `limit: "applications"`.) Settings › Plan & billing shows how many you monitor.

The Owners get one email about each limit a day at most.

**Changing to a smaller plan** never deletes data before its history runs out. The nodes and clusters already sending keep sending for 14 days; after that, the nodes beyond the plan's limit (the newest first) are refused. The banner counts the days.

### What is never billed

Pro bills one thing: the nodes, servers and network devices you monitor. Nothing else is a line on the bill:

- **Applications** (Redis, PostgreSQL, Nginx and the rest): unlimited on Pro and never billed. Cloud Free's 10 is there so one free organization can't load the shared service with dozens of databases; it isn't a price.
- **[Uptime](uptime.md) monitors and the [status page](status-pages.md):** 5 monitors on Free and 50 on Pro, never billed per monitor.
- **Your metrics:** Pro includes 200 series for each node or server, at least 1,000. Over that, new series are refused, never charged. If you need more, [tell us](your-metrics.md#what-each-plan-includes).
- **Containers, dashboards, alerts and channels, the service map, MCP and API tokens, logs on demand:** in every plan, never billed.

### How nodes are counted

Every hour WatchLog records how many nodes and servers sent data. A month counts as the **95th percentile** of those hourly counts, so a short autoscaling spike doesn't raise it: 10 nodes for most of the month and 40 for one day count as 10. The cluster agent and the applications' collectors aren't nodes. Settings › Plan & billing shows this month's count so far.

**Three network devices count as one server,** rounded up over the whole organization: 1 to 3 switches or routers are one, 4 are two. Wi-Fi access points managed by a controller are free. So 6 servers and 4 switches are 8, $40 a month.

A node is counted by what WatchLog itself sees: the node or server named on the metrics it stores and, on Kubernetes, the nodes the Kubernetes API lists. What an agent says about itself (its name in a request header, or its heartbeat) can't lower the count or let a node past the plan's limit.

## Paying for Pro

There are two ways to Pro, both for an Owner, and both open Stripe's own Checkout page, monthly or annual:

- **From the website:** "Start with Pro" on the [pricing page](https://watchlog.io/pricing) keeps the number of servers and the term you chose there. After signing up, or signing in, you see them once more with the amount, and **Pay** opens Stripe's page.
- **In WatchLog:** Settings › Plan & billing, **Upgrade**.

If you leave Stripe's page without paying, nothing is charged and you come back to where you were. **Manage billing** in Settings › Plan & billing opens Stripe's customer portal for cards, invoices, a VAT number and cancelling. Card details never reach WatchLog's servers, and nothing is ever charged without a card you add yourself.

- **Monthly:** $5 for each node or server, paid in advance. There is no minimum: one server is $5, ten are $50. [How a month is paid](#how-a-month-is-paid) has the rule and an example.
- **Annual:** $50 a year for each node or server you commit to, paid in advance, two months less than paying monthly. You can commit to one. What runs above that number is billed at the end of each month at $5.
- **Pro starts when the first payment has gone through.** If the card is refused, or your bank's check (3-D Secure) isn't confirmed, nothing changes and you stay on Free.
- **A failed payment:** the Owners get an email, and Stripe retries. After 14 days unpaid the organization moves to Free; its data stays until its history runs out, and paying brings Pro back.
- **Cancelling** is done in the portal. Pro stays until the end of the month or year you paid for, and Settings › Plan & billing shows the date; after it the organization moves to Free. If a last month counted more servers than you paid for, one last invoice bills those at $5 each. If it counted fewer, nothing is paid back.

### How a month is paid

- **Today** you pay for what runs today: with 4 servers, $20. If nothing runs yet, you say how many you have; a guess is fine, because the next invoice settles it. WatchLog says the amount before you pay, and Stripe's page shows the same. You can pay for more than runs, not for less.
- **During the month** nothing is charged when you add servers.
- **At each renewal** you pay for the next month in advance, for the count of the month that ended. If that month counted more or fewer than you had paid for, the same invoice settles it: $5 for each one more, $5 back for each one fewer.
- **If more comes back than the next month costs,** the rest stays as credit for your next invoices. If you cancel and come back later, it is taken off what you pay that day.

| You paid for 4, and the month counted | The invoice at the renewal                              | Total |
| ------------------------------------- | ------------------------------------------------------- | ----- |
| 4                                     | Next month: 4 × $5                                      | $20   |
| 6                                     | Next month: 6 × $5 = $30. Last month: 2 more = $10      | $40   |
| 3                                     | Next month: 3 × $5 = $15. Last month: 1 fewer = $5 back | $10   |

The invoice itself starts with the number you paid for before and adds the change as lines of its own, so 4 and then 6 servers reads: 4 servers, 2 more next month, 2 more last month.

**If you started Pro while it was free,** it stays free until the date in the notice the Owners got by email, 14 days ahead. To keep Pro after that date, upgrade before it; otherwise the organization moves to Free and its data stays until its history runs out.

## How long data is kept

| What                                                                                          | Free                                | Pro                                 |
| --------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------- |
| Metrics, changes (rollouts, images, scaling), and objects that no longer exist                | 3 days                              | 30 days                             |
| Kubernetes events                                                                             | 3 days                              | 15 days                             |
| A scheduled job's last runs: at most 100, so that WatchLog can tell when a weekly job is late | 30 days                             | 30 days                             |
| Alerts and their causes                                                                       | 90 days after the alert is resolved | 90 days after the alert is resolved |
| Uptime: incidents and the days' summary                                                       | 90 days                             | 13 months                           |

After a change from Pro to Free, what was stored on Pro stays until its 30 days run out.

## Export and deletion

An Owner can, in Settings › Data:

- **Export the configuration** as JSON: the organization, its plan, members, clusters, alert rules, channels (without their secrets), silences, applications (without credentials) and API tokens (names and prefixes only).
- **Export metrics** for one cluster, for a time range of up to 31 days at a time, in VictoriaMetrics' export format.
- **Delete the organization.** You type its name to confirm. Deletion waits **7 days**, during which an Owner can undo it and you can still sign in and export; agents' data is refused from the start. After 7 days its data, its metrics and the accounts that belong to no other organization are deleted, and only a record that the deletion happened is kept.

You can also move to the self-hosted Community edition at any time: it is the same product.

**Inactive Free organizations:** a Free organization with no data for 30 days gets an email; if no data arrives in the 7 days after it, it is suspended. Sign-in still works, to export, delete or reactivate it.

## When we help you: support sessions

Sometimes we need to see your organization to help with a problem. WatchLog staff never sign in as you. Instead, a staff member opens a **support session** for your organization, with a reason:

- it is **read-only**: nothing can be changed, enforced three times (the request, the role and the database);
- it lasts **at most an hour**, and ends earlier when the staff member leaves;
- every **Owner gets an email** when one starts, and Settings › Security lists every session: who, when, why and which pages it opened;
- API tokens record "accessed by WatchLog staff" when a session viewed them.

Without a session, staff see what it takes to run the service and to help: your account, its plan and how far it is set up, your keys' names and first characters, the names of your servers and clusters, your agents' versions and errors, and how many things of each kind they send (containers, services, scheduled jobs, applications, metrics, certificates). Never which: the names of containers and jobs, metrics' values and logs need a support session. An API token's history says when staff saw it in the list of keys.

## Security

- **Isolation between organizations:** every row belongs to one organization and the database enforces it with Row-Level Security, under a role that can't bypass it; every query, API call, MCP tool and stream also checks the organization. A test suite calls every route, MCP tool, query and stream as one organization with another's ids, and it runs on every change to the code.
- **Accounts:** passwords hashed with argon2id, checked against known breaches without sending them, optional two-factor sign-in, sessions you can list and end in Settings › Security, and Cloudflare Turnstile against bots on sign-up, password sign-in and password reset. On sign-in most people see nothing; if your network blocks Cloudflare you can still sign in or ask for a reset link, with fewer tries allowed.
- **In transit and at rest:** HTTPS everywhere, a strict Content-Security-Policy, tokens stored as hashes, and secrets (channel tokens, two-factor secrets) encrypted with AES-256-GCM.
- **The agents** are the same read-only agents as in the Community edition: see [what they can and cannot access](security.md).
- **Outbound requests:** alert channels can only post to public addresses, never to internal or cloud metadata ones.

## Help

Write to support@watchlog.io. Pro organizations get an answer within 2 business days. If a problem looks like a WatchLog bug, an issue on GitHub helps everyone.
