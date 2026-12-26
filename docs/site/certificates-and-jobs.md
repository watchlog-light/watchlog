---
title: Certificates and scheduled jobs
description: SSL/TLS certificate expiry monitoring and cron job, systemd timer and Kubernetes CronJob monitoring in WatchLog, on Linux servers and Kubernetes, with default alerts. What is read, what is sent, and what isn't covered.
---

# Certificates and scheduled jobs

Two things fail quietly until they hurt: a certificate that wasn't renewed, and a scheduled
job that stopped running or keeps failing. Since 0.10, WatchLog finds both by itself, on
[Linux servers](servers.md) and on Kubernetes, and alerts before they become an outage.
Nothing to configure: no list of hosts to check, no job to wrap in a ping.

## Where they are

Since 0.13, each has its own page in the sidebar, under **Running here** next to
Applications: **Certificates** and **Scheduled jobs**, for the cluster or fleet selected in the
top bar. Their entries carry a badge with the number of items that need a look: amber while a
certificate expires within 14 days, red for an expired one, one under 3 days, a certificate
problem, or a job that is failing, missed or slow. A collapsed sidebar shows a dot instead.

- **The Overview**, under its tiles, has a **Running here** row: Services, Certificates (the
  next 90 days as a strip of dots, then the three soonest) and Scheduled jobs (the three that
  need a look first, each with its last 12 runs). On a Server fleet they say where in the
  server's words ("nginx :443 on app-1", "systemd timer on worker-1", "cron on db-1 · 0 4 * *
  *"), and a certificate whose renewal job is failing says so ("certbot.timer is failing").
- **The first time** WatchLog has found certificates or jobs in a cluster or fleet, the
  Overview says so once ("WatchLog found 12 certificates and 9 scheduled jobs on its own") with
  the most urgent one; it is gone for good after either button or ×, for you and that cluster
  or fleet.
- **Search** (⌘K) finds both by name, each with a status line: "expires in 9 days · Ingress
  shop/api", "Failing · every hour at :40".
