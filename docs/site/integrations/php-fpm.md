---
title: PHP-FPM
description: Monitor PHP-FPM pools on Linux servers, Docker and Kubernetes with WatchLog: busy and idle workers against pm.max_children, requests waiting, where slow requests wait (database, network, PHP) from the slow log read on your machine, what the workers hold open, memory and restarts.
---

# PHP-FPM

WatchLog finds PHP-FPM on servers by its unit (`php8.3-fpm.service`) or its pools
(`pool www`), and in Docker and Kubernetes from the official image's `-fpm` tags and
`bitnami/php-fpm`. Open **Applications** and press **Monitor**: PHP-FPM needs no user or
password. PHP 7.4 and later.

## How it works

Two sources:

- **Each pool's status page** (`pm.status_path`), read over FastCGI once a scrape: busy and
  idle workers, requests waiting, times every worker was busy, request times and memory, and
  the busy workers counted by script (`index.php`, `admin/index.php`). A request's URI, its
  query string, the full script path and the user never leave the server: behind a front
  controller every URI is `/index.php?…`, so URLs come from the Nginx in front when you monitor
  it.
- **What the WatchLog agent reads where PHP-FPM runs:**
  - its **error log**: pm.max_children reached, a request stopped at
    `request_terminate_timeout`, a worker killed (often out of memory) or crashed, workers
    recycled by `pm.max_requests`;
  - its **slow log**, classified and counted on the machine: the pool, the script and the
    function a slow request was in, as database (`query`, `execute`, `mysqli_*`, `pg_*`…),
    network (`curl_*`, `file_get_contents`, sockets), sleep or PHP. **No line is stored or
    sent**, and no URI or query string;
  - its **workers** from `/proc`: how many per pool, their memory, how many were started;
  - **what the workers hold open:** their established connections by destination, named by
    the workload behind each address (a database, a cache, an API). On a server the agent
    matches each worker's own sockets; elsewhere it counts the sockets of the workers' user
    only when nothing else beside PHP-FPM runs as that user, and says so when it can't tell
    them apart. A persistent connection counts while it is idle, so the page says "hold";
  - its **configuration** on servers: `pm`, `pm.max_children`, `pm.max_requests`, the
    timeouts, `listen.backlog`, and where its logs go. In a pod the configuration is a
    ConfigMap, which WatchLog never reads.

## What it needs

Each pool's status page. Add two lines to the pool's configuration
(`/etc/php/8.3/fpm/pool.d/www.conf` on Debian and Ubuntu, `/etc/php-fpm.d/www.conf` on RHEL),
then reload PHP-FPM:

```ini
pm.status_path = /status
; when the pool listens on a socket: a status listener on loopback
pm.status_listen = 127.0.0.1:9001
```

```bash
sudo systemctl reload php8.3-fpm
```

Without them the page says what to add, and the service isn't reported down.

**What the agent reads where PHP-FPM runs** (workers, logs, connections) needs no setting on a
server: the agent's unit has `CAP_SYS_PTRACE` and `CAP_DAC_READ_SEARCH`, so it can look into
workers that run as `www-data`. A `docker run` agent on a Docker host needs the same two:

```bash
--cap-add SYS_PTRACE --cap-add DAC_READ_SEARCH
```

The `docker run` command WatchLog shows has them. An agent container started from an older or
hand-written command without them still reads the status page, but not the workers, their
logs or what they hold open. On Kubernetes the node agent needs nothing more.

**The slow log** says where slow requests wait. Turn it on in the pool:

```ini
request_slowlog_timeout = 1s
slowlog = /var/log/php-fpm/$pool.slow.log
```

In a container PHP-FPM traces its own workers to write it, which needs `SYS_PTRACE`: Docker
and Kubernetes drop it by default, and PHP-FPM then logs `failed to ptrace(ATTACH)` and writes
nothing. Add it to PHP-FPM's container (`docker run --cap-add SYS_PTRACE`, Compose
`cap_add: [SYS_PTRACE]`, Kubernetes `securityContext.capabilities.add: ["SYS_PTRACE"]`) and
write the slow log to `/proc/self/fd/2`. The **Setup** drawer says which of these you have.

