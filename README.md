<div align="center">

<img src="docs/images/readme/logo.svg" width="72" height="72" alt="WatchLog's logo">

# WatchLog

**Open-source monitoring and security for Kubernetes, Docker and Linux servers.**

One agent shows you what runs, what broke and why, and what is open to attackers.

<a href="https://demo.watchlog.io/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/button-demo-dark.svg"><img src="docs/images/readme/button-demo-light.svg" height="44" alt="Live demo"></picture></a>
<a href="#install-in-five-minutes"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/button-install-dark.svg"><img src="docs/images/readme/button-install-light.svg" height="44" alt="Install"></picture></a>

<sub>The demo is read-only. No sign-up.</sub>

[Docs](https://watchlog.io/docs/) · [Website](https://watchlog.io/) · [Changelog](https://watchlog.io/changelog/) · [Blog](https://blog.watchlog.io/)

[![Latest release](https://img.shields.io/github/v/release/watchlog-light/watchlog?label=release&color=15803d)](https://github.com/watchlog-light/watchlog/releases/latest)
[![CI](https://github.com/watchlog-light/watchlog/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/watchlog-light/watchlog/actions/workflows/ci.yml)
[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-15803d)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/watchlog-light/watchlog?style=flat&color=15803d)](https://github.com/watchlog-light/watchlog)

</div>

<a href="https://demo.watchlog.io/">
<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/images/readme/film-still-dark.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/readme/film-still-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/film-dark.webp">
  <img src="docs/images/readme/film-light.webp" width="1280" alt="Five pages of the live demo in 20 seconds: the open problems; why the new version of pricing won't start, with the command that goes back to the version before; the service map with the failed calls in red; a cluster's open ports, with who can reach them; and an attack on a server, with the steps to stop it.">
</picture>
</a>

## Install in five minutes

This installs WatchLog itself. It needs Kubernetes 1.26 or newer with Helm 3.8, or a Linux host with Docker Compose v2. The [install guide](docs/site/install.md) has the rest.

### Kubernetes

```bash
helm install watchlog oci://ghcr.io/watchlog-light/charts/watchlog --version 1.37.1 \
  --namespace watchlog --create-namespace
kubectl -n watchlog rollout status deploy/watchlog-backend
kubectl -n watchlog port-forward svc/watchlog-web 8080
```

Open http://localhost:8080. In a second terminal, get the setup code: `kubectl -n watchlog logs deploy/watchlog-backend -c backend | grep "setup code"`. The chart brings the agents along: your cluster appears within a minute.

### Linux servers, with Docker Compose

```bash
mkdir watchlog && cd watchlog
curl -fsSLO https://raw.githubusercontent.com/watchlog-light/watchlog/v1.37.1/deploy/docker/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/watchlog-light/watchlog/v1.37.1/deploy/docker/.env.example
```

In `.env`, set `WATCHLOG_DB_PASSWORD` and `WATCHLOG_SECRET_KEY` (`openssl rand -hex 32` for each), `WATCHLOG_PUBLIC_URL` (this host's address, such as `http://10.0.0.5:8080`) and `WATCHLOG_VERSION=1.37.1`. Then:

```bash
docker compose up -d && docker compose logs backend | grep "setup code"
```

Open your `WATCHLOG_PUBLIC_URL` and enter the code. Then give each server its agent, with the command from **Settings → Clusters → Add cluster or fleet → Server fleet**.

## What it answers

### Why did it break?

WatchLog looks for the cause of every problem and alert, and says it in one sentence, with the evidence under it: "web fails because api was scaled to 0: nothing answers its calls." [50 fixed rules](docs/site/probable-cause.md) decide, so the same facts give the same answer, and no AI guesses. When none explains it, WatchLog says so and shows what it checked.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/problems-dark.webp">
  <img src="docs/images/readme/problems-light.webp" width="800" alt="The Problems page: on the left what broke in the last hour, on the right the reason: payments-worker keeps hitting its 256 MiB memory limit. Below it, when it was killed, and the kubectl command that gives it more memory.">
</picture>

### Did somebody get in?

If so, one page shows how they came in, what they run, whom they talk to, and the steps to stop them. Behind it are [63 checks](docs/site/security-checks.md); most run on both servers and Kubernetes. WatchLog only reads: you run the commands. It doesn't replace a firewall, updates or a security team.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/attack-dark.webp">
  <img src="docs/images/readme/attack-light.webp" width="800" alt="The Security page, titled Someone is inside demo-server: a stranger came in through an open Docker port, started a container, runs a hidden program that mines coins, and left an SSH key and a cron job. Beside it, five steps under Stop them.">
</picture>

### What is open to strangers?

On a quiet day the same page draws your machines as a sphere. Each opening is a port, with who can reach it: here, only your own network. If one is dangerous, such as a Redis without a password, WatchLog says [how to close it](docs/site/security-checks.md#the-page-tab-by-tab).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/sphere-dark.webp">
  <img src="docs/images/readme/sphere-light.webp" width="800" alt="Who is at your doors, on the Security page: a cluster drawn as a sphere, with its three openings, API server on 6443, the web page on 8080 and kubelet on 10250, each reachable from your network only.">
</picture>

### Who talks to whom?

An eBPF service map draws the connections between your workloads, the failed and slow ones too, and names outside services. You change no code and add no sidecar. It needs Linux 5.8 or newer with BTF and cgroup v2. On [older kernels](docs/site/faq.md#which-kernels-support-the-service-map) everything else works, and the map shows only what your Services say.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/map-dark.webp">
  <img src="docs/images/readme/map-light.webp" width="800" alt="The service map: workloads as circles, their connections as moving lines. frontend is red, and so is its line to api: 100% failed.">
</picture>

### Why is the database slow?

Redis, PostgreSQL, MySQL and MariaDB, MongoDB, Nginx, Traefik, RabbitMQ, Kafka and PHP-FPM are found by themselves. Press Monitor, and each gets [a page of its own](docs/site/install.md#applications-databases-caches-queues-web-servers) that names the reason: the query that became slower, the session that holds the lock, the queue that lost its consumer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/postgresql-dark.webp">
  <img src="docs/images/readme/postgresql-light.webp" width="800" alt="PostgreSQL's page: Writes are waiting on a lock. stock-sync holds a row lock on the table stock, one session waits for it, and it began when stock-sync 2.4.0 was rolled out.">
</picture>

### Can I ask it?

Yes, from Claude, ChatGPT, Cursor and other assistants, through a read-only [MCP server](docs/site/mcp.md). Try these on the live demo: "What's wrong with my cluster?", "Why is Postgres slow right now?" and "What in this cluster talks to the internet?" ChatGPT and claude.ai must reach your WatchLog over the internet. WatchLog Cloud is in [Claude's connector directory](https://claude.ai/directory/connectors/watchlog).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/mcp-dark.webp">
  <img src="docs/images/readme/mcp-light.webp" width="800" alt="A question to the live demo from Claude Code: Why is Postgres slow right now? Two calls to WatchLog later comes the answer: stock-sync has held a lock on the table stock for about 3 minutes, and what to do about it.">
</picture>

### And the rest

- [Alerts](docs/site/alerts.md) from the first day, to Slack, Telegram, email and webhooks.
- [Certificates and scheduled jobs](docs/site/certificates-and-jobs.md): what expires, what failed, what didn't run.
- [Your own metrics](docs/site/your-metrics.md), on dashboards you build.
- [Logs on demand](docs/site/logs.md): a container's last lines, streamed and never stored.
- [Right-sizing](docs/site/right-sizing.md): requests and limits beside real use.
- [Egress watch](docs/site/egress.md): what talks to the internet, and what is new.
- [REST API](docs/site/api.md), read-only, for your scripts.

## What the agent may do

| It reads                                                                              | It never reads                                              |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| CPU, memory, disk and network of machines, containers and processes                   | Secrets and ConfigMaps                                      |
| Kubernetes objects and events, systemd's services, Docker's containers                | A process's environment                                     |
| Who connects to whom, how much and how fast, and the status codes of plain HTTP       | What is in a request or an answer; HTTPS is never decrypted |
| For Security: open ports, SSH, firewall and sudo settings, packages, logins, accounts | Passwords and private keys                                  |
| A container's last log lines, when you ask or when it crashed; it stores none of them | Your databases' own data: monitoring rights only            |

It changes nothing. Answers from Docker and Kubernetes can contain environment values: the agent drops them, and never stores or sends them.

**Its rights.** On Kubernetes it runs as uid 0 with every capability dropped except `BPF` and `PERFMON`, for eBPF; the host's files are mounted read-only. On a server it has its own user and [five capabilities](docs/site/security.md), and joins the `docker` group, which can control Docker; `--no-docker` leaves that out.

**Without the service map** it needs less. On Kubernetes, `watchlog-agent.agent.networkFlows.enabled=false` runs it as an ordinary user with no capability; on a server, `WATCHLOG_EBPF=false` loads no eBPF program.

It is built to stay within 64 MB of memory and 1 % of one core per machine. What it reads goes only to the WatchLog server you choose: your own, or Cloud. [Every permission, and why](docs/site/security.md).

## Free and paid

**Community** is what you install above: free, for as many servers and clusters as you run, with every security check. It keeps metrics for 15 days, or as long as you set.

**Pro** is WatchLog Cloud (beta), which we run for you: it adds [What changed](docs/site/what-changed.md) before something broke, [Vitals](docs/site/all-clusters.md) (all your clusters and fleets on one map), the replay of an attack and [network devices](docs/site/network.md), and keeps 30 days. **Enterprise** turns the same features on in your own installation, with a [licence key](docs/site/license.md) that works offline.

Cloud has a free plan for 3 servers, and only Cloud has [uptime checks and status pages](docs/site/uptime.md). The live demo shows paid features too. [Plans and prices](https://watchlog.io/pricing/).

## Is it for you?

Yes, if

- you run Kubernetes, Docker or plain Linux servers, or all three;
- you want answers without building dashboards first;
- your data should stay on your own servers.

Take something else if

- you need tracing inside your code (APM): [WatchLog and Datadog](https://watchlog.io/compare/datadog/);
- you want to search through stored logs, or write PromQL: [WatchLog and Prometheus with Grafana](https://watchlog.io/compare/prometheus-grafana/);
- you only need to know whether a website is up: [WatchLog and UptimeRobot](https://watchlog.io/compare/uptimerobot/).

## Docs, help and contributing

- **Start:** [Install](docs/site/install.md) · [Linux servers](docs/site/servers.md) · [Configuration](docs/site/configuration.md) · [WatchLog Cloud (beta)](docs/site/cloud.md) · [Enterprise licence](docs/site/license.md) · [FAQ](docs/site/faq.md)
- **When something breaks:** [Probable cause](docs/site/probable-cause.md) · [Alerts](docs/site/alerts.md) · [Logs on demand](docs/site/logs.md) · [What changed (Pro)](docs/site/what-changed.md) · [Vitals (Pro)](docs/site/all-clusters.md)
- **Security:** [Security checks](docs/site/security-checks.md) · [What the agent can access](docs/site/security.md) · [Egress watch](docs/site/egress.md)
- **What you run:** [Redis](docs/site/integrations/redis.md) · [PostgreSQL](docs/site/integrations/postgres.md) · [MySQL and MariaDB](docs/site/integrations/mysql.md) · [MongoDB](docs/site/integrations/mongodb.md) · [Nginx](docs/site/integrations/nginx.md) · [Traefik](docs/site/integrations/traefik.md) · [RabbitMQ](docs/site/integrations/rabbitmq.md) · [Kafka](docs/site/integrations/kafka.md) · [PHP-FPM](docs/site/integrations/php-fpm.md) · [Certificates and scheduled jobs](docs/site/certificates-and-jobs.md) · [Right-sizing](docs/site/right-sizing.md) · [Network devices (Pro)](docs/site/network.md) · [Uptime and status pages (Cloud)](docs/site/uptime.md)
- **Connect and build:** [MCP server](docs/site/mcp.md) · [REST API](docs/site/api.md) · [Your metrics](docs/site/your-metrics.md) · [Specification](docs/SPEC.md) · [Architecture decisions](docs/DECISIONS.md)

Ask in [Discussions](https://github.com/watchlog-light/watchlog/discussions). [Report a fault](https://github.com/watchlog-light/watchlog/issues/new?template=bug_report.yml) or [propose something](https://github.com/watchlog-light/watchlog/issues/new?template=feature_request.yml) as an issue. Report a security hole [in private](SECURITY.md).

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [good first issues](https://github.com/watchlog-light/watchlog/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22). You sign the [CLA](CLA.md) once. The [code of conduct](CODE_OF_CONDUCT.md) holds for everybody.

<a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" width="150" alt="As seen on Open Source Alternatives"></a>

## For developers

<details>
<summary>How it is built, the repository's layout, development, the demo environment and the checks</summary>

### How it is built

Every arrow points the way the connection is opened: agents connect out, and nothing connects in to your machines. With Docker Compose, agents also go through `web`, so only one port is open.

```mermaid
flowchart LR
  subgraph yours["Your clusters and servers"]
    agents["Agents<br/>(node, cluster, server)"]
    collector["Integrations collector"] -->|"read-only"| apps["Your databases,<br/>queues, web servers"]
  end
  browser["Browser"] --> web
  clients["AI assistants (MCP),<br/>scripts (REST API)"] --> web
  subgraph server["WatchLog server"]
    web["web<br/>(dashboard)"] --> backend["backend<br/>(API, MCP, ingest)"]
    backend --> pg[("PostgreSQL")]
    backend --> vm[("VictoriaMetrics")]
    worker["alert worker"] --> pg
    worker --> vm
  end
  agents -->|"every 15 s"| backend
  collector --> backend
  worker --> out["Slack, Telegram,<br/>email, webhooks"]
  out ~~~ room["&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;"]
  style room fill:none,stroke:none
```

### Repository layout

| Path                      | What                                                    |
| ------------------------- | ------------------------------------------------------- |
| `agent/`                  | Go agent (node, cluster and Docker modes) and eBPF code |
| `backend/`                | Node.js 24 + TypeScript + Fastify API and alert worker  |
| `web/`                    | Vue 3 + Vite dashboard                                  |
| `packages/design-tokens/` | Colour tokens, Tailwind theme, logo                     |
| `packages/api-types/`     | API types shared with the dashboard                     |
| `ee/`                     | Enterprise modules (commercial licence)                 |
| `deploy/`                 | Docker Compose files, Helm charts and end-to-end tests  |
| `docs/`                   | Spec, decisions, security, user docs and release notes  |

### Development

Prerequisites: Node.js 24 (`.nvmrc`), corepack (`corepack enable` provides the pinned pnpm), Go 1.27, Docker, GNU Make.

```bash
pnpm i                # install JS dependencies
pnpm infra:up         # PostgreSQL 16, VictoriaMetrics, Redis 7 (waits until healthy)
pnpm dev              # backend (watch) on :4080 and dashboard on http://localhost:4088
make agent            # build the agent into bin/ and print its version
```

`pnpm dev` applies database migrations first, so run `pnpm infra:up` before it. On a fresh database the backend prints a one-time **setup code** in its log; open http://localhost:4088, enter the code and create the admin account. For headless installs, set `WATCHLOG_ADMIN_EMAIL` and `WATCHLOG_ADMIN_PASSWORD` instead.

| Service          | Local address                                           |
| ---------------- | ------------------------------------------------------- |
| Dashboard (Vite) | http://localhost:4088 (`WATCHLOG_WEB_PORT`)             |
| Backend API      | http://127.0.0.1:4080/api/v1/health                     |
| PostgreSQL       | `postgres://watchlog:watchlog@127.0.0.1:54320/watchlog` |
| VictoriaMetrics  | http://127.0.0.1:8428                                   |
| Redis            | `redis://127.0.0.1:63790`                               |

Infrastructure host ports can be changed with `WATCHLOG_PG_PORT`, `WATCHLOG_VM_PORT` and `WATCHLOG_REDIS_PORT`.

### Demo environment

Real data for the dev stack: one [Lima](https://lima-vm.io) VM with a kind cluster (`kind-demo`: the demo app in namespace `shop`, failing pods in `wl-test`) and a Docker host (containers that are unhealthy, exited, OOM-killed, crash-looping and CPU-limited, plus a small Compose app). Their agents are built from your checkout and report to `pnpm dev`.

```bash
mkdir -p ~/.config/watchlog && touch ~/.config/watchlog/demo.env && chmod 600 ~/.config/watchlog/demo.env
# In ~/.config/watchlog/demo.env, tokens from Settings → Clusters (a Kubernetes cluster and a Docker fleet):
#   WATCHLOG_DEMO_KUBE_TOKEN=wl_ct_…
#   WATCHLOG_DEMO_DOCKER_TOKEN=wl_ct_…
pnpm dev                          # in another terminal
deploy/test/demo-up.sh            # creates or updates the VM watchlog-demo; run it again any time
deploy/test/demo-down.sh          # removes the demo (add --vm to delete the VM too)
```

`VM=<name>` uses another Lima VM. Once installed, the agents keep their tokens, so the file can be removed. `GOPROXY` works as for `make images`.

### Checks

```bash
pnpm lint             # ESLint + type checks for all TS packages
pnpm test             # Vitest in every package (backend tests need `pnpm infra:up`)
pnpm api-types:generate  # regenerate packages/api-types after changing a route schema
pnpm format:check     # Prettier
pnpm check:license    # SPDX headers
make agent-lint agent-test
make images           # build agent, backend and web images locally (never pushed)
bash deploy/test/helm/upgrade-test.sh   # upgrades from older chart values
bash deploy/test/k8s/e2e.sh             # kind cluster: helm install and the acceptance checks
bash deploy/test/k8s/isolation-test.sh  # kind nodes as limited containers: nothing of the host leaks
```

Host isolation (ADR-121): `deploy/test/k8s/isolation-test.sh` runs where Docker, kind, kubectl, helm and
python3 are, e.g. in a Lima VM (`limactl shell <vm> bash deploy/test/k8s/isolation-test.sh`). It limits the kind
node containers to 2 CPUs and 3 GiB, installs the `watchlog` chart with `nodeMetricsScope=cgroup`, makes TCP
connections and DNS lookups from the VM and from a plain Docker container, and checks through the API that none
of them appears, that the agents' pod filter counts them, that the demo app's edges are there, and that node
capacity, disks, interfaces and boot time are the node containers' own. `KEEP=1` keeps the cluster; it honours
`GOPROXY` and `BACKEND_RUNTIME_IMAGE` like `e2e.sh`.

Phones and tablets (ADR-120): with `pnpm dev` and the demo running, `pnpm -C web test:responsive` opens every dashboard route in Google Chrome at 360, 390, 768, 1024 and 1280 px. It fails on horizontal page scroll, text under 12 px or touch targets under 44 px, and saves screenshots at phone and tablet size to `web/e2e/screenshots/`. Sign in with `WATCHLOG_E2E_EMAIL` and `WATCHLOG_E2E_PASSWORD`; `WATCHLOG_E2E_ONLY=overview,nodes` and `WATCHLOG_E2E_WIDTHS=390` narrow a run.

The agent image is built `FROM scratch` (ADR-020). If `gcr.io` is unreachable from your network, override the backend's distroless runtime image:
`make images BACKEND_RUNTIME_IMAGE=node:24-bookworm-slim`.
If `proxy.golang.org` is blocked, fetch the agent's Go modules through another proxy:
`GOPROXY=https://goproxy.io,direct make images` (the e2e script `deploy/test/k8s/e2e.sh` honours `GOPROXY` too).
CI keeps Go's default proxy. The eBPF objects are committed; regenerate them with `make bpf` after changing `agent/internal/ebpf/bpf/`
(`DEBIAN_MIRROR=https://cdn-aws.deb.debian.org` if `deb.debian.org` is unreachable for the builder's apt).

</details>

## License

Everything outside `ee/` is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). The eBPF programs in `agent/internal/ebpf/bpf/` are dual-licensed `GPL-2.0-only OR MIT`, as the kernel requires a GPL-compatible licence. Code in `ee/` is under a separate commercial licence. Contributors sign the [CLA](CLA.md).

The WatchLog name and logo are trademarks and aren't covered by these licences. Forks you distribute need their own name and logo; saying "works with WatchLog" or "based on WatchLog" is fine. See [TRADEMARKS.md](TRADEMARKS.md).

If WatchLog saved you an evening, a star helps others find it.
