---
title: Nginx
description: Monitor Nginx and ingress-nginx on Linux servers, Docker and Kubernetes with WatchLog: status codes, latency, sites, URLs, upstreams and their servers, clients, cache and causes from the error log, turned into metrics on your machine. No log line leaves it.
---

# Nginx

WatchLog finds Nginx, OpenResty, Angie and ingress-nginx from the processes, images and ports
its agents already see, on Linux servers, Docker and Kubernetes. Open **Applications** and
press **Monitor**: Nginx needs no user, no password and no module.

## How it works

Open-source Nginx tells almost nothing about its traffic: stub_status has connection and
request totals only. Status codes, latency, sites, URLs and upstreams are in its **access
log**; the causes (an upstream refusing, timing out, a rate limit, `worker_connections`
reached, a failed reload) are in its **error log**.

So the WatchLog agent on the machine reads both logs and turns them into numbers there.
**Log lines never leave the machine and are never stored.** What leaves it is counts, sums,
latency histograms and short top lists. This is metrics from logs, not log collection.

| Where Nginx runs                     | What the agent reads                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Linux server (package or source)   | The log files its configuration names, and the configuration itself (read-only)                                                                  |
| A Docker container on a server       | The container's stdout and stderr (Docker's json-file), or a log file inside the container; its configuration                                    |
| Kubernetes (Nginx and ingress-nginx) | The pod's stdout and stderr in `/var/log/pods`. The configuration is **not** read: it usually comes from a ConfigMap, which WatchLog never reads |

The agent never writes Nginx's configuration, never reloads or signals Nginx and never runs
`nginx`. It never opens a private key: of the TLS files it reads only the certificates named
by `ssl_certificate`, for their expiry.

## What never leaves the machine

- **The log lines.** Each line is parsed, counted and dropped.
- **Query strings, cookies, headers, bodies.** URLs are reduced to patterns inside the agent:
  the query string is cut first, and ids, UUIDs, hashes, tokens, emails and dates in the path
  become placeholders (`/orders/{id}`). A path position that keeps taking new values (user
  names, slugs) becomes `{name}`. If your format logs `$http_cookie` or a header, its value is
  skipped.
- **User agents.** Each becomes one of six classes: browser, mobile app, crawler (named from a
  fixed list: Googlebot, Bingbot…, from the user agent only), script or library, monitoring,
  empty.
- **The error log's lines.** A line becomes a cause (from a fixed list), its site, the
  upstream server's address and the rate-limit zone. Its request, query and client are
  dropped where they are read.

## Client addresses

Addresses are personal data. WatchLog keeps the **50 busiest per site**, for **24 hours**
(older hours are deleted every hour), so the Clients tab can name the address that sends 38 %
of your traffic or the scanner that only gets 404s. In **Settings → General → Client
addresses (Nginx)** an Owner or Admin chooses:

- **Keep the busiest addresses** (default);
- **Shorten them**: only their networks leave the agent, /24 for IPv4 and /48 for IPv6;
- **Don't keep any**: no address leaves your servers; the Clients tab shows classes and
  totals only.

The agents pick up a change within a minute.

## What it needs from you

Everything below works with Nginx's default `combined` format: requests, status codes, 499s,
sites (when each server has its own `access_log`), URLs, methods, bytes out, clients, and the
error log's causes.

Latency, upstream timings, upstream names and cache shares need variables in `log_format`.
The **Connection** tab shows which are present, what each missing one costs ("no latency",
"no cache numbers"), and this line to paste in the `http` block:

```nginx
log_format watchlog '$remote_addr - $remote_user [$time_local] "$request" '
                    '$status $body_bytes_sent "$http_referer" "$http_user_agent" '
                    'rt=$request_time uct=$upstream_connect_time uht=$upstream_header_time '
                    'urt=$upstream_response_time ua="$upstream_addr" us="$upstream_status" '
                    'cs=$upstream_cache_status sn="$server_name" rl=$request_length '
                    'bs=$bytes_sent scheme=$scheme tls=$ssl_protocol uh="$proxy_host"';
access_log /var/log/nginx/access.log watchlog;
```