## What you see

The page is one scroll, top to bottom:

- **Right now.** One sentence ("Pool www has run out of workers." or "Everything is
  answering."), the cause in a line or two ("8 of 8 workers are busy and 34 requests wait for
  one. Slow requests wait in query() on the database mysql. Its workers hold 6 connections to
  mysql, which is at its limit (6 of 6)."), **See what broke** and **Open** the workload
  behind it, and four numbers: busy workers out of the limit, requests waiting, requests a
  second, p95 request time.
- **The chart**, with four views: **Workers** (busy and idle against pm.max_children, and the
  requests waiting), **Requests** (by pool), **Request time** (p50, p95, the slowest) and
  **Memory** (the workers', by pool). Rollouts of PHP-FPM and of what its workers use, and
  workers killed or crashed, are pills on it. Drag on it to choose a period.
- **Where the work goes:** the URLs of the Nginx in front (when you monitor it), or the
  scripts the workers are busy in, on the left; the pools in the middle; what the workers hold
  open on the right, red when a monitored database is at its connection limit.
- **Slow requests**, worst first: each script with the function its slow requests were in and
  its share. Without a slow log, the scripts the workers are busy in now, and why there is no
  slow log.
- **Why workers are busy:** waiting on the database, on the network, in PHP or asleep (from
  the slow log), requests stopped at the timeout, workers killed or crashed, each with its
  share and since when.
- **Everything else:** Pools, Memory, Listen queue and Restarts.

**Drawers.** A pool's drawer has its cause first, its workers, queue, requests, request time
and memory, its settings and its slow functions; a script's, where its slow requests were and
the workers busy in it. They are in the address (`?open=pool:www`).

The earlier tabs are drawers of their own:

| View     | What it shows                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview | The tab from before 1.7: busy workers, requests waiting, requests a second, out of workers and slow (24 h)                                 |
| Requests | The tab from before 1.7: request time, out of workers and slow, the largest request's memory, most busy at once                            |
| Pools    | Every pool: pm, busy, idle, limit, waiting, out of workers, requests a second, p95                                                         |
| Slow     | Every slow script and function, its kind, count, share and since when                                                                      |
| Memory   | Memory by pool, the largest worker, the largest request, workers running                                                                   |
| Restarts | What PHP-FPM logged (out of workers, stopped, killed, crashed, recycled) and workers started                                               |
| Setup    | What WatchLog reads (status page, full view, error log, slow log, workers, connections, configuration) and the one step that adds the most |

## Default alerts

| Alert                           | When                                              |
| ------------------------------- | ------------------------------------------------- |
| PHP-FPM reached pm.max_children | every worker was busy at least once in 10 minutes |
| Requests waiting for a worker   | requests wait for 5 minutes                       |
| Workers above 90 % busy         | for 10 minutes                                    |

## What it costs

Counting one line of PHP-FPM's log takes about 0.6 µs (a slow-log entry is four lines); the
process and connection scan runs once a minute per PHP-FPM. Each PHP-FPM sends at most 50
slow-log series (pool, script, function), 20 destinations and a few series per pool.
`--phpfpm-logs=false` (`WATCHLOG_PHPFPM_LOGS=false`) turns the reading on the machine off; the
status page stays.

## Not available

- **URLs from PHP-FPM itself:** its status page has `/index.php?query` behind a front
  controller; URLs come from Nginx's log.
- **What one worker waits on right now** (its wait channel, its open files): another user's
  process needs ptrace access, which the node agent on Kubernetes doesn't have.
- **Settings on Kubernetes:** the configuration isn't read there; the status page's numbers
  stand in (`pm`, all workers of a static pool as its limit).
- **The slow log without `SYS_PTRACE` in a container** (see above).

## Questions

- **More than one pool?** Each pool is on the page; with a status listener per pool, each is
  its own service in WatchLog too.
- **Kubernetes or Docker?** Set `pm.status_path` in the image's pool configuration; WatchLog
  reads it on the pool's port (9000).
