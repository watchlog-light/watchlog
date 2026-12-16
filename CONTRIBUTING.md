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

The [README](README.md#development) has more: the local ports and a Kubernetes test cluster with kind.

## Before you open a pull request

- Run `pnpm lint` (ESLint and the type checks), `pnpm format:check`, and the tests for the code you changed: `pnpm test`, or one package with `pnpm --filter @watchlog/web test`. The backend tests need `pnpm infra:up`. For the agent, run `make agent-lint` and `make agent-test`.
- Add or update tests for the behaviour you changed.
- Update the docs in `docs/site/` if users will notice the change.
- **Kubernetes and Linux servers ship together.** A feature that applies to both must work, be tested and be documented for both, using each side's own words (pods and workloads; services, process groups and containers).
- Every source file starts with an `SPDX-License-Identifier` line (`pnpm check:license`). In the dashboard, colours come only from the design tokens and every visible string goes through `web/src/i18n/en.json`; tests fail otherwise.
- Keep pull requests focused: one change per pull request is easier to review and merge.
- Write a clear commit message that says what changed and why, in the [conventional commits](https://www.conventionalcommits.org/) style (`feat:`, `fix:`, `docs:` and so on).

## Licensing and the CLA

The core of WatchLog is licensed under AGPL-3.0 (see `LICENSE`). The `ee/` folder is under a separate commercial licence (see `ee/LICENSE`).

Before we can merge your first pull request, we ask you to sign our [Contributor License Agreement](CLA.md). You keep the copyright in your work. The CLA lets us include your contribution in WatchLog's commercial editions as well as the open-source one. Signing takes one comment: a bot explains how on your first pull request, and you only sign once.

Please don't send changes to `ee/` without discussing them in an issue first.

## Security issues

Please don't report security problems in public issues. Follow the steps in [SECURITY.md](SECURITY.md) instead.

## Be kind

Be respectful and constructive in issues, pull requests and reviews. We want WatchLog to be a friendly place to contribute, for first-timers too. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

<!-- Throwaway change to test the CLA check; this pull request is closed unmerged. -->
