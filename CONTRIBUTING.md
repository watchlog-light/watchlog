# Contributing to WatchLog

Thanks for your interest in WatchLog. Bug reports, docs fixes, small improvements and new ideas are all welcome.

## Ways to help

- **Report a bug.** Open an issue with what you ran (Kubernetes or a Linux server, versions), what you expected and what happened. Logs or a screenshot help a lot.
- **Fix something small.** Issues labelled [`good first issue`](https://github.com/watchlog-light/watchlog/labels/good%20first%20issue) are a good place to start.
- **Improve the docs.** The user docs live in `docs/site/`. Typos, unclear steps and missing examples are all fair game.
- **Suggest a feature.** Open an issue first and describe the problem you want solved, not only the solution.
- **Star the repo.** It helps other people find the project.

For anything bigger than a small fix, please open an issue before you start, so we can agree on the approach and you don't spend time on something that won't be merged.

## Project layout

| Folder      | What it is                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------- |
| `agent/`    | The agent, in Go (eBPF for traffic between services)                                        |
| `backend/`  | The API and workers: Node.js 24, TypeScript, Fastify, PostgreSQL 16                         |
| `web/`      | The dashboard: Vue 3                                                                        |
| `packages/` | Shared code: the design tokens, the API types, the email template and more                  |
| `docs/`     | `SPEC.md`, `DECISIONS.md` and the user docs in `docs/site/`                                 |
| `deploy/`   | Helm charts, Docker Compose files, the Linux server packages and the end-to-end test setups |
| `ee/`       | Commercial modules (see Licensing below)                                                    |

## Development setup

You need Node.js 24 with pnpm (run `corepack enable` once to get the pinned pnpm version), Go 1.27, Docker, and `make`.

```bash
git clone https://github.com/watchlog-light/watchlog.git
cd watchlog
pnpm install
pnpm infra:up      # PostgreSQL, VictoriaMetrics, Redis and Mailpit in Docker
pnpm dev           # backend and dashboard
```

The dashboard opens at http://localhost:4088. On a fresh database the backend prints a one-time setup code in its log; enter it there to create the admin account. Stop the infrastructure with `pnpm infra:down`.

Build the agent with `make agent`.

The [README](README.md#for-developers) has more, in its folded part "For developers": the local ports and a Kubernetes test cluster with kind.

## Working on the agent

The agents are one Go module in `agent/`. You don't need the backend, the dashboard or any account to work on them.

### Run it with no server

```bash
make agent
sudo ./bin/watchlog-agent --mode server --once --host-proc /proc --host-sys /sys --host-root /
```

`--once` collects one scrape, prints the samples and exits. It needs no endpoint and no token, and it sends nothing. The three `--host-…` flags point it at the machine's own `/proc`, `/sys` and `/`; their defaults are the mounts the agent has inside a container. Add `--once-wait 15s` for counters that need two scrapes.

Run it as root, or with the five capabilities the server agent's systemd unit has ([Security, Linux servers](docs/site/security.md#linux-servers)). As an ordinary user it still runs, sees less, and says on stderr what it couldn't read.

The agent collects on Linux only. On another system, `make agent-linux` builds the Linux binaries, which run in a Linux VM or container. For a Kubernetes cluster, the [README](README.md#for-developers) has a kind setup.

### Lint and tests

```bash
make agent-lint                                           # golangci-lint
make agent-test                                           # go test -race ./...
cd agent && go test ./internal/collectors/containers/     # one package
```

- **golangci-lint:** CI uses version 2.14.0. Install the same one with `go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.14.0`.
- **`-race` needs a C compiler** (gcc or clang), because Go's race detector uses cgo.
- **Tests that need a real server skip by themselves.** The ones that talk to Redis, PostgreSQL and the other integrations, or load eBPF programs into the kernel, run only when their environment variable is set. CI sets them: the `go` job in `.github/workflows/ci.yml` shows how.

### Two rules for agent changes

- **Fixtures are captured from real systems, never written by hand.** A test tree under `testdata/` is a copy of what a real kernel, runtime or cluster showed, and the pull request says which system it came from (distribution, kernel, runtime and their versions). The agent supports a layout only once a capture of it is in the tests. For Kubernetes nodes, `deploy/test/k8s/capture.sh` does the capture. Use a throwaway machine or cluster, and check that a capture holds no hostname, address or name you wouldn't publish.
- **The agent only reads.** It never writes to the host or the cluster, never runs a command it is sent, never reads Secrets, and never stores, logs or sends the values of environment variables. A change to what the agent reads needs an issue first, and `docs/security.md` updated in the same pull request.

## Before you open a pull request

- Run `pnpm lint` (ESLint and the type checks), `pnpm format:check`, and the tests for the code you changed: `pnpm test`, or one package with `pnpm --filter @watchlog/web test`. The backend tests need `pnpm infra:up`. For the agent, run `make agent-lint` and `make agent-test`.
- Add or update tests for the behaviour you changed.
- Update the docs in `docs/site/` if users will notice the change.
- **Kubernetes and Linux servers ship together.** A feature that applies to both must work, be tested and be documented for both, using each side's own words (pods and workloads; services, process groups and containers).
- Every source file starts with an `SPDX-License-Identifier` line (`pnpm check:license`). In the dashboard, colours come only from the design tokens and every visible string goes through `web/src/i18n/en.json`; tests fail otherwise.
- Keep pull requests focused: one change per pull request is easier to review and merge.
- Write a clear commit message that says what changed and why, in the [conventional commits](https://www.conventionalcommits.org/) style (`feat:`, `fix:`, `docs:` and so on).

CI runs on every pull request: the Go and TypeScript checks, a scan for secrets and a check of the files' paths. On your first pull request the run waits until a maintainer has approved it; after your first merge it starts by itself. A new push cancels the run it replaces.

## How you are credited

When your work ships, the release note of that version thanks you by name, with a link to your GitHub profile. Tell us in the pull request if you would like another name, or not to be named.

## Licensing and the CLA

The core of WatchLog is licensed under AGPL-3.0 (see `LICENSE`). The `ee/` folder is under a separate commercial licence (see `ee/LICENSE`).

Before we can merge your first pull request, we ask you to sign our [Contributor License Agreement](CLA.md). You keep the copyright in your work. The CLA lets us include your contribution in WatchLog's commercial editions as well as the open-source one. Signing takes one comment: a bot explains how on your first pull request, and you only sign once. A pull request can't be merged until its "CLA signed" check passes.

Please don't send changes to `ee/` without discussing them in an issue first.

## Security issues

Please don't report security problems in public issues. Follow the steps in [SECURITY.md](SECURITY.md) instead.

## Be kind

Be respectful and constructive in issues, pull requests and reviews. We want WatchLog to be a friendly place to contribute, for first-timers too. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