then reload Nginx yourself (`sudo nginx -t && sudo systemctl reload nginx`). It starts with
`combined`, so other tools that read your log keep working. JSON formats work too
(`log_format … escape=json '{"status":$status,…}'`) when the keys are Nginx's variable names.

On **Kubernetes**, send the access log to stdout (`access_log /dev/stdout watchlog;`, the
official image already does) and roll the Deployment out. ingress-nginx's own format is read
as it is.

**stub_status** still adds connections (active, reading, writing, waiting, accepted against
handled). Add this to the configuration and reload:

```nginx
server {
    listen 8080;
    location = /stub_status {
        stub_status;
        allow 10.0.0.0/8;
        allow 172.16.0.0/12;
        allow 192.168.0.0/16;
        allow 127.0.0.1;
        deny all;
    }
}
```

WatchLog looks for `/stub_status` and `/nginx_status` on port 8080 and on the service's own
port. That is the only request it makes to Nginx.

**ingress-nginx's metrics** (`controller.metrics.enabled` in its Helm chart) stay the source
for requests, 5xx, latency, upstreams and certificates when they are on; the log adds URLs,
clients and the error log's causes. When they're off the page gives the command.

## When something can't be read

The page says exactly what is missing and the one step that fixes it:

- **The log file isn't readable.** The server agent's unit has `CAP_DAC_READ_SEARCH`, so it
  reads `/var/log/nginx/*.log` (`www-data:adm 0640`) without a group change. A `docker run`
  install needs `--cap-add DAC_READ_SEARCH` (the install command has it). On Kubernetes the
  node agent reads pod logs as root while eBPF is on (the default).
- **`access_log off`.** Sites, URLs, latency, clients and 499s are hidden; stub_status and the
  error log still work.
- **`access_log syslog:…`.** WatchLog doesn't run a syslog listener. Add a file next to it;
  both can be on.
- **A format WatchLog doesn't know (Kubernetes).** Use `combined`, JSON or the line above.
- **A log file inside a Kubernetes container** (not stdout): the node agent can't reach it;
  use `access_log /dev/stdout`.

## What you see

The page is one scroll (1.6), top to bottom:

- **Right now.** One sentence ("6.2% of requests are failing." or "Everything is answering."),
  the cause in a line ("checkout-api sends 91% of the errors since its 14:00 rollout"), **See
  what broke** (it scrolls to the cause) and **Open** the workload behind it, and four numbers:
  requests a second, the 5xx share, p95 against its usual, upstreams healthy.
- **The chart**, with four views: **Status** (answered fine, 4xx, 5xx stacked, and the p95
  line), **Latency** (p50, p95, p99), **Bandwidth** (in, out) and **Connections** (waiting,
  reading, writing, from stub_status). Rollouts of the workloads behind your upstreams and
  Nginx's reloads are pills on it. Hover for each series and the total; click a legend item to
  show it alone. **Drag on the chart** to choose a period: every section and drawer below
  follows it; **Reset** goes back. With the keyboard: focus the chart, Shift and the arrow
  keys, then Enter.