- **Problems** lists the ones that need a look, also with their alert rule off
  ([the Problems page](probable-cause.md#the-problems-page)).
- **Each server's page** shows its own certificates' and jobs' counts and problems.
- **Vitals** (Pro) gives each cluster and fleet a Certificates and a Jobs row
  of tiles, the expiring and failing ones first ([Vitals](all-clusters.md)).

The pages used to be tabs of Applications (`/applications/certificates`,
`/applications/scheduled-jobs`); those links still work and open the new pages
(`/certificates`, `/scheduled-jobs`), filters included.

They need agent 0.10 or later (and, on Kubernetes, the agent chart's 0.10 permissions). The
pages name the servers whose agent is older, with a link to update them; once updated, their
certificates and jobs appear within ten minutes.

## Certificates

### How they are found

**On a server**, the agent reads the certificate every listening TCP port presents, from the
server itself, every 10 minutes:

- a TLS handshake on each port a service, process group or container listens on; a port that
  isn't TLS is left alone for an hour;
- STARTTLS on the well-known ports: SMTP (25, 587), IMAP (143), POP3 (110), PostgreSQL (5432)
  and MySQL (3306);
- the names in the server's certificate stores, asked for one by one on each TLS port (SNI), so
  each virtual host's certificate is found: Let's Encrypt (`/etc/letsencrypt/live`), acme.sh
  and Caddy. Only the stores' directory names are read; no file in them is opened.

**On Kubernetes**, the cluster-agent reads, from inside the cluster:

- each Service's TLS port (named `https` or numbered 443) at its cluster address, the API
  server's own `default/kubernetes` included;
- each Ingress's TLS hosts, asked for by name on its Ingress controller's Service.

No traffic is decrypted, no private key is read and no Secret is opened: WatchLog sees only
what a client sees.

**From outside**, in WatchLog Cloud: [Uptime](uptime.md#certificates) also watches the
certificate of every HTTPS address you monitor, from its check's own handshake. A certificate
WatchLog already finds here alerts once, not twice.

### What the page shows

Each certificate once, problems first, with its names, where it is served (a service and port
on a server; a Service or an Ingress host in a cluster), its issuer, the days it has left with
a bar of its lifetime, how it renews, and its status:

| Status       | When                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------- |
| Expired      | its validity ended                                                                                 |
| Expires soon | less than 3 days left                                                                              |
| Expiring     | less than 14 days left                                                                             |
| Problem      | it doesn't cover a name it is served for, or its chain is incomplete (the intermediate is missing) |
| Working      | none of these                                                                                      |

**Renewal.** WatchLog keeps every certificate it has seen under the same names. A new one
while the old one was still valid is a renewal, and the page says when it last happened and how
many days before expiry ("renews itself; last time 32 days ago"). Until it has seen one, it
says "not seen renewing yet". When it sees the job that renews it on the same server (certbot's
timer or cron line, acme.sh's), it names it, and says so when that job is failing. A
certificate from a private CA or self-signed is marked as such.

**When they expire.** Under the tiles, a timeline shows each certificate as a dot on the day it
expires, over the next 30 days, 90 days (the default) or a year; the page remembers your choice
in this browser. Dots are blue, amber under 14 days and red under 3 days; an expired one sits
at the left edge ("expired 2 d ago"). Each dot's label (on a Server fleet with its server and
port: "api.acme.com · app-1 :443") opens the certificate; near the right end labels sit to the
left of their dot, and a label that has no room is left out (its dot still opens it). The
first 30 days are shaded: most ACME clients renew there, so a certificate still in it near its
end hasn't renewed. Certificates later than the range are counted at its end ("+3 later than 90
days"). With more than about 15 in range, certificates on the same day share one dot with a
count that opens their list. The drawing has a text equivalent for screen readers.

A certificate's page lists every place it is served, its facts (issuer, validity, key, chain,
fingerprint) and every certificate seen under its names.

## Scheduled jobs

### How they are found

- **systemd timers**, from systemd itself: every timer, enabled or not, its schedule as
  systemd normalised it (`OnCalendar`, or after boot), its random delay and whether it catches
  up after a reboot (`Persistent`), and each run of the unit it starts: when, how long, the
  exit code.
- **cron jobs**, from the crontabs on the server (`/etc/crontab`, `/etc/cron.d/*` and the
  users' crontabs), matched with the processes cron really starts: a small eBPF program sees
  each command cron's child runs, and its exit gives the code. Without eBPF, cron's own lines
  in a text log (`/var/log/cron`, `/var/log/syslog`) give each run, without its exit code.
- **Kubernetes CronJobs**, from the cluster-agent: each Job a CronJob created is a run, and a
  failed Job's pod gives the exit code. `spec.timeZone` is honoured.

**Only a name leaves the server.** A cron job's name is derived from its command: the script's
or program's file name (`backup.sh`, `pg_dump`), a framework's command (`artisan
schedule:run`, `manage.py clearsessions`), or `run-parts`' directory (`cron.daily`). The
command line, its arguments, its environment, the user it runs as and its output are never
sent, so a password in a crontab line stays on the server. A timer's name is its unit's name.

### States

| Status   | When                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| Failing  | its last run failed: the exit code, how many times in a row, the last good run                               |
| Missed   | a run was due and none started, with the server and the agent up; or the timer was disabled after it was due |
| Slow     | running, or ran, 3 times its usual duration and at least 5 minutes longer (once it has 5 good runs)          |
| Running  | a run is under way                                                                                           |
| Working  | none of these                                                                                                |
| Disabled | a timer that is turned off and never ran                                                                     |

A run that starts late because of a timer's random delay, a persistent timer's catch-up after a
reboot, or the hour around a daylight saving change is never counted as missed. A run that was
due while the server was off, or while the agent was stopped, is told apart and not counted
either. Times are the server's own time zone.

**Jobs and their runs.** Since 0.13.1 the page is one list, one row per job, each row a link
to the job's page:

- **Job:** its name, and where it runs: "systemd timer · demo-server", "cron · /etc/cron.d/php ·
  demo-server", "CronJob in shop".
- **Schedule:** in words, the same for systemd timers and cron: `*-*-* *:09,39:00` and
  `09,39 * * * *` both read "Every hour at :09 and :39"; `*-*-* 01/2:50:00` reads "Every 2 hours
  at :50, from 01:50"; `Mon..Fri *-*-* 18:00:00` reads "Weekdays at 18:00". A schedule it can't
  put in words shows as written, in monospace; the expression as written is always in the
  tooltip. Under it, the next run: "next 17:55"; "next about 15:25" when it comes from the
  timer's period (a timer whose run is still going, for which systemd gives no next time); "next
  around 00:00 (up to 4 h later)" when such a time belongs to a timer with a random delay. A time
  systemd reports already has its random delay applied, so it is shown as it is. A timer that counts from its
  last run ("after boot, then after each run") gets its last run plus its interval (agent 0.13.1
  or later).
- **Runs:** a strip over the last 6 hours, 24 hours (the default) or 7 days. A line marks now;
  the time after it is shaded, with the next runs as dashed outlines and a random delay as a faint
  bar. Each mark is a run: green when fine, red when it failed, amber when far slower than usual,
  a red outline for a missed run, grey for a cron run whose exit code isn't known; when several
  runs share a mark, the worst wins, and its tooltip says when, the result, the exit code and the
  duration. The part of the range before WatchLog first saw the job is hatched, so blank never
  means "didn't run" when it means "not watched yet". When the whole fleet or cluster has been
  watched for less than a day, the page says for how long.
- **Last run:** "Succeeded · took 4 min", "Failed, exit 137 · 7 in a row", "Running for 37 min".
- **Status**, as in the table above.

The rows go in one order: those that need attention, then running, then working, then the ones
that haven't run yet; inside each, by next run. Jobs that don't run (a disabled timer, a cron
line on a server where no cron daemon runs, a suspended CronJob) are kept out of the rows and out
of "Need attention", in one collapsed row at the bottom: "3 not running: 2 disabled, 1
suspended", which opens to each with its reason ("Disabled: no cron daemon on demo-server"). The
filters and the search in the list's header apply to it. The page remembers the range in this
browser. On a phone each row stacks: the name and status, the schedule and last run, then the
strip at full width.

A job's page shows why it is in its state, its
schedule as written, its runs and their durations, and for a systemd timer its unit's log on
demand ([Logs](logs.md)). A job that runs every 5 minutes or more often keeps its last 14 runs
and an hourly count of its runs and failures, never one row or event per run.

## Default alerts

On from the first day, in every edition, for Kubernetes and servers alike, and editable in
**Alerts** like the others:

| Rule                            | When                                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Certificate expiring            | 14 days left (warning); 3 days left or expired (critical)                                                  |
| Certificate name or chain wrong | a name it is served for isn't covered, or the chain is incomplete, for 10 minutes                          |
| Scheduled job failed            | its last run failed (warning, however many follow); a job every 5 minutes or more often only at 3 in a row |
| Scheduled job missed            | a run was due and none started                                                                             |
| Scheduled job slow              | running, or ran, far longer than usual                                                                     |

One alert per certificate and problem, and per job, not per run; a new certificate or the next
good run resolves it. **A job that keeps failing is one alert** (since 1.8.1): "backup.timer
keeps failing", with how many runs failed since it started and when the last one ran, until a
run succeeds. On a server a systemd unit started by a timer counts as a scheduled job, so its
next run starting no longer resolves the alert and a failed run opens it again: "Service failed"
leaves timer units to "Scheduled job failed". Like any warning, it sends one reminder after 24
hours and is then in the [weekly summary](alerts.md#the-weekly-summary). The same holds for cron
on servers and CronJobs on Kubernetes. It stays a warning however many runs fail (until 1.8.1
it turned critical at 3 in a row, and a critical alert reminds every 4 hours); set a critical
level on the rule to have one. A certificate that renews itself on time never alerts. The
message says what, where and since when: "backup.timer keeps failing · 3 failed runs since 4 Dec
· last run failed 06:00 UTC · exit code 2 · resolves on the next successful run".

Events record a certificate renewed, about to expire or expired, and a job that failed, missed
a run or recovered (one per job, reason and day, so a job every minute stays a few lines). The
[probable cause](probable-cause.md) names an expired or mismatched certificate where a failing
connection arrives, and the failing timer behind a service that failed.

## What isn't covered

- **A virtual host whose name is in no certificate store** (a certificate copied in by hand
  under a name WatchLog can't know): only the port's default certificate is read.
- **Ports bound to loopback only, with a `docker run` install**: the agent reads the host's
  ports through its network gateway, so `127.0.0.1`-only ports aren't reached. A systemd or
  package install reads them.
- **Beyond the caps**: 50 ports and 100 certificates per server or cluster; the page says how many
  more there were.
- **Kubernetes**: Ingresses without a TLS section, the Gateway API, and Services a
  NetworkPolicy keeps the cluster-agent from reaching (counted as unreachable). Without the
  chart's 0.10 permission to list Ingresses, only TLS Services are read.
- **anacron and `at`**: anacron's own jobs run under cron as `run-parts`, which is listed;
  `at` jobs aren't.
- **cron jobs inside containers**, unless the container's cron runs in the server's process
  tree the agent sees.
- **cron's `CRON_TZ=` lines**: such jobs are evaluated in the server's time zone.
- **cron runs without eBPF and without a text log** (Debian 12's default keeps only the
  journal): its cron jobs are listed without runs and never alert.
- **Certificates on UDP** (QUIC, DTLS) and client certificates.

## API and MCP

Read-only routes list a cluster's or fleet's certificates and scheduled jobs, and one of each
with its history or runs ([API](api.md)). The MCP tools `list_certificates` and
`list_scheduled_jobs` give an assistant the same answers ([MCP](mcp.md)): "Which certificates
expire this month?", "Did last night's backup run?".