- **Where requests go:** each site on the left, the upstream that answers it on the right,
  ribbons as wide as their requests a second; a failing upstream and its ribbons are red, what
  Nginx answered itself (cache, static files, its own 4xx) grey. Hover a ribbon for its numbers;
  click a site or an upstream to open it. (Agents before 1.6 don't send which site goes to
  which upstream: both sides are lists until they're updated. Under 900 px wide, always lists.)
- **URLs**, worst first: failing ones, then those clients give up on, then the busiest, each
  with its rate, p95 and a sparkline. **All N URL patterns** opens the whole list, searchable
  and sortable.
- **Why it fails**, from Nginx's access and error logs: a backend answering 5xx itself, a backend
  too slow (and whether Nginx retried elsewhere, so it cost time but no error), a connection
  refused or reset, no live server, and Nginx's own refusals (limits, worker_connections, TLS,
  bodies too large). Each with its share of all the failures, in plain words, with the log's
  phrase under it ("connect() failed (111) · 2,460 a minute · since 14:02"). The hero, this
  section and the drawers say the same thing with the same shares. ingress-nginx's own 503s
  for a Service with no ready endpoint (scaled to 0, every pod failing) are here too, as
  "A Service has no ready endpoint" with the Service's name: the access log names the upstream
  and no address, and 1.23.0 agents count them by upstream. A 503 for a Service that has pods
  (a limit) stays with Nginx's own refusals. When a change that names the
  failing upstream (a rollout, or a deploy or restart your scripts report to `POST
/api/v1/events`) came just before, the hero names it.
- **Everything else:** Clients, Cache (only when there is one), Nginx itself and Certificates,
  each with one number, one sentence and a bar. A card turns amber or red only with a finding.

The pills under the header (**Where requests go, URLs, Why it fails, Clients, Nginx itself**)
jump to their section; they stay under the top bar while you scroll, with the period you chose
on the chart and **Reset** beside them.

An upstream on a unix socket is named by what listens there (PHP-FPM and its pool, linked to its
page when you monitor it), with the path beside it. Requests from the server itself (loopback and
its own addresses) are "this server", never the busiest client.

**Drawers.** Every row, ribbon and card opens a drawer with the details: an upstream's servers
side by side (each with its requests, 5xx, response and connect time, or what its errors say),
where the time goes, the URLs it serves, the cause, **Open** the workload and **Alert on this
upstream**. A URL's drawer adds where its time goes (Nginx or the backend), its answers in the
last hour and the clients that ask for it most. Every drawer's chart works like the page's: hover
or the arrow keys for the values, the changes as pills, drag to choose the period. The drawer is in the address, so you can send the link. Esc closes it; ↑ and ↓ move
to the previous or next row. **Alerts** and **Setup** (what WatchLog reads and the
`log_format` line that adds what's missing) open the same way. The site menu in the header
filters every section and drawer.

Everything the earlier tabs showed is in a drawer of its own, with the same panels:

| View                    | What it shows                                                                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sites                   | Each server name: requests, 5xx, 4xx, 499, p95, bandwidth, cache hit share, certificate; requests and 5xx share by site; the busiest URLs                              |
| URLs                    | Every URL pattern (top 100, the rest as "other"): requests, 5xx, 499, p95, time spent in the backend, upstream; the slowest, the largest, where clients give up        |
| Upstreams               | Each upstream: its backend workload, requests, 5xx, p95, servers up, retries, last rollout                                                                             |
| Errors                  | 502, 504, 499, rate limited, 404 (and from scanners), dropped connections; errors by code; 499 against latency; why, from the error log; the URLs with the most errors |
| Latency                 | The request time distribution; p50/p95/p99; where the time goes (connecting, waiting for the backend, sending); the slowest URLs and upstreams                         |
| Clients                 | The busiest addresses with their class, errors and what they ask for; scanners and rate-limited addresses; who sends the requests (browsers, crawlers, apps, scripts)  |
| Cache                   | Only when there is one: hit share against the day before, by status, by site and URL pattern, cache zones                                                              |
| Connections and workers | stub_status's connections; connections against `worker_connections`; open files against the limit (servers); workers, CPU, memory, reloads and failed reloads          |
| TLS                     | Protocol versions and ciphers in use, by site; certificates and their expiry (servers); SSL handshake failures (with `error_log … info`)                               |
| Setup                   | What WatchLog reads (each log and its state, the format's variables) and the line that adds what's missing; the service map, the service's settings                    |

Links from before 1.6 (`?tab=errors`) open the same drawer, and a site's, a URL pattern's, an
upstream's and a client address's pages keep their own addresses.

Each upstream server is named by the workload behind its address (a Kubernetes Deployment, a
server's systemd service or process group, a container), the way the service map names
connections.

### Without its logs

When no access log is read (the agent isn't on Nginx's machine yet, the log is off, or it goes
to syslog), the page keeps the same blocks with what ingress-nginx's own metrics or eBPF can
say, and says what reading the log adds:

| Block             | ingress-nginx's metrics                                              | eBPF (plain Nginx)                                   |
| ----------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| Right now         | 5xx share, p95, upstreams up from the Services' ready endpoints      | 5xx share, p95, upstreams from the calls Nginx makes |
| The chart         | Status, Latency, Bandwidth, Connections                              | Status, Latency; Connections with stub_status        |
| Where requests go | each Ingress to its Service                                          | Nginx's port to each upstream                        |
| URLs              | not without the log                                                  | not without the log                                  |
| Why it fails      | no ready endpoint (503), 502, 504, other 5xx, by Service, since when | 5xx by upstream, since when                          |
| Everything else   | Upstreams, Connections, and what the access log adds                 | the same                                             |

The log adds sites, URLs worst first, clients, cache, and the reason behind each failure from
the error log.

## What WatchLog tells you

Findings name the cause first, for example: "6 % of requests answer 5xx: 91 % of them come
from upstream checkout-api, rolled out 2 minutes ago"; "502 because server 10.0.3.14:3000 of
upstream cart refuses connections"; "504 on /reports/{id}: the backend takes over 60 s";
"clients give up (499) on /search: its p95 is 9 s"; "worker_connections reached: 140
connections dropped a minute"; "one address sends 38 % of all requests"; "the cache hit share
fell from 82 % to 11 % after the reload"; "a reload failed: an emerg line, Nginx still runs the
old configuration".

## Default alerts

Created when you start monitoring; the drawer's ticks decide which start on.

- More than 5 % of requests answer 5xx for 5 minutes (critical)
- An upstream with no server answering (critical)
- p95 over twice its usual for 10 minutes (warning)
- Nginx drops connections (warning)
- A reload or start fails (critical)
- A certificate expires within 14 days (warning)
- Rate-limit rejections above the usual for 10 minutes (warning)

A site, a URL pattern or an upstream gets its own alerts from its page.

## What it costs

Measured with the whole agent (every collector, eBPF on) on one ARM core of a small VM, while
a log it follows grew at a fixed rate:

| Lines a second | CPU, share of one core | Memory (RSS) |
| -------------- | ---------------------- | ------------ |
| 0              | 1.8 %                  | 29 MiB       |
| 1,000          | 2.2 %                  | 31 MiB       |
| 5,000          | 3.9 %                  | 31 MiB       |
| 20,000         | 8.0 %                  | 26 MiB       |

The peak RSS in the whole run was 44 MiB. Following a file costs about 35 ns a line; parsing
and counting a line with timings and three upstream tries about 3 µs. The Connection tab shows
the reader's own time as a share of one core.

Above 20,000 lines a second per Nginx the agent counts one line in k with weight k, and the
Connection tab says how much it sampled. Each Nginx sends at most about 1,500 series for its
logs (20 sites, 100 URL patterns, 50 upstream servers, 50 addresses per site); a typical one
a few hundred. `--nginx-logs=false` (`WATCHLOG_NGINX_LOGS=false`) turns log reading off.

## Not available

- **The configuration on Kubernetes:** sites from `server` blocks, upstream definitions,
  certificate files and `worker_connections` aren't read there (ConfigMap data). ingress-nginx
  keeps its own certificate metric.
- **Open files per worker on Kubernetes:** another container's `/proc/<pid>/fd` needs a
  capability the node agent doesn't have.
- **Crawler verification:** crawlers are named from the user agent; WatchLog doesn't look
  their addresses up.
- **The VTS module, the NGINX Plus API and Angie's API:** detected and named on the
  Connection tab; their numbers aren't read, the log covers them.
- **`access_log syslog:`** isn't read (see above).
