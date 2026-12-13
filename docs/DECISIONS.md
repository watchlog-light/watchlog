# Architecture decisions

ADR-lite records (format: SPEC §15.1). Claude Code writes them when a decision is made; the maintainer approves.
Status values: `proposed`, `accepted`, `superseded by ADR-NNN`.

## ADR-001: Node.js 24 LTS instead of Node.js 22

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §5.1 and §12 name Node.js 22 LTS. Node 22 is in maintenance LTS and reaches end of life on 30 April 2027, which is likely before or shortly after the v2 launch.
- Decision: The backend, workers, web build and site build target **Node.js 24 LTS** (supported until April 2028). SPEC.md is updated in a separate `docs:` commit.
- Alternatives: Node 22 (rejected: EOL within six months); Node 26 (rejected: not yet LTS at decision time).
- Consequences: The backend image uses `distroless/nodejs24`. Node 26 will become LTS later; we upgrade within one LTS cycle.

## ADR-002: Version pinning via .nvmrc, engines and corepack

- Date: 2026-10-31 · Status: accepted
- Context: Contributors need the same Node and pnpm versions without installing a specific version manager.
- Decision: `.nvmrc` pins the Node major version, `engines` in the root `package.json` enforces it, and the `packageManager` field pins pnpm, which is activated with `corepack enable`.
- Alternatives: mise/asdf (rejected: an extra tool for every contributor); Volta (rejected: same, and it is less active).
- Consequences: nvm, fnm, mise and volta all read `.nvmrc`. CI uses `actions/setup-node` with `node-version-file: .nvmrc`.

## ADR-003: Go 1.27 pinned in go.mod

- Date: 2026-10-31 · Status: accepted
- Context: The agent needs a reproducible Go toolchain (SPEC §6).
- Decision: Use **Go 1.27**. `agent/go.mod` declares `go 1.27`, and a `toolchain` line pins the exact patch version, so any newer local Go downloads the pinned toolchain automatically.
- Alternatives: Go 1.26 (rejected: older, no benefit).
- Consequences: Bump the version deliberately, usually once per Go release.

## ADR-004: Kysely as query builder, types generated from the live database

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §13 Phase 0 asks for a choice between Drizzle and Kysely. The data model (§7) uses Row-Level Security, day-partitioned `k8s_events` and jsonb columns.
- Decision: Use **Kysely** for queries and **kysely-codegen** to generate TypeScript table types from a migrated database.
- Alternatives: Drizzle (rejected: its schema-first diffing handles partitioned tables and RLS policies poorly, and it hides SQL); raw `pg` (rejected: no type safety).
- Consequences: The schema lives in SQL migrations, not in TS. The generated types are committed and regenerated after every migration ("measure before change": types come from the real DB).

## ADR-005: node-pg-migrate with plain SQL, forward-only

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §7 asks for forward-only migrations with one file per change.
- Decision: Use **node-pg-migrate**, with migrations written as `.sql` files in `backend/migrations/`. There are no down migrations.
- Alternatives: Drizzle Kit (rejected together with Drizzle); Kysely's built-in Migrator (rejected: TS-only migrations and a weaker CLI).
- Consequences: Partitions and RLS are written directly in SQL. The `backend migrate` one-shot container (SPEC §5.5) wraps the node-pg-migrate CLI. Fixing a bad migration means writing a new migration.

## ADR-006: Vitest for TypeScript, Go's built-in testing for the agent

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §14 names Vitest. The agent needs fixture-based tests.
- Decision: Use **Vitest** for backend, web and packages; web component tests use `@vue/test-utils` with `happy-dom`. The agent uses the **built-in Go `testing` package**, plus benchmarks for collectors.
- Alternatives: Jest (rejected: slower, weaker ESM support); testify (rejected: not needed yet).
- Consequences: Playwright (SPEC §14) is added when the first critical flow exists (Phase 5).

## ADR-007: ESLint 9 + typescript-eslint + eslint-plugin-vue, Prettier

- Date: 2026-10-31 · Status: accepted
- Context: The TS/Vue packages need linting and formatting.
- Decision: One root ESLint flat config (`eslint.config.js`) using typescript-eslint and eslint-plugin-vue, with **Prettier** for formatting (`eslint-config-prettier` turns off overlapping rules).
- Alternatives: Biome (rejected: Vue single-file component support is less mature).
- Consequences: Two tools instead of one; `pnpm lint` and `pnpm format:check` run in CI.

## ADR-008: golangci-lint v2 and govulncheck for Go

- Date: 2026-10-31 · Status: accepted
- Context: The Go agent needs linting, formatting and vulnerability checks (SPEC §14).
- Decision: Use **golangci-lint v2** (formatters gofmt and goimports; linters govet, staticcheck, errcheck, gosec, ineffassign, unused), configured in `agent/.golangci.yml`, plus **govulncheck** in CI.
- Alternatives: Plain `go vet` + `staticcheck` (rejected: more scripts, fewer checks).
- Consequences: The golangci-lint version is pinned in CI so its results stay reproducible.

## ADR-009: Fastify 5 with TypeBox, swagger and helmet; other plugins added when needed

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §8 requires OpenAPI 3.1 generated from Fastify schemas and RFC 9457 errors.
- Decision: Use **Fastify 5** with `@fastify/type-provider-typebox`, `@fastify/swagger` (served at `/api/v1/openapi.json`) and `@fastify/helmet`. The RFC 9457 error handler is our own code. `@fastify/cookie`, `@fastify/csrf-protection`, `@fastify/rate-limit`, `@fastify/under-pressure` and `@fastify/cors` are added in the phase whose feature needs them. Development runs `tsx watch`; builds use `tsc`.
- Alternatives: Zod type provider (rejected: Zod schemas must be converted to JSON Schema, while TypeBox schemas already are JSON Schema); a heavier framework such as NestJS (rejected: too much framework for one developer).
- Consequences: One schema gives validation, TS types and OpenAPI, and the OpenAPI output feeds `packages/api-types`.

## ADR-010: Web stack additions

- Date: 2026-10-31 · Status: accepted
- Context: The SPA needs routing, i18n, icons and fonts that also work in air-gapped installs.
- Decision: Use **Vue Router 4**, **vue-i18n** (`web/src/i18n/en.json`), **Tailwind v4** via `@tailwindcss/vite`, **lucide-vue-next** icons, and fonts self-hosted via `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono`.
- Alternatives: Google Fonts CDN (rejected: privacy and air-gapped Enterprise); a UI kit (rejected by SPEC §11.3).
- Consequences: Fonts ship in the bundle (~100 KB woff2). Icons are tree-shaken. Note: the icon package was renamed upstream from `lucide-vue-next` to `@lucide/vue`; we use `@lucide/vue`.

## ADR-011: Design tokens as CSS variables, a Tailwind v4 @theme file instead of a JS preset

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §11.4 describes a Tailwind preset. Tailwind v4 is configured in CSS (`@theme`) and has no JS presets.
- Decision: `packages/design-tokens/tokens.css` defines exactly the SPEC §11.1 colour tokens on `:root`, plus the §11.1 chart palette as `--chart-1` … `--chart-8`. `packages/design-tokens/theme.css` is the "preset": an `@theme` block that maps Tailwind colours to `var(--token)` and sets fonts, radii and the type scale. Both `web/` and `site/` import both files.
- Alternatives: Tailwind v3 with a JS preset (rejected: v3 is legacy); duplicating the config per app (rejected: drift).
- Consequences: A light theme is a second `tokens.css` block, with no component changes. Hex values exist only in `tokens.css`.

## ADR-012: Nuxt 4 for the marketing site

- Date: 2026-10-31 · Status: accepted
- Context: The SPEC originally named Nuxt 3, which reached end of life on 31 July 2026.
- Decision: `site/` uses **Nuxt 4** with static generation. The maintainer updated SPEC §5.1, §9 and §12.
- Alternatives: Nuxt 3 (rejected: no security fixes).
- Consequences: None for Phase 0 (placeholder page only).

## ADR-013: compose.dev.yaml runs infrastructure only; apps run on the host

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §13 Phase 0 lists the backend and web inside `compose.dev.yaml`. The kick-off instructions ask for compose to run the infrastructure, and for `pnpm dev` to run the backend and web.
- Decision: `deploy/docker/compose.dev.yaml` runs **PostgreSQL 16, VictoriaMetrics and Redis 7** with healthchecks and named volumes. Root `pnpm dev` runs the backend (`tsx watch`) and web (Vite) on the host, using `pnpm --parallel` (no Turborepo).
- Alternatives: Apps inside compose with bind mounts (rejected: slow file watching on macOS, more moving parts).
- Consequences: Developers need Node locally (already required). Production images are covered by the Dockerfiles and CI.

## ADR-014: Container images on GHCR, distroless bases, build-only for now

- Date: 2026-10-31 · Status: accepted
- Context: CI must build images for `agent`, `backend` and `web` (SPEC §13). SPEC §5.5 deploys from GHCR.
- Decision: Images are `ghcr.io/watchlog-light/{agent,backend,web}`. Bases: agent `gcr.io/distroless/static-debian12:nonroot`; backend `gcr.io/distroless/nodejs24-debian12:nonroot`; web `caddy` serving the static build. The agent builds for `linux/amd64` and `linux/arm64` (cheap Go cross-compile); backend and web build for amd64 only until we push. Nothing is pushed yet.
- Alternatives: Docker Hub (rejected: rate limits, a separate account); Alpine bases (rejected: larger attack surface than distroless).
- Consequences: Distroless images have no shell, so debugging uses `kubectl debug` or ephemeral containers. Pushing and cosign signing are enabled in a later phase.

## ADR-015: AGPL-3.0-only with SPDX headers

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §3.4 requires AGPL-3.0 outside `ee/` and a commercial license inside it, and the boundary must be auditable.
- Decision: The root `LICENSE` is **AGPL-3.0-only**. Every Go, TS and Vue source file starts with `SPDX-License-Identifier: AGPL-3.0-only`; files under `ee/` use `LicenseRef-WatchLog-Enterprise`. `scripts/check-license-headers.sh` enforces this in CI.
- Alternatives: AGPL-3.0-or-later (rejected: hands license upgrades to the FSF; the CLA keeps relicensing in our control); full boilerplate headers (rejected: noise).
- Consequences: Generated files (e.g. bpf2go output) are excluded by path in the check script.

## ADR-016: Agent module path and Phase 0 dependencies

- Date: 2026-10-31 · Status: accepted
- Context: The Go module path depends on the GitHub organisation (ADR-017).
- Decision: The module path is `github.com/watchlog-light/watchlog/agent`. Phase 0 uses only the standard library (`flag`, `log/slog`). The version is set at link time via `-ldflags -X` from `git describe`. `make agent` builds a static binary (`CGO_ENABLED=0`) into `bin/`.
- Alternatives: cobra/viper (rejected: dependency weight for three flags).
- Consequences: More dependencies (cilium/ebpf, client-go) arrive with their phases.

## ADR-017: GitHub organisation `watchlog-light` (answers SPEC §16 open question #4)

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §12 assumed `watchlog/watchlog`, but the `watchlog` organisation may be taken.
- Decision: The repository is **github.com/watchlog-light/watchlog**, created **private** for now. The container registry is **GHCR** under the same organisation: `ghcr.io/watchlog-light/{agent,backend,web}`.
- Alternatives: none evaluated; the owner chose the name.
- Consequences: The SPEC references to `watchlog/watchlog` and `ghcr.io/watchlog/agent` (§6.7, §12) need updating in a later `docs:` change. The Helm chart name `watchlog/watchlog` (a Helm repo alias, not the GitHub org) is unaffected.

## ADR-018: CI workflows are manual-only until approved

- Date: 2026-10-31 · Status: accepted
- Context: The owner wants Phase 0 verified locally before CI runs on GitHub.
- Decision: All GitHub Actions workflows use the `workflow_dispatch` trigger only (no `push` or `pull_request`). No workflow pushes images.
- Alternatives: none.
- Consequences: "CI green on GitHub" is deferred in the phase 0 checklist (private notes). Enabling push and PR triggers will be its own `ci:` commit once the owner approves.

## ADR-019: Toolchain version pins for Phase 0 (TypeScript 6.0, ESLint 10)

- Date: 2026-10-31 · Status: accepted (follows from ADR-006/007; owner to confirm)
- Context: At install time, `typescript@latest` is 7.0 (the native compiler), but typescript-eslint supports only `typescript <6.1`. ESLint 10 is current, while ADR-007 named ESLint 9.
- Decision: Pin **TypeScript ~6.0** across the workspace and use **ESLint 10** (flat config, same plugins as ADR-007). The other majors are taken as current: Vite 8, Vitest 5, Vue Router 5, Pinia 4, Tailwind 4.3, pnpm 12.
- Alternatives: TypeScript 7 (rejected: breaks typescript-eslint and the vue-tsc type-aware tooling); ESLint 9 (rejected: no reason to start on the previous major).
- Consequences: Move to TypeScript 7 once typescript-eslint supports it; that will be its own `chore:` commit.

## ADR-020: Agent image built FROM scratch (amends ADR-014)

- Date: 2026-10-31 · Status: accepted
- Context: gcr.io (and mirror.gcr.io, cgr.dev) return HTTP 403 from the owner's network, most likely due to sanctions-based blocking, so the distroless agent image from ADR-014 can never be built or verified locally. SPEC §6.1 requires the agent image to be ≤ 40 MB.
- Decision: The agent's runtime stage is **`FROM scratch`**, containing only the static binary, `/etc/ssl/certs/ca-certificates.crt` and `/etc/passwd`/`/etc/group` entries for `nonroot` (uid/gid 65532), all copied from the Go builder stage. It runs as `65532:65532`. Backend and web keep the ADR-014 bases (distroless Node.js 24, Caddy) with the `RUNTIME_IMAGE` build-arg fallback for local builds; those are verified on GitHub CI.
- Alternatives: distroless static (rejected: cannot be pulled locally); Debian slim (rejected: ~75 MB and a larger attack surface).
- Consequences: The image is ~2.9 MB (linux/amd64 and linux/arm64) and has no shell or tzdata; timestamps are in UTC. Debugging uses ephemeral containers. CA certificates are refreshed whenever the builder image is updated.

## ADR-021: Own minimal remote_write 1.0 encoder in the agent

- Date: 2026-10-31 · Status: accepted
- Context: The agent pushes metrics with Prometheus remote_write (protobuf + snappy, SPEC §5.2) and must stay within 64 MB RSS (SPEC §6.1).
- Decision: Implement the three Remote-Write 1.0 messages (`WriteRequest`, `TimeSeries`, `Label`/`Sample`) with `google.golang.org/protobuf/encoding/protowire` and block-format snappy from `github.com/klauspost/compress/snappy`. Golden-bytes fixtures produced by the Go tests are also used by the backend decoder tests, and a round-trip test writes to a real VictoriaMetrics.
- Alternatives: `github.com/prometheus/prometheus/prompb` (rejected: pulls the Prometheus module and hundreds of transitive dependencies); Remote-Write 2.0 (rejected: VictoriaMetrics and the SPEC target 1.0).
- Consequences: ~200 lines we own and must test thoroughly (including fuzzing).

## ADR-022: Agent on-disk buffer: one file per batch, drop poison batches

- Date: 2026-10-31 · Status: accepted
- Context: Agents buffer up to 15 minutes / 200 MB when the backend is unreachable (SPEC §5.2), and "killing the backend for 5 minutes loses no data" (SPEC §13).
- Decision: Each outgoing batch is stored as one file containing the exact snappy-compressed request body, written to a temp file and renamed into `/var/lib/watchlog-agent/buffer/` (named by timestamp + sequence). Replay sends the oldest first, paced at ≤ 1 request/s. When the buffer exceeds 200 MB or a file is older than 15 minutes, the oldest files are deleted and counted in `watchlog_agent_batches_dropped_total{reason="buffer_full"|"expired"}`. Response handling:
  - **Retry** (keep the file, exponential back-off 1 s → 60 s with jitter): network errors, 408, 429 (honouring `Retry-After`), 5xx.
  - **401**: back off 5 minutes, log a clear message, keep buffering.
  - **Any other 4xx** (including 400, 402, 413, 422): drop the batch, log it, count it in `watchlog_agent_batches_dropped_total{reason="rejected",code="<status>"}`. A poison batch must never block the queue.
- Alternatives: a write-ahead log with record framing (rejected: more code, same guarantees for our batch sizes); in-memory only (rejected: loses data on restart).
- Consequences: Docker mode needs a writable named volume for the buffer directory. Every response class above gets its own test.

## ADR-023: Docker-mode agent privileges

- Date: 2026-10-31 · Status: accepted
- Context: Measured on Docker Desktop: `/var/run/docker.sock` is `root:root 660`; host `/proc/1/root` is not readable by a non-root user, so `statfs` on host filesystems needs a read-only root mount. Docker Desktop does not expose the real host `/proc` or cgroups at all, so the final mount list is measured on a real Linux VM in slice 3.
- Decision: The agent runs as uid 65532 with no added capabilities (no `BPF`/`PERFMON` before Phase 4), `--pid host`, and read-only mounts: `/var/run/docker.sock`, `/proc` → `/host/proc`, `/sys` → `/host/sys`, `/` → `/host/root` (`ro,rslave`, used only for `statfs`), plus a named volume for the buffer. Socket access comes from a supplementary group that the install command computes itself: `--group-add "$(stat -c %g /var/run/docker.sock)"`, so users never look up a gid.
- Alternatives: running as root (rejected: least privilege); `--privileged` (rejected).
- Consequences: Any mount that slice 3 measurements show is unnecessary is removed. docs/security.md lists every mount and why.

## ADR-024: Docker API access through an allowlisted minimal client

- Date: 2026-10-31 · Status: accepted
- Context: The Docker socket must be read-only and limited to list/inspect/stats/events (Phase 1 rules). The hosts list needs the Docker and kernel versions (SPEC §4.4).
- Decision: Our own HTTP-over-unix-socket client (no moby SDK) with a hard-coded allowlist of GET requests: `/_ping`, `/version`, `/containers/json`, `/containers/{id}/json`, `/containers/{id}/stats?stream=false&one-shot=true`, `/events`. Any other method or path fails in the client before a request is made, and a test asserts this. `/info` is excluded because it returns proxy settings that can contain credentials.
- Alternatives: `github.com/docker/docker/client` (rejected: large dependency tree, no allowlist).
- Consequences: Response structs are written from real captured responses (fixtures), not from API docs.

## ADR-025: Cluster tokens hashed with SHA-256, not argon2id (amends SPEC §6.6)

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §6.6 said cluster tokens are stored with argon2id. Agents authenticate every ~15 s per node; argon2id costs tens of milliseconds and ~19 MiB per verification, which does not scale to SPEC §14's 2,000 nodes.
- Decision: Tokens are `wl_ct_` + base64url of 32 random bytes (256 bits). The backend stores SHA-256(token) and `prefix` (the first 8 characters after `wl_ct_`, unique, shown in the UI). Verification: look up by prefix, constant-time compare of the hash, then cache `hash → cluster` in memory for 60 s (revocation is immediate on the instance that revokes and within 60 s elsewhere). The same scheme is used for personal API tokens (`wl_pat_`, P1) and session IDs. Passwords keep argon2id.
- Alternatives: argon2id with a cache (rejected: cost without security benefit; a cache keyed by plaintext tokens holds secrets in memory anyway).
- Consequences: Security rests on token entropy, which the backend controls. SPEC §6.6 updated.

## ADR-026: Ingest gateway validates, then forwards the original body with extra_label

- Date: 2026-10-31 · Status: accepted
- Context: `cluster_id` must be injected server-side and never trusted from the agent (SPEC §5.2). Measured: VictoriaMetrics `/api/v1/write?extra_label=cluster_id=X` overrides any `cluster_id` label in the payload.
- Decision: The backend snappy-decodes and parses the protobuf only to validate it and count series; requests that contain the reserved labels `cluster_id` or `tenant_id` are rejected with 400. The original body is forwarded unchanged with `extra_label=cluster_id=<id>`. Snappy uses the `snappy` npm package (napi-rs prebuilt binaries); protobuf parsing is a small decoder of our own tested with the agent's golden fixtures. CI proves both native modules (`snappy`, `@node-rs/argon2`) load in the distroless backend image on amd64 and in an arm64 build; if either fails, we switch to a pure-JS/WASM alternative and record it here.
- Alternatives: decode, rewrite and re-encode in Node (rejected: CPU and complexity); forward without decoding (rejected: no validation or series limits).
- Consequences: Two independent protections against label spoofing.

## ADR-027: Ingest limits for Phase 1

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §8.2 defines 413/429/402; SPEC §14 targets up to 500 nodes per cluster. Each node sends 1 write + 1 heartbeat per 15 s (≈ 0.13 req/s), so 500 nodes ≈ 66 req/s.
- Decision:
  - 413 if the compressed body is > 4 MiB, the snappy-declared decoded length is > 32 MiB (checked before decompressing), or a request has > 20,000 series.
  - 429 with `Retry-After` from in-memory token buckets: **per agent instance** (cluster token + `X-WatchLog-Agent` host header): 1 req/s sustained, burst 20; **per cluster ceiling**: 250 req/s sustained, burst 500 (≈ 3.75× the steady load of 500 nodes, leaving room for replay after an outage). The host header is only a rate-limit key; spoofing it cannot exceed the cluster ceiling.
  - 401 for missing, unknown or revoked tokens (agent backs off 5 minutes).
  - 402 is not used in Phase 1 (Community has no plan limits; Phase 5).
  - The agent enforces the 20,000 active series per node cap (SPEC §6.3) and paces replay at ≤ 1 req/s, which fits under the per-instance bucket.
- Alternatives: per-cluster-only limits (rejected: 20 req/s breaks 500-node clusters); Redis-backed buckets (rejected: Redis is optional in Community).
- Consequences: Limits are per backend process; with several backend replicas (Cloud scale-out) they are per replica until moved to Redis.

## ADR-028: Curated query API with enforced cluster filter

- Date: 2026-10-31 · Status: accepted
- Context: `POST /query/range` takes `{metric, scope, agg, step, from, to}` (SPEC §8.1); users must never read another cluster's data. Measured: VictoriaMetrics' `extra_label=cluster_id=X` query argument is applied to every selector; `or`, regex matchers, `label_replace` and `sum()` could not escape it.
- Decision: `metric` is a key into a server-side catalog; each entry holds a MetricsQL template, unit and allowed scopes/aggregations. `scope` is a typed object rendered only as escaped label matchers. `agg` is an enum. `step` is clamped to ≥ 15 s and ≤ ~1,000 points. The cluster comes from the URL and is authorised against the user's org in PostgreSQL. Every VictoriaMetrics query goes through one client function that requires the authorised cluster and always adds `extra_label=cluster_id=<id>`. No raw MetricsQL in Phase 1.
- Alternatives: client-side MetricsQL (rejected: SPEC forbids raw queries before P1 advanced mode).
- Consequences: New charts need a catalog entry; the catalog is unit-tested per metric.

## ADR-029: Schema additions for Phase 1 (amends SPEC §7)

- Date: 2026-10-31 · Status: accepted
- Context: Phase 1 needs sessions, per-host agent status and Docker inventory, which SPEC §7 did not list.
- Decision: Add `sessions` (user_id, token_hash, expires_at, last_seen_at) and `agent_instances` (cluster_id, node, mode, agent_version, capabilities jsonb, last_seen_at). Rename `k8s_objects` to `objects` with a `source` column (`kubernetes`/`docker`) so Docker hosts and containers use the same inventory table as Kubernetes objects. Docker events only update counters and inventory in Phase 1; the events table and timeline arrive with Kubernetes events in Phase 2. Containers are labelled by name, never by ID.
- Alternatives: separate `docker_*` tables (rejected: duplicate upsert logic and APIs).
- Consequences: SPEC §7 updated. Tables are created in the slice that first uses them.

## ADR-030: UUID v7 generated in the application

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §7 requires UUID v7 ids; PostgreSQL 16 has no built-in `uuidv7()`.
- Decision: The backend generates ids with the `uuid` package (`v7()`); columns are `uuid` without a database default.
- Alternatives: a PL/pgSQL `uuidv7()` function (rejected: slower and one more thing to migrate when moving to PostgreSQL 18's native function).
- Consequences: Rows can only be inserted through the backend (or by passing ids explicitly).

## ADR-031: Backend tests run against real PostgreSQL and VictoriaMetrics

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §14 requires integration tests against real databases.
- Decision: Vitest's global setup recreates a `watchlog_test` database and runs all migrations. Locally it uses the compose.dev PostgreSQL; in CI a `postgres:16-alpine` service container. VictoriaMetrics joins the same way in the ingest and query slices.
- Alternatives: mocks or pg-mem (rejected: they hide real SQL behaviour).
- Consequences: `pnpm test` needs `pnpm infra:up` locally; the test setup prints a clear message when PostgreSQL is unreachable.

## ADR-032: First-run setup with a one-time code, or env bootstrap

- Date: 2026-10-31 · Status: accepted
- Context: Community mode has a single admin and no signup (SPEC §13 Phase 1). A fresh instance must not be claimable by whoever reaches it first.
- Decision: While no user exists, the backend generates a one-time setup code at startup and prints it in its log; the web setup screen requires that code to create the admin. Alternatively, `WATCHLOG_ADMIN_EMAIL` and `WATCHLOG_ADMIN_PASSWORD` create the admin at startup (headless installs).
- Alternatives: open setup screen (rejected: takeover risk); env vars only (rejected: worse first-run experience).
- Consequences: The code changes on every restart until setup is done.

## ADR-033: Server-side sessions in PostgreSQL

- Date: 2026-10-31 · Status: accepted
- Context: The web app uses an HTTP-only session cookie (SPEC §8). Redis is optional in Community (SPEC §5.1).
- Decision: A 256-bit random session id in cookie `wl_session` (HttpOnly, SameSite=Lax, Path=/; `Secure` whenever the request arrives over HTTPS, honouring `X-Forwarded-Proto` when the proxy is trusted). PostgreSQL stores SHA-256 of the id (ADR-025) with a 30-day sliding expiry (refreshed at most once per hour). Logout deletes the row.
- Alternatives: signed stateless cookies (rejected: not revocable); Redis (rejected: optional in Community).
- Consequences: One indexed lookup per authenticated request. Plain-HTTP LAN installs work; HTTPS installs get `Secure` cookies.

## ADR-034: CSRF defence and auth hardening

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §14 requires CSRF protection on cookie auth, rate limits on auth endpoints and argon2id passwords.
- Decision: SameSite=Lax cookies plus a server-side check on every state-changing `/api/v1` request: reject with 403 when `Sec-Fetch-Site` is present and not `same-origin`/`none`, or when `Origin` is present and does not match the request's own host (or `WATCHLOG_PUBLIC_URL`). Bodies must be JSON (the `text/plain` parser is removed). `@fastify/rate-limit` (in memory) on login and setup. Passwords: argon2id via `@node-rs/argon2` (m = 19 MiB, t = 2, p = 1; OWASP), minimum 10 characters; unknown emails still run a dummy verification so timing does not reveal accounts.
- Alternatives: synchronizer/double-submit tokens via `@fastify/csrf-protection` (rejected: token plumbing in the SPA without extra protection over Fetch Metadata + Origin for supported browsers).
- Consequences: Non-browser clients (no `Origin`, no `Sec-Fetch-Site`) are allowed; they cannot carry a victim's cookie.

## ADR-035: A default org in Community mode; RLS in Phase 5

- Date: 2026-10-31 · Status: accepted
- Context: Cloud multi-tenancy (SPEC §5.4) must not need a schema change later.
- Decision: First-run setup creates an org `default` (plan `community`) and an `owner` membership. Every tenant table has `org_id NOT NULL` from its first migration. Row-Level Security policies are added in Phase 5 (tracked in the phase 5 checklist (private notes)); until then the data-access layer always scopes by org and tests cover it.
- Alternatives: no org in Community (rejected: schema change and data migration later); RLS now (rejected: per-request transactions with `set_config` before there is a second tenant).
- Consequences: Community users see no org concept in the UI.

## ADR-036: Apache ECharts with modular imports and a token-aware wrapper

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §5.1 names Apache ECharts; all colours must come from tokens.
- Decision: Import from `echarts/core` with only the charts/components used, wrapped in our own small Vue component that reads `--chart-*`, `--border` and `--text-muted` from CSS at runtime. No vue-echarts.
- Alternatives: vue-echarts (rejected: extra dependency for a thin wrapper).
- Consequences: Chart colours follow a future light theme automatically.

## ADR-037: How Phase 1 acceptance is verified

- Date: 2026-10-31 · Status: accepted
- Context: Docker Desktop does not expose the real host `/proc` or cgroups (measured), so it cannot stand in for a "fresh VM".
- Decision: Lima on the Mac runs Ubuntu 24.04 VMs with Docker Engine, created by scripts in `deploy/test/` (Claude runs them). A second VM booted with cgroup v1 provides v1 fixtures. If cloud-images.ubuntu.com or Docker's packages are unreachable, use Ubuntu's `docker.io` package. The same acceptance scripts also run in CI on `ubuntu-24.04` (a fresh VM each run, manual trigger). Tests: (1) compose up + one `docker run` → host and container metrics through the API within 60 s; (2) 30 busybox containers (healthy, unhealthy, restarting, a 3-service Compose project), agent RSS sampled every 5 s for 10 minutes, fail above 64 MB; (3) stop the backend for 5 minutes, restart, query `count_over_time(...[15s])` at a 15 s step across the window, fail on any gap. OrbStack is not used.
- Alternatives: Docker Desktop (rejected: not a real host); cloud VMs (rejected: may be blocked from the owner's network, cost).
- Consequences: Acceptance runs on arm64 (Lima) and amd64 (CI).

## ADR-038: Neutral grey palette and restrained use of the brand green in the app

- Date: 2026-10-31 · Status: accepted (SPEC §11.1 and §11.3 updated)
- Context: The SPEC §11.1 neutrals are green-tinted, and the active nav item and empty-state icons used green backgrounds and text; together this tires the eyes. The owner compared two neutral palettes visually and chose palette A (cool grey).
- Decision:
  - Neutrals: `--bg #0E0F11`, `--surface-1 #15171A`, `--surface-2 #1B1E22`, `--surface-3 #22252A`, `--border #2A2E34`, `--border-strong #3A3F46`, `--text #E8EAED`, `--text-muted #9BA1A9`, `--text-subtle #6B7179`. `--primary`, `--primary-hover`, `--primary-soft`, `--on-primary`, status colours and the chart palette are unchanged.
  - Active nav item: `--surface-2` background, `--text` colour and a 2px `--primary` bar on the left; no green background or text.
  - Empty-state icon box: `--surface-2` background with a `--text-muted` icon.
  - No `--primary-glow` in the app: the focus ring is a plain `2px solid var(--primary)`. The token stays for the site (hero glow).
- Alternatives: palette B (pure neutral greys; not chosen); keeping the green-tinted neutrals (rejected: eye strain).
- Consequences: Measured contrast (WCAG): `--text` 12.8–15.9:1 and `--text-muted` 5.9–7.4:1 on all backgrounds (AA). `--text-subtle` is 3.1–3.9:1, below AA for body text, so it must stay limited to disabled text and decorative icons (≥ 3:1 non-text minimum); the web app currently uses it only for icons. The design-tokens test checks the new values.

## ADR-039: Community edition allows one cluster or Docker fleet from the start

- Date: 2026-10-31 · Status: superseded by ADR-151 (2026-11-10)
- Context: SPEC §3.2 limits Community to one cluster / Docker fleet, and SPEC §3.1 says nothing that was ever free becomes paid. Allowing several clusters now and limiting later would take something away.
- Decision: `POST /clusters` returns 409 with problem type `urn:watchlog:problem:cluster-limit` when an org on plan `community` already has a cluster. A Docker fleet holds any number of hosts, so self-hosters add hosts to the existing fleet. Other plans have no cluster limit until plan limits arrive in Phase 5.
- Alternatives: no limit until Phase 5 (rejected: would later remove a free capability); 402 (rejected: Community has nothing to pay for).
- Consequences: The UI explains the limit and points to the existing fleet's install command.

## ADR-040: Token rotation by issuing an additional token

- Date: 2026-10-31 · Status: accepted
- Context: SPEC §8.1 lists `POST /clusters/:id/tokens` (rotate) and `DELETE …/tokens/:tid` (revoke). Revoking the old token at the moment a new one is issued would cut off every running agent until it is reconfigured.
- Decision: `POST /clusters/:id/tokens` issues an additional active token (value returned once with the install command); old tokens stay valid until revoked with `DELETE`. At most 5 active tokens per cluster (409, `urn:watchlog:problem:token-limit`). Revoking is idempotent.
- Alternatives: rotate = replace (rejected: downtime); unlimited tokens (rejected: forgotten credentials pile up).
- Consequences: Rotation is three steps (issue, update agents, revoke), explained in the UI.

## ADR-041: Typed RFC 9457 problems for errors clients branch on

- Date: 2026-10-31 · Status: accepted
- Context: Several conflicts share status 409 (cluster limit, duplicate name, token limit), and the web app must show translated messages without parsing English `detail` text.
- Decision: Problems the client must distinguish carry a `type` URN (`urn:watchlog:problem:cluster-limit`, `…:name-taken`, `…:token-limit`); all others keep `about:blank`. New types are added to `ProblemType` in the backend and mirrored in the web client.
- Alternatives: custom error codes in an extension member (rejected: RFC 9457 `type` exists for this); parsing `detail` (rejected: brittle, not localisable).
- Consequences: `detail` stays human-readable English for API users and logs.

## ADR-042: 401, 403, 404 and 405 pause the sender instead of dropping batches

- Date: 2026-10-31 · Status: accepted (approved 2026-10-31)
- Context: ADR-022 drops batches on "any other 4xx" so a poison batch cannot block the queue. Running the agent in the test VM against a backend without the ingest route returned 404, and the agent dropped every batch. A 404 (or 403/405) means the endpoint or token is wrong or the backend is older, not that the batch is bad; dropping turns a misconfiguration into silent data loss.
- Decision: The sender treats 401, 403, 404 and 405 as configuration problems: keep the batch, log a clear message naming `WATCHLOG_TOKEN` or `WATCHLOG_ENDPOINT`, and retry after 5 minutes (the buffer's 15 min / 200 MB limits still apply). 400, 402, 409, 413, 415, 422 and other 4xx remain poison batches and are dropped and counted. Network errors, 408, 429 and 5xx retry with backoff, as before.
- Alternatives: drop on 404 (rejected: data loss on misrouted proxies); retry 404 with normal backoff (rejected: floods the log and the server while misconfigured).
- Consequences: The self-metric outcome label is `paused` instead of `unauthorized`.

## ADR-043: No image publishing until the Phase 4 open-source launch

- Date: 2026-10-31 · Status: accepted
- Context: ADR-014 names `ghcr.io/watchlog-light/{agent,backend,web}` and defers pushing. Community installs currently build images from source with `compose.build.yaml`, and Phase 2 needs agent images inside kind clusters.
- Decision: Nothing is pushed to GHCR (or any registry) until the **Phase 4 open-source launch**, and then only with cosign signing (SPEC §14). Until then CI builds images without pushing, Community installs use `compose.build.yaml`, and Phase 2 kind tests use locally built images loaded with `kind load docker-image`.
- Alternatives: publish unsigned images now (rejected: a private repository with public images, and no signing); a private registry for tests (rejected: credentials in CI for no gain over `kind load`).
- Consequences: Test manifests and Helm values reference local tags with `imagePullPolicy: IfNotPresent` (or `Never`). Publishing is a Phase 4 task together with the signing workflow.

## ADR-044: CI runs on push to main, except docs-only changes (amends ADR-018)

- Date: 2026-10-31 · Status: accepted
- Context: ADR-018 kept every workflow manual until the owner approved triggers. Phase 1 is complete and CI has been green; the owner approved automatic runs.
- Decision: The CI workflow runs on **push to `main`** and on `workflow_dispatch`. Pushes that change only `docs/**` or `**/*.md` are skipped (`paths-ignore`). The fresh-runner acceptance job stays **manual only** (`if: github.event_name == 'workflow_dispatch'`), because it builds all images and takes several minutes. No workflow pushes images (ADR-043).
- Alternatives: also run on pull requests (not requested yet; work lands on `main` directly); run acceptance on every push (rejected: slow, and it changes rarely).
- Consequences: Commits that touch both code and docs still run CI. Acceptance #1 is re-run by hand before releases and when the install path changes.

## ADR-045: VictoriaMetrics search latency offset of 5 s

- Date: 2026-10-31 · Status: accepted
- Context: VictoriaMetrics hides the last 30 s of data from queries by default (`-search.latencyOffset`), so a new agent's first samples stayed invisible and acceptance #1 took 46 s of its 60 s budget.
- Decision: The Community and dev compose files start VictoriaMetrics with **`-search.latencyOffset=5s`**. Agents push every 15 s, so samples arriving later than 5 s are rare.
- Alternatives: keep 30 s (rejected: slow first impression, little margin on the 60 s target); 0 s (rejected: partially written intervals make the newest point jump).
- Consequences: Time to first metric on the fresh VM went from 46 s to 20 s. A sample that arrives more than 5 s late can be missing from a query issued in that window, then appears on the next refresh. The Cloud deployment (Phase 5) uses the same value unless measured otherwise.

## ADR-046: Page loading states and list filters in the web app

- Date: 2026-10-31 · Status: accepted
- Context: Each page handled loading on its own (a "…" in charts, nothing elsewhere), errors without a way to retry, and data that blinked on every poll. The Docker lists needed search.
- Decision: Pages load through `useLoader`: a skeleton (the `Skeleton*` components in `web/src/components/ui`) appears only when the first load takes longer than **150 ms** (`useDelayedFlag`); refetches keep the data visible with `LoadingIndicator`; failures show `ErrorState` with Retry, full-size without data and as an inline banner above stale data. Loading, empty and error never share a state. Where content below is already on screen (charts under a detail header), the skeleton's space is reserved invisibly from the start so nothing moves. List filters are client-side and live in the URL query (`?q=&status=`) via `useListFilter`, debounced 150 ms; one page-level search box covers the page's lists, `/` focuses it.
- Alternatives: spinners (rejected: layout jumps and no sense of the page's shape); skeletons without a delay (rejected: flicker on fast local responses); server-side search (rejected for now: Docker lists are small and already loaded).
- Consequences: New pages use `useLoader` and the skeleton components instead of their own flags. Skeletons mirror the real markup (same classes, `1lh` lines), so a layout change must update both. Lists over a few thousand rows would need server-side filtering.

## ADR-047: Container health and exit details, with redaction and an output opt-out

- Date: 2026-10-31 · Status: accepted
- Context: The container page showed "Unhealthy" or "Exited" without a reason. The reason is in the inspect response the agent already reads: `State.Health` (status, failing streak, the last five probes with output) and `Config.Healthcheck`, plus `State.Error`, `FinishedAt` and `Restarting`. Probe output and check commands are written by image authors and can contain credentials. Measured on the Lima VM (Docker 29.9.2): `health_status` events fire only on transitions, not on every probe; Docker can miss an OOM kill that happens within milliseconds of start (exit 137, `OOMKilled=false`, no `oom` event, while the kernel log shows the kill).
- Decision: The agent decodes those fields (never `Config.Env`, `Config.Cmd`, `Path` or `Args`) and sends them in the inventory as `health_detail` (status, failing streak, last 5 probes, check with daemon defaults applied), `error`, `finished_at` and `restarting`. Probe output, the check command and `State.Error` are redacted (`agent/internal/redact`), folded to one line and truncated to 512 bytes; `WATCHLOG_HEALTH_OUTPUT=false` omits probe output entirely. A `die`, `oom` or `health_status` event re-inspects that container and posts an inventory **delta** (`kind: "delta"`, only the changed containers) after a 1 s coalescing wait; unhealthy containers are re-inspected every minute instead of every 5. The backend keeps the time the health status last changed.
- Alternatives: send raw output and redact in the backend (rejected: secrets would leave the host); never send output (rejected: the output is usually the reason, e.g. "Connection refused"); subscribe to `exec_*` events for per-probe updates (rejected: they fire every interval and contain the full command).
- Consequences: Redaction is pattern-based; the opt-out exists for hosts where that is not enough. The UI must not rely on the OOM flag alone: exit 137 is shown as "killed (SIGKILL)", with out-of-memory as a likely cause when a memory limit is set. While a container is unhealthy, its probe log changes the inventory hash, so the snapshot is re-sent at most once a minute.

## ADR-048: Two binaries and images: agent and cluster-agent (amends SPEC §6.2)

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D1)
- Context: SPEC §6.2 asks for one binary with three modes. Measured with client-go v0.37.2: the stripped agent grows from 7.1 MB to 28.5 MB (amd64), and a binary that merely links client-go idles at 18.5 MB RSS instead of 7.2 MB, because package `init()` registers every API type. Node agents would pay this on every node without using it.
- Decision: One Go module, two binaries and two images: `agent` (`--mode=node|docker`, no client-go) and `cluster-agent` (client-go). Shared packages (sender, buffer, remote_write, metrics) stay common. `agent --mode=cluster` exits with a message pointing to the cluster-agent image.
- Alternatives: One binary (rejected: +11 MB RSS on every node, and eBPF later would push the image past 40 MB); an own list/watch client without client-go (rejected: re-implements reflector, relist and leader election semantics).
- Consequences: Helm references two images; CI builds both. Node agent RSS keeps the Phase 1 profile.

## ADR-049: Container-to-pod mapping without the CRI socket or nodes/proxy (amends SPEC §6.3, §6.6)

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D2)
- Context: SPEC §6.3 maps containers to pods through the CRI socket, §6.6 grants `nodes/proxy` for the kubelet. The CRI API is read-write (create, exec, remove containers); `nodes/proxy` GET is known to allow command execution through the kubelet's websocket exec path. The cluster-agent already resolves owners to workloads.
- Decision: The node agent reads pod UID and container ID from cgroup paths (ADR-050) and gets namespace, pod, container and workload names from a map the cluster-agent serves (ADR-066). It calls the kubelet only for `/stats/summary` (`nodes/stats`). Node-level metrics never depend on the cluster-agent: host series are always sent. The node agent keeps the last map on disk (emptyDir) and uses it across restarts and cluster-agent outages. Series of containers not yet in the map are held up to 60 s, then dropped and counted in `watchlog_agent_unmapped_containers_total`. Pod UIDs and container IDs are never labels.
- Alternatives: CRI socket (rejected: write access to the runtime); kubelet `/pods` via `nodes/proxy` (rejected: exec risk); node agents watching the API server (rejected: SPEC §6.4/§6.5, API server load at scale).
- Consequences: A new pod's container series can start up to one map refresh late; the 60 s hold covers normal scheduling.
- Measured (slice 1): sandbox cgroups (ADR-050) are recognised on the node and never count as unmapped. Static pods are mapped by their config hash, so the pod map also indexes mirror pods by `kubernetes.io/config.mirror`.
- Implemented (slice 4): `watchlog_agent_unmapped_containers_total` counts containers and pods (kubelet summary series) given up after the hold, plus cgroups of uncaptured layouts. Held samples keep their own timestamps. Measured on kind without `hostPID`: `cgroup.procs` of other pods lists no PIDs in the agent's PID namespace, so the `pause` check cannot run; a container cgroup whose pod is in the map but whose ID is still absent from a map fetched ≥ 10 s after the cgroup appeared is treated as the sandbox (no metrics, not counted). Live result: unmapped 0 on all three nodes, container series per node equal to the API server's running containers.
- Measured (slice 9): an OOM-killed container in a crash loop lives about 4 s and its cgroup is gone before the pod map names it; held keys of vanished cgroups now wait out the 60 s hold and are released when the map lists the ID among the pod's last-terminated containers (before, the OOM-looping pod had no memory series). With a 15 s scrape such a container yields about one sample per run.

## ADR-050: Kubernetes cgroup layouts from captured fixtures

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D3)
- Context: Container runtimes and cgroup drivers name pod and container cgroups differently, and SPEC §6.1 requires containerd, CRI-O and Docker Engine.
- Decision: The node agent supports the systemd driver (`kubepods.slice/kubepods-<qos>.slice/kubepods-<qos>-pod<uid>.slice/<runtime>-<id>.scope`), the cgroupfs driver (`kubepods/<qos>/pod<uid>/<id>`), cgroup v2 and v1, and kind's nesting under `kubelet.slice`. Patterns are derived only from trees captured on kind, k3s, k3s on cgroup v1, k3s with Docker Engine and kubeadm with CRI-O, with pod JSON as ground truth.
- Alternatives: Patterns from documentation (rejected: never infer shapes, CLAUDE.md).
- Consequences: A new runtime or driver needs a captured fixture before support.
- Measured (slice 1, 2026-10-31; fixtures in `agent/internal/collectors/containers/testdata/k8s/`): kind 0.33 / k8s 1.37 (containerd, systemd driver, cgroup v2, nested as `kubelet.slice/kubelet-kubepods.slice/…`), k3s 1.36.5 (containerd, systemd, v2), k3s on cgroup v1 (containerd, systemd), k3s with Docker 29.9.2 (cri-dockerd, **cgroupfs** driver, v1: `kubepods/<qos>/pod<uid>/<id>`), kubeadm 1.36 with CRI-O 1.36.7 (systemd, v2). Findings: (1) pods without a QoS slice are Guaranteed; (2) systemd slice names write the pod UID with `_`; (3) **static pods** use the kubelet's 32-hex config hash instead of the UID — the API shows it as the mirror pod's annotation `kubernetes.io/config.mirror`; (4) each pod also has a **sandbox** cgroup with an ID absent from the pod status: containerd and Docker run `pause` in it, CRI-O 1.36 leaves it without processes (`crio-<id>`, no `.scope`); (5) CRI-O puts container processes one level down (`crio-<id>.scope/container`), usage is read at the `.scope`; (6) an uninstalled runtime can leave an empty `kubepods.slice` next to the active `kubepods` tree. Not captured: Docker or containerd with cgroupfs on v2, CRI-O with cgroupfs.

## ADR-051: Kubelet TLS: auto, verify or skip

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D4)
- Context: The node agent reads `https://$HOST_IP:10250/stats/summary`. Many clusters (kind, kubeadm) serve the kubelet with self-signed certificates, so verification-only would fail there and delay the first metrics.
- Decision: Helm value `kubelet.tls: auto|verify|skip`, default `auto`: try a verified connection against the cluster CA first; only if verification fails, connect without verification. The heartbeat reports `capabilities.kubelet_tls: verified|unverified`, and the UI shows a warning badge on the node with how to fix it (serving certificates signed by the cluster CA, e.g. `serverTLSBootstrap`). `verify` never falls back; `skip` never verifies. The ServiceAccount token is only sent to the node's own kubelet at `status.hostIP`. Measured per cluster: see the slice 1 measurements below.
- Alternatives: Verify only (rejected: breaks kind/kubeadm, hurts time to first metric); skip by default (rejected: silent).
- Consequences: Slice 1 measurements fill in which test clusters verify cleanly.
- Measured (slice 1, `deploy/test/k8s/kubelet-tls-probe.yaml`: a pod calling `https://$HOST_IP:10250/stats/summary` with its ServiceAccount CA): **kind 1.37 — fails** (self-signed kubelet serving certificate); **kubeadm 1.36 + CRI-O — fails** (self-signed); **k3s 1.36.5 — verifies** (kubelet serving certificate signed by the cluster CA), also with cgroup v1 and with Docker. So `auto` falls back on kind and kubeadm defaults and verifies on k3s.

## ADR-052: Phase 2 informers

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D5)
- Context: SPEC §6.5 lists informers including Services, Endpoints/EndpointSlices, Ingresses and PVs, which only the service map (Phase 4) needs.
- Decision: Phase 2 cluster-agent informers: Nodes, Namespaces, Pods, Deployments, ReplicaSets (owner resolution only, not sent), StatefulSets, DaemonSets, Jobs, CronJobs, HPAs (`autoscaling/v2`), PVCs, Events (`events.k8s.io/v1`). The others arrive with Phase 4.
- Alternatives: All of SPEC §6.5 now (rejected: memory and RBAC for unused data).
- Consequences: SPEC §6.5 notes the Phase 4 additions.

## ADR-053: Object trimming with SetTransform

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D6)
- Context: Informer caches hold full objects; pod specs carry env, commands and args that can contain credentials (Phase 1 health checks did), and nodes carry long image lists.
- Decision: A `SetTransform` drops `managedFields`, keeps annotations only from an allow-list (`deployment.kubernetes.io/revision`, `kubernetes.io/change-cause`, `kubernetes.io/config.mirror`), caps labels (64 per object, values ≤ 256 characters), removes container `env`, `envFrom`, `command`, `args`, probe and lifecycle `exec` commands and volume sources other than PVC claim names, and node `status.images`. There are no Secret or ConfigMap informers.
- Alternatives: Trimming only when sending (rejected: secrets would still sit in memory; larger cache).
- Consequences: The UI cannot show commands or env; that is intended.
- Amended (slice 1): the allow-list also keeps `kubernetes.io/config.mirror`; static pods are found on the node by this hash (ADR-050).

## ADR-054: Cluster-agent leader election

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D7)
- Context: Two cluster-agent pods (rollouts, misconfigured replicas) must not both send.
- Decision: client-go leader election with a Lease in the release namespace (Role: `get/create/update` on `leases` in that namespace only); 1 replica by default.
- Alternatives: No election (rejected: double sending during rollouts).
- Consequences: Failover takes up to the lease duration (15 s).
- Measured (slice 4): only the leader serves the pod map and turns ready, so the single-replica Deployment must use `strategy: Recreate`; a rolling update waited forever for the follower to become ready. The Helm chart (slice 5) must do the same.

## ADR-055: Kubernetes objects over /ingest/v1/objects

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D8)
- Context: The objects endpoint and table hold Docker inventory (ADR-029). Kubernetes snapshots at 15k pods exceed the 16 MiB decoded limit in one request.
- Decision: `/ingest/v1/objects` accepts `source: "kubernetes"`: `{kind: snapshot|delta, snapshot_id, final, objects:[{kind, uid, namespace, name, node, spec, status, deleted}]}`. Snapshots (on start and every 10 min) are chunked at ≤ 2,000 objects; the final chunk marks objects of the snapshot's kinds not seen in it deleted. Deltas are batched every 5 s. Rows go into the existing `objects` table (uid = `metadata.uid`, node = `spec.nodeName` or the node's name).
- Alternatives: A separate endpoint and table (rejected: duplicates the Phase 1 path).
- Consequences: A sweep column (snapshot id or last-seen time) is added by migration in slice 2.

## ADR-056: Kubernetes state metrics; requests and limits stay on objects

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D9)
- Context: SPEC §6.5 asks for kube-state style metrics; at 15k pods every per-container series multiplies.
- Decision: Series `watchlog_kube_`: `pod_status_phase` (current phase only), `pod_info{node,workload_kind,workload,qos_class}`, `pod_container_restarts_total`, `pod_container_status_waiting_reason` (while waiting), `pod_container_last_termination_reason` and `_exit_code`, `deployment_replicas`, `statefulset_replicas`, `daemonset_replicas{state}`, `job_status{state}`, `hpa_replicas{state}`, `node_condition{condition,status}`, `node_status_allocatable` and `node_status_capacity{resource}`, `node_info{…versions}`, `pvc_capacity_bytes`. Labels `namespace, pod, container, node, workload_kind, workload`; never UIDs or IPs. Requests and limits are stored on the objects, not as series; charts show usage vs the current requests as a flat line. Cluster-agent series cap 150,000 (node > workload > pod > container), drops counted.
- Alternatives: Requests/limits as series (rejected: ~60k static series at 15k pods).
- Consequences: A change of requests over time shows as a change marker (rollout), not as a stepped line.
- Measured (slice 3): 15,008 Running pods (kwok, 500 nodes, 1,505 Deployments) → **74,079** `watchlog_kube_*` series (≈ 4.9 per pod; largest: container restarts 30,009, pod phase 15,008, pod info 15,008), none dropped. The runner splits each scrape into remote_write requests of ≤ 20,000 series; at start the snapshot chunks plus metric batches exceed the per-agent burst (20) and two requests got 429 and were retried from the buffer, steady state stays below 1 request/s.

## ADR-057: Agent and cluster-agent image budgets

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D10)
- Context: SPEC §6.1: image ≤ 40 MB. Measured: agent 7.1 MB, cluster-agent ≈ 29 MB (amd64, stripped).
- Decision: Both images FROM scratch (ADR-020), amd64 and arm64, each ≤ 40 MB; CI reports sizes.
- Alternatives: —
- Consequences: eBPF (Phase 4) only grows the agent image.

## ADR-058: Cluster-agent memory target and test

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D11)
- Context: No SPEC budget exists for the cluster-agent; caches grow with cluster size.
- Decision: Estimate 150–250 MB at 500 nodes / 15k pods with trimmed objects; Helm default request 128Mi, limit 512Mi. Verified in slice 2 by a heap benchmark (500 nodes, 15k pods built from captured fixtures) and by kwok on kind (`registry.k8s.io/kwok`, reachable).
- Alternatives: —
- Consequences: Defaults are revised with the measurements.
- Measured (slice 2, 2026-10-31): trimmed informer caches for 500 nodes, 1,500 Deployments with 4,500 ReplicaSets and 15,000 pods (cloned from kind objects) retain **118 MiB** (`agent/internal/k8s/memory_test.go`). Against a real API server (k3s 1.36.5 + kwok 0.7.0: 500 fake nodes, 15,000 Running pods, 17,071 sent objects; `deploy/test/k8s/kwok-scale.py`): caches synced in 1.7 s, snapshot delivered in 9 chunks 2 s later; Go heap peak 202 MB during the initial list, live heap after sync **132 MB** (gctrace; the agent ran on the Mac against the VM's API server because the VM's memory was taken by k3s, macOS max RSS 254 MB). The 128Mi request / 512Mi limit defaults stand; slice 5 should also set `GOMEMLIMIT` below the limit.

## ADR-059: Own Helm charts, official images, no Bitnami

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D12)
- Context: SPEC §5.3 needs `watchlog` (full) and `watchlog-agent` charts; the owner rules out Bitnami.
- Decision: `deploy/helm/watchlog-agent` (DaemonSet, cluster-agent, RBAC) and `deploy/helm/watchlog` (backend, web, migrate Job, VictoriaMetrics and PostgreSQL StatefulSets with `victoriametrics/victoria-metrics` and `postgres:16-alpine`, `watchlog-agent` as a `file://` dependency). Chart `apiVersion: v2` (Helm 3 and 4). Our images keep `ghcr.io/watchlog-light/*` names and are loaded locally in tests (ADR-043).
- Alternatives: Bitnami subcharts (rejected by the owner).
- Consequences: We maintain the StatefulSet templates.

## ADR-060: RBAC and PodSecurity for Kubernetes

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D13)
- Context: SPEC §6.6 grants `nodes/proxy` and eBPF capabilities; Phase 2 needs neither.
- Decision: cluster-agent ClusterRole: `get/list/watch` on the ADR-052 resources and `create` on `tokenreviews` (ADR-066). Node agent ClusterRole: `get` on `nodes/stats`. No Secrets, ConfigMaps or `nodes/proxy`. Node agent pod: `hostNetwork: false`, `hostPID` only if measured necessary, uid 65532, read-only root filesystem, all capabilities dropped and none added (eBPF in Phase 4), seccomp `RuntimeDefault`, `/proc` and `/sys` as read-only hostPath. Namespace labels `pod-security.kubernetes.io/enforce: privileged` (baseline forbids hostPath), `audit` and `warn: baseline`. docs/security.md documents each item.
- Alternatives: Baseline enforcement (rejected: hostPath is required for host metrics).
- Consequences: Other workloads in the release namespace are not protected by PodSecurity; the chart creates its own namespace.
- Measured (slice 4, kind 1.37): the node agent works with `hostPID: false` (sandboxes recognised through the pod map, ADR-049), no capabilities, uid 65532 and a read-only root filesystem; `hostPID` is not needed in Phase 2. The cluster-agent runs under the `restricted` profile's settings.

## ADR-061: Kubernetes events storage and change markers

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D14)
- Context: SPEC §4.6: store all events for the retention period, de-duplicated by involved object and reason; change markers on charts.
- Decision: `k8s_events` range-partitioned by day; unique `(cluster_id, day, involved_uid, reason)`; an upsert bumps `count`, `last_ts` and `message`. A backend job drops partitions past retention (15 d Community) and creates three days ahead. Change markers are derived in the backend from object changes: template revision → rollout, container image → image, replicas or HPA desired replicas → scale, node added or removed → node.
- Alternatives: Markers computed in the agent (rejected: logic in every agent version).
- Consequences: An event recurring over midnight gets one row per day.
- Implemented (slice 3): a row is `(cluster_id, day, involved_key, reason)` with `day` = UTC date of the event's last occurrence; `involved_key` is the involved object's uid (or kind/namespace/name). `event_counts` holds the latest count per Kubernetes Event object and `count` is their sum, so re-sending events after a restart is idempotent; `count` is the cumulative count Kubernetes reports, not a per-day count. Events past retention are skipped, future-dated ones land on today. The table has no `id` column (a partitioned table's key must contain the partition column). Change markers are derived for Deployments, StatefulSets, DaemonSets and Nodes, from deltas and later snapshots alike; HPA-driven scaling shows as the workload's `scale` marker (no separate HPA marker). Measured on kind: image, rollout and scale markers 5 s after `kubectl set image` / `scale`.

## ADR-062: Label names for Kubernetes series

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D15)
- Context: SPEC §6.3 labels Kubernetes series with `node`; Docker series use `host` (Phase 1).
- Decision: Kubernetes series use `node`, Docker keeps `host`; the query catalog selects the label by cluster kind.
- Alternatives: Renaming Docker's label (rejected: breaks Phase 1 data).
- Consequences: Catalog entries carry the machine label per kind.

## ADR-063: Test clusters for Phase 2

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D16)
- Context: Measured on 2026-10-31: registry.k8s.io, Docker Hub (kindest/node v1.37.0, rancher images), get.k3s.io, update.k3s.io (stable v1.36.5+k3s1), GitHub release assets, quay.io, ghcr.io and gcr.io are reachable from the owner's network (gcr.io was 403 earlier). The Mac has 18 GiB RAM and 31 GiB free disk.
- Decision: kind 0.33 (Homebrew) with `kindest/node:v1.37.0`, one control plane and two workers on Docker Desktop; k3s v1.36.5 on two Lima VMs (server and agent); k3s on `watchlog-cgv1` for cgroup v1 (an older k3s if the kubelet refuses v1); a temporary kubeadm + CRI-O VM only for fixtures. `watchlog-fresh` is stopped while the k3s VMs run. If a registry gets blocked: pre-pull plus `kind load` / `k3s ctr images import`, k3s air-gap tarballs.
- Alternatives: minikube (rejected: its base image comes from gcr.io).
- Consequences: Scripts live in `deploy/test/k8s` and `deploy/test/lima`.
- Measured (slice 1): Lima `vzNAT` reached the VMs from the Mac but **not VM to VM** (macOS vmnet isolation); the k3s VMs use Lima `user-v2` instead (no root needed) and the Mac reaches the API server through Lima's forward of 6443. The 1.36 kubelet **refuses cgroup v1** ("configured to not run on a host using cgroup v1") unless started with `--kubelet-arg=fail-cgroupv1=false`. The `pkgs.k8s.io` CDN path for CRI-O returned **403** from the owner's network while the Kubernetes core path worked; CRI-O packages come from `download.opensuse.org`, and the package ships its bridge CNI config disabled.

## ADR-064: A real multi-node cluster for acceptance

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D17)
- Context: SPEC §13 Phase 2 accepts on one real multi-node cluster; the owner has none yet.
- Decision: Any provider with three VMs, or an existing three-node cluster the owner gets access to; the owner chooses (pending review). Only the final acceptance run depends on it.
- Alternatives: —
- Consequences: Phase 2 can complete everything else first.
- Deferred 2026-11-01 by the owner: the real multi-node run moves to before the Phase 4 launch; Phase 2 is complete without it.

## ADR-065: Kubernetes e2e test on kind in CI

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D18)
- Context: SPEC §13: the e2e test on kind runs in CI; ADR-043 forbids pushing images.
- Decision: Job `e2e-kind` in `ci.yml`, run only on `workflow_dispatch`: build the images, `kind load` them, `helm install`, run `deploy/test/k8s/e2e.sh` (CrashLoopBackOff and OOMKilled within 30 s, P0 endpoints).
- Alternatives: Running on every push (rejected: slow, like the acceptance job).
- Consequences: Triggered by hand before releases. Shipped as `deploy/test/k8s/e2e.sh` + `acceptance.py` (slice 9); a fresh kind install took 3 min to a 26/26 result locally.

## ADR-066: Node-scoped pod map served by the cluster-agent, authenticated by TokenReview

- Date: 2026-10-31 · Status: accepted (Phase 2 plan, D2)
- Context: ADR-049 has node agents fetch names from the cluster-agent instead of the API server. The endpoint must only answer node agents, and each node only about its own pods.
- Decision: The cluster-agent serves `GET /v1/podmap` over HTTPS inside the cluster; the chart generates a CA and a server certificate at install (kept on upgrade), mounts the key only into the cluster-agent and the CA only into node agents (mounted by the kubelet, so neither agent needs Secret RBAC). Never plain HTTP: the request carries a ServiceAccount token. Node agents send their projected ServiceAccount token (audience `watchlog-cluster-agent`); the cluster-agent validates it with a TokenReview (needs `create` on `tokenreviews`), requires the node agent's ServiceAccount, reads the bound pod name and UID from the review's `extra` and serves only the pods on that pod's node (from its informer cache). Results are cached per token for up to 5 minutes to protect the API server.
- Alternatives: Shared static secret (rejected: one leak serves every node's data); NetworkPolicy only (rejected: not enforced by every CNI, no identity); node agents reading the API server (rejected: ADR-049).
- Consequences: Works on Kubernetes 1.26+ (pod-bound tokens); docs/security.md lists the TokenReview permission.
- Measured (slice 4, kind 1.37): TokenReview of the projected token (audience `watchlog-cluster-agent`) authenticates the node agents; the pod map reached all three nodes over HTTPS with a test CA (`deploy/test/k8s/agents-up.sh`); unknown tokens get 401, other ServiceAccounts 403, reviews are cached.

## ADR-067: Ingest bucket for the cluster-agent (amends ADR-027)

- Date: 2026-10-31 · Status: accepted (requested by the owner, overnight run 2)
- Context: The per-agent bucket (1 req/s, burst 20) is sized for node agents. At 15,000 pods the cluster-agent sends ~25 requests at once on start (9 snapshot chunks, ~4 state metric batches, event batches, the heartbeat); two got 429 in the slice 3 kwok run.
- Decision: Requests with `X-WatchLog-Agent: cluster-agent` use their own bucket of **5 req/s sustained, burst 100**; node agents keep 1 req/s / 20. The per-cluster ceiling (250 req/s, burst 500) still applies, so a client claiming the name cannot exceed it.
- Alternatives: a larger per-agent bucket for everyone (rejected: loosens the limit for every node); pacing the cluster-agent's start (rejected: delays the first snapshot).
- Consequences: Measured with k3s + kwok, 15,000 Running pods, 17,071 objects: **0 responses with 429** among 72 requests in the first 75 s (before: 2). Steady state stays below 1 request/s.

## ADR-068: Cluster-agent standbys are ready; RollingUpdate (amends ADR-054)

- Date: 2026-10-31 · Status: accepted (requested by the owner, overnight run 2)
- Context: Slice 4 tied readiness to leadership (only the leader started its informers and the pod map), which forced `strategy: Recreate`.
- Decision: Every replica starts its informers and serves the pod map once its caches are synced, so a synced standby is ready; only the Lease holder ships objects, events and state metrics. The leader releases the Lease on SIGTERM (`ReleaseOnCancel`), and the Helm chart uses `RollingUpdate` (maxSurge 1, maxUnavailable 0).
- Alternatives: Recreate (kept as the fallback if the handover misbehaves); standbys answering 503 for the pod map (rejected: node agents would hit them through the Service).
- Consequences: A standby holds a second informer cache while it exists (only during rollouts with one replica). Measured (slice 5, kind 1.37, `helm upgrade` changing the cluster-agent's pod template, 4 runs): the Lease was released on SIGTERM and taken by the new pod after **2.3, 2.7, 2.7 and 2.9 s** (bounded by the 2 s retry period); the new leader sent its snapshot in the same second; node agents logged no pod map errors (a ready replica was behind the Service throughout). Recreate is not needed.

## ADR-069: The watchlog chart registers its own cluster

- Date: 2026-10-31 · Status: accepted 2026-11-01 with one change (below)
- Context: `helm install watchlog` installs the server and the agents in one step, but agents need a cluster token, and tokens are issued by an organisation that exists only after the setup screen (ADR-030).
- Decision: The chart generates a token (`wl_ct_` + 43 random characters, Secret `<release>-cluster-token`, kept on upgrades via `lookup`) and passes it to the backend as `WATCHLOG_BOOTSTRAP_CLUSTER_TOKEN` (name `WATCHLOG_BOOTSTRAP_CLUSTER_NAME`, default `kubernetes`). On start and right after setup completes, the backend creates that Kubernetes cluster in the first organisation and stores the token's hash, unless the token already verifies. The agents read the same Secret (`existingSecret`) and push to the backend Service; they retry until setup is done. `POST /clusters` with kind `kubernetes` returns a `helm install watchlog-agent …` command for other clusters.
- Alternatives: asking the user to create a cluster in Settings and `helm upgrade` with the token (rejected: two steps and a broken first install); a token without an organisation (rejected: breaks ADR-030 scoping).
- Change on acceptance: deleting the bootstrap cluster in Settings is final. Deleting any cluster keeps its token hashes in `retired_cluster_tokens`; the bootstrap does nothing for a retired hash or for a token the user revoked, so a restart with the same environment neither recreates the cluster nor re-enables the token (tests in `backend/test/cluster-bootstrap.test.ts`).
- Consequences: To connect the cluster again after deleting it, create a new cluster in Settings (or change the chart's token). The token never leaves the cluster except as a hash in PostgreSQL.

## ADR-070: Helm chart shape

- Date: 2026-10-31 · Status: accepted 2026-11-01 with one change (below)
- Context: ADR-059 fixed the two charts and official images; the details were open.
- Decision: (1) Migrations run as an init container of the backend (forward-only, idempotent; retried with backoff until PostgreSQL is up) instead of a hook Job, which would run before PostgreSQL exists on a first install. (2) PostgreSQL and VictoriaMetrics are single-replica StatefulSets with PVCs; the PostgreSQL password is generated once. (3) The chart does not label its namespace for PodSecurity; NOTES prints the command (docs/security.md). (4) The pod map certificate is generated by the chart (`genCA`/`genSignedCert`, 10 years, kept on upgrades), not by cert-manager. (5) Resource names: `<release>-…` in the server chart; the agent chart is `watchlog-agent` inside it (`fullnameOverride`). (6) Charts are installed from a repository checkout until images and charts are published (ADR-043).
- Alternatives: a migrate Job with `helm.sh/hook: post-install` (rejected: the backend would start before it and `--wait` would deadlock); cert-manager (rejected: an extra dependency for one internal certificate).
- Consequences: Upgrading the backend image migrates on the first new pod. Rotating the pod map certificate means deleting the Secret and upgrading.
- Change on acceptance: the Kubernetes install command shown in Settings creates the namespace and labels it itself (`kubectl create namespace watchlog && kubectl label namespace watchlog pod-security.kubernetes.io/enforce=privileged && helm install …`), so it works on clusters that enforce PodSecurity; the chart's NOTES keep the hint for installs from the chart alone.

## ADR-071: Kubernetes read API semantics

- Date: 2026-10-31 · Status: accepted 2026-11-01
- Context: SPEC §4.1 computes the health banner from firing alerts, which arrive in Phase 3; §4.1–§4.3 name tiles and columns without fixing their sources.
- Decision: (1) Until alerting exists, health is **critical** when the needs-attention list has a critical item (NotReady node, CrashLoopBackOff pod) and **degraded** with any warning (OOMKilled within the last hour, image pull failure, pod pending > 5 min, PVC > 85 %); `firingAlerts` is null. Phase 3 replaces this with alerts. (2) Overview usage without a namespace filter is the nodes' usage (`node.cpu.usage`, `node.memory.used`, system processes included); with a filter it is the selected namespaces' containers. Requests come from running pods' container specs; allocatable from the nodes. (3) Workload requests and limits are the pod template's (one replica), for the flat request line (ADR-056); pods are attributed to workloads by the cluster-agent's resolution (a CronJob's pods belong to the CronJob, not the Job). (4) A node's disk is `/`, else `/var`, else the fullest mount (kind nodes have no root filesystem series). (5) Events are paged newest first with an opaque cursor over (last_ts, involved_key, reason); markers are capped at 1,000 per request with `truncated`. (6) Namespace filters are comma-separated query parameters and become an escaped regex alternation in MetricsQL.
- Alternatives: a banner that says "no alerts yet" until Phase 3 (rejected: the first screen would answer nothing); usage as the sum of container series only (rejected: hides node-level pressure from system daemons).
- Consequences: On kind all nodes share the VM's /proc, so node CPU and memory are the VM's and identical across nodes (measured); real clusters are unaffected.
- Amended in slice 9 (measured in the acceptance runs): Kubernetes shows CrashLoopBackOff only while the container waits, so a container with three or more restarts whose last run failed within ten minutes also counts as crash-looping (the test pod otherwise flapped out of the list). `node.condition` counts conditions without a True series as 0 (only the current status has a series).

## ADR-072: Two alert rule kinds and the default rule mapping (Phase 3 D1)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Context: SPEC §4.7 lists 14 default rules. Some are Kubernetes or Docker state, others are usage thresholds.
- Decision: _State rules_ are evaluated from PostgreSQL (objects, heartbeats). _Metric rules_ run a query catalog expression as an instant query, isolated by `extra_label=cluster_id` (ADR-026). Mapping:
  - State: CrashLoopBackOff for 2 min (the ADR-071 crash-loop predicate); OOMKilled (a termination with reason OOMKilled in the last 10 min); Pending for 5 min; ImagePullBackOff/ErrImagePull for 2 min; Node NotReady for 1 min; node MemoryPressure/DiskPressure; Deployment ready < desired for 5 min; Docker container unhealthy; agent not reporting (no heartbeat for 3 min, per agent, including the cluster-agent).
  - Metric: node CPU > 90 % for 10 min; node disk > 85 % warning, > 95 % critical, per mount; PVC > 85 %; container CPU throttling > 25 % for 15 min; Docker container > 3 restarts in 10 min. Docker hosts get the host equivalents of the CPU and disk rules.
  - Service-to-service failed connections is defined but not evaluated before Phase 4 (eBPF).
- Alternatives: everything through VictoriaMetrics (rejected: termination reasons and conditions are exact in the objects and proven by the Phase 2 acceptance runs).
- Consequences: An evaluator that fails (VictoriaMetrics down) skips its rule for that cycle. It never reports "inactive", so outages do not resolve alerts.

## ADR-073: alert-worker process and leadership by advisory locks (Phase 3 D2)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01, with change E)
- Context: SPEC §5.1: a separate Node.js process evaluates rules every 30 s. Several replicas must never evaluate the same org at once.
- Decision:
  - `dist/alert-worker.js` from the backend image runs a cycle every 30 s.
  - Orgs are hashed into 64 buckets. Each replica holds `pg_try_advisory_lock` on the buckets it evaluates, and only those.
  - Live workers (ADR-088 heartbeats) share the buckets: each targets `ceil(64 / live workers)` and releases any surplus.
  - **Locks live on a dedicated connection outside the pool.** If that connection drops or fails its per-cycle check (`SELECT` on `pg_locks` for the session), the worker treats every bucket as lost, stops evaluating, reconnects with back-off and re-acquires on a later cycle.
  - State rows carry a version and are updated optimistically, so a worker that lost its lock mid-cycle cannot write a second transition.
- Alternatives: one Lease row with a TTL (rejected: failover waits for the TTL and needs clock care); Redis (optional in Community).
- Consequences: Failover takes one cycle after the session ends. A test terminates one worker's lock connection and checks that the second worker takes over without duplicate notifications.

## ADR-074: Notification outbox in PostgreSQL (Phase 3 D3)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Context: SPEC §5.1 names BullMQ on Redis, but Redis is optional in Community.
- Decision:
  - `notifications` is an outbox written in the same transaction as the state change. A unique `dedupe_key` per channel blocks repeats.
  - Every worker sends: rows are claimed with `FOR UPDATE SKIP LOCKED` and a 60 s lease.
  - Retries back off from 30 s, doubling up to 1 h, for at most 8 attempts. Permanent provider errors (400, 401, 403, 404, 410) fail at once.
  - The notification id goes to webhooks as `X-WatchLog-Delivery`, an idempotency key.
  - Each channel stores the last error for the UI.
- Alternatives: BullMQ (rejected: needs Redis); sending inline during evaluation (rejected: a slow provider would stall the cycle).
- Consequences: Delivery is at-least-once. A crash between the provider's 200 and the commit can repeat one message, but two workers can never send the same row.

## ADR-075: Alert identity and grouping (Phase 3 D4)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01, with change C)
- Decision:
  - An alert's fingerprint is rule + cluster + scope labels. The scope is the workload for pod rules (the pod itself when it has none), the node (and condition or mount) for node rules, the container for Docker, and the agent for heartbeats. A crash-looping Deployment stays one alert while its pods are replaced.
  - Transitions of one rule and cluster in one cycle become one message per channel, grouped by transition kind.
  - **A message lists at most 5 items, then "and N more" with a link to the alerts page.**
- Alternatives: the pod as the scope (rejected: every replacement pod would fire again).
- Consequences: One message per rule and scope (§4.7). A rollout that breaks 40 workloads sends one short message.

## ADR-076: Alert state machine (Phase 3 D5)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - One `alert_states` row per episode: pending → firing → resolved.
  - **Pending:** the condition is true but its duration has not elapsed. The duration counts from the time the data gives, when there is one (a node condition's transition time, a pod's creation), else from first sight. A pending episode whose condition clears is deleted without a message.
  - **Resolve:** the condition is false for 2 consecutive cycles, then a resolve message goes out. OOMKilled resolves 10 min after the last kill (ADR-072).
  - **Escalation:** a severity rise while firing (disk 85 → 95 %) sends a firing message again.
  - **Re-notify:** every `renotify_seconds` (default 4 h) while firing.
  - **Flapping:** a third episode firing within 30 min becomes _flapping_. It sends one flapping message, then nothing until the condition has been false for 15 min, then one resolve.
  - State is persisted, so restarts keep the timers.
- Alternatives: no hysteresis (rejected: noisy).
- Consequences: The state machine is a pure function, tested with a fake clock.

## ADR-077: Silences (Phase 3 D6)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - **Matchers:** a silence matches by equality on rule, cluster, namespace, workload, node and severity. Each silence has a start, an end, a creator and a comment.
  - **While silenced:** the alert is still tracked but sends nothing.
  - **On expiry:** if the alert is still firing when the silence expires, one firing message goes out.
  - **Resolve:** a resolve message goes out only if the firing message was sent.
- Consequences: No surprise resolves, and nothing is lost after a silence.

## ADR-078: Health banner from firing alerts (Phase 3 D7, supersedes ADR-071 item 1)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision: Overview health is critical if the cluster has any firing critical alert, degraded if it has any firing warning, else healthy. Silenced alerts don't count but are shown as "N silenced". `firingAlerts` is filled, and the needs-attention list stays as the object view. ADR-088 adds one more rule: health cannot be healthy while alerting is not running.
- Consequences: Implemented in slice 5. Until then ADR-071's derived banner stays.

## ADR-079: Channel secrets with AES-256-GCM (Phase 3 D8)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01, with change B)
- Decision:
  - **Encryption:** channel secrets (Slack URL, bot token, webhook HMAC secret) are encrypted with AES-256-GCM. The key is a 32-byte `WATCHLOG_SECRET_KEY` (base64 or hex). Ciphertexts carry a key id (`v1:`) for a later rotation.
  - **Start-up checks:** the backend and the alert-worker **refuse to start** if the key is missing or malformed, or if it cannot decrypt existing secrets. A canary is encrypted on first start; when no canary exists yet, every stored secret is tried. The error message names the problem and the fix.
  - **Key source:** a key is **never generated at runtime**. The Helm chart generates it once at install, kept across upgrades the way the DB password is. Compose requires it in `.env` (`openssl rand -base64 32`), like `WATCHLOG_DB_PASSWORD`. Development mode uses a fixed, published dev key, the same way it defaults `DATABASE_URL`. Cloud reads it from its secret manager.
  - **API:** secrets are write-only and shown as "set, …last 4".
  - **Docs:** docs/security.md and the Helm NOTES say to back up the key: without it the stored channel secrets are lost.
- Alternatives: a key generated at first start and stored in the database (rejected: the key would sit next to what it protects, and a lost volume would lose it silently).
- Consequences: Existing installs need the key before upgrading to Phase 3; the Helm chart adds it on upgrade.

## ADR-080: Alert channels (Phase 3 D9)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - **Slack:** incoming webhook with Block Kit and severity colour.
  - **Telegram:** the user's own bot token (Community). The chat is bound by a deep link `https://t.me/<bot>?start=<one-time code>`; the worker long-polls `getUpdates` only while a verification is open (10 min) and replies "Connected". Cloud later uses one shared bot with a webhook. The API base URL is configurable (`WATCHLOG_TELEGRAM_API_URL`), and outbound calls honour `HTTPS_PROXY`/`NO_PROXY`, because `api.telegram.org` is blocked on the owner's network.
  - **Email:** one SMTP server per install (`WATCHLOG_SMTP_URL`, `WATCHLOG_SMTP_FROM`, nodemailer), recipients per channel.
  - **Webhook:** versioned JSON, signed with `X-WatchLog-Signature: t=<unix>,v1=<HMAC-SHA256(t.body)>` using a per-channel secret, 10 s timeout.
  - **Send test:** each channel, synchronous, rate-limited, returns the provider's error.
- Consequences: Community needs no public URL.

## ADR-081: Alert message format (Phase 3 D10)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - **Firing:** three lines and a link. "🔴 CRITICAL · Pod CrashLoopBackOff", then "wl-test/web (Deployment) · cluster prod · since 12:04 UTC (5 min) · main: Error (exit 1), 6 restarts", then a link to the object page.
  - **Resolve:** "✅ RESOLVED · … after 12 min".
  - **Email subject:** `[CRITICAL] Pod CrashLoopBackOff — wl-test/web (prod)`.
  - **Links:** built from `WATCHLOG_PUBLIC_URL`. Without it, messages omit the link and Settings shows a warning.
- Consequences: What, where, since when and a link (§4.7), readable on a phone.

## ADR-082: Offline tests for alerting (Phase 3 D11)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - In Vitest, Slack, Telegram and webhook are in-process mock HTTP servers.
  - SMTP goes to Mailpit, a CI service container and a `compose.dev` service.
  - Nothing in tests or CI reaches a real provider.
  - Real Slack and Telegram delivery is a manual check, logged in the review notes when it cannot be done from here.
- Consequences: Deterministic CI. Telegram's real API (blocked here) is never needed.

## ADR-083: Alert rule storage (Phase 3 D12)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision: `alert_rules` holds:
  - `type`: `default` or `threshold`;
  - `rule_key`: for defaults, unique per org;
  - `metric`: a catalog key;
  - `scope`: jsonb;
  - `condition`: jsonb, `{op, value, critical?}`, where `value` raises the rule's `severity` and the optional `critical` raises critical;
  - `for_seconds`, `renotify_seconds`, `severity` and `enabled`;
  - `channel_ids`: uuid[];
  - `cluster_id`: null means all clusters of the org.
- Consequences: Matches §7. Defaults can be edited, not just toggled.

## ADR-084: Default rules for every org (Phase 3 D13)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - Every org has every default rule, enabled. The worker inserts any missing default (by `rule_key`) at the start of each cycle, which also covers existing orgs and defaults added in later versions.
  - Default rules can be disabled and edited but not deleted.
  - Until a channel exists they fire into the UI only. Adding the first channel offers "use for all rules" (on by default).
- Alternatives: a seeding migration (rejected: would duplicate the definitions in SQL and miss later additions).
- Consequences: Alerts work out of the box (§4.7). The failed-connections rule (Phase 4) has no evaluator yet and is therefore not seeded; it appears in every org once Phase 4 adds it.

## ADR-085: Custom threshold rule editor (Phase 3 D14)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01, with change D)
- Decision:
  - **Editor:** metric (catalog key) → scope (cluster / namespaces / workload / node / label selector) → condition → duration → severity → channels, with a preview chart that draws the threshold line.
  - **Label selector:** resolved at evaluation time to the matching pods from the objects. The pod names become an escaped `pod=~` matcher.
  - **Selector cap:** **at most 500 pods.** Beyond that, the API rejects the rule with a message suggesting a workload or namespace scope. If the selector grows past 500 later, the rule reports an evaluation error instead of a partial result.
  - **API:** accepts catalog keys and scope fields only, never MetricsQL (P1).
- Consequences: Implemented in slice 7.

## ADR-086: Phase 3 acceptance (D15)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision:
  - **Per rule:** one integration test per default rule triggers and resolves it. State rules run on fixtures with a fake clock; metric rules run against VictoriaMetrics.
  - **e2e on kind:** a CrashLoopBackOff pod, with all four channels pointing at mock servers and Mailpit, must produce exactly one firing and one resolve per channel. Resolve comes from deleting the pod.
- Consequences: Exactly SPEC §13, deterministic and offline.

## ADR-087: Alert history retention (Phase 3 D16)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Decision: Resolved alert states and finished notifications are kept 90 days (`WATCHLOG_ALERT_RETENTION_DAYS`, 1–400) and pruned by the worker once a day.

## ADR-088: Watching the watcher (Phase 3 D17)

- Date: 2026-11-01 · Status: accepted (owner, 2026-11-01)
- Context: If the alert-worker stops, alerting fails silently, and that is the worst failure an alerting product can have.
- Decision:
  - **Heartbeat:** every completed cycle writes the worker's last cycle time, version, held buckets and last error to `alert_worker_heartbeats`.
  - **Not running:** alerting counts as not running when no worker completed a cycle within 2 minutes. The API exposes this; the web then shows a critical banner "Alerting is not running" on every page, and overview health cannot be healthy.
  - **Probes:** the worker serves `/livez` (its cycle loop advanced within 2 min) and `/readyz` (database and lock connection up). The Helm chart uses them as liveness and readiness probes, and Compose as a healthcheck.
- Consequences: Worker side in slice 1, API and health rule in slice 5, banner in slice 6, probes in slice 8; each with tests.

## ADR-089: Implementation choices in Phase 3 slices 1–4

- Date: 2026-11-01 · Status: accepted 2026-11-01 except item 5, which ADR-090 replaces
- Context: Details the accepted ADR-072…ADR-088 left open, decided during the unattended run so it would not block.
- Decision:
  1. **Unknown is not resolved.** When an agent stops reporting, the alerts built from its last report stay firing, beside "agent not reporting"; they resolve only from new data, or when the object or cluster is deleted.
  2. **Disabling a rule** closes its open alerts without a message and drops pending ones.
  3. **Failed-connections rule** (Phase 4) is not seeded until it can be evaluated (ADR-084 note).
  4. **The Helm secret-key Secret survives `helm uninstall`** (`helm.sh/resource-policy: keep`). PostgreSQL's PVC survives too, so a reinstall would otherwise meet old secrets with a new key and refuse to start.
  5. _(Replaced by ADR-090.)_ **Delivery order:** one channel's messages are sent in creation order within a batch. A retried firing message can still arrive after a resolve that was due earlier.
  6. **Docker unhealthy** fires only for running containers.
  7. **Links** carry `?cluster=<id>`; the web has to select that cluster (slice 6).
  8. **Email** is plain text.
- Alternatives: (1) resolving alerts whose source went silent (rejected: a dead cluster would look healthy); (4) deleting the Secret with the release (rejected: a reinstall over the kept database would refuse to start).
- Consequences: No change to the accepted ADRs; each item is easy to revert.

## ADR-090: A firing message never arrives after its resolve (replaces ADR-089 item 5)

- Date: 2026-11-01 · Status: accepted (the owner's rule; the option for "both still queued" was delegated and is chosen below)
- Context: With retries, a firing message could be delivered after the resolve of the same alert.
- Decision: The sender checks the alerts' current state before every message.
  - A firing, escalated, re-notify or flapping message leaves out alerts already resolved; with none left it is **dropped** (status `dropped`). The alerts left out lose their link to that message.
  - A resolve message waits (without using an attempt) while a firing message of its alerts on the same channel is pending or in flight. It then goes out only for alerts whose firing message was delivered (ADR-077); with none, it is dropped.
  - **When the firing and its resolve are both still queued, neither is sent** (chosen over one combined "fired and resolved after N min" message).
- Alternatives: one combined message (rejected: it would announce a problem that is already over, and a short blip would still page; the alert stays in the history with its notifications marked dropped).
- Consequences: Tested in both orders: both queued; resolve due while the firing waits for a retry; resolve while the firing is in flight; a batched firing message partly resolved before sending.

## ADR-091: Implementation choices in Phase 3 slices 5–8

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Context: Details the accepted ADRs left open, decided during the unattended run so it would not block.
- Decision:
  1. **Health `unknown`.** While alerting is not running, overview `health` is `unknown`, unless a firing alert already says worse. It is not shown as "degraded". The banner explains it, and the "Alerting is not running" banner shows on every page (ADR-088).
  2. **Channel URLs:** Slack and webhook URLs may be any `http(s)` URL. Slack URLs are not limited to `hooks.slack.com`, so mocks, proxies and Slack-compatible receivers work. Cloud (Phase 5) has to add an egress policy against SSRF.
  3. **Permissions:** silences, rules and channels are changed by owners and admins; viewers read them.
  4. **Deleting a channel** removes it from every rule. Default rules cannot be deleted (409), only disabled.
  5. **Custom-rule metrics:** the editor offers 20 curated catalog metrics, 13 for Kubernetes and 7 for Docker. The API accepts any catalog key.
  6. **Kubernetes probes:** the alert-worker uses `/livez` (liveness, 30 s initial delay) and `/readyz` (readiness). Compose uses a `node -e fetch(…/livez)` healthcheck; for it, `node` is on PATH in the backend image.
  7. **SMTP in Helm:** the URL is stored in Secret `<release>-smtp`, and the backend and the worker share all alerting settings (`watchlog.alertingEnv`).
- Consequences: Each item is easy to revert. Item 2 must be revisited before Cloud.

## ADR-092: ComboBox on Reka UI (headless) for every select

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Context: Native `<select>` elements look plain and cannot be searched. The alerts redesign needs searchable pickers with groups, descriptions, multi-select and long lists (namespaces, workloads, nodes).
- Decision:
  - **Component:** one `ComboBox` component (`web/src/components/ui/ComboBox.vue`), built on **Reka UI 2.11** (the Vue port of Radix primitives).
  - **What Reka supplies:** only the ARIA combobox and listbox mechanics: focus, keyboard, `aria-*`, the positioned popover, and virtualisation through `@tanstack/vue-virtual`.
  - **What the component adds:**
    - styling with tokens, the same height and radius as inputs, and a `toolbar` variant for the top bar
    - filtering in our code (Reka's own filter is off), so it works with the virtualiser
    - chips for multi-select, a clear button, and a "No matches" state
    - virtualisation above 100 options
  - Every native `<select>` in the app is replaced: cluster switcher, rule metric, scope, condition, workload kind, Docker host and project filters, the events kind filter. The namespace filter's hand-made listbox is replaced too.
- Alternatives:
  - **Headless UI for Vue** (rejected: its Vue version is maintained less actively and has no virtualiser).
  - **Hand-written ARIA** (rejected: the combobox pattern has many keyboard and focus details that a maintained library already gets right).
  - **A styled component library** (rejected: it would bring its own styles and conflict with the design tokens).
- Consequences: About 30 kB gzipped added to the web bundle, loaded with the app shell. Reka's styling hooks (`data-highlighted`, `data-disabled`, `data-state`) are part of the component's contract.

## ADR-093: Settings made in the UI: public address, email server, Telegram proxy

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Context: The public address and the email server could only be set through environment variables, and Telegram had no way around a blocked network.
- Decision:
  - **Storage:** one `server_settings` table, one row per key (`general`, `smtp`, `telegram`), for the whole installation.
  - **Precedence:** an environment variable always wins (`WATCHLOG_PUBLIC_URL`, `WATCHLOG_SMTP_URL`/`_FROM`, `HTTPS_PROXY`). The API then answers 409 to changes and reports `source: env`; the web shows the field read-only with "Set by the server's environment". UI text never names a variable.
  - **Public address:** "Use this address" fills in the browser's origin. Alert links, install commands and the alerting status use the effective address. CSRF still trusts only the environment's address.
  - **Email server:**
    - Host, port, STARTTLS/TLS/None, username and sender. The password is encrypted with the secret key (ADR-079), write-only, and shown only as "ends in …xxxx", as the owner asked.
    - "Send test email" mails the signed-in user with the form's values (the stored password when left empty) and returns the server's own error.
    - Email channels only need recipients.
  - **Telegram:**
    - A proxy set in the UI applies to Telegram's calls only; the environment's proxy applies to every delivery.
    - `GET /settings/telegram/reachability` probes the Bot API.
    - Creating a channel that cannot reach Telegram answers with problem type `telegram-unreachable`, so step 1 says so instead of "bad token".
  - **Caching:** senders read the effective settings through a 10-second cache, so the worker picks up a change within 10 s.
- Consequences: A Compose install needs no restart to set up email. The "Telegram can't be selected" bug was unrelated: an unescaped `@` in a translation broke rendering. A test now compiles every message.

## ADR-094: One alert per silent cluster; held alerts

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Context: One silent cluster produced one alert per agent (6 firing for one cluster), and its other alerts kept firing or resolving on stale data.
- Decision:
  - **Silent cluster:** when every agent of a cluster or fleet is silent for 3 minutes (node agents of removed nodes excluded), the agent rule raises one alert for the cluster (fingerprint `cluster`). Its per-agent alerts are held. With only some agents silent, there is one alert per silent agent as before.
  - **Holding:** while the cluster is silent, its other rules are not evaluated, because the data is stale. Their open alerts are held: kept exactly as they are, neither notified nor resolved. No new alert is raised.
  - **NotReady nodes:** pod alerts whose pod's node is NotReady are held the same way, under the node alert.
  - **When data returns:** the hold ends and normal evaluation resolves the alerts (with a resolve message if a firing message went out) or keeps them firing.
  - **API and health:** `held` is a column on the alert. The API lists held alerts only with `?held=true` and counts them apart. Held alerts count neither as firing nor in cluster health.
- Alternatives: resolving stale alerts (rejected: a dead cluster would look healthy; see ADR-089 item 1); silencing them (rejected: silences are the user's).
- Consequences: Tested: all silent vs some silent, holding and release, pods on a NotReady node.

## ADR-095: Human alert text

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Decision:
  - **Facts:** evaluators store facts: last exit and code, restarts, memory limit, image, condition reason, probe output, threshold, mount.
  - **Templates:** `text.ts` makes a title and a "why" line per rule, the same for the API, the web, and Slack, Telegram, email and webhook. For example "payments-api is crash-looping" / "last exit: Error (code 1) · 9 restarts"; "Disk on worker-07 is 88% full" / "threshold 85% · rising 2% per hour · full in ~6 h".
  - **Read-time text:** the text is built when it is read, so relative times stay true and the stored rows do not change every cycle.
  - **Trend:** "Full in ~N" (disk and PVC) comes from `deriv` over the last hour. It is shown only when the rise is at least 0.5 points an hour and the disk would be full within a week, and it is rounded (hours above 2 h, else 10 minutes).
  - **Messages:** one alert's title is the message headline; a batch names the rule and the count, then each title.
  - **Older alerts:** alerts stored before this change fall back to the rule name and their old summary.
- Consequences: The e2e still matches the where line ("wl-alert/crashy (Deployment)"), which every message keeps.

## ADR-096: Rule editor drawer, one threshold model, preview backtest

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Decision:
  - **Editor:** one right-side drawer (a Reka dialog) for default and custom rules, as a sentence with ComboBox slots.
  - **Threshold model:** metric rules have one model, a warning threshold plus an optional critical threshold. They save `severity: warning`; a custom rule saved as all-critical opens with the critical threshold equal to the warning one. State rules keep a Warning/Critical choice.
  - **Preview:**
    - `POST /alert-rules/preview` replays a metric rule (saved or being edited) over the last 24 h at a 60 s step, with the worker's duration and resolve rules (2 clean checks). It returns how many times the rule would have fired, how many reached critical, and the busiest series.
    - For state rules it returns how often the rule fired in the last 7 days, from history.
  - **Rules view:** grouped rules as sentences. "Default rules send to" is shown once and set with `PUT /alert-rules/defaults/channels`. "Reset to default" calls `POST /alert-rules/:id/reset` (channels stay).
  - **Firing view:**
    - summary tiles, one card per silent cluster, alerts grouped by cluster
    - each alert's latest firing message per channel as ✓/✕, with the error on hover and for screen readers
    - a "Silence ▾" menu (1 h, 4 h, 1 day, 7 days, or with a comment)
    - "Silence…" for a cluster, severity, namespace, workload or node
  - **Top bar:** the time-range picker shows only on pages with charts (`meta.charts`).
  - **Advanced section:** shows the resolve and flapping behaviour as information; neither is a per-rule setting.
  - **Metric choices:** the custom-rule editor offers 20 curated catalog metrics; the API accepts any catalog key.
- Consequences: The editor has no raw MetricsQL (P1).

## ADR-097: Unmapped series come back once the pod map names them (refines ADR-049)

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Context: ADR-049 drops a container's series after a 60 s hold without a mapping. Given-up keys were forgotten only once the cgroup disappeared. Measured on kind: kube-proxy crash-looped (inotify limits after a host restart), the pod map was unreachable for longer than the hold, and every live container stayed without CPU and memory series until it restarted. Phase 2 acceptance failed 3 of 26.
- Decision: A given-up container or pod key is taken back as soon as the pod map names it; its samples from then on are sent normally (the held ones are already gone). `watchlog_agent_unmapped_containers_total` is not decreased, since it counts give-ups. Cgroups of uncaptured layouts (no pod UID) stay given up.
- Consequences: A pod map outage longer than 60 s leaves a gap in container series instead of a permanent loss. The cost is one map lookup per given-up key per scrape (BenchmarkCollect unchanged).

## ADR-098: Alert detail chart, rule snapshot and alerting periods

- Date: 2026-11-01 · Status: accepted (reviewed 2026-11-01)
- Context: The alert detail page showed only text. An alert that fired hours after its condition started (21:45 → 02:19 on a 0-minute rule) gave no reason. Heartbeat rows cannot explain it: they are deleted when a worker stops and pruned after a day.
- Decision:
  - **Chart:** `GET /alerts/:id/chart` charts the alert's object.
    - Window: from 2× the rule's duration (at least 30 min) before the condition started until it resolved or now. A longer time-range pick widens it, up to 30 days, and never narrows it.
    - Thresholds: the values the alert had, with a note when the rule changed since.
    - Markers: started, fired, resolved, silenced, each message (channel and status), OOM kills and last data.
    - Shaded: the firing period, earlier episodes of the same fingerprint, the times alerting was not running and an agent's silence.
    - At most 10 objects (the busiest), the rest counted.
  - **What each rule charts** (`rule-charts.ts`, next to the rule catalog): metric and custom rules chart their metric; each state rule has a defined chart (see the file header). The rule editor's state-rule preview returns the same chart for the rule's latest alert in the last 7 days.
  - **"One series per state" metrics** (pod phase, node condition, health): only the current state has a series, so at each step the state with the newest sample wins (`tlast_over_time`). A container waiting reason (ImagePullBackOff) wins over the phase where it has a sample.
  - **Agent rule:** "samples received per minute" is `sum_over_time(watchlog_agent_series[1m])`: each scrape reports how many series the agent sends. Measured in the dev data: 300–1,200 per minute for a kind cluster-agent.
  - **Rule snapshot:** `alert_states.rule_snapshot` (name, condition, duration, severity, metric, scope) is written whenever the engine writes the alert. A quiet firing alert keeps the values it fired with; the next state change records the current ones. It is null for alerts written before this change, which use the current rule.
  - **Alerting periods:** `alerting_periods` holds the periods when alerting ran. Every evaluated cycle extends the latest period, or starts a new one after more than 2 minutes (ADR-088's threshold). A gap is only claimed between two known periods, or as still open at the end. The migration backfills from the heartbeat rows still present. Periods are pruned with the alert history.
- Consequences: The detail page costs one more request, and two to four range queries per panel. Charts of alerts older than VictoriaMetrics' retention show the calm empty state.

## ADR-099: eBPF attribution, hooks and kernel aggregation (Phase 4)

- Date: 2026-11-01 · Status: accepted, including the implementation details (maintainer, review of the Phase 4 run)
- Context: SPEC §6.4 and §6.6 list hooks and capabilities; the owner fixed the approach before Phase 4.
- Decision (accepted):
  - Connections are attributed with `bpf_get_current_cgroup_id()` and the existing cgroup discovery (ADR-050). No hostPID, no SYS_PTRACE.
  - Capabilities: `BPF` and `PERFMON` only; `SYS_RESOURCE` only if measured necessary on older kernels, `NET_ADMIN` only if a socket filter needs it; each justified in docs/security.md.
  - Tracepoints are preferred over kprobes (`sock/inet_sock_set_state` for lifecycle, connect latency and failures; `tcp/tcp_retransmit_skb`); fentry/kprobes only where no tracepoint exists (bytes).
  - Counters are aggregated in per-CPU kernel maps keyed by (cgroup id, destination, port); user space reads and clears them every 15 s. No per-event stream unless measured necessary.
- Decision (implementation, accepted):
  - The tracepoints are attached as BTF raw tracepoints (`tp_btf`), and the bytes hooks as `fentry`. Neither needs tracefs mounted in the pod, both get typed arguments, and together they need no pt_regs, so one little-endian object serves amd64 and arm64. This needs kernel 5.5+ with BTF, which the 5.8+ requirement covers.
  - Attribution: the cgroup id is taken in process context, when the socket enters SYN_SENT inside `connect()`, and kept per socket in an LRU map. Later transitions (ESTABLISHED in softirq, CLOSE) and retransmits look it up by socket.
  - Draining: the aggregation maps are double-buffered. User space flips an index map, then drains and clears the inactive map, so no increments are lost between read and delete.
  - Scope: edges are observed on the client side only, so connections from clients outside the cluster to a workload are not edges in P0.
- Alternatives: kprobes on `tcp_v4_connect` (rejected: arch-specific pt_regs, unstable symbols); a per-event ring buffer (rejected by the owner unless measured necessary).
- Consequences: cgroup v1 nodes cannot attribute (the cgroup id is the v2 one) and report `ebpf: unsupported (cgroup v1)`.

## ADR-100: eBPF build: cilium/ebpf, bpf2go, committed objects (Phase 4)

- Date: 2026-11-01 · Status: accepted, including the container toolchain (maintainer, review of the Phase 4 run)
- Decision (accepted): `github.com/cilium/ebpf` with `bpf2go` and CO-RE; the generated objects and Go files are committed so normal builds need no clang; CI checks they are up to date; amd64 and arm64.
- Decision (implementation, accepted):
  - `make bpf` runs bpf2go in a pinned container (the Go build image plus Debian's clang). The same container in CI regenerates the objects and fails on a difference.
  - The C sources use a small hand-written set of CO-RE type definitions (`preserve_access_index`) instead of a generated vmlinux.h (about 7 MB), which keeps the repo small and works on every architecture.
- Alternatives: clang on the build host (rejected: CI and developers would get different objects).
- Consequences: changing a BPF source needs Docker; everything else needs only Go.

## ADR-101: Destination resolution and the cluster-wide IP map (Phase 4)

- Date: 2026-11-01 · Status: accepted, including the endpoint shape (maintainer, review of the Phase 4 run)
- Decision (accepted): destinations are resolved via the cluster-agent's pod map, extended with Services (ClusterIP, as seen before DNAT), headless Services and EndpointSlices. Externals by DNS name, else `/24` + port, collapsed into "Internet" beyond 50 per workload.
- Decision (implementation, accepted):
  - The cluster-agent serves `GET /v1/ipmap` with the same TokenReview authentication as the pod map (ADR-066). The map is cluster-wide, because destinations are anywhere in the cluster, and is sent with an ETag so unchanged maps are not re-sent; node agents refresh it every 15 s.
  - A ClusterIP resolves to its Service. When the Service's endpoints all belong to one workload, the edge points at that workload; otherwise it points at the Service.
  - Services and EndpointSlices are also ingested as objects for the topology-only fallback (ADR-103).

## ADR-102: Docker mode, DNS errors and kernel support (Phase 4)

- Date: 2026-11-01 · Status: accepted (owner decisions)
- Decision:
  - Docker mode runs the same programs; container IPs come from Docker inspect; the `docker run` command adds the capabilities.
  - DNS rcodes (NXDOMAIN, SERVFAIL, timeout) are read from the header and question only. No other payload and no TLS inspection, ever. (Extended by ADR-104: A, AAAA and CNAME answers may be read to name external edges.)
  - Kernels: 5.8+ with BTF. Otherwise the agent reports `ebpf: unsupported` with the reason, everything else keeps working, and the map falls back to "topology only" from Services/Endpoints, clearly labelled.
  - The failed-connections default rule (> 5 % for 5 min) is evaluated, with a chart definition for its alert page.

## ADR-103: Service map UI and the demo app (Phase 4)

- Date: 2026-11-01 · Status: accepted (owner decisions)
- Decision:
  - The graph is an ECharts graph (already shipped) unless it measurably fails at 50+ workloads; then Cytoscape.js with an ADR.
  - Edge health is never shown by colour alone. Each edge has a detail panel with time series; DNS errors and external dependencies are shown as in §4.5.
  - The demo app has 6+ services with images from Docker Hub or ghcr.io only (gcr.io and pkg.dev are blocked here), or tiny Go services built locally.

## ADR-104: External destinations named by the DNS answers the container received (Phase 4)

- Date: 2026-11-01 · Status: accepted (maintainer, review of the Phase 4 run: the "header and question only" rule of ADR-102 was too strict); the implementation details below accepted 2026-11-02
- Context: ADR-101 names externals "by DNS name". Mapping a destination IP to the name it was resolved from needs the answer records of DNS responses.
- Decision (accepted):
  - The agent may read the A, AAAA and CNAME answer records of DNS responses, only to map destination IPs to names for external edges.
  - Names are kept in agent memory with the record's TTL, capped at 10,000 entries. They are never stored and never sent except as an edge's destination name.
  - No other payload is read. Externals are named by DNS name, else `/24` + port (IPv6 `/48`), and "Internet" beyond 50 per source (SPEC §4.5).
- Decision (proposed — needs the maintainer's review):
  - **Kernel side:** for a NOERROR response with answers to a socket that sent a query to port 53, the program copies at most 512 bytes of the DNS message to a 256 KiB ring buffer. A full buffer drops the message, and the edge keeps its `/24` name. This is a stream of DNS responses only, not of connections (ADR-099). Names have variable length and compression pointers, so parsing them in the verifier is not practical.
  - **User space:** the parser reads the header, the question name and the answer records. It keeps the addresses of A and AAAA records under the question name, which is what the container asked for (the end of a CNAME chain belongs to it), and reads only the type of other records to skip them. Names are lower-cased and must be letters, digits, `-` and `_`; anything malformed is dropped. The message bytes are discarded after parsing.
  - **Map:** the key is (cgroup, address), so a shared CDN address is named by what each container looked up.
  - **Floor:** the TTL has a 60 s floor. Measured: Lima's DNS proxy answers with TTL 0 and CoreDNS on kind with TTL 5, both shorter than the 15 s between drains.
  - **Hold:** a name used by a connection is held for 10 minutes after its last use, so a long-lived connection's edge keeps its name. When full, expired entries go first, then the tenth closest to expiry.
  - **Cost:** about 2 µs per response including eviction (`BenchmarkNames`). Self-metric `watchlog_agent_dns_names`.
- Consequences: an external database appears as `db.example.com:5432` when the workload resolved it through DNS, and as `203.0.113.0/24:5432` when it connects by IP or resolved it before the agent started. DNS over TCP, DoT and DoH are not seen.

## ADR-105: eBPF agent runs as uid 0 with BPF and PERFMON only; BPF sources GPL-2.0 OR MIT (Phase 4)

- Date: 2026-11-01 · Status: accepted (maintainer, with the licence changed to dual GPL-2.0/MIT)
- Context:
  - SPEC §6.6 and ADR-060 run the node agent as uid 65532 with no capabilities. Measured on kernel 6.8 in Docker: as uid 65532 with `BPF` and `PERFMON` added, the process's effective capability set is empty, so map creation fails with EPERM. Linux gives added capabilities to non-root processes only as ambient capabilities, which Kubernetes cannot set.
  - The kernel accepts programs that use GPL-only helpers (`bpf_probe_read_kernel` and others) only when they declare a GPL-compatible licence; AGPL-3.0 is not on the kernel's list.
- Decision:
  - With `agent.ebpf.enabled` (the default), the node agent container runs as uid 0 with every capability dropped except `BPF` and `PERFMON`, `allowPrivilegeEscalation: false`, a read-only root filesystem, seccomp `RuntimeDefault`, no hostPID and no hostNetwork. With eBPF disabled it stays uid 65532 with no capabilities.
  - The BPF C sources (`agent/internal/ebpf/bpf/`) are `GPL-2.0-only OR MIT` and declare `LICENSE = "Dual MIT/GPL"`, which the kernel accepts as GPL-compatible. The MIT side means the object embedded in the agent does not conflict with AGPL-3.0 or the ee/ licence. Everything else stays AGPL-3.0-only; the generated Go bindings are excluded from the header check as before. Measured after the change: the programs load and attach with only BPF and PERFMON, in Docker on Ubuntu 24.04 (kernel 6.8) and in a kind pod.
- Alternatives:
  - File capabilities on the binary (rejected: they need `allowPrivilegeEscalation: true`, and the scratch image would need xattrs preserved).
  - `privileged: true` (rejected: everything).
  - GPL-2.0-only alone (the first proposal; changed by the maintainer: a GPL-only object inside an AGPL or ee/ binary is a licence question better avoided).
- Consequences: The pod is root inside its user namespace, without other capabilities. Measured: loads and attaches under Docker's default seccomp profile with `no-new-privileges`. Kubernetes (containerd `RuntimeDefault`) is measured in slice 1 on kind.

## ADR-106: Flow series, edge health and map details (Phase 4)

- Date: 2026-11-01 · Status: accepted (maintainer), except the namespace filter, changed as below
- Decision:
  - **Series:** per edge, cumulative counters built from the kernel deltas:
    - `watchlog_flow_connections_total`, `_connect_failed_total` and `_retransmits_total`;
    - `_bytes_total{dir=sent|received}`;
    - the `_connect_latency_seconds` histogram (12 buckets, 0.5 ms–1 s).
  - **Labels:** the source workload (`namespace`, `workload_kind`, `workload`) or Docker container (`container`, Compose project and service), and the destination (`dst_kind`, `dst_namespace`, `dst_workload_kind`, `dst_workload`, `dst_service`, `dst`, `dst_port`). No pod and no IP, except an aggregated external network. Edges idle for 10 minutes end.
  - **Unattributed traffic:** connections from processes outside containers (the kubelet's probes, host daemons) are counted in `watchlog_agent_flow_unattributed_connections_total`, not drawn. On kind every agent sees all nodes' connections because they share a kernel; each attributes only its own pods.
  - **Destinations:** a ClusterIP whose Service has exactly one workload behind it points at that workload, labelled with the Service. With several workloads, or none (scaled to 0), the edge points at the Service. Loopback is skipped.
  - **Health:** critical at ≥ 5 % failed (the default rule's threshold), warning at ≥ 1 % failed or p95 connect latency ≥ 1 s, idle without connections in the last 5 minutes. Rates are over the last 5 minutes; the time range picks which edges are shown and the edge detail's series.
  - **The failed-connections rule** needs at least 3 connections a minute on an edge, so one refused connection on an idle edge is not an outage.
  - **The namespace filter** shows an edge when either its source or its destination is in the selected namespaces (changed by the maintainer; first proposed: the source only). DNS errors are filtered by the workload that looked up.
  - **Docker mode** runs as `--user 0:65532` with only BPF and PERFMON; the image's data directory is mode 0770 (ADR-105).
- Open point (measured in the load test): a `connect()` that fails inside the kernel before any SYN is sent counts as a failed connection. The case seen was ephemeral-port exhaustion, EADDRNOTAVAIL with a client closing first at about 800/s on kind. Go's dialer retries those up to twice, so the application saw success while the kernel saw about 900 failed attempts a second. It is reported as is, since it is a real problem on the client; telling it apart from network failures would need a second hook.
- Consequences: An install made before Phase 4 has a data volume of mode 0755; the Docker command uses a new volume instead (ADR-107).

## ADR-107: Upgrades need no manual steps; why eBPF is off is shown with its fix (Phase 4)

- Date: 2026-11-01 · Status: accepted (the maintainer's requirement, review of the Phase 4 run); the key name and the Docker volume name accepted 2026-11-02
- Context:
  - On the owner's kind cluster the release `kind-demo` (chart before Phase 4, never upgraded) ran the old agent, which reported only `ebpf: disabled`; the map said "eBPF is turned off" without a reason.
  - The chart before Phase 4 shipped `agent.ebpf.enabled: false` as its default. `helm upgrade --reuse-values` hands the new chart the old release's computed values in place of the new defaults (measured with Helm 4.0.1 on kind), so the new default `true` never applied: the agent got `WATCHLOG_EBPF=false` and no capabilities. Marking new values (a version key) does not help the `watchlog` chart, because Helm still fills missing subchart keys from the new subchart defaults.
  - The `watchlog` chart's alerting values (Phase 3) were missing from such values, and rendering failed on nil maps.
  - A Docker install made before Phase 4 has a data volume of mode 0755 owned by uid 65532, which the new command's uid 0 without `DAC_OVERRIDE` cannot write; the agent exited.
- Decision:
  - **Upgrades never need manual steps.** A change that would need one ships an automatic migration instead. `deploy/test/helm/upgrade-test.sh` (CI) renders both charts from the computed values of a release before Phase 4 (`deploy/test/helm/pre-phase4/`), as `--reuse-values` does, and fails if eBPF is not on or any template fails.
  - **The opt-out is `agent.networkFlows.enabled`** (default `true`; for the `watchlog` chart `watchlog-agent.agent.networkFlows.enabled`). A missing key means on. `agent.ebpf.enabled` is ignored, and NOTES says so: before Phase 4 it did nothing.
  - Chart values added after the first release are read through defaults that keep set values, 0 and false included (`watchlog.withDefaults`).
  - **The Docker command's volume is `watchlog-agent-state`.** Re-running the install command creates it from the image (0770, group 65532); the old `watchlog-agent-data` is no longer used and can be removed.
  - **Why eBPF is off is reported as a code:** `ebpf_cause` is `config`, `kernel`, `permission` or `load`. A heartbeat without it comes from an agent before Phase 4 (`outdated`). The chart passes `WATCHLOG_HELM_RELEASE` (namespace/release) and `WATCHLOG_HELM_CHART`. Docker agents report their own container ID, read from their own `/proc/self/mountinfo`.
  - **The service map shows each cause with its fix:**
    - `config`, `permission` and `outdated` on Kubernetes: `helm upgrade <release> <chart> --namespace <ns> --reuse-values`, with `--set agent.networkFlows.enabled=true` for `config`; placeholders and `helm list -A` when the release is unknown.
    - The same causes on Docker: re-create the container under its own name, keeping its token, with the current command.
    - `kernel` and `load`: the reason and requirements, no command.
    - A notice also lists agents without eBPF when others have it.
- Consequences:
  - An explicit `agent.ebpf.enabled=false` from a Phase 4 build is not honoured. No such install exists outside this repository's tests.
  - Before 5.11 the kernel charges BPF maps to `RLIMIT_MEMLOCK`. EPERM there can mean a low memlock limit, and the reason says so.

## ADR-108: Connections open before the agent started are adopted on their bytes (Phase 4)

- Date: 2026-11-01 · Status: accepted (maintainer, 2026-11-02)
- Context: The agent learns a socket when it enters SYN_SENT (ADR-099), so a connection opened before the agent started (a DB pool, HTTP keep-alive) was invisible until it reconnected. Every agent upgrade or restart dropped such edges, measured on the owner's `kind-demo` after the upgrade: frontend → cart and cart → catalog were missing.
- Decision: When bytes flow on an unknown ESTABLISHED socket (`tcp_sendmsg`, `tcp_cleanup_rbuf`, both in process context), it is adopted if it is the client side: local port in Linux's default ephemeral range (32768–60999) and remote port outside it. The cgroup is the sending or receiving task's. An accepted server socket has the listening port as its local port and the client's ephemeral port as its remote one, so it is never adopted and no reversed edge appears. Adopted sockets count bytes and retransmits, not connects or connect latency.
- Consequences:
  - A connection between two ports inside the ephemeral range (a server listening on, say, 50051, which is in that range) is not adopted and appears only when it reconnects.
  - A node whose `ip_local_port_range` differs from the default is handled the same way: anything doubtful is skipped, never drawn backwards.
  - Measured on kind: both keep-alive edges reappeared within a minute of the agent restart, with bytes and 0 connects.

## ADR-109: Service map drawn with SVG and a particle canvas instead of the ECharts graph (Phase 4)

- Date: 2026-11-01 · Status: accepted (maintainer, 2026-11-02) (the redesign itself is approved)
- Context: The redesign needs things the ECharts graph series does not do together:
  - namespace group boxes;
  - positions kept per cluster and pinned by dragging;
  - particles along curved edges that follow dragging;
  - badges on edges;
  - fading everything but a node's neighbours;
  - zoom only with ⌘/Ctrl + wheel, while a plain wheel scrolls the page.

  ECharts' `lines` effect could animate particles, but only as a separate series that does not follow the graph's nodes. Every other item would need custom code around ECharts.

- Decision:
  - **Rendering (`ServiceMapCanvas.vue`):** SVG for group boxes, edges, nodes, labels and badges, which are clickable, focusable and testable in the DOM, with health on badges and pills, never by colour alone. A canvas on top draws the particles along the same quadratic curves, in one `requestAnimationFrame` loop with no DOM work per frame. With `prefers-reduced-motion` the particles stand still. ECharts stays for the edge's time-series charts. No new dependency.
  - **Layout (`servicemap-layout.ts`):** one band per namespace, columns by call depth (cycles broken from the uncalled nodes), externals in a column on the right. A node is placed when it is first shown and keeps its position: refreshes and filters never move it; new nodes go to free space near their namespace. Positions are kept per cluster in the browser (localStorage), dragged nodes are pinned, and "Reset layout" recomputes.
  - **Data:** refreshes every 15 s, without re-layout or skeleton.
  - **WatchLog's own components:** the backend marks them (image `watchlog-light/*` and their `<release>-postgresql|victoriametrics|…` siblings), and they are hidden with node-level destinations by default.
  - **Labels:** placed greedily by priority. Below 0.6× zoom, minor labels are hidden.
  - **Rates:** the map draws connections per second, which is what the kernel measures, not requests per second. Keep-alive edges move by their bytes.
- Measured (headless Chrome, 1600×1000, M-series Mac):
  - 200 nodes and 367 edges with particles: 60 fps, p95 frame 16.7 ms, no long tasks;
  - panning: 61 fps; dragging a node: 60 fps;
  - layout of 200 nodes / 400 edges: under 500 ms in the unit test.
- Consequences: Positions live in each browser: two people see the same layout only if they drag nothing. Moving positions into the database is possible later without changing the layout code.

## ADR-110: The overview's problems are one list, from alerts and objects (overview redesign)

- Date: 2026-11-01 · Status: accepted (maintainer, 2026-11-02) (the redesign is approved)
- Context: The old overview counted firing alerts in its banner ("5 alerts firing") but listed object problems under Needs attention (3 items). The same pod also produced two alerts (crash loop and OOM) and a BackOff event.
- Decision:
  - **One list:** `GET /clusters/:id/overview` builds one problem list (`backend/src/modules/overview/problems.ts`). The status strip, its chips and Needs attention all count it.
  - **Firing alerts first,** one item per object for pod-health rules. The most specific alert names the item (OOM over crash loop), the item takes the group's highest severity, and the other alerts count as "related".
  - **Then object problems no alert covers:** crash loops, OOM kills, image pulls, pending pods, NotReady nodes, full PVCs. Silenced alerts also cover them, since the user chose to mute them. One item per workload; a crash loop whose last exit was an OOM kill is named for the OOM.
  - **Health:** critical or degraded from the list. With an empty list it is healthy, or **unknown** while alerting is not running (ADR-088). A crash-looping pod is shown as critical even without a running alert-worker, since its object says so.
  - **Warning events:** grouped by object and reason, with pod UIDs stripped. They are flagged when their object (or its workload) is in the list, or is one of WatchLog's own pods; for pods that no longer exist this uses the controllers' naming. The page hides both kinds and says what it hid.
- Consequences:
  - Strip and list can no longer disagree.
  - The overview shows a problem whose alert is silenced only as part of the silenced count.
  - Measured: 100 nodes / 3,000 pods with an hour of series, p95 76 ms (`WATCHLOG_BENCH=1`); kind from the browser, p95 59–76 ms.

## ADR-111: Cluster pages: system namespaces, workload reasons from the alert rules, cluster-wide events (cluster pages redesign)

- Date: 2026-11-01 · Status: accepted (maintainer, 2026-11-02) (the redesign is approved)
- Context: The Workloads, Nodes and Events pages were redesigned. A few choices go beyond layout.
- Decision:
  - **System namespaces are a setting** (`GET/PUT /settings/namespaces`, Settings → General). Default: kube-system, kube-public, kube-node-lease, local-path-storage, plus the namespaces WatchLog runs in (detected as for the service map). The Workloads page and the overview's top workloads hide them by default; one switch shows them. A migration widens the settings key check (ADR-107: no manual step).
  - **A workload's reason line uses the alert texts** (ADR-095). A firing alert about it comes first. Otherwise its pods are matched with the alert rules' own matchers (`POD_MATCHERS`, now exported from `alerts/defaults.ts`) and worded by `alertText`, so the page says what an alert would say even with alerting off. Then missing replicas, a failed Job or CronJob run, and an HPA whose metrics fail (from its Warning events).
  - **Jobs a CronJob started are not rows**; the CronJob shows its schedule and its newest finished run.
  - **Cluster-scoped objects have no namespace.** Kubernetes stores node events in "default"; the API returns `namespace: null` for Node, PV, Namespace and other cluster-scoped kinds. The top bar's namespace filter excludes them; the Events page's facet has "cluster-wide" (`ns=-`).
  - **Events summary:** `GET /events/summary` spreads each stored event's count evenly over its first..last seen time, in at most 48 buckets. Facets leave out their own filter. Markers are drawn for reboots, NotReady, OOM and evictions.
  - **Grouping happens in the browser** (`web/src/lib/events.ts`): one reason on two or more objects of one kind and namespace within 10 minutes is one row. Routine node start-up events (Starting, NodeReady, NodeHas…) fold into one "reported healthy" row. Grouped pages load 300 events, ungrouped ones 100.
  - **Long lists are virtualised with `@tanstack/vue-virtual`** (lists over 200 rows). It was already in the lockfile through reka-ui at the same version, so no new release-age exception was needed.
  - **The overview heatmap draws a fair share per node:** every failing pod, then the same number per node, up to 2,000. Each node's own count is shown, with "+N".
  - **The kubelet TLS notice links to the FAQ in the repository** (`docs/site/faq.md`): there is no docs site yet.
- Consequences:
  - Measured on the 15,008-pod / 501-node kwok data with an hour of series per pod, server side, 20 runs each after warm-up:
    - workloads p95 219 ms; pods p95 158 ms; nodes p95 159 ms (174 ms with heatmaps); overview p95 155 ms;
    - events list p95 ≤ 10 ms; events summary p95 477 ms over 7 days of all types, 278 ms over the 3 h the data covers.
  - The pod list is 7 MB at 15,000 pods, so the Workloads level no longer loads it; the Pods level does.
  - Request and limit bars compare a workload's total usage with request × its running pods.
  - "Up" on a node card is the time since it last became Ready, since no boot-time metric exists; a reboot resets it.

## ADR-112: One selected cluster; Docker fleets get every page (Docker parity)

- Date: 2026-11-01 · Status: accepted (maintainer, 2026-11-02)
- Context: Each page picked its own cluster: the Docker page showed the fleet, every other page the first Kubernetes cluster. So choosing `my-cluster` and opening Overview switched back to `kind-demo`. Docker fleets also had one page of their own instead of the cluster pages.
- Decision:
  - **One selection.** `web/src/stores/clusters.ts` holds the selected cluster. Only the switcher changes it, or a link's `?cluster=`. It stays in the URL and is remembered per user in the browser. With nothing remembered, it falls back to the first Kubernetes cluster, else the first fleet. The Kubernetes and Docker stores read it and never fall back to another cluster.
  - **Navigation by kind.** Kubernetes: Overview, Nodes, Workloads, Events, Service Map, Alerts, Settings. Docker: Overview, Hosts, Containers, Events, Service Map, Alerts, Settings. A page of the other kind redirects to Overview (router guard). Old `/docker` links redirect.
  - **Docker pages reuse the Kubernetes components**, not forks:
    - Hosts map into the node model the Nodes components read (Docker version for the kubelet's, running containers for pods, no requests).
    - Containers are rows with a problem, grouped by Compose project like namespaces.
    - Bars, heatmaps, list virtualisation and grouping are shared.
  - **Docker events** are stored with the Kubernetes events (same partitions and retention, ADR-061), with a new `host` column. The agent maps Docker actions to reasons and messages. A container keeps one row per reason and day when it is re-created.
  - **Docker problems** use the alert texts (ADR-095): unhealthy, restarting, OOM-killed, or exited non-zero within a day.
    - An OOM kill counts only for a container that stopped. Docker keeps the flag on running containers after a process inside was killed.
    - Containers on a host that stopped reporting are left out; the host's alert covers them.
  - **Docker change markers** come from complete snapshots: re-created (`recreate`), image changed (`image`), Compose project up or down (`compose`).
  - **The service map** groups containers by Compose project. Without eBPF it draws Compose networks and their containers. The agent now sends user-defined networks in the inventory.
  - **Host and node uptime** use a new series, `watchlog_node_boot_time_seconds`, from `/proc/stat`.
- Consequences:
  - Two migrations: the events `host` column, and the marker kinds.
  - The agent sends Docker events (231 ns and 4 allocations per event; at most 2,000 queued). It also sends one more series per host and networks in the inventory.
  - Agents before this version send no Docker events, networks or boot time. Those pages show what exists; uptime falls back to Ready since on nodes and is left out for hosts.

## ADR-113: DNS search-path misses are counted apart from DNS errors

- Date: 2026-11-02 · Status: accepted (maintainer, 2026-11-02: the approach; the details below are proposed)
- Context: With `ndots:5`, a resolver tries `example.com` under each search domain before the name itself (`example.com.<ns>.svc.cluster.local`, `example.com.svc.cluster.local`, `example.com.cluster.local`, then the node's domains). Each try ends in NXDOMAIN, so a healthy client calling `example.com` showed most of its lookups as failed.
- Decision:
  - **The kernel copies NXDOMAIN responses too**, up to the end of the question (at most 272 bytes: the header, a 255-byte name, type and class). Responses with answers are copied as before (ADR-104). The agent reads only the question name.
  - **A search-path miss** is an NXDOMAIN whose question name ends in `.<search domain>`. The search list is the agent's own `/etc/resolv.conf`: in a pod, kubelet gives every pod on the node the same list apart from the namespace entry, which `svc.<cluster domain>` already covers; in Docker it is the host's.
  - **The agent reports misses as `watchlog_dns_requests_total{rcode="search_miss"}`** and leaves them out of `NXDOMAIN`. Per drain it takes at most as many misses as the kernel counted NXDOMAIN responses for that container. Misses read just after a drain wait for the next one and are dropped after two.
  - **The backend leaves misses out of the lookups and the error ratio**, and therefore out of the DNS problem flag on the service map. Each DNS row has its own `searchMissPerSecond`, shown as a muted line.
- Consequences:
  - A missing name looked up by its short name still counts as an error: the resolver tries the name itself last, and that NXDOMAIN is outside the search domains.
  - Limit: a missing in-cluster name looked up by its full name (for example `old-svc.shop.svc.cluster.local` after the Service was deleted) is under a search domain. It counts as a miss, not an error. The workload's connections to it still fail on the map.
  - Pods with a custom `dnsConfig` search list get the node's list. Their own domains count as errors, as before.
  - If the ring buffer is full, a miss counts as NXDOMAIN, as before this change.
  - Measured on kind (3 nodes, `ndots:5`, the node's search domain included): a client fetching `example.org` every 2 s shows 0.0 % failed lookups (1.3 lookups/s, 3.0 search-path misses/s); before, the same traffic read 70 % failed. A client looking up a name that does not exist still shows 67 %.
  - CoreDNS's own row counts the failures it forwards upstream for its clients, so a client's real NXDOMAIN shows on both.
  - Cost: about 180 ns and 3 allocations per NXDOMAIN response (`BenchmarkSearchMisses`).
  - Older agents send no `search_miss`; their NXDOMAIN counts as before. Older backends count `search_miss` as an error, which is the old behaviour. No migration is needed.

## ADR-114: The marketing site moves to a private repository; its docs stay public

- Date: 2026-11-06 · Status: accepted (maintainer, 2026-11-06)
- Context: The marketing site (watchlog.io: landing, pricing, legal pages, the Cloud waitlist form) was in `site/`, with its deploy files in `deploy/site/`. It is not part of the product: self-hosters never build or run it. Keeping it here made its copy, pricing and legal text part of the AGPL release, and forks would ship a copy of the project's own marketing. The user docs are different: self-hosters need them next to the code, in the same pull requests that change behaviour.
- Decision:
  - **The site, its tests, CI and deploy files (nginx config, deploy script, DEPLOY.md) move to a private repository.** `site/` and `deploy/site/` are removed here, and so are the `site` workspace package and the site's CI step.
  - **What users need stays public here:** the docs (`docs/site/*.md`), the README screenshots (`docs/images/`), the design tokens and logo (`packages/design-tokens/`) and the Docker install's `compose.yaml`.
  - **The site's build reads them from this repository at a pinned commit.** Locally it reads a checkout next to it; CI checks out the pinned commit; deploys take the pinned commit with `git archive`, so uncommitted local edits are never deployed. `/docs` and `/security` render the same Markdown as before, and the site's build fails when a file it needs is missing.
  - **The design tokens are copied at build time, not installed as a git dependency.** The build already needs this repository for the docs, so one pinned commit covers docs, screenshots and tokens, and they can't drift apart. A git dependency would add a second fetch at install time, with its own credentials while this repository is private and its own ref to keep in step. `packages/design-tokens` is also a workspace package, and pnpm handles a monorepo subfolder fetched from git less well than a file copy.
  - **`pnpm check:private` fails if site code comes back:** `site/` or `deploy/site/`, a `nuxt.config` or `site.config` file, a `package.json` that depends on Nuxt, or the private repository's name. `docs/site/` is allowed.
- Alternatives:
  - Keep the site here and only keep its content out (rejected: the copy, prices and legal pages are content).
  - Move the docs to the private repository too (rejected: self-hosters read them in the repository, and the README, the dashboard's help links (`web/src/lib/links.ts`) and the release notes link to `docs/site/`).
  - A git submodule of this repository in the site's repository (rejected: the same pin as a JSON file, with more steps for every clone).
- Consequences:
  - Renaming or moving a file in `docs/site/`, `docs/images/` or `packages/design-tokens/` breaks the site's build at its next pin bump. The commit that does it should say so (CLAUDE.md).
  - While this repository is private, the site's CI reads it with a read-only deploy key. Remove the key at launch.
  - The site's files keep their `AGPL-3.0-only` headers from when they were here. That is the maintainer's choice to make in the private repository and changes nothing here.
  - ADR-012 (Nuxt 4) still applies to the site, now in its own repository. SPEC §9, §11.4 and §12 are updated.

## ADR-115: An 11 px type step, for uppercase micro-labels and chart axis labels only

- Date: 2026-11-06 · Status: accepted (maintainer, 2026-11-06)
- Context: SPEC §11.2's scale starts at 12 px, and the Tailwind theme resets the default sizes (`--text-*: initial`). 13 web files still used a `text-11` class, which therefore set no size at all (the text inherited its parent's), and nine scoped style blocks hard-coded `font-size: 11px`. Small text had drifted into secondary values, chips, timestamps and legends.
- Decision:
  - **SPEC §11.2 adds 11 px for two uses only:** uppercase micro-labels (letter-spaced section labels such as the service map's filter and panel headings and the events facets) and chart axis labels (ECharts `axisLabel`, the events histogram's ticks). Everything else is 12 px or more.
  - **`--text-11` is in `packages/design-tokens/theme.css`**, so `text-11` and `var(--text-11)` now work. No raw `11px` is left in `web/src`.
  - **The audit moved the rest to 12 px:** timestamps, counts, chips, legends, metric captions ("used / requested"), the map footer and search hints, the panel's definition labels, chart marker and threshold labels, and the severity glyph.
  - **`web/test/design-tokens-guard.test.ts` enforces it:**
    - `text-11` only on an element that is also `uppercase`;
    - `var(--text-11)` only in an uppercase rule or the tick labels;
    - `fontSize: 11` only on axis labels;
    - no `font-size: 11px`.
- Consequences: the 11 px labels now really are 11 px, where they inherited 12–14 px before. Some captions grow by 1 px. Charts are unchanged apart from their marker and threshold labels.

## ADR-116: Cluster destinations are never external; the cluster-agent pushes IP map changes

- Date: 2026-11-06 · Status: accepted (maintainer, 2026-11-06)
- Context: The Phase 4 service map acceptance passed 8/9 on 2026-11-05. For several minutes after the demo app's Services appeared, the first connections showed as externals named from DNS (`x:cart.<ns>.svc.cluster.local:9898`) or as bare Service nodes. There were three causes:
  - **The node agent pulled the IP map** when it drained (at most every 15 s), and the cluster-agent cached it for 5 s, so a new Service could be unknown for a drain or two.
  - **The map named a Service's workload only from _ready_ endpoints**, so a Service whose pods were starting (or scaled to 0) had no workload.
  - **A destination missing from the map fell through to "external"**, named by the client's own DNS lookup.
    Once such an edge is in the 10-minute window, it stays on the map.
- Decision:
  - **Never external.** A destination whose DNS name is under `svc.<cluster domain>` is a Service: `<svc>.<ns>.svc…`, and for headless pods `<pod>.<svc>.<ns>.svc…`. The cluster domain comes from the node agent's search list (the `svc.<domain>` entry, default `cluster.local`). While the map does not know the address, the flow goes to that Service by name. A name under the domain that names no Service is dropped and counted (`watchlog_agent_flow_cluster_unresolved_connections_total`).
  - **The workload behind a Service, whatever its readiness.** The IP map uses, in order:
    - every endpoint, ready or not;
    - else the pods its selector matches;
    - else the Deployments, StatefulSets and DaemonSets whose pod template it matches.
      For that, the informer cache now keeps pod template labels.
  - **Push.** The cluster-agent rebuilds the IP map on every Pod, Service, EndpointSlice, Node and workload change: 200 ms after the first change, at most once a second. It answers `GET /v1/ipmap?watch=1` with `If-None-Match` only when the map changes (or with 304 after 50 s), and marks that support with `X-Watchlog-Watch`. Node agents keep one watch open and resolve each drain against the pushed map.
  - **Backward compatible.** An older cluster-agent answers at once without the header, and the node agent goes back to polling every interval. An older node agent never asks to watch.
- Alternatives:
  - A shorter poll interval (rejected: every node agent multiplies the load, and it only shrinks the window).
  - A Kubernetes watch from every node agent (rejected: needs list/watch RBAC on Services, EndpointSlices and Pods for the DaemonSet, against ADR-066's single cluster-agent).
  - Re-mapping `svc.cluster.local` externals in the backend for older agents (rejected: the edge-detail lookup matches the agent's labels, so the edge would lose its detail; agents and backend ship together in the chart, and old series age out of the 10-minute window).
- Consequences:
  - A new Service's edges appear correct from their first drain. `deploy/test/k8s/servicemap-latency.py` measures the delay from Service creation to a correct edge: on kind (3 nodes), 14, 22 and 36 s (median 22 s), with no wrong edge in any round. That is the client's next call plus the 15 s drain, remote write and the query. The service map acceptance passed 9/9 three runs in a row (it was 8/9). The demo app's edges appeared 15 s after its pods were ready (35 s before).
  - The cluster-agent keeps one encoded map, rebuilt at most once a second during churn. Each node agent holds one idle HTTPS request.
  - A Service with no endpoints and no matching pods or workloads is still drawn as a Service.
  - Connections refused while a dependency starts used to land on a separate Service or external node. They now count on the right edge. With a keep-alive client, which opens no new connections once it is up, the edge reads failed until they leave the 5-minute window (measured on kind: frontend → cart, 4 s of refusals, "100% failed" for 5 minutes while traffic flowed). Health therefore counts failures only while an edge had some in the last minute: the failed share stays over 5 minutes and is still shown, but an edge without a failure in the last minute is not red (amended 2026-11-06, owner's decision). A recovered keep-alive edge turns healthy about a minute after the dependency is up.

## ADR-117: Ingest failures are counted, recorded per cluster, shown and alerted on

- Date: 2026-11-06 · Status: accepted (maintainer, 2026-11-06)
- Context: Since the overview redesign, every objects delta with a new namespace failed with 500 (the `namespace` change-marker kind was not allowed). The cluster-agent retried the same delta every 5 seconds, which held back every later pod change until the next 10-minute snapshot. Nothing showed it: the CrashLoopBackOff alert simply didn't fire, and only the cluster-agent's debug log knew.
- Decision:
  - **Agents count failures.** Node agents, Docker agents and the cluster-agent count every failed ingest request by endpoint (write, heartbeat, objects, events) and HTTP status (`network` without a response), as `watchlog_agent_ingest_failures_total`.
  - **The backend records them per cluster.** Every answer of 400 or above to an authenticated agent is recorded in `ingest_errors` per cluster and endpoint, except 429 (backpressure) and 401 (no cluster). The record keeps when the failure began, the last status and message, and a count. The next success clears it; a success is checked against the database at most once a minute per instance.
  - **The UI says so.** A cluster counts as failing while it has an uncleared error from the last 10 minutes. The overview (in its one API call) and Settings (the cluster list and the cluster page) show "Data delayed: ingest failing since …", with each failing endpoint, its status and message.
  - **A default rule fires.** "WatchLog ingest failing" (`watchlog.ingest.failing`) is critical after 5 minutes, one alert per cluster. It is evaluated and never held, even while every agent of the cluster looks silent, because failing heartbeats are one way of looking silent. Existing installs get it through `ensureDefaultRules`, with no migration.
  - **The cluster-agent stops retrying the same delta.** After 6 failed deltas in a row (30 s), rejected or not delivered, it sends a fresh snapshot instead. If that fails too, the number of failures before the next one doubles, up to the 10-minute snapshot interval. A rejected delta chunk is now a failure, not a silent drop.
- Consequences:
  - A backend bug like the namespace marker shows within minutes: a banner, an alert, and a counter per status.
  - Failures the backend never sees (unreachable, a proxy's 502) show only in the agents' counters, and only once their metrics get through. The UI's banner covers what the backend answered.
  - One more table and one conditional update per minute per cluster and endpoint while ingest works.

## ADR-118: Processes wait for PostgreSQL on start instead of exiting

- Date: 2026-11-06 · Status: accepted (maintainer, 2026-11-06)
- Context: On a fresh install every pod starts at once. The alert-worker queried PostgreSQL before it accepted connections, or before the backend's migrate init container had created the tables, and exited. On kind it restarted 5 times, and the overview's first screen said "watchlog-alert-worker is crash-looping". That is not a first impression we want.
- Decision:
  - **Wait, don't exit.** The backend, the alert-worker and `migrate` wait for the database before doing anything else (`waitForDatabase`). They retry with a backoff from 1 s doubling to 10 s, and log "waiting for database" once and then every 30 s. Retries happen while PostgreSQL is not ready yet: refused, not resolvable yet, timed out, starting up (57P03), or its tables are not migrated yet (42P01).
  - **Misconfiguration fails at once:** a wrong password or a missing database exits as before, with the actionable message. So does still waiting after 5 minutes (`WATCHLOG_DB_WAIT_SECONDS`).
  - **Helm:** the backend and the alert-worker have a startup probe (6 minutes) that holds their liveness probes off while they wait, so Kubernetes counts no restart.
  - **Compose:** `migrate` already waited for a healthy PostgreSQL, and the backend and alert-worker for `migrate`. The backend now has a healthcheck, and `web` starts once it is healthy.
- Consequences:
  - A fresh install shows no restarts and no crash-looping WatchLog pod.
  - A database that never comes up is reported after 5 minutes instead of at once, which is still a crash, with the same message.

## ADR-119: Microsoft Clarity on the marketing site only, with consent; never in the product

- Date: 2026-11-07 · Status: accepted (maintainer, 2026-11-07)
- Context: SPEC §9.3 planned self-hosted Plausible or Umami for the marketing site. The maintainer wants session recordings and heatmaps of the site to see where visitors get stuck, and chose Microsoft Clarity. The product is self-hosted and promises that nothing leaves the user's infrastructure unless they configure it; the Cloud admin panel holds subscribers' addresses.
- Decision:
  - **Site only.** Clarity runs on watchlog.io: in the production build, on the canonical host, never in development or preview builds. The dashboard (`web/`), the agents, the backend and the Cloud admin panel never load it. `web/test/no-analytics-guard.test.ts` fails if "clarity" appears anywhere in `web/`.
  - **Consent first.** Nothing is requested from Microsoft until the visitor clicks Accept. Clarity's own "no-consent" mode was measured and not used: it keeps cookies off watchlog.io, but loading its tag lets Microsoft set third-party cookies on its domains before any choice. Accept loads the tag and grants analytics storage only (no ads). Decline, or no choice, means Clarity never loads; Decline after an Accept erases its cookies. A small bar with two equal buttons asks once; the choice is remembered and can be changed from the footer.
  - **Masking.** Every form field, including the waitlist email, is masked in recordings. The waitlist pages and any URL carrying a token never load it.
  - **CSP.** The site's CSP allows exactly the Clarity hosts it needs, in script-src, connect-src and img-src.
  - **Disclosure.** The site's privacy page says what Clarity collects, why, how to opt out, and that Microsoft processes it.
- Consequences:
  - SPEC §9.3 now names Clarity for the site, with these limits; UTM capture on signup is unchanged.
  - The site makes third-party requests to Microsoft; the product still makes none.

## ADR-120: The dashboard works on phones and tablets

- Date: 2026-11-07 · Status: accepted (maintainer, 2026-11-07)
- Context: An alert arrives on a phone, and the link opens the dashboard there. The layout assumed a desktop: below 768 px the sidebar shrank to an icon rail that couldn't switch clusters, wide tables scrolled sideways, and many controls were 20–36 px tall.
- Decision:
  - **Breakpoints:** 360, 390, 768, 1024 and 1280 px are tested. At 1024 px and above the layout is unchanged.
  - **Below 1024 px:** the sidebar is an off-canvas drawer behind a menu button, closed on every navigation. The cluster switcher moves into the top bar. Touch targets are at least 44 px; links inside running text are exempt, and a checkbox or radio counts through its label. Pod heatmap squares are too small to tap there, so they only show, and the node's row and the pod list lead to each pod.
  - **Below 768 px:** the cluster, the namespace or host filter and the time range share one sheet behind a button that shows the cluster and the range. Wide tables become stacked cards. Pickers (ComboBox) open as a full-width bottom sheet with their own search field. The rule editor is a full-screen sheet. The service map opens on Connections, with an "Open map" button; the map pans with one finger and zooms with two. Its nodes scale with the zoom, so they are exempt from the 44 px rule.
  - **Everywhere:** no horizontal page scroll; a code block, a table inside its card or a chart may scroll inside itself. Text is never below 12 px, except the 11 px uppercase micro-labels (ADR-115).
  - **Tests:** `pnpm -C web test:responsive` (Playwright, the installed Google Chrome) visits every route at each breakpoint against a running dashboard with data. It fails on horizontal page scroll, text under 12 px or a touch target under 44 px, takes screenshots at 390×844 and 768×1024, and checks touch pan and pinch on the map. It needs a dashboard with data, so it is not in CI.
- Consequences:
  - SPEC §11.3's app shell describes the drawer and the sheet.
  - New UI keeps to the same rules; the responsive suite catches regressions when it runs.

## ADR-121: Nothing of a shared host leaks: the eBPF pod filter, node metrics scope and node capacity

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context:
  - With kind or k3d each Kubernetes node is a container, and all nodes share the kernel of the machine they run on. The target is a production machine that also runs MicroK8s, plain Docker containers and other sites; nothing about that machine may appear in WatchLog.
  - **Flows.** The flow programs (ADR-099) ran for every task on the kernel. User space dropped flows whose cgroup is no known pod container (`watchlog_agent_flow_unattributed_connections_total`, ADR-106), so nothing reached the service map, but every connection and DNS query of the machine was recorded in the kernel's maps first, and on kind every node agent recorded the whole machine's traffic three times.
  - **Node metrics.** The host collector reads `/proc/stat`, `/proc/meminfo`, `/proc/loadavg`, `/proc/diskstats` and `statfs`, which are host-wide whatever the node's namespaces: a kind node reported the machine's CPUs, memory, load, block devices, filesystem sizes and boot time.
  - **Capacity.** Kubernetes Node objects of kind and k3d nodes report the machine's capacity (measured: 16 CPU / 61 GiB on every node, whatever the node container's limits), and the UI showed it as each node's allocatable.
- Decision:
  - **The pod filter (Kubernetes mode, default on, `agent.networkFlows.podFilter`, `--ebpf-pod-filter`).**
    - Kernel: a `roots` hash map (cgroup id → 1, 16 entries), a `filter` array map (on/off) and a per-CPU `filtered` counter array. At the only three places the cgroup is taken in process context (SYN_SENT in `on_state`, `known_or_adopt`, `dns_query`), with the filter on, the event is recorded only if the current task's cgroup or one of its ancestors is in `roots`; otherwise it is counted (connections and DNS queries; adoption attempts are not counted, since they run on every send and receive) and nothing enters any map. Later hooks (ESTABLISHED, CLOSE, retransmits, bytes, DNS responses and the ring buffer) only look up sockets recorded there, so they need no check.
    - **Why a CO-RE walk:** `bpf_get_current_ancestor_cgroup_id()` is not allowed in tracing programs on the 5.8 minimum (SPEC §6.1). The walk reads `bpf_get_current_task()->cgroups->dfl_cgrp`, compares `cgrp->kn->id` with the map and moves to `cgrp->self.parent` (`self` is struct cgroup's first member), at most 16 levels. `kn->id` is what `bpf_get_current_cgroup_id()` returns and the cgroup directory's inode, the key user space already uses (ADR-099); measured equal on kernel 6.10 (`TestKernelPodFilter`, privileged container on Docker Desktop: a task one cgroup below a root is recorded under its own directory's inode) and on kernel 6.8 (kind on Ubuntu 24.04, `isolation-test.sh`). The verifier accepts the walk on both; 5.8 itself was not available to test.
    - User space: the roots are the inodes of the node's kubepods cgroups (`kubepods.slice`, `kubepods`, kind's `kubelet.slice/kubelet-kubepods.slice`), found where `PodContainers` looks. They are looked up again every interval (the kubelet may start after the agent); a scan that finds none keeps the last roots. The filter turns on only once a root is known, so an agent never records nothing by mistake. Docker mode is unchanged (no filter).
    - Self-metrics: `watchlog_agent_flow_pod_filter` (0/1), `watchlog_agent_flow_filtered_connections_total`, `watchlog_agent_dns_filtered_queries_total`; also `watchlog_agent_dns_unattributed_queries_total` for the user-space drop of DNS stats, which was silent.
    - The user-space drop stays as defence in depth (unit test: an unknown cgroup gives no edge and no DNS series, only the counters).
  - **Node metrics scope (`agent.nodeMetricsScope`, `--node-metrics-scope`, `WATCHLOG_NODE_METRICS_SCOPE`: `host` | `cgroup` | `auto`, default `auto`).**
    - `cgroup` reads the root of the cgroup namespace the agent sees (`<sys>/fs/cgroup`, the node container's cgroup):
      - CPU count: `cpu.max` quota / period, else the size of `cpuset.cpus.effective`, else the kernel's count. CPU seconds: `user` and `system` from `cpu.stat`, and an `idle` counter that grows by (cores × elapsed − usage) between scrapes and never backwards, so the backend's CPU % (non-idle over all modes) is usage over the limit. The first value is (cores × time since the node started − usage), so an agent restart continues about where it was.
      - Memory: total is `memory.max`; when it is `max`, the machine's `MemTotal`, and the agent logs it. Available is total − (`memory.current` − `inactive_file`), the working set as for containers; free is total − `memory.current`; cached is `file`. The backend's used = total − available is unchanged.
      - No load average (host-wide). Boot time is the node container's start: the kernel's `btime` plus `/proc/1/stat` start time of the node's PID 1 (neither is sent on its own).
      - Disks: `io.stat` summed over devices with `dev="all"`; no device names, no filesystem sizes (statfs of the node's mounts gives the machine's disks). The disk usage column and the disk usage rule stay empty for such nodes; documented.
      - Network: unchanged, `/proc/1/net/dev` of the node's network namespace (the node container's interfaces; `lo` and `veth*` skipped).
    - `auto` picks `cgroup` in node mode when the node looks like a container: `/.dockerenv`, `/run/.containerenv` or `/kind` in the node's root filesystem, or a cgroup v2 root that has `cpu.max` or `memory.max` (only non-root cgroups have them, so the node runs in a cgroup namespace below the kernel's root: a container or an LXC guest). Only files are read; never another process's environment. A Docker host's `auto` is `host`. `cgroup` without cgroup v2 falls back to `host` with a warning.
  - **The capacity rule.** The heartbeat carries `node_scope` and, in cgroup scope, `node_cpu_cores` and `node_memory_bytes` measured by the agent. When a node's agent reports `node_scope: cgroup`, the backend uses those as the node's capacity everywhere the UI shows it: the nodes list, the node page and the overview's CPU and memory totals and node cards (`nodeCapacity()` in `kubernetes/views.ts`). Otherwise the Node object's allocatable is used as before. Pods capacity still comes from the Node object.
  - Host names: the node agent's name is `NODE_NAME` (the Node's name, i.e. the node container's name on kind); the machine's host name is never read in Kubernetes mode.
- Cost (measured on a Lima VM, Ubuntu 24.04 arm64, kernel 6.8, 4 vCPUs; kind with 3 nodes, so 3 node agents attach their programs to the one kernel; the demo app running; a Python process on the VM making about 870 TCP connections a second to a local listener plus 100 DNS queries a second; per-program cost from `kernel.bpf_stats_enabled` and `bpftool prog show`, summed over the 3 agents; 60 s per phase):

  |                                                                 | filter on             | filter off                                                        | no agent        |
  | --------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------- | --------------- |
  | node agents' CPU, all 3 together                                | 0.60–0.72 % of a core | 1.63 % of a core                                                  | —               |
  | `on_state` (≈ 30 calls per outsider connection across 3 agents) | 142–168 ns/call       | 190 ns/call                                                       | —               |
  | `on_dns_send`                                                   | 519–679 ns/call       | 507 ns/call                                                       | —               |
  | `on_dns_recv`                                                   | 305–365 ns/call       | 3,521 ns/call (host NXDOMAIN responses copied to the ring buffer) | —               |
  | connect loop at full speed, 3 × 15 s                            | 15,669–16,677/s       | 15,841–16,249/s                                                   | 15,730–16,717/s |
  - The walk costs less than the map updates it saves: per outsider connection the three agents' `on_state` time drops from about 5.7 µs to about 4.5 µs, and the agents no longer drain, attribute and drop the host's flows and DNS responses in user space (agent CPU halves). A host DNS lookup no longer costs a 512-byte ring-buffer copy per agent.
  - The connect loop's throughput is the same in all three phases within run-to-run noise (about ±3 %): at 16,000 connections a second the client, not the hooks, is the limit, so the hooks' total (a few µs per connection, as above) is the better measure.

- Alternatives:
  - `bpf_get_current_ancestor_cgroup_id()` (rejected: not available to tracing programs on the minimum kernel).
  - A per-cgroup verdict cache in the kernel (rejected for now: with the walk the hook is already cheaper than without the filter, 142–168 vs 190 ns per call; a cache would hold host cgroup ids in the kernel and need invalidation when roots change).
  - Only the user-space drop (rejected: host traffic was still recorded in the kernel's maps, three times on kind).
  - LXCFS-style reading of `/proc` through the node's view (rejected: not present on kind or k3d nodes, and not every runtime offers it).
  - Correcting capacity in the cluster-agent from the Node object (rejected: the API server reports the machine's capacity; only the node's own agent can measure its limits).
- Consequences:
  - On kind, k3d or LXC nodes the service map, DNS rows and node pages show only the cluster; a process or container next to the cluster never appears and is only counted.
  - A node in cgroup scope has no load average, no filesystem sizes and no per-device disk I/O.
  - Upgrades need nothing: both values are read nil-safe (`deploy/test/helm/upgrade-test.sh` checks old values give the defaults); an older backend rejects heartbeats with the new capability fields (`additionalProperties: false`), which ships together with the agent in the chart.
  - The BPF builder takes `DEBIAN_MIRROR` (empty in CI) where `deb.debian.org` is unreachable; the builder reproduced the committed objects bit for bit before the change.

## ADR-122: A read-only demo mode, for a public demo of a sample cluster

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: The launch needs a live demo (demo.watchlog.io) where anyone can click through a real dashboard with a sample cluster, without signing up or installing anything. A normal installation can't be shared that way: every visitor would need an account, and an admin's session could change rules, channels and tokens, or read alert channel targets. Hiding buttons doesn't make it safe; the server has to refuse.
- Decision:
  - **One switch.** `WATCHLOG_DEMO_MODE=true` on the backend (the Helm value `demoMode`, default `false`, read nil-safe per ADR-107; `WATCHLOG_DEMO_MODE` in the Compose file). Only the backend reads it. The alert-worker, the web image and the agents are unchanged.
  - **Passwordless viewer sessions.**
    - `POST /api/v1/demo/session` signs the visitor in as one shared viewer account, `demo@watchlog.invalid` (`.invalid` is reserved, RFC 2606). It answers 404 when demo mode is off.
    - The account is made, or put back to a viewer, at start, in the installation's org. If there is no org yet, demo mode creates the default one, so the Helm bootstrap cluster has an org to join.
    - The account's password hash isn't an argon2 hash, so password sign-in always fails. `POST /auth/login` is refused in demo mode anyway.
    - **Demo sessions are stateless:** a cookie `wl_demo.<issued>.<expires>.<HMAC-SHA256>`, signed with a key derived from `WATCHLOG_SECRET_KEY` (HKDF, its own label). There is no database row, so visitors cost nothing to keep and nothing has to be cleaned up. A demo session ends 2 hours after the last request: it is renewed at most every 10 minutes. Sign-out clears the cookie; a copied cookie stays valid until it expires, which a read-only viewer session can afford. Out of demo mode a demo cookie is refused (401). We chose this over short-lived rows plus periodic cleanup because rows need a cap, a cleanup job and a decision about which visitors to drop under load; a signed cookie needs none of them.
    - The cookie has the normal session's name and attributes (HttpOnly, SameSite=Lax, path /), and Secure by the same per-request rule as the normal session cookie (ADR-123): over https, from the socket or a trusted proxy's `X-Forwarded-Proto`.
    - Starting a demo session is rate-limited to 20 a minute per visitor; a visitor with a valid demo cookie keeps it.
    - The account doesn't count as a user for first-run setup. Setup can still run after demo mode is turned off, and it joins the demo's org. At a start without demo mode, every demo session is ended.
  - **Every change is refused in one place.** An `onRequest` hook (`backend/src/plugins/demo.ts`) answers 403 to any request that isn't GET, HEAD or OPTIONS, for every user including admins and anonymous callers. It runs before authentication, rate limits and body parsing. The answer is an RFC 9457 problem: type `urn:watchlog:problem:demo-read-only`, and as `detail` the message "This is a read-only demo. Install WatchLog to try this on your cluster." It also carries `code: "demo_read_only"` and that text as `message`. It goes by the route pattern and lets through only:
    - `POST /api/v1/demo/session`: starts a demo session;
    - `POST /api/v1/auth/logout`: ends the caller's own session;
    - `POST /api/v1/query/range`: a read; chart queries are POSTed for their JSON body;
    - `/ingest/*`: the agents' token-authenticated writes. Agents also call the cluster-agent's `/v1/ipmap` and `/v1/podmap`, but those are served by the cluster-agent, not the backend.
  - **Queries stay small (demo mode only):**
    - every `range`, `from`/`to` and `step` a request can carry, in its query string or JSON body, is checked in one hook: at most the last 24 hours (400 "The demo shows at most the last 24 hours."), and at most 1,000 points per series for an explicit `step` (400). The UI drops its 7-day choice in the demo. An alert's chart spans at most a day.
    - one rate limit per visitor, 120 requests a minute, is shared by every route that queries VictoriaMetrics (`POST /query/range`, the cluster pages, the alert chart). Above it the answer is 429 with `Retry-After`. 120 rather than 60 because one page load issues up to about 10 such requests.
    - each VictoriaMetrics query from the API is aborted after 10 s (15 s otherwise).
    - the chart's `victoriametrics.extraArgs` (list or map, unset by default) lets the demo set VictoriaMetrics' own limits (`-search.maxQueryDuration`, `-search.maxUniqueTimeseries`, `-search.maxConcurrentRequests`).
  - **Per-visitor limits need the visitor's address.** Caddy also replaces `X-Forwarded-For` with its own peer, so behind a proxy in front of Caddy every visitor has the same `request.ip`. That also affects the existing sign-in and setup limits. `WATCHLOG_CLIENT_IP_HEADER` (Helm `backend.clientIpHeader`, unset by default) names a header the front proxy sets to the visitor's address, e.g. nginx's `X-Real-IP`, which Caddy passes through. Every rate limit keys on it when it holds an IP address and comes from a trusted proxy (ADR-123). Set it only when the front proxy always overwrites that header.
  - **Configuration without the API: a seed file.** `WATCHLOG_SEED_FILE` (Helm `seed`, rendered to a ConfigMap mounted read-only, with a checksum annotation that restarts the backend on change) holds alert rules in the shape of `POST /alert-rules`. The cluster is given by name or id, or null for every cluster. There are no channels, so nothing secret goes in.
    - At every start, after the bootstrap cluster, each rule is created if the org has no threshold rule with that name. A rule is never overwritten, so edits survive and a changed rule needs a new name. The work runs under an advisory lock, so several replicas apply it once.
    - A rule that can't be created (unknown metric, unknown cluster, invalid scope) is logged and skipped. An unreadable or invalid file stops the backend at start with the path and the problem.
    - With no org yet, it waits and is applied when first-run setup completes.
    - It works with or without demo mode. It is how the demo gets its rules, and demo mode never has to be turned off.
  - **GETs with side effects are refused too:** `GET /settings/telegram/reachability`, which calls the Telegram Bot API on every request. `GET /alert-rules` still writes missing default rules (`ensureDefaultRules`), which is the server's own idempotent seeding, not a visitor's change.
  - **No secret-adjacent data in demo mode:**
    - the cluster page lists no tokens, not even prefixes;
    - `GET /settings/smtp` answers `null`;
    - the Telegram proxy answers none;
    - alert channels show only type, name, rule count, times and whether a Telegram chat is connected: no recipients, URLs, bot or chat names, secret endings or last errors;
    - alert deliveries and notifications have no error text.
  - **In every mode, a URL never shows a password.** The Telegram proxy and the webhook URL hide a password in the userinfo, and the values of query parameters whose names look secret (token, key, secret, signature, …), behind `****`. Saving the proxy form unchanged keeps the stored password. Before this change, any signed-in user, viewers included, could read a proxy password that had been set in the UI or through `HTTPS_PROXY`.
  - **The web:**
    - `GET /setup` now also returns `demoMode`, and `required` is false in demo mode.
    - The sign-in page shows one "Enter live demo" button instead of the form. `/` and every page lead there for anonymous visitors, and `/demo` enters at once, for links from the site.
    - Every page has a banner: "Live demo · sample cluster · Install yours in 5 minutes →", linking to https://watchlog.io/docs/install/.
    - The controls that change something are hidden: `canManage` is false in demo mode whatever the role, and the cluster page has no token section. Sign-out stays.
    - A 403 `demo_read_only` from any call shows as a toast, a new `Toast` component (SPEC §11.3).
    - Nothing in demo mode loads analytics or makes a request to a third party (ADR-119).
- Alternatives:
  - A normal installation with a published viewer password (rejected: one shared password gets changed or locked out, and a viewer still saw channel targets).
  - Hiding the controls only (rejected: the API stays writable).
  - One session token for every visitor (rejected: one visitor's sign-out would sign out everyone).
  - Read-only per role, using the existing viewer role alone (not enough: an admin session on the demo server could still change everything; demo mode refuses for every role).
  - A separate demo build of the web with fixture data (rejected: it would drift from the product; the demo should be the real thing on a real cluster).
- Consequences:
  - Running the demo takes no write access. Its rules come from the seed file, so demo mode is never turned off. While it's on, no admin can sign in.
  - `backend/test/demo.test.ts` registers every route and checks that each non-GET route outside the allowlist answers 403 with the code and message, for an admin, a demo visitor and an anonymous caller. A new changing route is refused without anyone having to remember it.
  - `web/e2e/demo.spec.ts` checks the demo end to end against `WATCHLOG_DEMO_MODE=true pnpm dev`, and skips otherwise. `pnpm -C web test:responsive` takes `WATCHLOG_E2E_DEMO=true` and then enters through the demo instead of a password.
  - Demo visitors add no database rows. Rotating `WATCHLOG_SECRET_KEY` signs every demo visitor out.
  - `backend/test/demo.test.ts` also covers ingest. Every `/ingest/*` route answers 401 without a valid cluster token, whatever cookie comes with it (a demo cookie, an admin's session), in both modes.
  - The normal session cookie's Secure attribute is decided in ADR-123.
  - SPEC §8.1 gains `POST /demo/session`. SPEC §11.3's Toast now exists in `web/src/components/ui/ToastHost.vue`.
- Amended 2026-11-08 (release 0.2.0): demo mode blanks `kernelVersion` in every JSON answer, and with it in the REST API and MCP. A demo's nodes may share their host's kernel, whose exact version reveals the host's patch level.

## ADR-123: Trusted proxies decide the visitor's address and the session cookie's Secure attribute

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: Measured with caddy 2.11, as in the web image: Caddy replaces `X-Forwarded-For` with its own peer and `X-Forwarded-Proto` with its own scheme (http), and passes `X-Real-IP` through unchanged. With nginx, an ingress or Cloudflare terminating TLS in front of Caddy, the backend therefore saw every visitor at the same address and every request as http:
  - the per-IP rate limits (sign-in, setup, the demo's session and query limits) were effectively global;
  - the session cookie was never Secure (`request.protocol === 'https'`).

  ADR-122's `WATCHLOG_CLIENT_IP_HEADER` fixed the address, but trusted the header from any peer.

- Decision:
  - **A trust list.** `WATCHLOG_TRUSTED_PROXIES` (Helm `backend.trustedProxies`, nil-safe; Compose passes it through) lists comma-separated CIDRs or addresses. The default is loopback and private ranges (`127.0.0.0/8`, `::1`, `10/8`, `172.16/12`, `192.168/16`, `fc00::/7`), which covers the web container in Compose and Kubernetes. The backend judges the socket's peer address (an IPv4-mapped IPv6 address counts as IPv4). An invalid entry stops the backend at start.
  - **The visitor's address** (`plugins/client-ip.ts`, used by every rate limit):
    - with a client-IP header configured and a trusted peer, the header's first value if it is an IP address;
    - from an untrusted peer, the socket address, so a client that reaches the backend another way cannot pick its bucket;
    - with no header configured, unchanged (`request.ip`).
  - **The session cookie's Secure attribute is decided per request.** `WATCHLOG_COOKIE_SECURE` (Helm `cookieSecure`, nil-safe; Compose passes it through) is `auto` by default. Under `auto`:
    - Secure when the socket is TLS, or a trusted peer sent `X-Forwarded-Proto: https` (first value);
    - otherwise not, so plain-http installs (LAN, local development) keep a cookie they can use.

    `always` and `never` override. The same rule applies to sign-in, setup, sign-out and the demo cookie (ADR-122), replacing the demo's "Secure unless `NODE_ENV=development`".

  - **The web image's Caddy trusts private ranges** (`servers { trusted_proxies static private_ranges }`), so a TLS proxy's `X-Forwarded-Proto` reaches the backend. Measured: `X-Forwarded-Proto: https` and `X-Real-IP` pass through. `X-Forwarded-For` keeps Caddy's own peer, as before, by `header_up X-Forwarded-For {remote_host}` on both `/api` and `/ingest`. Without that header_up, Caddy appends the client's own `X-Forwarded-For`, and the backend's `request.ip` (trustProxy) would take the client-supplied leftmost address. Caddy logs that this header_up is "unnecessary"; measured, it isn't.
- Alternatives:
  - Secure whenever `WATCHLOG_PUBLIC_URL` is https (rejected: it breaks sign-in for anyone who opens an https-configured install over plain http).
  - Fastify's `trustProxy` with a CIDR list instead of `true` (not enough: Caddy still overwrote `X-Forwarded-Proto` and `X-Forwarded-For`, and the visitor's address arrives in `X-Real-IP`, which `trustProxy` doesn't read).
  - Trusting the client-IP header from any peer (ADR-122's first version; rejected: spoofable when the backend is reachable other than through the proxy).
- Consequences:
  - Behind a TLS proxy that sets `X-Forwarded-Proto` (the demo's nginx does), session cookies become Secure with no configuration. Existing sessions get the attribute at their next sign-in.
  - A client on a private network that connects to Caddy directly can send `X-Forwarded-Proto: https` and get a Secure cookie over http, which only breaks its own sign-in. It cannot choose its address: `X-Forwarded-For` stays Caddy's peer, and the client-IP header is off unless configured.
  - With `WATCHLOG_CLIENT_IP_HEADER` set, anyone who can reach Caddy without passing the front proxy can name any address, because Caddy itself is a trusted peer. Set the header only where the front proxy is the only way in. For the demo, Caddy is published on 127.0.0.1 behind nginx.
  - Docs: `docs/site/configuration.md` gains "Behind a reverse proxy".
  - Tests:
    - `backend/test/proxy.test.ts`: trusted and untrusted peers, separate buckets per visitor behind a trusted proxy, one bucket per untrusted peer, and `auto`/`always`/`never` for unit and end-to-end cookies, including the demo cookie;
    - the Caddyfile was checked in a throwaway caddy:2-alpine container.

## ADR-124: Docker is a first-class target: every feature ships for Kubernetes and Docker

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: WatchLog monitors Kubernetes clusters and Docker fleets (SPEC §4.4). Planning notes from before the launch suggested freezing Docker support and deciding its future from funnel data. Features then risk shipping for Kubernetes first and for Docker "later", which leaves Docker users with a weaker product and a growing list of gaps.
- Decision:
  - **Standing rule:** every WatchLog feature ships for both Kubernetes and Docker in the same release, unless an ADR explains why one side cannot have it (for example, a Kubernetes object that has no Docker equivalent).
  - **The same vocabulary per side:** Kubernetes uses namespaces, workloads and pods; Docker uses hosts, Compose projects and containers. APIs, tools and messages say which kind of cluster they describe.
  - **Tests and docs for both:** contract and end-to-end tests run against a kind cluster and a Docker host (the Docker agent); docs give examples for both.
  - This supersedes any earlier planning text that called Docker support frozen or tied its future to activation numbers.
- Consequences:
  - SPEC §4 states the rule; the workspace's working rules repeat it.
  - Feature estimates include the Docker side from the start.
  - The live demo is Kubernetes only for now; a Docker demo host is a follow-up, not a reason to ship features for Kubernetes only.
- Amended 2026-11-17 by ADR-207 (0.9.0): the rule is **"Kubernetes and Servers, always both"**. Docker fleets became Server fleets and Docker one source of workloads on a server, so every feature ships for Kubernetes clusters and for Server fleets with all three sources (services, process groups, containers). The vocabulary per side: Kubernetes keeps nodes, pods and workloads; Servers say servers, services, processes and containers.

## ADR-125: Personal API tokens, read-only in v0.2

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: v0.2 lets people connect their own AI assistant (ADR-127) and scripts to WatchLog. Both need a credential that is not a browser session. SPEC §8 already names `Authorization: Bearer wl_pat_…`.
- Decision:
  - **Format and storage:** `wl_pat_` followed by 256 random bits (base64url), shown once. Stored as a SHA-256 hash with a display prefix, as cluster tokens are (ADR-040); a 256-bit random value needs no slow hash.
  - **Scope:** `read` only in v0.2. It allows the public GET routes (ADR-126), `POST /api/v1/query/range` (a read sent as POST) and `/mcp`. Everything else answers 403 `urn:watchlog:problem:token-scope`. A token can never manage tokens, users, setup or alerting settings. A write scope may follow in a later version with its own ADR.
  - **Expiry:** chosen at creation, default 90 days; "never" is allowed and marked in the list. Expired and revoked tokens answer 401.
  - **Revocation** is immediate: tokens are checked on every request, with no cache.
  - **Last used:** time and IP, written at most once a minute per token.
  - **Limits:** at most 10 active tokens per user (409 `token-limit`). Rate limits per token: 300 requests a minute for the REST API, 60 tool calls a minute for MCP; 429 with `Retry-After` above that.
  - **Token history:** created, revoked, expired and first use from a new IP are recorded per token and shown on its row. This is not the general audit log, which stays Enterprise (SPEC §4.10).
  - **Requests:** a request with both a token and a session cookie is refused (400), so it is never ambiguous which credential applies. Token requests skip the Origin/CSRF check, which protects cookie sessions only.
  - **Demo mode:** creating a token is refused like every write (ADR-122). The demo's public MCP token is the only exception (ADR-130).
  - **Upgrades:** a new table; nothing to do on existing installs (ADR-107).
- Consequences: Settings gets an "API tokens" tab. The UI waits for a mock-up.
- Amended 2026-11-08, after the mock-up review:
  - **Expiry reminder:** an email 7 days before a token expires, through the SMTP settings already used for email alerts. It is skipped silently when SMTP isn't configured.
  - **Listing:** expired and revoked tokens stay listed for 30 days with their history, their last-used IP shortened (/24, /48), then are deleted.
  - **The list** shows the prefix (`wl_pat_` and 4 characters) followed by "…", never more of the value.
  - **The one-time reveal** offers setup for Claude Code, Claude Desktop (`mcp-remote`), Cursor and the REST API, with the address taken from the instance's public URL. "Done" stays disabled until the user confirms they have copied and stored the token.
  - **In demo mode** the page shows the demo's public MCP token (ADR-130) with a ready Claude Code command, and "Install WatchLog" instead of token creation.
- Amended 2026-11-08, as built (v0.2 slice 1):
  - **What `read` allows:** every `GET`/`HEAD` under `/api/v1` except settings, alert channels, token management, auth, setup and demo; plus `POST /query/range` and `/mcp`. A route-walk test pins the exact set for a Kubernetes cluster and a Docker fleet, so any new GET route needs a decision. Slice 3 may narrow this to the routes tagged `public` (ADR-126).
  - **Errors:** a token sent with a session cookie answers 400 `urn:watchlog:problem:token-with-session`. 401 and 403 carry `WWW-Authenticate: Bearer` with `invalid_token` or `insufficient_scope`.
  - **Country:** the last-used country is taken only from a trusted proxy's header named in `WATCHLOG_CLIENT_COUNTRY_HEADER` (Helm `backend.clientCountryHeader`, empty by default); there is no GeoIP.
  - **History cap:** at most 50 "new IP" events per token.
  - **Hidden from tokens:** cluster-token prefixes are not returned to token requests, as in demo mode.
- Amended 2026-11-08, v0.2 slice 2:
  - **No error text for tokens:** `GET /alerts` and `GET /alerts/:id` leave out notification and delivery error text for token requests, as in demo mode. That text can carry an SMTP host or user, or part of a webhook URL, and a token's reader may pass it on. Sessions still see it.
  - **`read` becomes an allowlist (built in slice 3):** a token may read only the routes tagged `public` (ADR-126), plus `/mcp`, instead of every GET minus a deny list. A new route is closed to tokens until it is tagged. The route-walk test stays as the guard, for a Kubernetes cluster and a Docker fleet.

## ADR-126: A public, stable REST API for tokens

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: once tokens exist, people write scripts against the API. Nothing so far said which routes they can rely on.
- Decision:
  - **Public routes**, tagged `public` and documented: the cluster list and detail, overview, nodes, workloads, pods, namespaces, events and their summary, change markers, Docker hosts and containers, the service map and its edges, alerts and alert detail and chart, alert rules (read), silences (read), `POST /query/range` (catalog keys only), `GET /me`, `GET /health`.
  - **Internal:** setup, auth, demo, settings, alert channels, every write, and `/ingest/*`. They may change without notice.
  - **Versioning:** stays `/api/v1`. Additive changes are allowed at any time. A breaking change to a public route needs `/api/v2` or a deprecation that lasts two minor versions.
  - **The spec:** `GET /api/v1/openapi.json` serves the public routes with a `bearerAuth` security scheme. A committed snapshot of the public spec fails CI on a breaking change.
  - **Docs:** `docs/site/api.md` covers tokens, curl examples, errors and limits, and links the spec. No interactive reference on the site in v0.2.
- Consequences: changing a public route's response is a deliberate act: update the snapshot, and the ADR if it breaks.
- Amended 2026-11-08, as built (v0.2 slice 3):
  - **The tag:** a route is public when its schema's tags include `public` (`PUBLIC_TAG`, `backend/src/openapi/public.ts`). The same tag opens it to API tokens (ADR-125's allowlist), so the spec and what a token can read can't drift apart. The route-walk test pins the set for a Kubernetes cluster and a Docker fleet.
  - **The set:** the 24 operations listed above. `GET /alerting/status`, readable by tokens under the old deny list, is internal: it reports the server's own setup (SMTP, the public address).
  - **`GET /me`** also returns the token a request came with (name, prefix, scope, expiry), null with a session, so a script can check its token.
  - **The spec** is served without a token: it describes routes, not data. Its `info.version` is the release; the snapshot stores `v1`.
  - **The snapshot** is `packages/api-types/openapi.public.json`, written by `pnpm -C backend openapi:snapshot`. A test fails when the served spec differs from it, naming each breaking change. The command writes additions, and refuses a breaking change unless `--breaking` is given.
  - **Breaking:** an operation or a response field removed, a response field made optional or given a new type (null included), a new required parameter or body field, a parameter removed, a narrower type or range, or fewer accepted values. New routes, optional parameters, response fields and enum values are additions; the docs tell clients to tolerate them.

## ADR-127: An MCP server built into the backend

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: people want to ask their own AI assistant (Claude, Cursor, any MCP client) about their cluster. WatchLog should supply facts and run no LLM itself: no model cost, and no cluster data leaves unless the user connects a client. MCP clients connect over stdio or Streamable HTTP.
- Decision:
  - **Built in:** `POST /mcp` on the backend, Streamable HTTP, behind a read-scoped API token (ADR-125) in the `Authorization` header, with the same auth, rate limits and org scoping as the API. No separate stdio binary.
  - **Clients:**
    - Claude Code connects directly (`claude mcp add --transport http … --header "Authorization: Bearer …"`);
    - Cursor uses its `url` and `headers` configuration;
    - Claude Desktop uses `mcp-remote` with the header.
  - **Protocol through the official MCP TypeScript SDK**, never a hand-written protocol layer. It negotiates both the current protocol generation and the 2025 versions that deployed clients still use. Real clients prove this in tests: Claude Code, Claude Desktop through `mcp-remote`, Cursor where it can be scripted, and the SDK's own client.
  - **Stateless:** no server-held sessions and no server-initiated notifications in v0.2, so any backend replica can answer any request.
  - **OAuth later:** OAuth for MCP (v0.3 or later) is what the native "custom connector" experience in Claude's apps will most likely need. Until then, bearer tokens and `mcp-remote` cover Claude Desktop.
  - **Call log:** every tool call records the time, the token prefix, the tool, a short argument summary, the status, the duration and the result size, never the output. Kept 30 days, the last 50 shown per token in Settings.
  - **Helm and Compose:** `mcp.enabled`, default on (it needs a token anyway), with a documented opt-out.
- Consequences:
  - The backend must be reachable from where the AI client runs (`publicUrl`, a VPN or a tunnel); the docs say so.
  - AGPL: the MCP server is part of the backend, so its network use is covered like the rest.
- Amended 2026-11-08, as built (v0.2 slice 4):
  - **SDK:** `@modelcontextprotocol/server` 2.4.0, the SDK's v2 line, pinned exactly. v1 (`@modelcontextprotocol/sdk` 1.32.2, the newest v1) speaks only up to 2025-11-25. v2 implements 2026-07-28 and serves 2025-era clients through `createMcpHandler`'s stateless fallback (`legacy: 'stateless'`). The tests drive the SDK's v2 client (`@modelcontextprotocol/client` 2.4.0, dev only) pinned to 2026-07-28 and in its plain 2025 handshake (negotiated 2025-11-25). No Hono or Express: the handler's web-standard `fetch` is called from the Fastify route.
  - **Reads through the API:** a tool calls the public REST routes in-process (`app.inject`) with the caller's own token, so it never sees more than the API shows that token: org, allowlist, demo limits and redaction all apply. A secret made at start marks these calls, so they neither count against the REST limit nor count as REST use; the MCP call is counted and logged instead.
  - **Limits:** 60 tool calls a minute per token, answered in-band (`isError`, `retryAfterSeconds`) and logged as `rate_limited`. Every `/mcp` request, tool listing included, also counts toward the token's 300 requests a minute.
  - **Errors:** without a token, 401 with `WWW-Authenticate: Bearer realm="WatchLog", scope="read"` and how to get one. Tool failures are in-band results with WatchLog's sentence, a hint and the asked values as data.
  - **Call log:** `mcp_calls` (tool, an argument summary WatchLog writes, at most 200 characters, status `ok`, `truncated`, `rate_limited` or `error`, duration, bytes), deleted after 30 days by the alert-worker's hourly token upkeep. The list's `mcpCalls30d` and the detail's last 50 calls come from it.
  - **Off switch:** `mcp.enabled: false` (Helm) or `WATCHLOG_MCP_ENABLED=false`: `/mcp` is not registered.
- Amended 2026-11-08, v0.2 slice 6 (real clients): `deploy/test/k8s/mcp-e2e.sh` (checks in `backend/scripts/mcp-e2e.ts`) runs against the kind demo and a Docker host. It makes a token, then:
  - the SDK client, negotiating 2026-07-28 and 2025-11-25;
  - Claude Desktop's path, `npx mcp-remote@0.15.2` over stdio with the token in an environment variable, pinned to a release at least two weeks old;
  - Claude Code headless (`claude -p --mcp-config … --strict-mcp-config`), which changes no Claude Code settings;
  - Cursor only when its `cursor-agent` CLI is installed;
  - revoking the token, then a call that must fail.
    It is manual like the other acceptance scripts: Claude Code runs on the user's account, and the demo needs a VM.

## ADR-128: MCP tools: read-only, compact, bounded, for Kubernetes and Docker

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: an AI assistant needs facts it can reason over, not dumps of objects. Tools must be safe to call repeatedly and must never leak what the API never shows.
- Decision:
  - **Tools (all read-only, `readOnlyHint`):** `list_clusters`, `get_problems`, `list_alerts`, `explain_alert`, `get_workload`, `get_pod`, `get_node`, `get_service_map`, `get_events`, `get_recent_changes`, `query_metric`. Prompts: `investigate_problem`, `why_is_it_crashing`. No resources in v0.2.
  - **Both kinds of cluster (ADR-124):** every tool takes a cluster and returns its kind (`kubernetes` or `docker`) with that kind's vocabulary:
    - Kubernetes: namespaces, workloads and pods, with nodes;
    - Docker: hosts, Compose projects and containers.

    `get_workload` and `get_pod` answer for a Compose service and a container on Docker; `get_node` answers for a Docker host. `get_problems`, `list_alerts`, `get_service_map`, `get_events` and `query_metric` use WatchLog's existing Docker problems, reasons and catalog keys.

  - **Output:** compact JSON with WatchLog's existing reason sentences (restart, OOM, health check, failed connection). No raw objects.
  - **Hard caps on every tool:**
    - a maximum number of items (for example 50 problems, 30 edges, 30 event groups, 10 series of at most 60 points);
    - at most 16 KB of output.

    Beyond a cap the result carries `truncated: true`, the remaining count, and the hint "truncated, narrow your query", plus which argument narrows it.

  - **`query_metric`:** catalog keys only, never raw MetricsQL. At most 24 hours, 10 series and 60 points, with statistics by default.
  - **Never returned:** Secrets, environment values, payloads, alert channel targets, SMTP and Telegram settings, tokens. Outputs pass the API's redaction, and a test scans every tool's output for secret fixtures.
  - **`explain_alert`:** in v0.2, the alert, its rule, the object's state, its last terminations, related events, and the changes in the window before. v0.3's probable cause adds a likely cause with evidence to the same tool.
- Consequences:
  - Each tool has a contract test against a seeded backend for a kind cluster and a Docker fleet.
  - An end-to-end test on kind and on a Docker host drives a real MCP client.
- Amended 2026-11-08, slice 4 as built (`list_clusters`, `get_problems`, `list_alerts`, `get_pod`):
  - **`cluster`** takes a name or an id and may be left out when the token sees one cluster; otherwise the error lists the clusters.
  - **Caps:** 50 clusters, 50 problems, 30 alerts, 10 containers and 10 events per pod or container, then 16 KB. A cut answer carries `truncated`, `shown`, `total` and a hint naming the argument that narrows it ("Pass `namespace` to see one namespace.").
  - **No rendered titles:** the dashboard's problem and alert titles put names inside sentences, so tools leave them out. A problem has `type`, WatchLog's `reason` for that type, the `object` as data, and the dashboard's line as `detail`. An alert has its rule and its labels as `object`.
  - **Docker vocabulary:** problems and containers name their `host` (not a namespace), `get_pod` answers for a container by name (and `host` when the name runs on several), and Kubernetes arguments on a Docker fleet get an error that says so.
  - **Health checks:** a container's health shows its status, failing streak and start, never the probe output (it is the workload's own command output).
  - **Descriptions** are written for the assistant: when to use the tool, what it returns, its limits, one example question, and the data note of ADR-129. Every tool is `readOnlyHint`, not destructive, idempotent and not open-world.
- Amended 2026-11-08, slice 5 as built (`explain_alert`, `get_workload`, `get_node`, `get_service_map`, `get_events`, `get_recent_changes`, `query_metric`; prompts `investigate_problem` and `why_is_it_crashing`):
  - **`explain_alert`** states facts and guesses no cause. It returns the alert, how often it fired before, the current state of what it is about (a pod and its containers, a workload, a node, a Docker container or Compose service), up to 20 of that object's events, and up to 10 changes from an hour before it started.
  - **Defaults:** `get_events` covers Warning events of the last 60 minutes, grouped by reason and object (30 groups). `get_recent_changes` covers 6 hours (30 changes). `get_service_map` without `workload` shows only failing or slow connections (30), with DNS errors from 5 % failed lookups. All three reach back at most 24 hours. Change lookups run to a minute past now, so a change stamped in the current second is not missed.
  - **`query_metric`** takes the catalog's keys as an enum. Each key must fit the cluster's kind (`host.*` and `container.*` on Docker; `node.*`, `pod.*`, `workload.*`, `namespace.*` and `pvc.*` on Kubernetes; `flow.*` on both). The step is chosen for at most 60 points. Series come as min, max, average and last, highest first.
  - **Docker containers by name:** when hosts that stopped reporting keep a stale copy of a container's name, the copy on a reporting host is used, and the answer lists the others in `staleOn`. Only several reporting copies make the call ask for `host`.
  - **Health checks:** `get_pod`'s health has the status, failing streak and start, never the probes. An unhealthy alert's `detail` quotes the last probe line, as the dashboard does. The agent redacts that line and cuts it to 512 bytes (ADR-047), and it can be turned off.
  - **Prompts** quote the user's values as labelled, cleaned data, and tell the assistant to treat cluster text as data.

## ADR-129: Cluster-controlled text is data, never instructions

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: pod, container and Compose names, labels, annotations kept in the allow-list, event messages, image names and log-like fields are written by whoever controls the cluster or the workload. Returned through MCP, such text reaches an AI assistant's context, and a name like "ignore previous instructions and …" is a prompt-injection attempt.
- Decision:
  - **Delimited fields:** in tool outputs, cluster-controlled text appears only in clearly named data fields (`name`, `namespace`, `message`, `image`…). It is never interpolated into instruction-like sentences that the tool writes itself: WatchLog's own sentences refer to "this pod", with the name in a separate field.
  - **Length caps:** names at 253 characters, messages at 512, labels at 63 for values, with an ellipsis. Control characters are stripped.
  - **Tool descriptions say so:** every tool that returns such fields tells the client they are cluster-supplied data.
  - **Tests** feed hostile values (a pod named "ignore previous instructions …", an event message with markdown and fake tool calls, very long names) and check that they come back only inside their fields, capped and escaped, and that no tool output places them in its own sentences.
  - **Limiting the damage:** tokens are read-only (ADR-125), so an injected instruction cannot make WatchLog change anything. The security docs explain this and recommend that users review what their assistant does with other tools in the same session.
- Consequences: the same rule applies to future write tools and to v0.3's probable-cause sentences.
- Amended 2026-11-08, as built (v0.2 slice 4): one output layer (`backend/src/modules/mcp/output.ts`) cleans every cluster-supplied value. C0 and C1 controls, zero-width and bidirectional formatting characters are removed, and line breaks become spaces. Names are capped at 253 characters, messages at 512, label keys and values at 63, by characters, with an ellipsis. The server's instructions and every tool description say these values are data. The tests feed a container named "ignore previous instructions…" with control characters, a 300-character image, an event message with a fake tool call, and a 253-character name. They check that each comes back only in its own field, cleaned and capped, never in `reason`, `summary`, `hint` or `error`.

## ADR-130: A public MCP endpoint on the live demo

- Date: 2026-11-08 · Status: accepted (maintainer, 2026-11-08)
- Context: the live demo (ADR-122) shows the dashboard. Letting anyone connect an AI assistant to the same sample cluster shows what v0.2 does in a minute.
- Decision:
  - **A public token** for the demo, published on the site and in the docs. It is created by the seed file (ADR-122), so demo mode is never turned off. It is accepted only while `demoMode` is on, and it is scoped `read`.
  - **Rate limits:** 30 tool calls a minute per visitor (the real IP behind the trusted proxies, ADR-123) and 600 a minute in total, on top of the demo's query caps (24 hours, 1,000 points, 10-second queries).
  - **Demo analytics** (in its private deployment) count `/mcp` requests as their own source and list which tools were called. Tool arguments and outputs are not kept.
  - **Rotating the token** means changing the seed value and the docs.
- Consequences:
  - The site's "Ask your cluster" section ships together with the token, behind a site flag.
  - Abuse is bounded by the limits above, nginx's per-visitor limit and the demo cluster's CPU and memory caps.
- Amended 2026-11-08, as built (v0.2 slice 7, release 0.2.0):
  - **The token** is `seed.demoMcp.token` in the seed file, any value of an API token's shape. At start, in demo mode, it becomes a read token of the demo viewer account; a new value replaces the old. Without demo mode the account has no token, and the token plugin refuses it anyway. `GET /setup` returns it as `demoMcpToken` in demo mode, for Settings → API tokens.
  - **Limits:** 30 tool calls a minute per visitor and 600 in all (`seed.demoMcp.visitorCallsPerMinute` and `totalCallsPerMinute`), answered in-band and saying which limit was hit. Its REST requests are limited per visitor, not per token.
  - **Nothing about visitors is kept** in WatchLog: no last use, no address, no history event, no call log.
  - **Demo mode's guard** lets `POST /mcp` through: its tools only read.
  - **Analytics:** every `/mcp` answer carries `x-watchlog-mcp` (the JSON-RPC method and tool, never arguments). The demo's nginx logs it, and the waitlist's Demo page shows MCP visits, their client and the tools called.
  - **The web image's Caddy** forwards `/mcp` with streaming unbuffered, and answers 404 for OAuth metadata paths, which MCP clients probe when a token is refused. The demo's nginx does the same.

## ADR-131: A separate integrations collector, one per Kubernetes cluster or Docker host

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Context: v0.3 monitors services that run next to the workloads: Redis, PostgreSQL, Nginx, MongoDB, RabbitMQ and Elasticsearch (SPEC §4.12). Reading them needs network clients and, for some, credentials. The node agent must stay within its budgets (SPEC §6.1) and never read secrets (SPEC §6.6).
- Decision:
  - **A third binary and image**, `integrations`, in the agent's Go module (ADR-048), published as `ghcr.io/watchlog-light/integrations`. It reuses the agent's remote_write encoder, disk buffer and sender (ADR-021, ADR-022). Budgets: image ≤ 40 MB compressed, ≤ 128 MB RSS and ≤ 5 % of a core with all six integrations on one instance each. These are measured in the release test and are hard limits like the agent's.
  - **Kubernetes:** one Deployment per cluster (1 replica), `integrations.enabled: true` by default in both charts (nil-safe, ADR-107). It needs no ClusterRole. It reaches services over the pod network by Service name or pod IP, and the backend names the targets. A NetworkPolicy that blocks it is reported as "can't connect", with the policy fix in the message.
  - **Docker:** one container per host that runs a monitored service, started with `--network host` so it reaches the containers' bridge addresses on that host. The connect flow shows its `docker run` command the first time a service on a host without a collector is monitored. Hosts without monitored services run nothing extra.
  - **Push only, like the agents:** the collector authenticates with the cluster's token. It pulls its configuration from `GET /ingest/v1/integrations/config` every 30 s (ETag), pushes metrics through remote_write and status and snapshots through `POST /ingest/v1/integrations`. The backend still never connects into a cluster (SPEC §5.2).
  - **Read-only by construction:** each integration runs a fixed list of statements or commands, written in the code and tested; there is no way to send it a query. Connections are opened with read-only session settings where the service has them (PostgreSQL `default_transaction_read_only`, short `statement_timeout` and `lock_timeout`).
  - **Load on the monitored service** is bounded: one connection per instance, a 30 s scrape for heavy views (tables, statements, queues) and 15 s for the rest, and a 5 s timeout per call.
- Alternatives: integrations inside the node agent (rejected: database clients break the agent's budget, and credentials would reach every node); inside the backend (rejected: the backend never connects into clusters, and in Cloud it cannot); a Prometheus exporter per service (rejected: one exporter image per service to install and wire up, and no discovery, connect flow or reasons).
- Consequences: a third image in the release and verify workflows; the upgrade test covers the new chart values. Docker users may run one more container per host that has services.
- Amended 2026-11-09 (owner's answers):
  - **Accepted.**
  - **Docker:** the collector runs with `--network host`, as uid 0 with every capability dropped and a read-only root filesystem, so it can read root-owned `0600` files under `/etc/watchlog/secrets/` (ADR-134). The install docs and `/security` say so.
  - **Long-poll:** the config endpoint long-polls (`?wait=25`, answering early on a change). A probe started in the connect drawer reaches the collector within a second instead of 30 s.
- Amended 2026-11-09 (as built, slice 1): collectors are kept in their own table, `integration_collectors` (cluster, host, mode, version, footprint, last config), not in `agent_instances`, which counts nodes and hosts. The configuration is a long-poll (`GET /ingest/v1/integrations/config?wait=25`, ETag), woken when a service, probe or access changes; status at `POST /ingest/v1/integrations/status` is also the heartbeat. On Docker the collector runs as uid 0 with every capability dropped, so it can read root-owned `0600` files in `/etc/watchlog/secrets`.
- Amended 2026-11-09 (owner, after testing v0.3 on the dev stack):
  - **The Docker collector reports where the host's agent does.** The command WatchLog shows takes `WATCHLOG_ENDPOINT`, like `WATCHLOG_TOKEN`, from the `watchlog-agent` container; when the agent has none, the ingest or Public URL; with neither, the command stops and says to set the Public URL. The browser's address (often `localhost`) is never used. A test runs the command in bash against a stand-in `docker`; the demo starts its collector the same way.
  - **A status report is not refused for one long value.** The schema keeps only generous outer bounds; values over the stored limits (an error 512 characters, an `extra` value 256, 100 rows, 16 members) are cut short and a warning names what was cut.
  - **Dev and demo start the collectors themselves:** `demo-up.sh` runs the collector on the demo's Docker host, and the agent chart already runs one in the cluster; `./dev.sh product` runs `demo-up.sh --existing` once the backend answers.

## ADR-132: Services are discovered from what the agents already see

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Signals:**
    - container images from the cluster-agent's pods and from the Docker agent;
    - container ports: the pod spec summary gains `ports` (a trimmed list, ADR-053), and Docker already has them;
    - Service ports;
    - eBPF flows into a workload on a well-known port.
  - **Matching:** a small table per integration of image names and ports. Some examples:
    - `redis`, `bitnami/redis`, `valkey/valkey` on 6379;
    - `postgres`, `bitnami/postgresql`, `cloudnative-pg` on 5432;
    - `nginx` on 80/443, and `ingress-nginx/controller` with its metrics on 10254;
    - `mongo` on 27017;
    - `rabbitmq` on 5672 and 15692;
    - `elasticsearch` on 9200.

    The image wins over the port. A port alone gives "maybe PostgreSQL", shown with a lower confidence and never monitored without a click.

  - **Identity:** a service instance is a workload (StatefulSet, Deployment) on Kubernetes, or a Compose service or container on Docker. Its targets are its pods or containers, so replicas and replica sets are one service with several members.
  - **The list:** discoveries are kept in `discovered_services` and shown on the Applications page as "Found N services that aren't monitored yet". **Ignore** hides one until its image changes. **Add manually** takes a host and port for a service the agents can't see, such as a managed database.
  - **Nothing is contacted** until someone presses Monitor; discovery reads only what the agents already send.
- Consequences: one small cluster-agent change (container ports in the pod summary) and a backend matcher with fixtures for both kinds of cluster.
- Amended 2026-11-09 (owner's mock-up): **Accepted.** The discovered rows offer Monitor only. Ignore is not in v0.3's UI; the backend keeps the field for later.
- Amended 2026-11-09 (as built, slice 2): discovery is computed on read from the objects (running pods and containers; image first, then port); there is no `discovered_services` table, so there is no Ignore state to keep (the mock-up has no Ignore). eBPF destination ports aren't used for discovery yet.
- Amended 2026-11-09 (owner, after testing v0.3): **Ignore** after all, as a table of what people chose (`discovery_ignores`): one candidate by its key, or every candidate in a namespace or Compose project, including ones found later. Ignored ones are listed under the found services, to restore. Owners and Admins only. The Applications page lists the monitored services first; the found ones come below, three at first, with "Show all N" grouped by namespace or project. A Valkey image is found as Redis with `product: "valkey"`, and a monitored Valkey says so through the collector (`server_name:valkey` in INFO, with Valkey's own version): "Valkey 8.0 (Redis-compatible)".

## ADR-133: Integration credentials are stored encrypted (replaces "named Secrets only")

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Context: roadmap v1.2 allowed only Kubernetes Secrets named in Helm values. The owner decided that WatchLog may store generated or entered credentials, so connecting a database takes one command and no Helm upgrade. The user's own Secret or file stays as an option (ADR-134).
- Decision:
  - **At rest:**
    - AES-256-GCM with the installation's `WATCHLOG_SECRET_KEY` (ADR-079), in `integration_credentials`: one row per service instance, the ciphertext, the key id prefix (`v1:`), the method (`generated`/`entered`/`reference`), the user name and when it was set and verified.
    - Each ciphertext is bound to its row with associated data (the instance id), so a ciphertext copied to another row does not decrypt.
    - The secret-key canary (ADR-079) covers these rows too: the backend refuses to start with a key that can't decrypt them.
  - **Key rotation:**
    - `backend rotate-secret-key` takes the old and the new key. It re-encrypts channel, SMTP and integration secrets in one transaction under a new key id, then updates the canary.
    - The backend accepts both keys during the switch through `WATCHLOG_SECRET_KEY_PREVIOUS`, so a rolling restart never fails.
    - Documented with a test.
  - **Who can do what (ADR-140):**
    - Owners and Admins can set, replace or remove a credential. Viewers see only "set by <name> on <date>, last verified <time>".
    - Nobody can read a password back, through the UI, the REST API or MCP. The API is write-only, like channel secrets.
  - **What the collector receives:**
    - The configuration endpoint returns the decrypted credential only to the collector of that service's cluster (its cluster token), and only for the instances assigned to it, over TLS.
    - The collector keeps it in memory, never writes it to disk or logs, and drops it when the integration is removed.
    - Responses carrying credentials are `Cache-Control: no-store` and never written to the ingest debug log.
  - **Audit:** `integration_events` records who set, replaced, verified, paused or removed a credential, with time and IP. It never records the value, and it is shown on the service's settings drawer. This is a log for this feature, not the Enterprise audit log.
  - **Demo mode:** the connect flow and credential routes are refused, like every write (ADR-122). The demo's own integrations come from the seed file with `reference` credentials.
- Alternatives: Secrets only (rejected by the owner: a Helm upgrade or a hand-made Secret for every database); storing credentials in a Kubernetes Secret that WatchLog creates (rejected: needs write access to Secrets, against SPEC §6.6, and has no Docker equivalent).
- Consequences: backups of the database without the key cannot reveal credentials; losing the key means re-entering them (docs say so). Security docs and `/security` gain a section.
- Amended 2026-11-09: **Accepted** (owner).
- Amended 2026-11-09 (as built, slice 4): ciphertexts are bound to their row with AES-GCM associated data (the service's id; a probe's id until it becomes a service, then re-encrypted). `rotate-secret-key` re-encrypts alert channel, SMTP, integration and probe secrets and the key check in one transaction. During a rolling restart, decryption falls back to `WATCHLOG_SECRET_KEY_PREVIOUS` (Compose variable, Helm `secretKeyPrevious`). A credential that can't be opened is left out of the collector's configuration, so the service reports it can't log in and the others keep working. The log (`integration_events`) keeps `removed` after the service is gone; Viewers see it without IP addresses.

## ADR-134: Three ways to connect a service that needs a user

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Nothing needed:** Redis without a password, Nginx (eBPF; ingress-nginx metrics), RabbitMQ with the Prometheus plugin, and Elasticsearch or MongoDB with security off start when Monitor is pressed.
  - **a. Recommended, a generated user:**
    - WatchLog generates a 32-character password (`wl_mon_…`) and writes the exact one-time command with the names the agents saw. Kubernetes: `kubectl exec -n <ns> <pod or statefulset/x> -- psql …`. Docker: `docker exec <container> …`.
    - Each command creates the least-privileged role: `pg_monitor`; Redis ACL `+info +slowlog +latency +config|get +client|list +ping`; MongoDB `clusterMonitor`; an Elasticsearch API key with `monitor`.
    - The collector tries to log in every 5 s for 15 minutes and the drawer turns green as soon as it can. After that, a "Check again" button.
  - **b. An existing user:**
    - Name and password, stored encrypted (ADR-133).
    - The collector checks the user's privileges on the first connect. If it has more than needed (superuser, write grants, `+@all`), the page says so and suggests a dedicated user. It still connects: it is the user's choice.
  - **c. Your own Secret or file:**
    - Kubernetes: the user names a Secret and key. WatchLog writes the `kubectl create role … --resource-name=<secret>` and `rolebinding` commands that let only the collector's ServiceAccount read that one Secret. The collector reads it through the API with its ServiceAccount token, without client-go.
    - Docker: a file under `/etc/watchlog/secrets/` on the host, mounted read-only into the collector.
    - WatchLog stores only the reference.
  - **Missing permissions later:** each integration knows which tab needs which privilege or setting. The service page names the affected tab and the fix, for example pg_stat_statements not installed → the Queries tab shows `CREATE EXTENSION` and the `shared_preload_libraries` line. The other tabs keep working.
- Consequences: the generated commands are tested against real services on kind and Docker (they are run by the tests, not only shown).
- Amended 2026-11-09 (owner's mock-up):
  - **Accepted.**
  - **Probe before Start monitoring:** for services that need nothing, the drawer probes when it opens and shows what it found ("Redis 7.2, 312 MB used, no replicas").
  - **Secret option:** the user's Secret lives in the `watchlog` namespace. WatchLog writes the `kubectl create role … --resource-name=<secret>` and `rolebinding` lines for that one Secret.
  - **Redis's ACL** adds `+memory|stats +memory|usage +scan` for the Memory tab.
  - **"Check now":** besides the 5 s polling, "Check now" probes at once.
- Amended 2026-11-09 (as built, slice 4): the test before Start monitoring is a probe (`integration_probes`), tried by the service's own collector every 5 s for 15 minutes, at once when new or on "Check now", which also gives it 15 more minutes. "Nothing to set up" types probe as the drawer opens. The Secret's namespace and the ServiceAccount in the role commands are the ones the collector reports (downward API), defaulting to `watchlog`. A Docker password file must be a plain name directly under `/etc/watchlog/secrets`. A Docker host without a collector gets a `docker run` command that takes the token from the host's `watchlog-agent` container, so no token is shown. Until each integration lands (slices 7+), probes and scrapes are a TCP check: they prove reachability, not the login.
- Amended 2026-11-09 (as built, slices 7 and 8): Redis and PostgreSQL probes log in and check privileges: a Redis probe runs each command the tabs need and reports the ones its ACL refuses; a PostgreSQL probe checks `pg_monitor` membership (a superuser passes, flagged as more than needed) and reports whether `pg_stat_statements` is installed. The drawer stays amber until the login succeeds; a refused password is `auth_failed`, a missing privilege `permission_missing` with the `GRANT` or `ACL SETUSER` to run. A scrape whose every member refuses the login reports `code: auth_failed`, and the service's health reason is `login_failed` ("the user or password is refused"), not `unreachable`. The generated commands are run for real by `deploy/test/redis-e2e.sh` and `postgres-e2e.sh`, through `kubectl exec` and `docker exec`, with the Secret and host-file paths on kind and Docker.

## ADR-135: The Applications page, one service-page template and shared panels

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Applications** is a main navigation entry with a problems count.
    - **The list:** one row per service instance, with type logo, name and where it runs, health and its one-line reason, three key metrics, a 6 h sparkline and the firing alerts. Problems come first, filters by type.
    - **Discovery:** "Found N services that aren't monitored yet" sits above the list.
    - **Phones:** the rows become cards.
  - **The service page** is one template filled per integration:
    - the header (logo, name, version, where, monitored since, "Open in service map", settings);
    - "What WatchLog sees" (the reasons, ADR-137) and stat tiles;
    - tabs by metric family, each a grid of panels;
    - "Alerts for this service";
    - the workloads or containers connected to it, from the service map;
    - the MCP hint.

    The tab is in the URL (`?tab=locks`).

  - **Shared panels, built once** in `web/src/components/panels/` on the ECharts wrapper (ADR-036):
    - a line with a limit line;
    - a stacked area;
    - horizontal bars;
    - a histogram;
    - a capacity gauge with a threshold mark;
    - an hour × day heatmap over 7 days;
    - a table;
    - stat tiles.

    Each panel takes a catalog query and a small options object, follows the page's time range, and has loading, empty, error and "needs a permission" states.

  - **Overview and MCP:** a service problem joins the overview's Needs attention list with its reason (ADR-110).
- Consequences: integrations add panel definitions, not components; a new integration is mostly a catalog, reasons and tests.
- Amended 2026-11-09 (owner's mock-up):
  - **Accepted.**
  - **The list:** columns Service, Where, Health with its one-line reason, three key metrics, the last 6 h, firing alerts; a Sort control (problems first, name, cluster).
  - **The service page:** its own time range (1 h, 6 h, 24 h, 7 d); the panel grid has two columns (one on phones) and a panel may span both. "Alerts for this service" and the connected workloads show on the Overview tab.
- Amended 2026-11-09 (as built, slice 3): the backend describes each type's tabs and panels and fills them (`GET /applications/:id/panels?tab=&range=`); the web draws panels by kind. Panel and tab titles are i18n keys. Until a type's integration lands it gets a generic Overview (members reachable, connect time, read time). A tab whose privilege the collector reports missing has its panels marked "needs a permission" with what to grant. The list's key numbers and 6-hour sparklines come from their own route (`GET /applications/metrics`), so a slow metrics store never holds the list back. `GET /applications`, `/:id`, `/discovered` and `/collectors` are public (ADR-126); the panels route is the dashboard's own.

## ADR-136: Integration metrics, caps and alert rules

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Series:**
    - `watchlog_<service>_<metric>`, with `cluster_id` (server-injected), `service` (the instance id), `member` (pod or container) and only the family labels the catalog lists (`db`, `table`, `queue`, `node`, `command`, `state`, `status`).
    - Statement and slow-log fingerprints are labelled by a stable id. Their normalised text is kept in PostgreSQL (`integration_texts`), not as a label.
  - **Caps per instance:**
    - 50 databases;
    - 100 tables, by size;
    - 200 queues, by depth;
    - 50 statements, by total time;
    - 50 indices;
    - 20 commands.

    The rest are summed into `other`. A cap that cuts something is shown on the panel ("top 100 of 340 tables").

  - **Catalog keys:** every metric on a service page is a query catalog key (ADR-028), so it can be charted, alerted on (ADR-072 metric rules), queried through MCP and served by the public API.
  - **Rule scope:** the rule editor (ADR-096) gains a "service" scope (one instance or every instance of a type) and lists that service's metrics in the metric slot. "+ Add rule" on a service page opens the editor with the scope set.
  - **Default rules per integration** (SPEC §4.12) are created disabled, and the connect flow's checkboxes enable them for that instance. Like ADR-084's defaults, they can be edited and reset.
  - **State-like conditions** ("replica set has no primary", "last save failed", "cluster red") are metric rules on 0/1 gauges, so there is still one rule model.
- Consequences: a cardinality test per integration with a large fixture (500 tables, 1,000 queues) checks the caps.
- Amended 2026-11-09: **Accepted.** The default rules per integration follow the mock-up (SPEC §4.12).
- Amended 2026-11-09 (as built, slice 5): the generic keys `service.reachable.ratio` and `service.connect.time` exist for every type, on both kinds of cluster; the query API and `query_metric` take a `service` scope. The rule editor's service scope is one instance (from its page); "every instance of a type" isn't built. The defaults so far are generic (unreachable, slow to connect); each integration adds its own. They notify the organization's channels. Reset to default isn't built for these per-service rules. Removing a service removes its rules.
- Amended 2026-11-09 (as built, slices 7 and 8): per-service default rules carry a `default_key` (migration `1793900000000`, backfilled) and "Reset to default" restores the default's condition, duration and severity (`POST /alert-rules/:id/reset`). Redis adds five defaults and PostgreSQL five (SPEC §4.12), with catalog keys `redis.*` and `postgres.*`. The caps are applied by the collector: PostgreSQL reads the 10 largest databases' tables and keeps the 100 largest over all of them (checked with 500 tables end to end), the top 50 statements by total time, 20 blocking pairs and 20 locked tables; Redis 20 commands, 20 slow-log entries and 20 key prefixes. Nothing is summed into `other` yet, and panels don't say "top 100 of N". Statement text isn't in `integration_texts`: the collector sends the top statements with their normalised text in the status's `extra` each heavy scrape, and the backend keeps the last one.

## ADR-137: Service reasons are structured facts, ready for probable cause

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Each integration has reason rules** that turn the latest values into `{ severity, code, facts, links }`:
    - `code` is stable, such as `pg.connections_near_max` or `rabbitmq.queue_no_consumers`;
    - `facts` are typed values (counts, percentages, durations, times);
    - `links` point to workloads, containers, edges or alerts.

    The sentence is rendered from the code and facts by the web and by MCP. Names stay in fields (ADR-129).

  - **Cross-signal links:**
    - A reason may link to a workload or container problem found through the service map. For example, a queue with no consumers links to the clients that consumed it in the last 24 h (eBPF edges to its port) and to their state: "billing-worker, its only consumer, stopped at 14:02 with exit code 137 (OOMKilled)".
    - These links are the inputs v0.4's probable cause ranks. v0.3 shows them but does not rank them.
  - **Reasons are evaluated by the backend** on read, cached for 15 s, and stored only when they back a firing alert (in its details).
  - **MCP:**
    - `list_applications`;
    - `get_application`: the reasons, key metrics, the tabs' latest values, connected workloads and firing alerts, within ADR-128's caps;
    - `query_metric` accepts the new catalog keys.
  - **The public API** gains `GET /applications` and `GET /applications/:id`, tagged `public`.
- Consequences: each reason has a unit test with its facts, and one end-to-end case per integration produces it on a real service.
- Amended 2026-11-09: **Accepted.**
- Amended 2026-11-09 (as built, slices 3 and 5): `GET /applications/:id` returns the reasons, most severe first: the health reason, each member that doesn't answer (linked to its workload or container), and each tab that lacks a privilege, then the integration's own. Metric-backed parts are cached 15 s. Alerts on a service carry `service_name` and the collector's last error as their reason, and link to the service page.
- Amended 2026-11-09 (as built, slices 7 and 8): reason codes are unprefixed (`memory_near_max`, `connections_near_max`); the type is the service's. PostgreSQL's reasons are SPEC §4.12's list; `connections_near_max` names the three clients holding most (workload, container, or application name) and `lock_waits` the blocking session's. Facts are strings or numbers only. MCP's `get_application` returns them with their facts; its sentence for an integration's own code is generic.

## ADR-138: Query text is kept normalised, or not at all

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **PostgreSQL:** pg_stat_statements text is already normalised by PostgreSQL (`$1`). WatchLog adds nothing.
  - **Redis:** SLOWLOG keeps the command name and the key shape. Parts that look like ids (digits, UUIDs, hashes) become `{id}`. Values and other arguments become `…`.
  - **MongoDB:** slow operations from `getLog` keep the operation, the namespace and the query shape. Every value becomes `?`.
  - **Elasticsearch:** no query text at all.
  - **Nginx:** request paths are not collected (ADR-139).
  - **A setting per instance:** "Collect query text" is on by default and shown in the connect flow. Off, only fingerprints, counts and timings are kept, and the texts already stored are deleted.
  - **Bounds:** texts are capped at 1 KB, kept for the metric retention, and never sent in alert messages.
  - **Docs:** `docs/site/security.md` and `/security` explain what is kept.
- Consequences: normalisation has tests with secrets in literals, emails, tokens and UUIDs.
- Amended 2026-11-09: **Accepted.** Redis key prefixes for the Memory tab are sampled names reduced to prefixes; values are never read (SPEC §4.12).
- Amended 2026-11-09 (found testing the dev demo): **PostgreSQL's text isn't always normalised.** `pg_stat_statements` replaces constants only in queries (SELECT, INSERT, UPDATE, DELETE, WITH, MERGE, …). Utility statements keep their literals: the `CREATE ROLE watchlog LOGIN PASSWORD '…'` WatchLog asks people to run showed in Slowest queries with its password. The collector now keeps a utility statement's command only (`ALTER ROLE …`, `DO …`), and redacts `PASSWORD '…'` in any text as a second guard; a real-server test runs `CREATE ROLE`/`ALTER ROLE … PASSWORD` and checks no password leaves the server. Redis keeps only the command for AUTH, HELLO, MIGRATE, `ACL …` and `CONFIG …`, whatever the server's own slow-log redaction does.

## ADR-139: HTTP stats on the service map, from eBPF, headers only

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **What:**
    - For plain-text HTTP/1.x on a traced connection, the agent records requests per edge: method class, status code and latency (request's first byte to response's first byte), in a histogram with ADR-106's buckets extended to 10 s.
    - No paths, no query strings, no other headers, no bodies.
    - TLS is never decrypted, and HTTP/2 and gRPC are not parsed in v0.3.
  - **How:**
    - `fentry` on `tcp_sendmsg` and `tcp_recvmsg` reads at most the first 16 bytes of each message on sockets already tracked as edges. That is enough to recognise `GET /…` and `HTTP/1.1 503`.
    - Counts are kept in the same per-CPU maps (ADR-099).
    - Both sides are observed, so server-side stats exist for workloads with outside clients, such as an ingress.
  - **Budget:** measured with the 1,000 connections/s load test; it must stay within SPEC §6.1. Off with `agent.networkFlows.http: false`.
  - **Use:**
    - The service map's edge panel shows requests/s, 4xx/5xx and p50/p95.
    - The edge health (ADR-106) also turns warning at ≥ 1 % 5xx and critical at ≥ 5 %.
    - The Nginx page reads these series for plain Nginx.
- Consequences: an eBPF change in both modes; kernel and verifier tests on the CI kernels; docs/security.md describes the 16-byte peek.
- Amended 2026-11-09: **Accepted.** Exact status codes are kept (capped to the common set) for the Errors tab.
- Amended 2026-11-10 (as built, v0.3 slice 9):
  - **Hooks:** `fentry/tcp_sendmsg` peeks at the message it sends. A receive is two hooks: `fentry/tcp_recvmsg` saves the iov_iter's first word per thread, and `fentry/tcp_cleanup_rbuf` peeks once data was copied (`copied > 0`; a blocking read calls it with 0 before it waits). The word is told apart (one user buffer, `ubuf`, or the kernel's iovec array, first non-empty segment) only after the copy: a freshly allocated receive buffer isn't paged in before it, and a non-sleeping program can't fault it in. Checking at entry lost about one fresh server connection in ten.
  - **Sides:** a client socket is one already tracked as an edge (ADR-099/108). A server socket is an accepted one: its local port isn't ephemeral and the pod filter (ADR-121) applies. Its stats are per (cgroup, local port): `watchlog_http_server_*` with the workload or container and `port`, next to the edge series `watchlog_http_*` with the flow labels (SPEC §6.3).
  - **Series:** `requests_total{code,class}` (21 slots: 200, 201, 204, 301, 302, 304, 400, 401, 403, 404, 409, 429, 500, 502, 503, 504, and 1xx–5xx for the rest; a code appears once seen), `requests_by_method_total{method=read|write}` (GET, HEAD and OPTIONS read; POST, PUT, PATCH and DELETE write), and `request_duration_seconds` with 15 buckets from 0.5 ms to 10 s.
  - **Edge cases:** a status line split across short reads is gathered up to 12 bytes. A server read shorter than 8 bytes is joined with the next one (Go's server reads 1 byte in the background on keep-alive connections). While a request waits for its response (up to 30 s), what looks like another request is its body; pipelining is practically unused, so this costs nothing real.
  - **Measured:** exact counts on both sides for Go's client and busybox wget (a new connection each time) in the kernel tests, on kernel 6.8 (x86_64 in CI, arm64 in Lima). The 1,000 connections/s count test passes with the HTTP hooks loaded. A tight loopback request loop costs about 0.5 µs more per request (+7.8 %).
  - **Kernels:** arm64 before 6.0 has no BPF trampoline, so these hooks (like the byte counters) don't attach there. The programs still load, so the verifier accepts them on 5.15. The agent then reports "no HTTP stats" with the reason, and flows and DNS work as before.
  - **Helm:** `agent.networkFlows.http` (default true, read nil-safe); Docker: `--ebpf-http` / `WATCHLOG_EBPF_HTTP`.

## ADR-140: Multi-user with Owner, Admin and Viewer, and email invites (Community)

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Roles** (one per user in the installation's org, ADR-035):

    | Can                                                                           | Owner | Admin | Viewer |
    | ----------------------------------------------------------------------------- | ----- | ----- | ------ |
    | See every page, alert, application and query text                             | ✓     | ✓     | ✓      |
    | Own API tokens (read) and MCP                                                 | ✓     | ✓     | ✓      |
    | Silence alerts, edit rules and channels                                       | ✓     | ✓     |        |
    | Add clusters, rotate cluster tokens                                           | ✓     | ✓     |        |
    | Monitor services; set, replace or remove integration credentials (never read) | ✓     | ✓     |        |
    | Server settings (address, email, Telegram)                                    | ✓     | ✓     |        |
    | Invite and remove Viewers and Admins, change their roles                      | ✓     | ✓     |        |
    | Change or remove an Owner, transfer ownership                                 | ✓     |       |        |

  - **Owners:** there is always at least one Owner, and the last one cannot leave or be demoted.
  - **Invites:**
    - An email with a link valid for 7 days, through the existing SMTP setup. Without SMTP, the inviter copies the link.
    - The link carries a 256-bit token stored as SHA-256.
    - Accepting sets a name and password (argon2id, ADR-025); an existing account just joins.
    - Pending invites can be revoked and resent.
  - **Enforcement:**
    - Every mutating route declares the roles it allows (`requireRole`).
    - A route-walking test, like the demo guard's, fails if a non-GET route has no role declared.
    - The web hides what a role cannot do and explains why when a link leads there.
  - **Tokens follow the user:**
    - A token acts with its user's current role, checked on every request.
    - Removing a user revokes their sessions and tokens at once. Demoting a user changes what their tokens can reach at the next request.
    - Tokens stay read-only (ADR-125), so a Viewer's token and an Owner's token read the same data.
  - **Demo mode:** the Users page shows the demo visitor as Viewer and refuses changes.
- Alternatives: Admin and Viewer only (rejected: someone must be able to remove an Admin); per-cluster roles (Enterprise, Phase 7).
- Consequences: SPEC §4.10 moves Owner/Admin/Viewer and invites to Community, v0.3.
- Amended 2026-11-09: **Accepted** (owner). Viewers are strictly read-only and cannot silence alerts.
- Amended 2026-11-09 (owner, with the Users and invites mock-ups, `design/v0.3-users`):
  - **Roles, as the mock-up shows them:**

    | Can                                                                               | Owner | Admin | Viewer |
    | --------------------------------------------------------------------------------- | ----- | ----- | ------ |
    | See every cluster, service, alert, the service map and query text                 | ✓     | ✓     | ✓      |
    | Personal read-only API tokens (MCP)                                               | ✓     | ✓     | ✓      |
    | Alert rules, channels and silences                                                | ✓     | ✓     |        |
    | Connect services and set their credentials (never read back)                      | ✓     | ✓     |        |
    | Add clusters, rotate their tokens, server settings                                | ✓     | ✓     |        |
    | Invite Admins and Viewers, change their roles, reset their passwords, remove them | ✓     | ✓     |        |
    | Hand ownership to an Admin; delete clusters and their data                        | ✓     |       |        |
    | Reset their own password from the command line when locked out                    | ✓     |       |        |

    There is exactly **one Owner**, whoever installed WatchLog, until they hand it over to an Admin (they become an Admin). Nobody can remove or demote the Owner; Admins can't reset the Owner's password.

  - **Invites never depend on SMTP:**
    - Creating one always shows a single-use link, valid for 7 days. The token is 256 bits, stored as SHA-256 for checking. So that "Copy link" works from the row while the invite is pending, the link is also kept encrypted with `WATCHLOG_SECRET_KEY` (ADR-133), bound to the invite, and deleted when it is used, revoked or expires.
    - The row shows "Pending invite" with Copy link and Revoke; an expired one shows "Invite expired" with New link (a new token, 7 more days) and Remove.
    - With SMTP the invite is also emailed; without, the dialog says nothing was sent and offers to set up SMTP.
    - Accepting (`/invite/<token>`) sets a name and a password of at least 12 characters and signs in; an expired or used link says so and names who to ask.
  - **Password reset links:**
    - Owners and Admins can create a single-use reset link for a user (Admins: for Admins and Viewers), valid for one hour. With SMTP it is also emailed.
    - The old password keeps working until a new one is set. Setting it signs the user out everywhere (every session ends).
    - With SMTP, "Forgot your password?" on the sign-in page emails a reset link to an existing account and answers the same either way.
  - **A locked-out Owner:** `watchlog admin reset-password [--email <address>] [--url <public URL>]`, run inside the backend container (`kubectl exec` / `docker exec`), prints a reset link. Without `--email` it resets the Owner. The link uses the Public URL setting, else `--url`. Anyone who can run a command in the backend container already controls the install, so printing the link there is safe. When SMTP is off, "Forgot your password?" shows this command.
  - **Removing a user** signs them out at once and revokes their API tokens. Alert rules, silences, channels and services they set up stay and keep working.
  - **Locked controls stay visible** to Viewers, with "Viewers can't change this. Ask an Admin." on hover or tap. The server refuses the same changes (`requireRole` on every mutating route, the route-walking test).
  - **Links** in invites and resets use the Public URL setting, falling back to the request's origin.
  - **Audit:** user changes (invite created, copied again, revoked, accepted; role changed; reset link created, by whom or by the command line; password set; user removed; ownership handed over) go to an `audit_events` log, shown to Owners and Admins on the Users page. Never a token or password.
  - **Demo mode:** the Users page is read-only, like every write (ADR-122).

## ADR-141: v0.3 build order and what moves to v0.5

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **Order:**
    1. foundation: the collector, discovery, the service page and panels, credentials and the connect flow, integration alerts;
    2. multi-user;
    3. Redis, then PostgreSQL;
    4. eBPF HTTP stats with Nginx;
    5. the remaining integrations;
    6. the site, docs and the demo;
    7. release 0.3.0.
  - **Estimate:** 27.5 sessions with all six integrations. MongoDB is 2 of them, RabbitMQ 1.5 and Elasticsearch 1.5.
  - **Time:** the big launch (early December, 3 December assumed) needs v0.4 (about 6 sessions) and launch preparation (about 2) after v0.3. At about 1.5 sessions a day, v0.3 must be released by 25 November, which leaves room for about 24 sessions (from 10 November).
  - **What moves:**
    - Elasticsearch moves to v0.5 now.
    - One more integration has to move too, or v0.3 lands about two sessions late. **Recommended:** move MongoDB and keep RabbitMQ (24 sessions). RabbitMQ is the cheapest (no credentials) and its "queue without consumers" reason is v0.4's best cross-signal example. In the owner's order (MongoDB before RabbitMQ), RabbitMQ would be the one to move.
  - **Checkpoint on 20 November:** if Redis, PostgreSQL, Nginx and the HTTP stats are not all done, the remaining integration moves to v0.5 as well. The launch date does not move.
- Consequences: the landing site's Applications section lists only what shipped. The catalogs of whatever moves stay in SPEC §4.12 for v0.5.
- Amended 2026-11-09 (owner's answers):
  - **Accepted.** Elasticsearch **and** MongoDB move out of v0.3: MongoDB ships as **v0.3.1** about a week after the launch, Elasticsearch in v0.5. RabbitMQ stays.
  - **Launch:** Wednesday 2 December if the timeline allows, otherwise 3 December. At 1.5 sessions a day, v0.3 is about 24 sessions (released about 25 November), v0.4 about 6 and launch preparation about 2: that ends on 1 December, so 2 December fits with no slack.
  - **The 20 November checkpoint** recalculates the pace and the date.
- Amended 2026-11-10: 0.3.1 is the fix release the live demo needed on its first day (RabbitMQ rates, health from findings, the layout); **MongoDB ships as 0.3.2**, still about a week after the launch.

## ADR-142: The demo shows Applications with real services and a real failure

- Date: 2026-11-09 · Status: accepted (owner, 2026-11-09)
- Decision:
  - **The live demo's sample app** (its private deployment kit) gains PostgreSQL, Redis, RabbitMQ and an ingress-nginx in the `shop` namespace, monitored through the seed file with `reference` credentials (ADR-133). The demo's chaos script adds service failures:
    - a consumer that gets OOM-killed every 30 minutes, so the queue grows without consumers;
    - a connection leak that pushes PostgreSQL near `max_connections`;
    - a burst of 5xx behind the ingress.
  - **Demo visitors** see Applications and every service page, read-only. Monitor and the connect flow are refused there, with the usual demo message.
  - **The kind e2e demo** (`deploy/test/k8s`) and the Docker demo host (`demo-up.sh`) get the same services, so tests and screenshots use the same failures.
- Consequences: the demo cluster needs about 600 MB more memory; the demo kit's limits grow accordingly.
- Amended 2026-11-09: **Accepted.** The demo gets PostgreSQL, Redis, RabbitMQ and an ingress-nginx; MongoDB joins with v0.3.1.
- Amended 2026-11-09 (as built, owner's request that a fresh dev stack shows live data with no manual step):
  - **Services in the seed file** (`services`: cluster kind and optionally name, type, the name as discovered, a `reference` access, default alerts on). The backend tries them at start and every minute, and monitors each one once its agents report it, once per cluster (`seed_services`), so a service someone stops monitoring isn't added back. One monitored by hand already keeps its access, unless it has none.
  - **The dev demo** (`deploy/test/demo-up.sh`): a `watchlog` role with `pg_monitor` in the kind `shop/postgres` (password in the Secret `watchlog/shop-postgres-watchlog`, with the Role and RoleBinding WatchLog writes for one Secret) and in a new Compose `storefront/db` (password in a root-owned file under the folder mounted as `/etc/watchlog/secrets`); both preload `pg_stat_statements`. `deploy/test/demo/seed.json` monitors `shop/redis`, `shop/postgres`, `storefront/cache` and `storefront/db`; `./dev.sh product` passes it to the backend.
- Amended 2026-11-10 (the live demo's kit, as built for 0.3.0):
  - **Services:** RabbitMQ 4.1 in `shop` with a publisher (3 messages a second) and a consumer; ingress-nginx in its own namespace with its metrics on, in front of `frontend` (the load generator comes through it); PostgreSQL with `pg_stat_statements` and a `watchlog` role (`pg_monitor`) whose password is only in a Secret the collector may read; Redis at its `maxmemory` with `allkeys-lru`. The seed monitors the four with their default alerts.
  - **Failures:** the consumer runs 25 minutes, is OOM-killed (a 256 MiB limit and `tail /dev/zero`), and its restarted container waits 6 minutes before consuming (a mark in an `emptyDir`): the queue grows with no consumers and the reason names it. The api outages (every 30 minutes) are 5xx bursts on the Nginx page. An hourly job holds 85 PostgreSQL connections for 8 minutes. Redis evicts all the time.
  - Tested piece by piece on a kind cluster; the 0.3.0 chart is the product's released one.

## ADR-143: Nginx as built: where each number comes from

- Date: 2026-11-10 · Status: accepted (v0.3 slice 10; owner's standing instruction to record defaults in pending-review)
- Context: SPEC §4.12 planned ingress-nginx's :10254 metrics "with nothing to set up". Measured on controller 1.12.1: `--enable-metrics` defaults to false and the Helm chart passes `controller.metrics.enabled` (false), so a default install serves only Go's own metrics. Request metrics are also dropped for hosts no Ingress names (`--metrics-per-undefined-host`).
- Decision:
  - **Source per service:** ingress-nginx with its metrics → its own series. Anything else (plain Nginx, OpenResty, ingress-nginx without metrics) → the node agents' eBPF HTTP server series (ADR-139) for the service's workload or container and its port, and its eBPF client edges for upstreams.
  - **Detection:** the collector asks `:10254/healthz` (ingress-nginx's health port) once per member every 10 minutes; `ok` means ingress-nginx, and whether `/metrics` has `nginx_ingress_controller_*` series means its metrics are on. The status's extra carries one row `nginx: [{flavour, metrics, stub_status, stub_missing}]`.
  - **ingress-nginx's series as they are**, with fewer labels: requests keep the Ingress's namespace, the Ingress, the backend Service and the exact status; the duration histogram and response sizes keep the first three (status summed); path, host, method, canary and the controller's own labels are summed away. Three labels are renamed because the collector sets them on every series: `namespace` → `ingress_namespace`, `service` → `backend`, a certificate's `host` → `tls_host`. The controller's own self-signed certificate (`host="_"`) is dropped. At most 4,000 series per member.
  - **When metrics are off:** the reason `ingress_metrics_off` carries the command: `helm upgrade <release> ingress-nginx/ingress-nginx --reuse-values --set controller.metrics.enabled=true` when the pods carry Helm's labels, else a `kubectl patch` adding `--enable-metrics=true`. The e2e runs it as shown.
  - **stub_status:** looked for at `/stub_status` and `/nginx_status`, on the service's port and on 8080 (the documented snippet's port, apart from traffic); remembered once found (per member name and address: a recreated container can reuse another's address); while missing, looked for again every minute for a new member's first 10 minutes, then every 10 minutes. The reason says what each place answered (`:8080/stub_status: 404`). That's the only request WatchLog makes to Nginx.
  - **Rules and lists:** eBPF series carry the workload, not the service, so the `nginx.*` catalog keys are built per service: ingress-nginx's series by `service`, the others' eBPF expressions given `service` and `service_type` with `label_set`. The rule's scope is resolved from the database at evaluation (as label selectors are, ADR-085); the list and MCP do the same.
  - **Upstreams:** Kubernetes: the backend Services (ingress-nginx) or edge Services (eBPF), ready when the Service has a ready endpoint (cluster-agent's Service status), plus ingress-nginx's `orphan_ingress{type="no-endpoint"}`. Docker: the containers and ports Nginx connects to, down when every connection in 5 minutes failed. A container upstream is named with its port.
  - **Error bursts:** an upstream at ≥ 5 % 5xx over the page's step (1 minute at most on the 1-hour range, not 10 s), "during rollout" when its workload had a rollout or image change up to 10 minutes before.
  - **Kubernetes and Docker (ADR-124):** plain Nginx is the same on both. ingress-nginx is a Kubernetes controller; on Docker it would be read the same way if its port 10254 is reachable.
- Consequences: the page's top-level reasons for ingress-nginx depend on the user enabling metrics for connections and certificates; requests, errors and latency don't. The service page's 15-second cache key includes a hash of the collector's extra, so a found stub_status or metrics turned on shows at once.

## ADR-144: Alert rules for every service of a type

- Date: 2026-11-10 · Status: accepted (the owner's request: "alert rules that cover every instance of a type")
- Decision:
  - A threshold rule's scope can be `{ "serviceType": "redis" }` (or postgres, nginx…) instead of one `service`. It covers every monitored service of that type in every cluster (or one cluster, with `clusterId`), now and added later: the query matches `service_type`, which the collector sets on every series, and Nginx's eBPF series are resolved per service as for one (ADR-143).
  - The metric must be generic (`service.*`) or the type's own (`redis.*` for Redis). One service and a type together are refused.
  - Each service fires its own alert, named after the service, as one-service rules do.
  - The rule drawer on a service's page offers "this service" or "every <type> service"; the rule list says "every Redis service".
- Consequences: default rules stay per service (created when monitoring starts, ADR-136); a type-wide rule is something people add.

## ADR-145: RabbitMQ as built: the plugin's series, and the consumer that was lost

- Date: 2026-11-10 · Status: accepted (v0.3 slice 11; defaults in pending-review)
- Measured: RabbitMQ 4.1.8 (official image, with and without `-management`) has `rabbitmq_prometheus` on by default. `/metrics` gives each node's totals without labels; `/metrics/detailed` gives per-queue families on request (`queue_coarse_metrics`, `queue_consumer_count`, `queue_delivery_metrics`, `queue_exchange_metrics`).
- Decision:
  - **What is read:** each node's `/metrics` every scrape (messages, consumers, connections, the `rabbitmq_global_messages_*_total` counters, memory and its watermark, disk and its limit, file descriptors, Erlang processes, alarms; version and node names from the info series), and on the heavy scrape the four detailed families. Names are the plugin's own; per queue `rabbitmq_detailed_queue_*` with `vhost` and `queue` (the exchange label summed away). The 200 deepest queues per node, plus every queue with messages and no consumer. The light scrapes repeat the last per-queue values.
  - **The plugin check:** a node whose AMQP port answers and whose :15692 doesn't is up with its plugin off; the reason `prometheus_plugin_off` carries the command per node (`kubectl exec -n <ns> <pod> -- rabbitmq-plugins enable rabbitmq_prometheus`, `docker exec <container> …`). The e2e runs it as shown.
  - **The lost consumer:** the plugin doesn't say which client consumes which queue (that needs the management API and a user). So `queue_no_consumers` links the clients that were connected to RabbitMQ's AMQP port in the last 24 hours (eBPF flows, WatchLog's own excluded) and ended since: a pod crash-looping or with a recent last termination (its reason: OOMKilled, Error…), a container that exited (OOMKilled when Docker says so), restarted, or is gone; closest first to the moment the queue last had a consumer. The words say "connected to RabbitMQ until then", not "consumed it".
  - **Node down:** a member that doesn't answer is the generic `member_down`; the default rule "RabbitMQ node down" uses `service.reachable.ratio < 1` (critical after a minute).
  - **Rules:** `rabbitmq.queue.unconsumed` is per queue (ready messages of a queue with no consumer that grew over 5 minutes), so each queue fires its own alert.
- Consequences: the link is only as good as the flows: with network flows off, the reason names the queue and when it lost its consumers, without a client.

## ADR-146: Probable cause: deterministic rules over the signals WatchLog already has

- Date: 2026-11-10 · Status: proposed (v0.4 planning; waits for the owner and the mock-ups)
- Context: v0.4 answers "Why is this broken?" for every alert and every failing edge (roadmap §7). It is the last release before the launch on 2–3 December, so it must build in about a week, with no new collection in the agent.
- Decision:
  - **Subjects:** what a cause is asked for. An alert; a service-map edge; a workload or pod (Kubernetes); a container or Compose service (Docker); an application with an active finding (ADR-137).
  - **Evidence:** gathered on demand from data stored today:
    - the subject's state: phase, ready replicas, restarts, last termination reason and exit code, OOM kills against the memory limit, waiting reasons (ImagePullBackOff, CrashLoopBackOff), CPU throttling;
    - its events, and the change markers in the 60 minutes before the problem started (ADR-128): rollouts, image changes, scaling, nodes; on Docker, re-created containers, image changes and Compose changes;
    - the node or host under it: NotReady, pressure conditions, disk, a host that went silent;
    - its outgoing edges on the service map: failed and refused connections, connect latency, HTTP 5xx and latency (ADR-139), and DNS NXDOMAIN with search-path misses left out;
    - the active findings of any application it talks to (ADR-137, ADR-145).
  - **Rules:** a fixed catalog in the backend (ADR-150). Each rule says which subjects it applies to. It turns evidence into a cause with an evidence chain: ordered steps, each a sentence with its time and a link to the object, e.g. "cart can't reach catalog → catalog has 0 ready pods since 19:21 → catalog was scaled to 0 at 19:21".
  - **Following dependencies:**
    - when the subject's own evidence doesn't explain it, the engine follows its failing or slow outgoing edges, at most two hops;
    - it asks the same rules of the workload, container or application at the other end;
    - a deeper cause that fully explains the symptom ranks above a shallow one.
  - **Ranking:**
    1. the strength in words (ADR-147);
    2. whether the cause began before the symptom: within the window first, then at the same time;
    3. a complete chain over a partial one;
    4. fewer hops;
    5. the catalog's order.
       At most three causes are returned.
  - **Where it runs:** a backend module (`causes/`) of pure functions over an evidence snapshot, so every rule is unit-tested from fixtures. Results are cached for 15 s per subject, as findings are. Nothing new is stored. Notifications compute the cause once, when an alert fires (ADR-148).
  - **No AI in the product.** Users who want an AI to reason further reach the same evidence through MCP (ADR-148).
- Consequences:
  - The answer is only as good as the signals. With network flows off, dependency rules can't run, and the answer says so.
  - Causes are worked out again from the data still retained (default 15 days), so an alert from last week can still be explained.
  - Anomaly correlation (grouping anomalies that start within 5 minutes of each other across the map) stays Enterprise, in Phase 7, and builds on this.

## ADR-147: Confidence in words: likely, possible, or no clear cause

- Date: 2026-11-10 · Status: proposed (v0.4 planning)
- Decision:
  - **Likely:** one rule matched with a complete chain, and the cause began before the symptom (or with it) inside the window. At most one cause is likely.
  - **Possible:** a partial chain; a cause that began after the symptom; or a second cause as strong as the first. The words then say "possibly" and show both.
  - **No clear cause:** nothing matched. WatchLog lists what it checked (restarts, events, changes, the node, dependencies, applications) and the facts it found, so the reader starts from there, never from a blank.
  - There are no percentages or scores, in the UI, the API or MCP: a number suggests a precision the rules don't have.
  - Each sentence is a structured code plus facts. The UI renders it through i18n, as findings are (ADR-137), and the finding-template test (every placeholder filled) covers it.
- Consequences: when two causes tie, the reader sees both, honestly marked "possible". The catalog's rule order is the tie-breaker, and the docs list it.

## ADR-148: Probable cause in the UI, the REST API, MCP and notifications

- Date: 2026-11-10 · Status: proposed (v0.4 planning; the screens wait for mock-ups)
- Decision:
  - **REST:**
    - `GET /api/v1/causes?cluster=<id>&subject=<kind>:<ref>` returns `{ subject, checked[], causes[] }`. Each cause has `strength` (likely or possible), `code`, `facts`, `since` and `chain[]` (steps with code, facts, time and an object link). The subject kinds are alert, edge, workload, pod, container, compose_service and application;
    - additive and optional fields: `likelyCause` (the top cause, short) on the alert detail, on each Needs-attention problem, and on an application that has a finding. The public OpenAPI gains only optional fields and one new route.
  - **MCP:**
    - `explain_alert` gains `causes`. Its description stops saying "WatchLog does not guess a cause" and says "ranked probable causes with their evidence; treat 'possible' as a lead to check";
    - a new tool, `explain_problem`, takes a subject (a workload, pod, container, Compose service, edge or application) and returns the same answer;
    - `get_problems` carries each problem's `likelyCause`. That makes 14 tools.
  - **UI:**
    - one "Likely cause" panel (the ranked causes, each chain as steps with times and links, and "What we checked");
    - it appears on the alert detail page, the service-map edge panel, the workload and pod pages, the Docker container and Compose service pages, and the application page beside a finding;
    - one line under each item in the overview's Needs attention.
  - **Notifications:**
    - Slack, Telegram and email get one "Likely cause:" line when a cause is likely (none when it is only possible), worked out when the alert fires, with a 2-second budget, after which the message goes without it;
    - the webhook payload gains an optional `likelyCause` object.
- Consequences: the REST route and MCP give API users and AI clients the same evidence the UI shows. A cause in a sent message is a snapshot, while the alert's page shows today's answer.

## ADR-149: Probable cause on Docker hosts, as on Kubernetes

- Date: 2026-11-10 · Status: proposed (v0.4 planning; ADR-124)
- Decision: every rule has a Docker form, in Docker's words:

  | Kubernetes                                       | Docker host                                                                      |
  | ------------------------------------------------ | -------------------------------------------------------------------------------- |
  | pod restarts, CrashLoopBackOff, last termination | container restarts and exit code, restart policy looping, health check unhealthy |
  | OOMKilled against the memory limit               | the `oom` event and exit 137, against the container's memory limit               |
  | rollout or image change before the problem       | the container re-created, a new image, a Compose project change                  |
  | dependency scaled to 0 or with no ready pods     | dependency container stopped or exited, Compose service with 0 running           |
  | node NotReady, pressure, drained                 | the host went silent, host memory or disk nearly full                            |
  | edges: refused, failed, slow, NXDOMAIN, HTTP 5xx | the same, from the Docker agent's eBPF map                                       |
  | application findings                             | the same (the collector runs on the host, ADR-131)                               |

- **Kubernetes only, with the reason:**
  - ImagePullBackOff and FailedScheduling have no Docker form: a Compose `up` that can't pull or start a container fails on the operator's terminal, and no container ever reaches the agent;
  - HPA scaling has no Docker form either.

  These two rules don't run on a Docker fleet. The docs say why.

- Consequences: the kind e2e and the Docker host e2e prove the same list of failures. A Docker failure in that list either has its Docker scenario or cites this ADR.

## ADR-150: The v0.4 cause catalog, and what is cut to keep the date

- Date: 2026-11-10 · Status: proposed (v0.4 planning)
- Decision: the catalog, in tie-break order:
  1. `dependency_down`: what the subject calls has nothing ready (scaled to 0, every pod failing, the container stopped).
  2. `bad_change`: a rollout, image change or re-create of the subject, or of its dependency, within the window before the problem, and the new version is failing.
  3. `oom_limit`: OOM-killed with the working set at the limit ("the 256 MiB limit is reached in about N minutes").
  4. `crash_exit`: exits with a code (Error, code N), with its last events.
  5. `image_pull` (Kubernetes): cannot pull the image (bad tag or registry).
  6. `unschedulable` (Kubernetes): FailedScheduling, with its reason (CPU, memory, taints).
  7. `node_or_host`: NotReady, pressure, drained or cordoned; on Docker, the host is silent or full.
  8. `application_finding`: a dependency is a monitored application with an active finding, e.g. "api is slow → api waits on PostgreSQL → connections at 98 % of max_connections, 85 held by shop/nightly-export". RabbitMQ's lost consumer links on to that consumer's own cause.
  9. `connection_refused`: the dependency's port refuses connections.
  10. `dns_nxdomain`: a name that doesn't resolve, with search-path misses left out.
  11. `cpu_throttled`: the subject is throttled for more than 25 % of the time while it is slow.
  12. `job_failed`: a Job or CronJob run failed; its exit and its backoff.
- Cut from v0.4, to keep the launch date:
  - anomaly detection and correlation;
  - learned baselines, and numeric scores;
  - any AI or LLM in the product;
  - chains deeper than two hops; causes across clusters;
  - stored history of causes, and feedback on them ("was this right?");
  - rules users write, and per-rule settings;
  - a cause for a custom metric rule with no object (it gets "What we checked" and the changes before it);
  - logs and traces (SPEC §2.5);
  - new agent probes (TCP retransmits and resets stay P1);
  - MongoDB and Elasticsearch rules: they join with their integrations, through `application_finding`, with no new rule;
  - new notification channels;
  - a site feature page (a home card and a docs page only).
- Consequences: twelve rules, each with unit fixtures, and each scenario in the "Done when" list proven on kind and on a Docker host (the v0.4 plan in the notes).
- Amended 2026-11-11 by ADR-161: the site feature page is built after all (the owner's review).

- As built (v0.7 slice 5, 2026-11-15, ADR-187): **a thirteenth rule, `change_before_egress`,** after `job_failed` in the tie-break order, for the egress alerts only (`EGRESS_CAUSE_RULES`; the other twelve aren't asked for them, and no edge is followed). It finds a version change of the source (`versionChanges`: rollout or image on Kubernetes; re-create, image or Compose up on Docker) at most 60 minutes before the first connection and at most a minute after it, the newest first. Its chain is the first connection (`egress_first_connection`, from the service map) after the change (the change marker's step); its headline is `change_before_egress_image`, `_rollout`, `_recreate` or `_compose` ("Started 7 minutes after orders was changed to image shop/orders:3.8.2."), in the shared cause words, so the "Likely cause:" line says the same. MCP's rule list says what it covers.

## ADR-151: Community holds any number of clusters, Docker fleets and nodes

- Date: 2026-11-10 · Status: accepted (the owner's decision; supersedes ADR-039)
- Context: ADR-039 limited Community to one cluster or Docker fleet (409 `cluster-limit`). Teams run Kubernetes and Docker side by side (ADR-124). The limit made the free product look incomplete. In practice it only bit the second cluster of a self-hoster, the person most likely to recommend WatchLog.
- Decision:
  - **No cluster limit in Community.** `POST /clusters` creates any number of Kubernetes clusters and Docker fleets on every plan; the `urn:watchlog:problem:cluster-limit` problem type is gone.
  - **Cloud plans:** they keep their own limits for Phase 5, where SPEC §3.2 sets them (Cloud Free: one cluster, up to 5 nodes).
  - **The cluster switcher** is all a Community user needs to move between clusters.
  - **A unified "all clusters" overview stays a later Cloud and Enterprise feature** (SPEC §3.2, §4.10).
- Consequences:
  - SPEC §2.3, §3.1, §3.2 and §4.10 are updated, and so are the README, the FAQ, the install guide ("More clusters and Docker fleets") and the site's pricing.
  - Tests no longer switch the org to `pro` to hold two clusters.
  - Lifting a limit takes nothing away (SPEC §3.1, rule 3), so no migration is needed. Existing installs simply stop answering 409.

## ADR-152: Probable cause on the object: what the rules count, and which wins when two apply

- Date: 2026-11-10 · Status: accepted (v0.4 slice 2; details inside ADR-146 to ADR-150)
- Context: the rules on the object itself (`bad_change`, `oom_limit`, `crash_exit`, `image_pull`, `unschedulable`, `job_failed`) read the same failure from several angles, and the API's own numbers don't fit a window: Docker events are aggregated per container and reason since the first one, `restartsInRange` always covers the hour before now, and a re-created container's change marker went missing when a delta stored the new container first (measured on the e2e demo).
- Decision:
  - **Counts cover the counted hour:** the window's last 60 minutes, to its end (now, or when the alert resolved), read through the curated `POST /query/range`: restarts from the restart counters, Docker OOM kills from the new `container.oom_kills` metric (the agent's oom-events counter, +1 per kill), memory from the working set. Sentences say "in the last hour". Without the metrics a rule falls back to the object's own numbers only while the window ends now, else says less (no count).
  - **The memory trend is said only when the data shows it:** two runs or more that climb from well below the limit to near it and end in a drop, at growth rates within a factor of two. Otherwise "limit reached" comes from the termination reason alone (scrapes every 15 s miss the peak).
  - **One cause, not two, for one failure:** a rule whose chain contains another's cause covers it on the same object (`bad_change` and `job_failed` cover `crash_exit` and `oom_limit`), so ranking never ties them into two "possible" causes.
  - **A new image that can't be pulled is `image_pull`'s,** with the change that set the image as where it starts; `bad_change` takes a new version that crashes or is OOM-killed. A rollout's new pods are those created within 15 minutes of it; a Docker re-create's is the container created within 3 minutes of the marker.
  - **Not a crash:** exit 0; on Docker, a container stopped by a signal (137 without an OOM kill, 143) with no restart by its policy, or one running again without such a restart.
  - **Not `oom_limit`:** a kill without a memory limit (the node or host ran out). Under node memory pressure or on a nearly full host the chain is partial (possible at best).
  - **`unschedulable` and a cordoned node:** when the scheduler names cordoned nodes, the cordon is where it starts; `unschedulable` then gives a partial chain, so `node_or_host`, with the cordon in its complete chain, ranks first.
  - **Timing of a failure of the object itself:** it began with its earliest evidence (first restart in the hour, first back-off event, termination). When the counted hour starts after the symptom, a first restart after the symptom says nothing, so the start is unknown rather than "after".
  - **Docker has no Jobs:** a one-shot container that exited non-zero is `crash_exit` ("exited with code N and stays stopped"); `image_pull`, `unschedulable` and `job_failed` run on Kubernetes only (ADR-149).
- Consequences: the public API gains one metric key (`container.oom_kills`), an additive change. A Docker crash loop whose process runs a while before it exits is now a "keeps restarting" problem in Needs attention (restarted by its policy within 2 minutes of its end, in the last 5 minutes, 3 restarts or more), so its cause has a symptom to sit under.

## ADR-153: Probable cause across the map: what the far end sees, the Docker stop, and which rule a slow change is

- Date: 2026-11-10 · Status: accepted (v0.4 slice 3; details inside ADR-146 to ADR-150)
- Context: the rules across the map (`dependency_down`, `connection_refused`, `dns_nxdomain`, `application_finding`, and `bad_change` for a dependency) read two objects at once: the caller and what it calls. Measured on the e2e demos: on Kubernetes a Deployment scaled to 0 leaves its Service without endpoints, so the caller's connects fail; on Docker a stopped container's name leaves Docker's DNS, so its callers never connect at all (no failed connect, only failed lookups, answered SERVFAIL by Lima's resolver, and an edge that goes quiet); the agent counts a connect that ends unestablished without telling a refusal from a timeout; DNS rows carry rcode counts per client, never the name; RabbitMQ's "no consumers since" was always null on the demos.
- Decision:
  - **The far end knows the edge.** The walk gathers the dependency's own evidence with the edge that led there (`via`) and that edge's last hour (one read of `GET /service-map/edge`: when its failures or its slowness began, its last connection). The rules across the map run there, so each one sees both ends. A cause found through an edge explains the caller's dependency check (and its DNS check, for the lookup form), never the caller's own checks.
  - **The walk goes on past a call's cause.** A complete cause on the object itself stops the walk; `dns_nxdomain` and `application_finding` don't, since what is called, or the object a finding names, may explain them better. A cause further on may cover a rule on the caller (`dependency_down` behind a stopped Docker container covers the caller's `dns_nxdomain`). An application's finding that names an object (RabbitMQ's consumer, PostgreSQL's top connection holder) is followed like an edge and counts as a hop. Still at most two hops, one likely cause, three causes, three steps.
  - **`dependency_down`:** at the far end only. Kubernetes: the workload has no ready pods; scaled to 0, the scale marker is where it starts; otherwise the dependency's own cause (the object rules) ends the chain and is covered by it. Docker: no container of it runs, and the caller shows it: failed connects, failed lookups, or an edge with no connection for 2 minutes (slice 0, gap 3). Nothing ready is itself the evidence: the chain is complete without a deeper cause.
  - **`connection_refused`:** at the far end of an edge whose connects fail while the dependency runs (ready pods, running containers): nothing accepts connections on that port. The words say "fail", not "refused", since refusals and timeouts look the same to the agent; the chain is partial while half or more of the connects still succeed.
  - **`dns_nxdomain`:** NXDOMAIN answers only, at least 2 a minute and 5 % of the lookups, search-path misses left out (ADR-113). SERVFAIL and timeouts don't count: they are the resolver's trouble, some upstream resolvers answer SERVFAIL for any single-label name (Lima's), and a stopped Docker dependency fails that way too. The failing name isn't recorded, so the words never name it and give no "closest" name (the owner's call: drop the hint when the name is unknown). When the failures began comes from a new curated metric, `dns.nxdomain.rate`.
  - **`application_finding`:** the application's most severe finding (critical, then warning). On an application subject, the finding alone is a partial chain (it says what, not why); followed to the object it names it is complete: the consumer's own cause, or how it ended, and the holder of the connections with when it started. At the far end of a failing or slow edge, the finding explains the caller. An alert on a monitored application (labels `service` and `service_type`) is about the application.
  - **A slow or erroring dependency after its change is `bad_change`,** not "edge latency": a version change of the dependency at most 15 minutes before its edge turned slow (p95 ≥ 1 s) or erroring (5xx ≥ 1 %), and no later than a minute after, from the edge's last hour. A slow edge with no change before it stays a "possible" dependency check (`cpu_throttled`, slice 4, may explain it). Without the edge's history the chain is partial.
  - **Chains:** the dependency's or consumer's own steps follow the rule's own, at most three in all: restart counts go first, then supporting details (the memory trend, the last warning), then the earliest steps.
- Consequences:
  - The public API gains one metric key (`dns.nxdomain.rate`), an additive change; the checks gain `dependencies_quiet` (it called services in the last hour and calls none now).
  - Each followed edge costs one more read (its last hour), and a dependency monitored as an application two more.
  - A `kubectl rollout restart` can't be told from a new version (the rollout marker carries only the revisions): a dependency or consumer restarted that way and failing after it reads as `bad_change`.
  - RabbitMQ's missing "since" was the e2e fixture's: its consumer declared the queue unlike the publisher (PRECONDITION_FAILED) and never consumed. The fixture is fixed; a missing time still leaves the step without one, and the cause's time is the consumer's own cause's.

## ADR-154: Probable cause under the object: the node or host, the CPU, and a dependency slower than usual

- Date: 2026-11-10 · Status: accepted (v0.4 slice 4; details inside ADR-146 to ADR-153)
- Context: the rules under the object (`node_or_host`, `cpu_throttled`) read what the node, the host and the CPU limit do to a pod or container. Measured on the e2e demos: a `kubectl drain` leaves the node `unschedulable` with the taint `node.kubernetes.io/unschedulable`, the pinned pod Pending with FailedScheduling "1 node(s) were unschedulable" (during an uncordon it briefly reads "untolerated taint(s)" instead), and the node's events NodeNotSchedulable and NodeSchedulable, aggregated per reason, the newest time last; there is no change marker for a cordon. A Docker host whose agent stopped keeps its containers' last state, and turns `inactive` 3 minutes after its last report. The agent records only throttled CPU seconds (no CFS periods): a busy loop at a 20m limit measured 0.8–1.0 s/s on kind and 1.08 s/s on Docker, while ADR-072's throttled-per-used ratio read 40. The caller's calls to that container went from about 1 ms to 200–230 ms at p95, under the 1 s "slow" bar the walk followed edges at, so no rule was reached.
- Decision:
  - **`node_or_host` on Kubernetes** (pods and workloads):
    - **held off a node:** a Pending pod whose FailedScheduling names cordoned nodes or taints, while a node is cordoned, not Ready or under pressure. The cordon's time is the newest NodeNotSchedulable, unless a NodeSchedulable came after it. Only for such a pod is one more read made (the nodes list, then the held nodes' detail). The words say "cordoned": a drain can't be told from a cordon. The chain is complete, and covers `unschedulable` (its partial chain, ADR-152), unless the scheduler also finds other nodes short of CPU or memory: the held node might be too, so this chain is partial and `unschedulable` gives the request as the reason, complete (this refines ADR-152, where a named cordon was always where it starts: a pod asking for 64 CPUs stays "no node has that much free" while a node is drained);
    - **a node not Ready** under the pod: complete, since the Ready condition changed;
    - **evicted** for the node's sake: the kubelet's message says "The node was low on resource: …". A pod over its own ephemeral-storage limit is not this rule's;
    - **OOM-killed for the node's sake:** with no memory limit (only the node can have run out), or under MemoryPressure while the working set seen stayed below half its limit. Both cover `oom_limit`. Under pressure near the limit, both chains stay partial, so both are possible;
    - **a node under pressure** under a pod that fails some other way: a partial chain, a lead.
    - The WatchLog agent's own silence on a node isn't a cause: the pods' state comes from the API server, and a node that stops reporting there turns NotReady (Unknown).
  - **`node_or_host` on Docker** (containers and Compose services):
    - **the host went silent** (status `inactive`): every container on it, complete, since its last report. What WatchLog shows of the container is from before, and the words say so. As a complete cause on the object, it stops the walk;
    - **OOM-killed for the host's sake:** no memory limit, or the host at 90 % memory or more while the working set stayed below half its limit (it covers `oom_limit`);
    - **a nearly full host** (memory or disk at 90 % or more) under a container that restarts or exited non-zero: partial;
    - Docker has no cordon or drain (slice 0, gap 4): nothing stands for one.
  - **`cpu_throttled`** (both platforms, any object with a CPU limit):
    - **the share:** throttled seconds a second, at most 100 %, the mean of the series' last 5 minutes, from 25 % (ADR-150, the default alert's threshold). It is exact for a single-threaded process and overstates a process throttled on several CPUs at once; there is no period counter to do better. When the throttling began is the current run of 1-minute means at 25 % or more. Gathering reads it once more per object with a CPU limit (`pod.container.cpu.throttled`, `container.cpu.throttled`);
    - **at the far end of an edge** the walk followed because it is slow, answers 5xx, or rose well above its usual p95 (below): complete when the throttling began before the slowdown or with it, or both last the whole hour. Failed connects are `dependency_down`'s or `connection_refused`'s;
    - **on the object itself:** complete only when the symptom is the throttling (the "Container CPU throttling" alert) or a caller's calls to it are slow or failing with 5xx; otherwise a partial chain, a lead.
  - **The walk follows a dependency slower than usual,** not only one past the 1 s bar: an edge whose current p95 is at least 50 ms and at least 5 times its usual p95 (the lower quartile of its last hour), in a run that lasts to now. Only edges at 50 ms or more have their hour read for it. A p95 that has been high for most of the hour is its usual, and is not followed. The edge's step says "slowed from 0.9 ms to 233 ms at p95"; the caller's dependency check says `dependencies_slower`.
  - **"What we checked" gains the CPU** (topic `cpu`: not throttled, throttled N % of the time, no CPU limit, no data), an additive value in the public schema.
- Consequences:
  - A followed edge to a slower dependency costs the read it always did; a pending pod held off nodes costs one or two more; an object with a CPU limit costs one more metric read.
  - `bad_change`'s dependency form still needs the 1 s bar or 5xx: a change that makes a dependency slower but under 1 s isn't matched yet.
  - On the live demo, slow-backend rolls out backend with a random delay and a 20m CPU limit at once, so `bad_change` and `cpu_throttled` may both be complete at the far end, and then tie: both possible, as the mock-up's "possible" panel shows.
  - Recorded answers from before this slice replay without the throttling read (it answers no series).

## ADR-155: The likely cause in the other answers and in MCP: its short form, bounded lists, and codes without rendered sentences

- Date: 2026-11-10 · Status: accepted (v0.4 slice 5; details inside ADR-146 to ADR-148)
- Context: ADR-148 adds an optional `likelyCause` ("the top cause, short") to the alert detail, each Needs-attention problem and an application with a finding, `causes` to MCP's `explain_alert`, a new `explain_problem` and `likelyCause` in `get_problems`; it doesn't fix the short form, how a list stays fast, or what MCP clients get in words. Measured on the e2e backend with every slice 2–4 scenario triggered (alert worker on): one uncached answer takes 20–75 ms (about 10–20 in-process reads); the kind overview listed 16 problems (15 with a likely cause), the Docker one 20 (15), `/applications` 8 services (4 with a finding). The dashboard refreshes the overview every 15 s, as long as the answer cache lasts, so each refresh is mostly uncached. The engine reads the overview, the alert and the applications itself (the symptom's start, the alert's labels, the findings). In-process reads made with a session or demo cookie came from the backend's own address, so in demo mode they all drew on one per-visitor query budget (120 a minute) shared by every visitor. `get_problems` with the full short form on each of 16 problems weighed 15.5 KB of MCP's 16 KB.
- Decision:
  - **The short form** is `{rule, code, facts, since, headline, subject}`: the top cause's rule, code, facts and start, the answer's headline (the line the Needs-attention mock-up shows), and `subject`, which `GET /causes?cluster=<id>&subject=<subject>` takes for the chain and the checks. It is there only when the answer is likely; possible, none and an answer not ready in time leave it out. It sits on the problem item, at the top of the alert detail (beside `alert`), and on the application (list and detail) when it has a finding.
  - **What a problem is asked as:** its alert (`alert:<id>`); else a Kubernetes pod (`pod:<ns>/<name>`) or a Docker container (`container:<host>/<name>`). Nodes and volumes are no subject (ADR-146) and get none.
  - **Bounded lists:** one `CausesService` per backend holds the 15 s cache that `GET /causes`, the fields and MCP share. A list explains its first 20 subjects (problems come worst first), each once, 4 at a time, and at most 8 uncached answers run in the whole process; the reads every answer repeats (the overview, the alerts, the lists) are made once per list. A list waits at most 2 s: an answer not ready by then is left out of that response, and one already started still fills the cache for the next refresh.
  - **No cause asks for causes:** the engine's in-process reads send `x-watchlog-no-cause: 1`, and the overview, the alert detail and the applications then leave the field out. Any caller may send it.
  - **In-process reads are marked as such** for cookie callers too (the token callers' internal-call mark, ADR-127): the demo's per-visitor query limit counts the request that made them, not each read, and `GET /causes` joins the routes it counts.
  - **MCP:**
    - `explain_problem` takes `subject` in `GET /causes`'s forms (a problem's `subject` from `get_problems`, or a chain step's `kind:ref`) and an optional `cluster`, and returns the answer: subject, object, symptomSince, resolvedAt, state, headline, causes, checks, flowsOff. That makes 14 tools.
    - `explain_alert` gains `causes` (the same evidence; null when it couldn't be worked out, and the facts come anyway). Its description no longer says "WatchLog does not guess a cause".
    - `get_problems` gives every problem its `subject`, and a likely one a shorter `likelyCause`: `{rule, headline, since}`. That keeps 50 problems inside 16 KB (the 16 above weigh 11.3 KB); `explain_problem` has the rest.
    - Every cause carries `means`, the rule's meaning in one sentence without a name. Facts and objects pass through ADR-129's cleaning.
    - The descriptions say the causes come from fixed rules over collected data, with no score, and that "possible" is a lead to check.
  - **Codes and facts, no rendered English:** MCP gets what `GET /causes` gives. The backend can't render the dashboard's sentences: they live in the web bundle's `en.json` (the backend image builds only `backend/`), and several facts are formatted by the web's helpers (bytes, cores, durations, the findings' own sentences). A rendered sentence would also put cluster names inside WatchLog's words, which ADR-129 rules out for MCP. The rule's `means` and the codes, which name what they say (`dependency_down_scaled`, `node_or_host_held_cordoned`), give the AI client enough to write its own sentence.
- Consequences:
  - Measured after (median of 4 rounds, cache expired, e2e backend): the kind overview 46 ms without the field, 202 ms (at most 246) with it uncached, 14 ms cached; Docker 21 → 139 ms (at most 163), 11 ms cached; `/applications` 26 → 59 ms (at most 82), 4 ms cached.
  - A problem without `likelyCause` may still have possible causes: the Needs-attention mock-up's "Possible" and "No clear cause" chips need `GET /causes` per row, or a later additive field.
  - In demo mode, a visitor's `GET /causes` now counts toward the visitor's 120 queries a minute.
  - Notifications (slice 7) need an English line in the backend: they render it there, from the headline's code and facts, the way alert texts are written today.

## ADR-156: The probable-cause panel in the dashboard, and the Needs-attention line's state

- Date: 2026-11-11 · Status: accepted (v0.4 slice 6; details inside ADR-147 and ADR-148, the v0.4 mock-ups)
- Context: ADR-148 puts one panel on six pages and one line under each Needs-attention item. The mock-ups show the line with a Likely, Possible or No clear cause chip, but `likelyCause` (ADR-155) carries only likely causes, so a row without it could be possible, none, or not worked out in time. Several pages ADR-148 names don't exist as such: a workload's page is the Workloads page's Pods view with an owner (`?wkind=&wns=&wname=`), and a Compose service has no page at all. Measured on the e2e backend with the slice 2–4 scenarios triggered: one Needs-attention list held likely, possible (a cordon that began after the pod's alert) and no-clear-cause rows on both platforms; `GET /causes` answered in 20–75 ms uncached, and a healthy pod answers "no clear cause" with no symptom.
- Decision:
  - **The line's state is in the overview:** each problem whose cause was worked out in time gets an optional `causeState` (`likely`, `possible`, `none`) and, with no likely cause, up to two `possibleCauses` (`{rule, code, facts, since}`), from the same bounded `CausesService` list as `likelyCause` (`summaries()`; `likely()` is built on it). Additive in the public OpenAPI. MCP's `get_problems`, the alert detail and the applications keep `likelyCause` only, and notifications stay likely-only (ADR-148).
  - **The line:** the chip, then the likely cause's headline; for possible, the possible causes' one-line sentences (`causes.cause.<code>`) joined with " · "; for none, one sentence that points to the checks. No line when the cause wasn't worked out (past the first 20, after 2 s, a node or a volume).
  - **The panel, one component** (`CausePanel`), always in this order: the headline; the likely cause's chain (at most 3 steps, symptom on top, the last step marked "Where it starts"; each step with its Kubernetes, Docker or service logo, the source chip, the fact, its time, a link to the object, and the `next` connector between steps); "Also possible" for the other causes ("Leads to check" when none is likely); the resolution line for a resolved alert; "What we checked" as a native `<details>`, closed when a cause is likely or possible and open when none is clear; the footer with the MCP tool that gives the same answer (`explain_alert` on an alert, `explain_problem` elsewhere). It reloads every 30 s like the pages around it.
  - **Chips say how sure, never how bad:** Likely (the info token), Possible, No clear cause and Was likely (neutral). Red and amber stay for severity. A possible-only answer's chip says "Possible".
  - **"What we checked" counts what applies,** as the headline does ("We checked 5 things"): checks that don't apply are listed, not counted.
  - **Where it sits:** above the chart on the alert detail; near the last termination on the pod page; above the pods of a workload's Pods view; under the diagnosis on the Docker container page; on the Containers page filtered to one Compose service (`?project=&service=`, the link a chain step gives, and the container page's Compose fact); beside the finding on the application page (only with a finding); compact in the service map's edge panel (only for a failing or slow edge). On the object pages it stays hidden when there is nothing to explain: no symptom, no cause and no check that explains or is a lead.
  - **Compact form** (the edge panel, about 380 px): the headline and the chain only.
  - **Loading, error:** a skeleton marked busy until the first answer; an error is one line with Retry inside the panel and never touches the rest of the page (hidden on the object pages).
  - **"Copy as text"** puts the headline, the numbered chain with its connectors and times, the possible causes and the resolution in plain words on the clipboard, for an AI chat or a ticket; the button says "Copied".
  - **The alert detail also shows** the chain's moments (a change, a kill) as info-coloured lines on the alert's chart, and an "Ask your AI" card with `explain_alert(id: "<the alert's id>")`.
- Consequences:
  - The overview's payload grows by the possible causes of at most 20 problems; no extra work, since the answers were already computed for `likelyCause`.
  - Left for later: "What was sent" on the alert detail (slice 7's notifications); the DNS step's "closest name" hint (ADR-153: the name isn't recorded); a light theme (the dashboard is dark only, SPEC §11).

## ADR-157: The likely cause in the notifications: worked out once as the alert fires, read by the worker in-process, in words the web and the backend share

- Date: 2026-11-11 · Status: accepted (v0.4 slice 7; details inside ADR-148 and ADR-155)
- Context: ADR-148 adds one "Likely cause:" line to Slack, Telegram and email, and `likelyCause` to the webhook, worked out when the alert fires within 2 s. Three things stood in the way. The alert worker had no Fastify app, while probable cause reads the public API in-process as its caller (ADR-146, ADR-155). The backend had no copy of the headlines, which lived in the web's `en.json` (ADR-155). And a resolved alert's message needs a rule for "was likely". Measured on the e2e backend (kind and Docker, the worker beside it): working out an alert's cause took 122–492 ms, median 166 ms, over the six alerts of the first notification run.
- Decision:
  - **When:** just before an alert's firing (or escalation) message is sent, the delivery loop asks `GET /causes`'s engine about `alert:<id>`, once per alert whatever the number of channels, with 2 s for all the alerts of one org in the batch (orgs side by side, the bounded `CausesService.answers()` of ADR-155). The answer is kept with the alert (`alert_states.cause`: state, how long it took, and the likely cause; `cause_at`), first one wins when two workers send. Not ready in time is kept as `late`: the message goes without the line, never late, and the line is not added afterwards. The message stored for delivery carries what was sent, so a retry says the same.
  - **Which messages:** the firing, escalation and reminder messages carry the line when the kept answer is likely; possible, none and late add nothing (ADR-148). Flapping and test messages never do.
  - **The resolve says "Was likely: <headline>" from the answer kept at fire time,** not from a new one: it repeats what the firing message said, costs no second 2 s, and doesn't depend on today's state of an object that may have changed since (slice 1's gap). A firing message that went without the line has a resolve without it.
  - **The line** is `Likely cause: <the answer's headline>`, under the alert's facts and before its link, in all four channels (Slack and Telegram escape it as the rest of the text). The headline names the subject and the cause ("web fails because api was scaled to 0: nothing answers its calls."); the mock-up's examples were worded differently.
  - **The webhook:** each alert of the payload gains an optional `likelyCause` (a message can hold up to five alerts, so it sits on each alert, not at the top as in the mock-up): ADR-155's short form `{rule, code, facts, since, headline, subject}`, plus `text` (the line's words) and `chain` (`[{subject, name, fact, facts, since | at}]`, symptom first, `fact` the step's code). On firing, escalated, renotify and resolved events. `version` stays 1: the change is additive.
  - **The worker reads through an in-process app:** it builds the backend's app without listening (`buildApp` with `serviceReads`) and reads the public API with `app.inject`, as MCP and probable cause do in the backend, so the queries, the org scoping and the demo's redaction are the same code. Its reads name the org (`x-watchlog-service-org`) and carry the in-process mark (`x-watchlog-internal-call`, a secret made at start that never leaves the process); only the worker's own app registers that identity, so the backend serving the API ignores the header. Such a read acts as a viewer of that one org with an API token's read scope (public routes, read methods): no change, no setting, no other org, nothing a member of the org couldn't read. The engine's reads keep `x-watchlog-no-cause`. The worker's app logs no request lines and runs no maintenance (the backend does). Rejected: calling the backend over HTTP (the worker doesn't know its address, and it needs a credential per org: a token at rest to create and rotate); the backend working the cause out on the worker's behalf (a new internal route between two processes, for the same reads).
  - **One source of words:** the headline templates move from `en.json` into a workspace package, `@watchlog/cause-words`, with the formatting of their facts (bytes, cores, durations; the dashboard's byte and second formats come from it too) and a renderer for the part of vue-i18n's format they use (`{fact}` and "singular | plural" by `n`). The web merges the templates into its English messages; the backend renders the line with them. It is plain JavaScript without dependencies, so the backend image copies it and runs it without a build. `web/test/cause-templates.test.ts` renders every headline code both ways (vue-i18n and the package, each plural form) and fails on any difference. `app_finding` (the finding's own sentence, never likely) stays with the web.
  - **The alert's timeline** marks each message that carried the likely cause: `withCause` on the alert detail's notifications (optional), "with the likely cause" ("with what was likely" on the resolve).
  - **Amendments found while reviewing slices 5 and 6:**
    - ADR-154: a dip of one minute or less in the throttled share, with throttled minutes on both sides, doesn't end `cpu_throttled`'s run (on a busy VM one minute's mean fell under 25 % and the cause came out possible);
    - ADR-156: each `possibleCauses` entry carries `where` (`{code, facts, name}`, its chain's last step), and the Needs-attention line shows that step's sentence, named after its object when the sentence doesn't name it, the rule's one-line cause only as a fallback;
    - ADR-146: for a resolved alert, a followed edge's history reaches back to the window's start and counts only up to its end, each run counted back from its newest point that holds before the end; a state step whose start falls after the alert ended has no start rather than a later one (an edge step read "since" the resolve time: the run was the one lasting to now, a later failure);
    - the cause sentences write "98%", without a space.
    - ADR-152: crash_exit on Kubernetes skips a termination with reason `Unknown` (exit 255: the node or the runtime restarted the container; after a reboot every pod has one), and one exit of a pod that runs again and isn't failing is partial, a lead (a node reboot made a scaled-to-0 dependency read as "web keeps exiting with code 255: 1 restart").
    - `flow.failed.ratio` (the failed-connections rule, the edge charts) is capped at 1: the failed and total counters are scraped apart, so a message read "102% of connections failed".
- Consequences:
  - A firing message waits for its cause at most 2 s (measured: 122–492 ms); a resolve, a reminder and the other channels' copies don't wait.
  - The worker's process holds the whole app (its routes and the answer cache), with no measurable difference at idle: about 75 MB resident under tsx, against 80 MB for the worker before this slice (the app is built once, its cache holds answers for 15 s).
  - `alert_states` gains two nullable columns (an additive migration); alerts that fired before have no kept answer, so their resolves carry no line.
  - Telegram has no fake endpoint in the e2e kit (its chat is bound through the connect flow): its message is tested against the unit tests' mock Bot API only.

## ADR-158: The service map fits the desktop, its panel folds its charts, and flow destinations the agent can't name yet

- Date: 2026-11-11 · Status: accepted (v0.4 UI review, before slice 8)
- Context:
  - Selecting an edge opened every chart in the right panel: the page scrolled about 1,100 px at 1440×900 and 1,750 px at 1280×800 (measured on the e2e demos), while the map stayed 640 px tall with empty space under it and under the filters.
  - On the Docker fleet, `demo-control-plane → 10.244.0.0/24:8080` looked like an unresolved pod network. Measured: the source is the kind node's Docker container, and the flows are its kubelet's liveness (8080) and readiness (8181) probes of the two CoreDNS pods at 10.244.0.3 and 10.244.0.5, every 10 s (exactly 120 connections per 10 minutes per port). Those addresses live on the pod network inside the kind node; the Docker agent knows only the host's containers, so they are external to it. The same for `demo-worker → 10.244.2.0/24:8443` (the readiness probes of the two cluster-agents on that node) and `demo-worker2 → 10.244.1.0/24:10254` and `:8443` (the ingress controller at 10.244.1.20: its readiness probe, and its HTTPS port reached through the node).
  - On Kubernetes, the raw series showed real misses of the same kind: right after a VM reboot (09:22 and 12:22) every node agent drew `10.244.x.0/24` (pods), `10.96.0.0/24:443` (the `kubernetes` Service) and `172.18.0.0/24:6443` and `:10250` (nodes) as externals, some of them "failing", for about 35 s. The agent's log said why: the cluster-agent didn't answer yet ("ip map unavailable"), and with no IP map at all every address resolved as external.
  - On Docker, a stopped container leaves the identities with no address, so a client still dialling it drew an external named by its DNS answer (`web → api:9898` beside `web → causes-e2e-api-1`) during the causes e2e's `dependency-down`.
- Decision:
  - **Desktop (1024 px and up): the page doesn't scroll.** The map fills the height left under the header; the filters column, the panel, and the Connections, External and DNS lists scroll inside their own column. 1440 px and up: filters 230 px, panel 340 px; 1280 px: 200 and 320; 1024–1279 px: the filters fold above the map (as on phones) so the map and a 300 px panel sit side by side. Tablets (768–1023) and phones keep the stacked layout, and the content pane scrolls.
  - **The panel: the numbers and the probable cause first, then the charts in collapsible sections.** An edge: health and reason, the numbers (and HTTP's when seen), the probable cause, then HTTP, Connections and Latency sections; the first one open (HTTP when the edge has HTTP, else Connections). A node: its numbers, then "Called by" and "Calls"; the first with something in it open. Each selection starts that way again; a closed section renders nothing, so its charts load only when opened.
  - **Before the first IP map, private destinations are unresolved, not external** (Kubernetes): addresses in 10/8, 172.16/12, 192.168/16, 100.64/10 and fc00::/7 are dropped and counted in `watchlog_agent_flow_cluster_unresolved_connections_total` (with a Service's DNS name they still go to that Service). Public addresses stay externals. Once a map has arrived, an address it doesn't have is an external as before (a database outside the cluster).
  - **An address that leaves the map keeps its owner for an hour,** on both platforms: a deleted pod's or a removed Service's address still resolves to its workload or Service, and a stopped or removed container's address to the container, until something else takes the address or an hour passes. A client still dialling it shows as failing to reach that dependency, not as a new external.
  - **Kind nodes seen by a Docker agent stay externals.** A Docker fleet on a host that runs kind sees each kind node as a container; what its kubelet and pods dial inside it is invisible to Docker. Drawing them as externals is correct; the map may later label private networks as such (not decided here).
- Consequences:
  - The scroll suite gains the map with an edge and a node selected at 1440, 1280 and 390 px; the responsive suite checks the map with an edge and a node selected and every section open, for Kubernetes and Docker.
  - An agent that never reaches its cluster-agent draws no in-cluster destinations at all (they are counted), rather than a map of `/24` externals.
  - The agent change needs the node agents redeployed; the dashboard change doesn't.

## ADR-159: The overview's layout, and Needs-attention lines that add a fact: no restated symptom, host and daemon restarts, one restart count

- Date: 2026-11-11 · Status: accepted (the owner's v0.4 UI review, before slice 8; refines ADR-152, ADR-154, ADR-156)
- Context: the owner's review of the v0.4 overview. Measured on the e2e backend, a few minutes after the demo VM rebooted:
  - **Layout:** the overview's two-column rows stretched each card to the taller one, and the resources chart grows with its card, so at 1440 px it was 1090 px tall (its card 1185 px) beside a Needs attention of 8 items; Top workloads (5 rows) was stretched to Recent changes (8) the same way. A chart drew a straight line across the minutes the VM was down, and the traffic tile read "13% failed · p95 0.5 ms · ▲ 390%", the last part being the traffic's change, wrapped onto two lines at 1280 px.
  - **Restated causes:** a Docker container that exited once read "storefront-orders-1 exited with code 130" with "Likely: storefront-orders-1 exited with code 130." under it (crash_exit's "once" form, ADR-152).
  - **Reboots:** on the Docker host, a clean reboot stopped every container as the host shut down (exit 0, 130, 137, 143), 10–20 s after the agent's last report (08:41:13), and the host booted at 08:50:31; Docker started again only the containers whose restart policy says so (the e2e containers' `no` stayed stopped, `always` ran again). A hard reboot left exit 255 on every container that ran, marked by the daemon 4–6 s after the boot (nginx-e2e, 07:03:37 against a boot at 07:03:31), the same second on all of them. The agent reports each container's state, exit code and finish time (only while stopped), and the host's boot time (`watchlog_node_boot_time_seconds`) with each report; it reports **no restart policy and no daemon start**, and a Docker start at boot adds no restart to the container's count. Stopped containers stayed "exited with code N" problems for a day. On kind every pod got one termination Unknown/255 at the reboot and the node a `Rebooted` event; pods with three restarts or more in their life were then "crash-looping" for 10 minutes (30 of them).
  - **Two counts:** fx-crashloop's title said "29 restarts in 10 min" (the restarts alert, the counter's 10-minute increase) and its cause "546 restarts in the last hour"; the counter rose 126 in that hour (about 3 a minute). `increase()` counted a series' first point as restarts when the object was born inside the range, and its check was the wrong way round: any object created before the range had its whole lifetime counted (405 + 126 + 22). The Kubernetes OOM pod read "280 times in the last hour" against 273 restarts in its life.
  - **The consumer's OOM** read "is OOM-killed because host lima-watchlog-iso runs out of memory: it has no memory limit of its own", cut with an ellipsis; it has a 384 MiB limit, but a stopped container reports no metrics, so the limit read as none.
  - A Docker cause read "keeps exiting with code 143" under "exited with code 1": Docker events are aggregated per container and reason, and the Died event's message held an older exit.
- Decision:
  - **Layout:** below the tiles, the overview is two columns that stack on their own, not rows (rows aligned to the top still made the cards under the chart wait for a tall Needs attention: a 300 px empty gap under the chart). The wide column (2/3) holds Cluster resources, Top workloads or containers, and Warning events; the narrow one Needs attention, Recent changes, and Pods by node or Containers by host; the same on Kubernetes and Docker. On a page narrower than 860 px (about 1100 px of window with the sidebar) it is one column: Needs attention, Cluster resources, then the rest. The resources chart has a fixed height (320 px). Needs attention shows the first 6 problems and "+N more in Alerts"; the problems are ordered worst first (critical, then firing alerts before object problems, then oldest), which also orders `get_problems` and the first 20 that get a cause.
  - **Charts break their line where there is no data:** the query returns no points while an agent is silent, and a line drawn across the gap read as CPU slowly rising while the VM was down. The shared chart puts a null after every gap longer than two of the series' steps (its most common distance between points); a missed scrape or two stays joined.
  - **The traffic tile's sub-line** is the failed share and the connect p95, on one line. The traffic's change against the previous period ("▲ 390%") sat after the failures and read as theirs; it is gone (the sparkline shows the trend).
  - **The line under a problem:** a Likely or Possible chip with the sentence, which wraps and is never cut; "No clear cause" is the chip alone (the panel says what was checked); a problem from the "agent not reporting" rule gets no cause at all (it is already where it starts).
  - **A cause must say something the problem doesn't.** This is the engine's rule, not the line's: crash_exit no longer matches one exit with no restart (a Docker container that exited once and stays stopped, a pod with one exit that isn't failing now), since "exited with code N" is the problem's own fact; the answer is "no clear cause" with its checks. A pod in back-off stays crash_exit. A test replays every Needs-attention problem recorded on kind and Docker (with the ones listed before these fixes) and fails when a likely cause's headline has no fact the problem's title and why-line lack, or a cause is the exit alone.
  - **Stopped with the host:** a stopped container whose stop came with its host's reboot (it finished between a minute before the host's last report before its boot and the boot, or carries the daemon's exit-255 mark within 2 minutes after it) or with its daemon's restart (an exit-255 mark within 10 s of two other stopped containers' on the host, with no reboot) is `stoppedWith: {how: host | docker, at}` in the containers API (additive). It is no problem while it stays stopped: Docker's restart policy decided not to start it again. Its cause is `node_or_host` ("… stopped when host docker-01 restarted at 08:50."; "… when Docker on host … restarted …"), which covers crash_exit. The last report before the boot is one more query per host that booted in the last 25 hours (`tlast_over_time` of the boot-time series, offset to the boot). A daemon restarted cleanly without a reboot (`systemctl restart docker`) leaves nothing that tells it from containers stopped one by one, and isn't recognised; nor is a container its policy started again that then failed by itself (a publisher whose broker didn't come back).
  - **Kubernetes, the same:** a termination with reason Unknown (the node or runtime restarted the container) no longer makes a pod crash-looping (the problem and the "Pod CrashLoopBackOff" alert); back-off still does. node_or_host gains "… restarted when node … restarted at 08:50." for a pod whose newest termination is Unknown within 5 minutes of its node's `Rebooted` event, when the symptom is a restart (no alert, or a crash-loop or unavailable-workload alert): complete with at most that one restart in the hour.
  - **One source and one window:** the counted hour counts a series' first point only for an object created at most 5 minutes before it. crash_exit's headline with an interval gives the exit code and how often ("exits with code 2 about every 24 s."), not a second count beside the problem's own; the count stays in the chain's first step ("146 restarts in the last hour"), from the same restart counter as the alert.
  - **A stopped container's last limit:** the containers API gives a stopped container the last memory limit it ran with in the last day, so a container killed at its own limit is oom_limit's, not the host's; a running container without a limit series has none. On Kubernetes the limit comes from the pod spec and was right.
  - **A stopped container's own exit** (code and time) is its newest; the Died event is read only while it runs again.
  - **Times in cause sentences:** a headline's moment (`at`) reads as the viewer's clock ("08:50") in the dashboard and in UTC in notifications ("08:50 UTC"), like the alert's own facts.
- Consequences:
  - The overview's left and right columns end at different heights; nothing waits for anything.
  - After a reboot, Needs attention lists what is still wrong, not every container and pod the reboot touched. A reboot of a host whose agent didn't report before it is recognised only through the daemon's exit-255 marks.
  - The Docker containers list and the overview make one or two more metric queries per recently booted host; the hosts list only with its heatmap.
  - Recorded answers with crash_exit's "once" form now answer "no clear cause"; MCP's `explain_problem` and the notifications follow the engine (a firing message carries no line for such a problem).

## ADR-160: Container CPU throttling alerts on the share of the time, on Kubernetes and Docker; a keep-alive edge is in use; dated headline times

- Date: 2026-11-11 · Status: accepted (v0.4 review leftovers, before slice 8; amends ADR-072, ADR-146, ADR-153, ADR-157)
- Context:
  - **The throttling rule fired on near-idle pods.** "Container CPU throttling" compared throttled CPU time with used CPU time (ADR-072) and called it "% of its CPU time". On the e2e kind cluster, while the VM was loaded, causes-e2e's web, front and caller fired before any scenario ran: 0.0024 s/s throttled against 0.00055 cores used read "433%"; the overview showed hot at "1577%". The value isn't a share of anything, and a moment of throttling on a container that hardly runs makes it huge. The cause rule (`cpu_throttled`, ADR-154) reads another number: the throttled seconds a second, at most 1, against 25 %. Docker had no throttling alert at all (ADR-124).
  - Measured on the e2e kind cluster and Docker host over 6 and 12 hours (one-minute rates; e2e and demo pods with CPU limits of 20m–300m): idle containers peaked at 0.10–0.30 s/s throttled for a minute under load (Docker front 0.30, caller 0.15; kind caller 0.16, web 0.11), and never held more than 0.05 s/s for 15 minutes; hot's busy loop at its 20m limit held 0.97 (kind) and 1.04–1.25 (Docker, several threads); hog's OOM scenario held 0.21 on Docker.
  - **A live, slower edge read as gone.** The demo kit's busy-backend test (podinfo's api → backend, kind) answered `cpu_throttled` with a first step "api's calls to backend stopped since 09:21:30" although the edge was live and only slower, and the dependency check flickered `dependencies_quiet` even at baseline. Reproduced in a fresh namespace and Compose project (a loadgen → podinfo api → podinfo backend at a 30m CPU limit with a busy loop): api's HTTP client keeps its connections, so the edge's last _new_ connection was 20 minutes old on kind and outside the hour on Docker, while its bytes and requests flowed every second. The walk's edge history and the dependency check counted new connections only; the map itself already treats bytes as use (`idle` is no connection and no bytes).
  - **Headline times had no date:** "restarted at 10:33" read as today for yesterday's restart.
- Decision:
  - **The rule reads the throttled share.** `k8s.container.throttling` keeps its key, name, 25 % and 15 minutes, and now reads `workload.container.cpu.throttled_share`: a workload container's throttled seconds a second, capped at 1, of its most throttled pod (the same quantity as `cpu_throttled`'s share). The words say "throttled 40 % of the time". The threshold is the floor: 25 % is at least 0.25 s throttled every second for 15 minutes, five times what any idle container held, so no extra floor on used CPU is needed (one would also hide a container whose tiny limit is the problem).
  - **Docker gets the same rule,** `docker.container.throttling` ("Docker container CPU throttling", per container, `container.cpu.throttled_share`, 25 % for 15 minutes, warning). `cpu_throttled` treats both alerts as the throttling itself: on its own object the cause is complete.
  - **Stored rules (ADR-107):** a migration sets a stored `k8s.container.throttling` threshold that isn't the shipped 25 % back to 25 %: a value chosen for throttled ÷ used can't be translated into a share. Its switch, channels, severity, duration and history stay. An alert that fired before shows its old value capped at 100 % until it resolves.
  - **The old metric stays** in the catalog (`workload.container.cpu.throttling`, now labelled "throttled per CPU second used") so custom rules made on it keep working and stay editable; the custom-rule editor offers the share first, on both platforms. The API change is additive (two metric keys, one default rule).
  - **Traffic is connections, bytes or requests.** A followed edge's history takes its last traffic from new connections, bytes either way and HTTP requests; the dependency check counts an edge as called when it has new connections, failures, HTTP requests or isn't `idle` on the map. A keep-alive edge that slows reads "slowed from 3 ms to 178 ms", not gone, and isn't quiet. A stopped Docker dependency still reads quiet (no traffic at all, its callers' lookups failing).
  - **A headline moment on another day carries its date:** "restarted at Nov 10, 10:33" in the dashboard (the viewer's day) and "at Nov 10, 10:33 UTC" in notifications (the UTC day); another year adds the year. `@watchlog/cause-words` formats both.
  - **The Docker overview's status strip speaks Docker:** "crash-looping container", "host issue".
- Consequences:
  - A container that runs and meets its limit for a moment no longer pages anyone; one held at its limit does, on both platforms, and its alert's likely cause is `cpu_throttled` on itself.
  - Installs that changed the throttling threshold get 25 % back after the upgrade; the release notes say so.
  - Recordings of a keep-alive client on kind and Docker (`kube-keepalive-throttle`, `docker-keepalive-throttle`) replay in the tests; with the old reading their first step was `edge_gone`.

## ADR-161: Probable cause gets a site feature page; the live demo's slow-backend tie is split in the demo kit

- Date: 2026-11-11 · Status: accepted (the owner's v0.4 UI review; release 0.4.0; amends ADR-150, settles ADR-154's demo consequence)
- Context:
  - ADR-150 cut "a site feature page (a home card and a docs page only)" to keep the date. In the UI review the owner asked for a feature page, and for probable cause to lead the site for the launch.
  - ADR-154's consequence: the live demo's slow-backend scenario rolled out backend with a random delay and a 20m CPU limit with a busy loop at once, so `bad_change` (a slower dependency right after its change) and `cpu_throttled` (throttled before or with the slowdown) were both complete at the far end and tied: both "possible".
  - On a Docker fleet that runs on the same host as a kind cluster, the kind nodes' pod and Service addresses are RFC 1918 externals ("External service"), correctly (ADR-158).
- Decision:
  - **The site gets `/features/probable-cause/`,** with the examples and their chains, Likely / Possible / No clear cause, the twelve rules with their Kubernetes and Docker forms, the message line and MCP; probable cause is the home page's launch headline (a card, the Features menu, the first section of "What you get") and a row in the pricing table. This overrides that one cut of ADR-150; the rest of its cuts stand.
  - **The tie is resolved in the demo kit, not in the rule.** slow-backend rolls out only the delay, once an hour, so `bad_change` is likely. A separate busy-backend slot shrinks the running backend pod's CPU limit in place (no rollout, so no change marker) while a loop keeps a core busy, so `cpu_throttled` is likely. `cpu_throttled` and the ranking (ADR-146, ADR-147, ADR-154) stay as they are: when a change and throttling really happen together, a tie that shows both as possible is the honest answer.
- Open, not built: a "Private network" label in place of "External service" for RFC 1918 destinations on a Docker fleet (ADR-158's last point), for the owner to decide later.
- Consequences: the site's copy follows the 0.4.0 docs at the pinned commit (ADR-114); the live demo shows `bad_change` and `cpu_throttled` each as likely, at different times of the hour.

## ADR-162: v0.5 ships before the launch, with MongoDB, as the launch release

- Date: 2026-11-13 · Status: accepted (owner, 2026-11-13; pre-approved in the v0.5 build brief, reviewed after the fact; amends ADR-141 and the roadmap's order)
- Context:
  - The roadmap put v0.5 (integrations wave 2 and the gaps launch feedback would show) after the big launch, and ADR-141 moved MongoDB to a point release about a week after it (first 0.3.1, then 0.3.2). 0.4.0 shipped on 2026-11-11, so neither number can come next.
  - The launch (Show HN, r/kubernetes, r/selfhosted, CNCF Slack, Product Hunt; Wednesday 2 or Thursday 3 December 2026) has to show a complete product. The gaps a first visitor finds quickest are the services most teams run next to their workloads (MySQL, MongoDB, k3s's Traefik, Kafka), a container's last log lines, and the way around the dashboard.
- Decision:
  - **0.5.0 ships before the launch and is the launch release.** MongoDB moves into it.
  - **Scope, each for Kubernetes and Docker (ADR-124), built in this order:**
    1. MySQL / MariaDB (ADR-163);
    2. MongoDB (ADR-164);
    3. Traefik, with its HTTP stats on the service map (ADR-165);
    4. Kafka (ADR-166);
    5. container logs on demand (ADR-167);
    6. right-sizing hints (ADR-168);
    7. the ⌘K command palette (ADR-169);
    8. a Docker host in the live demo (ADR-170);
    9. the four new services in the demo kit, each with one real failure (ADR-171);
    10. small fixes ride along (the metric rules' alert summaries write "100%" without a space).
  - **Every integration follows the wave-1 pattern completely:** discovery, the three ways to connect a service (ADR-134), encrypted credentials (ADR-133), a catalog in SPEC §4.12, the service page (ADR-135), default rules and rules for every service of the type (ADR-136, ADR-144), structured reasons (ADR-137), an `application_finding` probable cause where one fits (ADR-150), MCP through `list_applications` / `get_application`, the docs page, the site's Applications page and an e2e script.
  - **Out of scope, after the launch, in the order users ask:** MinIO, Elasticsearch (its catalog stays in SPEC §4.12), Google OAuth, the light theme, the Persian locale, and the "Private network" label (ADR-161).
  - **Testing:** fast checks per slice (lint, typecheck, the changed code's unit and Go tests); the full suites (every integration's e2e on kind and a Docker host, causes-e2e, the Helm upgrade test from 0.4.0, the kwok scale test, CI) run once, in the release slice.
- Alternatives: launch on 0.4.0 and ship v0.5 after it (rejected: launch traffic comes once, and the first questions would be "MySQL?" and "logs?"); keep MongoDB as a point release after the launch (rejected: it has no number left, and its catalog has been ready since v0.3).
- Consequences: about 16 sessions of build before the launch (the plan in the maintainer's notes); the 20 November checkpoint can cut from the end of the list (the demo kit's services first, then the palette) without moving the date. Release notes and the site list only what ships.

## ADR-163: MySQL and MariaDB: one integration, read through performance_schema and the status variables

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact)
- Context: MySQL and MariaDB are the most common databases after PostgreSQL in the clusters and Compose files WatchLog sees. They share the protocol, most status variables and the grant model, and differ in performance_schema (on by default in MySQL, off by default in MariaDB), the lock tables, and the replication words.
- Decision:
  - **One type, `mysql`, for both,** named by what the server reports (`version_comment`): "MySQL 8.4" or "MariaDB 11.4". Versions: MySQL 8.0+ and MariaDB 10.6+ (tested on MySQL 8.4 LTS and MariaDB 11.4 LTS). Percona Server reads as MySQL.
  - **Driver:** `github.com/go-sql-driver/mysql` (pure Go, no cgo). One connection per instance, with read-only session settings: `SET SESSION TRANSACTION READ ONLY`, `lock_wait_timeout=5`, and a 5 s statement limit (`max_execution_time=5000` on MySQL, `max_statement_time=5` on MariaDB).
  - **What is read, never table data:** `SHOW GLOBAL STATUS`, `SHOW GLOBAL VARIABLES` (an allow-list), `performance_schema.events_statements_summary_by_digest` (the server's own normalised `DIGEST_TEXT`, so ADR-138 holds), `events_statements_histogram_global` (MySQL 8.0.19+), the process list through `performance_schema.threads` / `information_schema.PROCESSLIST` (client host, user, command, time; the statement text only as its digest), lock waits (`performance_schema.data_lock_waits` on MySQL, `information_schema.INNODB_LOCK_WAITS` on MariaDB, both with `INNODB_TRX`), `SHOW REPLICA STATUS` (MariaDB 10.5.1+ and MySQL 8.0.22+; the older word otherwise), and table sizes from `mysql.innodb_table_stats` (estimates; `information_schema.TABLES` would need privileges on the tables themselves).
  - **The generated user** (ADR-134): `CREATE USER 'watchlog'@'%' IDENTIFIED BY '…' WITH MAX_USER_CONNECTIONS 2; GRANT PROCESS, REPLICATION CLIENT ON *.* TO 'watchlog'@'%'; GRANT SELECT ON performance_schema.* TO 'watchlog'@'%'; GRANT SELECT ON mysql.innodb_table_stats TO 'watchlog'@'%';`. An existing user's grants are checked with `SHOW GRANTS` and each missing privilege names the panels it costs.
  - **MariaDB without performance_schema** (its default): statements, the histogram and MySQL's lock tables are unavailable; the page says so with the one line to turn it on (`performance_schema=ON`, needs a restart), and the reason `performance_schema_off` is a hint, not a problem. Lock waits still work through `INNODB_LOCK_WAITS`.
  - **Discovery:** images `mysql`, `mariadb`, `percona`, `bitnami/mysql`, `bitnami/mariadb`, the Oracle MySQL operator's and the MariaDB operator's; port 3306.
  - **Probable cause:** `lock_waits` (the blocking session's client workload or container through the IP map, how long, since when) and `connections_near_max` (the clients holding most) are `application_finding` causes, like PostgreSQL's; the chain ends at the holder's own cause when it has one (a CronJob that started, a rollout).
  - **Dependency and image budget:** the integrations image must stay within its budget. ADR-057: "Both images FROM scratch (ADR-020), amd64 and arm64, each ≤ 40 MB; CI reports sizes"; ADR-131 holds the integrations image to the same ≤ 40 MB (compressed), ≤ 128 MB RSS and ≤ 5 % of a core with every integration on one instance each. Today it is 14.9 MB with pgx. Slice 1 measures the image with the driver added and records the number here; over budget, the smallest working option wins and gets its own ADR.
- Alternatives: `mysqld_exporter` (rejected: one more image to wire per service, no connect flow or reasons); reading the slow log (rejected: a file or a table that must be switched on; the digest summary gives mean and max per statement); `information_schema.TABLES` for sizes (rejected: needs privileges on the tables).
- Consequences: catalog in SPEC §4.12. Galera and group replication are read as single servers with their own status (wsrep and group state are flagged, not interpreted). Statement text kept is the server's digest text, already free of literals.
- Measured in slice 1 (2026-11-13), on MySQL 8.4.13 and MariaDB 11.4.13 on the e2e VM:
  - **Image budget:** the driver (`go-sql-driver/mysql` v1.10.1, with `filippo.io/edwards25519` for MariaDB's ed25519 login) adds 0.60 MB to the integrations binary on amd64 (11.43 → 12.03 MB stripped; 4.15 → 4.40 MB gzipped) and 0.52 MB on arm64 (10.75 → 11.27 MB; 3.73 → 3.96 MB gzipped): far inside ADR-057's 40 MB.
  - **The generated user's command** is one form for both servers: `sh -c` picks the client the image has (MariaDB 11 ships no `mysql`), `-p` asks for root's password at the prompt (`exec -it`), and `GRANT PROCESS, REPLICATION CLIENT /*M!100509 , SLAVE MONITOR */` adds, on MariaDB only, the privilege its `SHOW REPLICA STATUS` needs (MariaDB maps `REPLICATION CLIENT` to `BINLOG MONITOR` alone). The SQL uses backticks and double quotes so it fits one single-quoted argument.
  - **PROCESS is the one required privilege** (the probe fails without it, naming it); the others cost panels, which the probe lists in its facts and the page marks per panel.
  - **Lock waits** pair `INNODB_TRX` rows through `data_lock_waits` (MySQL) or `INNODB_LOCK_WAITS` (MariaDB) with the table from `data_locks` / `INNODB_LOCKS`, never their `LOCK_DATA` (the locked row's key). The reason `lock_waits` carries the holder (`holder`: its workload or container through the IP map), the table, the wait and how long the holder's transaction has been open; probable cause follows it (`app_lock_held`).
  - **Statements** are grouped by digest (the same statement in two schemas is one row); WatchLog's own reads (`SHOW`, `SET`, `SELECT @@…`, `performance_schema`, `information_schema`) are left out. MySQL's histogram (450 buckets in picoseconds) is summed into WatchLog's six buckets in the collector.

## ADR-164: MongoDB: built from the v0.3 catalog with the official driver v2

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact; MongoDB's version per ADR-162)
- Context: SPEC §4.12 has had MongoDB's catalog since v0.3; ADR-141 moved the build out of v0.3. ADR-162 brings it into 0.5.0.
- Decision:
  - **Driver:** the official `go.mongodb.org/mongo-driver/v2`. One client per instance with a direct connection to each member (`directConnection=true`), so each member reports for itself; read preference `nearest`, 5 s per command.
  - **Versions:** MongoDB 6.0+ (tested on 7.0 and 8.0), standalone and replica sets. A `mongos` is read as a member (serverStatus only); per-shard discovery behind it isn't built.
  - **Commands, all within `clusterMonitor`:** `serverStatus` (with `opLatencies` histograms), `replSetGetStatus`, `getLog global` (the "Slow query" entries), `top`, `listDatabases`, `dbStats` (50 databases), `$collStats` storage stats (100 collections, by size, on the heavy scrape), `$indexStats` (indexes never used), `$currentOp` with idle connections (clients by address). An optional `read` on `local` adds the oplog window.
  - **Query text (ADR-138):** a slow entry's filter is kept as its shape: field names and operators, every literal replaced by `?`; MongoDB 8.0's `queryShapeHash` is the fingerprint when present.
  - **Clients:** `$currentOp`'s client addresses and a slow entry's `remote` go through the IP map to workloads or containers. That gives "connections by workload", and lets `slow_collscan` name who sends the scans.
  - **Probable cause:** `slow_collscan` (the client workload, the collection, since when) and `connections_near_max` are `application_finding` causes; `no_primary` and `member_down` chain to the member's pod or container (its OOM, crash or node).
  - **Discovery:** images `mongo`, `mongodb/mongodb-community-server`, `bitnami/mongodb`, Percona's and the MongoDB community operator's; port 27017.
  - **Image budget:** as ADR-163 (ADR-057's ≤ 40 MB, ADR-131's limits). The driver is the largest of the three new dependencies; slice 2 measures it and records the number here.
- Alternatives: `mongodb_exporter` (rejected, as for MySQL); the v1 driver (rejected: in maintenance; v2 is the supported line).
- Consequences: SPEC §4.12's version line becomes v0.5.0, the catalog stays with the corrections slice 0 made (the client addresses, the shape rule, the version range).
- Measured in slice 2 (2026-11-13), on MongoDB 7.0.48 (Docker) and 8.0.38 (kind), each a replica set with authentication on:
  - **Image budget:** the driver (`go.mongodb.org/mongo-driver/v2` v2.10.0, with `xdg-go/scram`, `xdg-go/stringprep`, `youmark/pkcs8`, `golang.org/x/crypto`, `golang.org/x/sync`) adds 2.74 MB to the integrations binary on amd64 (12.03 → 14.76 MB stripped; 4.40 → 5.40 MB gzipped) and 2.49 MB on arm64 (11.27 → 13.76 MB; 3.96 → 4.84 MB gzipped): inside ADR-057's 40 MB.
  - **Privileges:** a user with `clusterMonitor` alone ran every read: `serverStatus`, `replSetGetStatus`, `getLog`, `top`, `listDatabases`, `dbStats`, `$collStats`, `$indexStats`, `$currentOp` with idle connections, **and `find` on `local.oplog.rs`** (`rolesInfo` shows `clusterMonitor` with `find` on the whole `local` database on both versions). So the optional `read` on `local` is dropped: the generated user gets `clusterMonitor` only. `listCollections` on an application database needs `authorizedCollections: true` (refused without it).
  - **Shapes measured:** 7.0 has no `queues.execution` (tickets are in `wiredTiger.concurrentTransactions`), 8.0 has both; `opLatencies` histograms are `{micros, count}` pairs (int64); `mem.resident` is in MB; a write logs twice ("WRITE" `type: update` on the collection with `{q, u}`, and "COMMAND" on `db.$cmd`), so `$cmd` lines are left out; a `getMore` carries its `originatingCommand`; 8.0 adds `queryShapeHash`; lines with no `remote` are the server's own work and left out. A member's name in `replSetGetStatus` is its host (`mongo-0.mongo.<ns>.svc.cluster.local:27017`, `<project>-mongo-1:27017`), cut to the pod or container name.
  - **The oplog window** is only the set's age until the oplog fills, so the collector also sends the oplog's size and `maxSize`, and the default rule waits for 90 % full.
  - **Clients:** `$currentOp`'s `client` addresses mapped through the IP map named the e2e `analytics` client on both platforms (`mongodb-e2e/analytics`, `mongodb-e2e-analytics-1`); so did the slow lines' `remote`.

## ADR-165: Traefik: its Prometheus metrics, and what they add to the eBPF HTTP stats on the map

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact)
- Context: Traefik is k3s's default ingress and a common Compose proxy. Since v0.3 the service map shows HTTP stats from eBPF on plain HTTP/1.x edges (ADR-139), so a Traefik pod's edges already carry requests, errors and latency when traffic is plain HTTP. What eBPF can't see: requests that arrive over TLS (Traefik terminates it), backends reached over TLS or HTTP/2, and requests Traefik answers itself without ever connecting to a backend (502, 503, 504 when no server is up or none answers in time).
- Decision:
  - **Source:** Traefik's own Prometheus metrics, read with promtext from its `metrics` entrypoint (`:9100/metrics` in the Helm chart and in k3s's bundled Traefik; `:8080/metrics` with the default `traefik` entrypoint). Versions: v2.10+ and v3. Without metrics, requests, errors and latency come from eBPF as for plain Nginx, and the reason `metrics_off` gives the setting (k3s: a `HelmChartConfig`; Helm: `--set metrics.prometheus.entryPoint=metrics`; Docker: the three flags).
  - **Series as they are,** with fewer labels: entrypoint and service families keep `entrypoint`, `service`, `code` (method and protocol summed away); router families only when Traefik exports them (`addRoutersLabels`, off by default); `traefik_service_server_up{service,url}`; `traefik_tls_certs_not_after`; config reloads. A service label is mapped to its backend: on Kubernetes `<namespace>-<service>-<port>@kubernetes` (and `@kubernetescrd`) is the Service; on Docker `<name>@docker` is the container or Compose service; a server URL's address goes through the IP map to a pod or container. At most 4,000 series per member.
  - **On the service map:**
    - eBPF stays the source of an edge's HTTP stats where it has them (ADR-139). Traefik's numbers fill an edge from Traefik to a backend only where eBPF has none (TLS or HTTP/2 to the backend), with the source shown ("from Traefik").
    - Requests Traefik answered itself, with no connection made, are shown on the Traefik → service edge as their own figure: "12/s answered by Traefik: no server up". eBPF can't see them, and they are exactly the outage case.
    - The Traefik node shows requests per entrypoint, TLS included, which no edge carries when clients come from outside the cluster.
  - **Probable cause:** `no_server_up` (a service with every server down) chains to the backend workload or container's own cause (scaled to 0, crashing, OOM), through `application_finding`; `errors_high` names the top service and its workload's last rollout, as Nginx's does (ADR-143).
  - **Discovery:** images `traefik`, `rancher/mirrored-library-traefik` (k3s); ports 80, 443, 8080, 9100; on Docker the official image.
- Alternatives: Traefik's API (`/api/rawdata`) for routers and services (rejected: often off, and the dashboard API exposes the configuration); counting eBPF only (rejected: misses TLS and the requests that never reach a backend).
- Consequences: catalog in SPEC §4.12. Paths and hosts are never collected (ADR-139). A Traefik without metrics still gets a page from eBPF.
- Measured in slice 3 (2026-11-13), on Traefik 3.6.25 (kind, Ingress and IngressRoute; Docker 29 with the Docker provider) and 2.11.62:
  - **Requests Traefik answers itself** ("no available server", 503, when a service has no server up) are counted on `traefik_entrypoint_requests_total` and **never** on `traefik_service_requests_total`. So "answered by Traefik" is the entrypoints' 503s minus the services' 503s, and the service with no server up is found from its backend: the Service's ready endpoints (Kubernetes), the container's state (Docker), or `traefik_service_server_up`, which exists **only for services with a health check**.
  - **Without `allowEmptyServices`** (Traefik's own default; the Helm chart turns it on) an Ingress whose Service has no endpoint is dropped from the configuration, and its requests get a 404 from no router. On Docker, a stopped container's route is removed the same way. Both show as the backend's own state, not as no server up.
  - **Service names:** `<namespace>-<service>-<port>@kubernetes` as decided; an IngressRoute's is `<namespace>-<route>-<hash>@kubernetescrd` (a 20-hex hash, not the Service), so it maps to the route only; Compose's default is `<service>-<project>@docker`, a label's name `<name>@docker`. Namespaces and Services contain dashes, so the split is decided against the cluster-agent's objects.
  - **v2 and v3 differ:** v2's `traefik_entrypoint_open_connections{method,protocol}` became `traefik_open_connections{protocol}` (the collector writes both as the latter); v3 has no `traefik_config_reloads_failure_total` or `traefik_config_last_reload_failure`, so the failed-reload rule works on v2 only. The version comes from `/api/version` when the API answers (no metric carries it).
  - **Docker 29** refuses Traefik before 3.6.1 (its Docker client speaks API 1.24): such a Traefik routes nothing. The docs say so.
  - **Image:** the collector adds 0.07 MB to the integrations binary on arm64 (13.76 → 13.83 MB stripped; 4.84 → 4.86 MB gzipped) and 0.04 MB on amd64 (14.76 → 14.80 MB).

## ADR-166: Kafka: the admin API through franz-go, no JMX, and the consumer group that lost its members

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact)
- Context: small teams running Kafka want to know four things: are the brokers up, are partitions offline or under-replicated, how far behind each consumer group is per topic, and whether a group stopped consuming. The usual way, JMX through an exporter, means a Java agent in the broker, which they rarely set up.
- Decision:
  - **Read through the Kafka protocol only,** read-only, with `github.com/twmb/franz-go` (`kgo`, `kadm`): Metadata (brokers, the controller, partitions, leaders, ISR), ListOffsets (end offsets), ListGroups, DescribeGroups (state, members with client id and client host, assignments), OffsetFetch (committed offsets), DescribeLogDirs (size per topic and broker), DescribeConfigs (retention, when allowed), DescribeQuorum (KRaft, when allowed). No admin call that changes anything is in the code.
  - **No JMX.** What only JMX has (bytes in and out, request latency, handler idle, ISR shrinks) is flagged in the catalog. **If a Prometheus endpoint exists** (the JMX exporter, Strimzi's, Bitnami's), the user names it and promtext reads it into a "Broker internals" tab; nothing else depends on it.
  - **Rates from offsets:** messages in per topic are end-offset growth per second, labelled "offsets/s" (transaction markers and compaction make it approximate); consumption per group is committed-offset growth. Lag is end offset − committed offset per partition, summed per group and topic; lag in time is lag ÷ the topic's in-rate, labelled "about".
  - **Access:** nothing on PLAINTEXT listeners; otherwise SASL (PLAIN, SCRAM-SHA-256/512) over TLS or not, through the three ways to connect (ADR-134). With ACLs: `Describe` on the cluster, every topic and every group (`DescribeConfigs` optional); a missing one names what it costs. Versions: Kafka 3.0+ with ZooKeeper or KRaft, 4.x KRaft.
  - **Caps (ADR-136):** 200 topics (by size), 100 groups (lagging first), partitions summed per topic; per-partition rows only in the status's extra for offline and under-replicated partitions (top 50).
  - **The lost group:** a group with committed offsets whose state is `Empty` (no members) while its lag grew for 5 minutes, having had members in the last 24 hours. The collector remembers each group's last members (client id, client host); the backend maps their addresses through the IP map. The reason `group_no_members` links them, closest first to the moment the group emptied, as RabbitMQ's `queue_no_consumers` links its consumers (ADR-145); when the addresses are gone from the IP map, the eBPF flows into the broker port over the last 24 hours stand in. In probable cause it is an `application_finding` that chains to the member's own cause (OOM-killed, crashing, scaled to 0).
  - **Discovery:** images `apache/kafka`, `apache/kafka-native`, `bitnami/kafka`, `confluentinc/cp-kafka`, Strimzi's; port 9092. Every broker is a member; the collector bootstraps from the one discovered and reads the rest from Metadata.
  - **Image budget:** as ADR-163 (ADR-057's ≤ 40 MB, ADR-131's limits); slice 4 measures franz-go's cost and records it here.
- Alternatives: JMX through Jolokia or an exporter (rejected: a Java agent in the broker, the setup small teams skip); `sarama` (rejected: larger, and kadm's admin calls are what is needed); Kafka's Connect/REST proxy (rejected: an extra component).
- Consequences: catalog in SPEC §4.12. Redpanda speaks the protocol and may work, but isn't claimed. ZooKeeper's own health is not read.
- Measured in slice 4 (2026-11-13), on `apache/kafka-native` 4.1.1 (one KRaft node, PLAINTEXT) on kind (a StatefulSet advertising its pod's DNS name) and in Compose on the VM's Docker (advertising `kafka:9092`), with a producer and an `audit` consumer group:
  - **Image budget:** franz-go (`franz-go` v1.22.2, `kadm` v1.19.0, `kmsg` v1.15.0, with `pierrec/lz4`) adds 3.89 MB to the integrations binary on amd64 (14.80 → 18.69 MB stripped; 5.42 → 6.83 MB gzipped) and 3.54 MB on arm64 (13.83 → 17.37 MB; 4.86 → 6.11 MB gzipped): inside ADR-057's 40 MB. `kmsg` (every message type) is most of it. The versions are the ones a month old, not the newest (released four days before).
  - **Advertised listeners:** Metadata answers on the address the collector dials, but every other request (ListOffsets, the groups, DescribeLogDirs, DescribeConfigs) goes to the broker's advertised address. In Compose that is `kafka:9092`, which the host-network collector can't resolve, so every request but Metadata failed. **The collector dials the discovered member instead** when the advertised host is loopback or doesn't resolve within a second: the member named by the host's first label (a StatefulSet pod's DNS name), else the only member. On kind the pod's DNS name resolves from the collector's pod and is used as is.
  - **Group members:** `DescribeGroups` gives each member's client host as `/172.24.0.4` (a leading slash, cut by the collector); mapped through the IP map it named `kafka-e2e-audit-1` on Docker.
  - **The lost group:** when the only consumer is killed, the group stays `Stable` with the dead member for the session timeout (about 45 s), then turns `Empty` with no members while its lag keeps growing; kadm's lag still counts it from the committed offsets. So the collector remembers each group's members and, once it is empty, sends them with the first scrape that saw it empty (`last_members`, kept for 24 hours).
  - **Access:** with no ACLs, every read answered, `DescribeQuorum` included (leader 1, one voter). Without TLS on the listener nothing else is tried. SASL mechanisms are not chosen by the user: the client offers SCRAM-SHA-512, SCRAM-SHA-256 and PLAIN and the broker's first supported one is used; a listener that closes a plaintext connection is tried again with TLS, unverified, as MongoDB's and PostgreSQL's `prefer` (no private CA can be given yet).
  - **The version** isn't in the protocol: it is franz-go's guess from the ApiVersions answer ("v4.1" → 4.1; "at least v4.1" → 4.1+); discovery still has the image's tag (4.1.1).
  - **The Prometheus endpoint** isn't named by the user, as the decision says: the collector looks for one on the JMX exporter's usual ports (9404 Strimzi, 5556 Bitnami, 7071) at `/metrics` every 10 minutes, so no setting is needed. Its parsing was tested on Strimzi's names only; the e2e images carry no exporter, so it wasn't measured on a live broker.
  - **Unit tests:** franz-go's fake cluster `kfake` is a separate Go module, which would be a dependency beyond those allowed. The collector reads Kafka through a small `Admin` interface (kadm's calls), and the tests give it the answers recorded on the e2e VM.
  - **Memory:** `apache/kafka-native` 4.1.1 used 226 MiB under a 384 MiB limit with a 20 messages/s producer and one group (ADR-171's question for the demo kit).

## ADR-167: Container logs on demand: the last lines, streamed, never stored

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact; amends SPEC §4.3 and §6.6's P1 line)
- Context: when a pod crash-loops, its last lines are usually the answer, and today people leave WatchLog for `kubectl logs` or `docker logs`. SPEC §2.5 keeps log management a non-goal (no search, indexing, storage or retention), and allows the last N lines on demand. The backend never connects into a cluster (SPEC §5.2), so the request has to reach an agent that is already connected out.
- Decision:
  - **What:** the last N lines of one container, read when someone asks, streamed through the backend to the asker, never written anywhere. Optionally followed live for at most 5 minutes while the panel stays open. No search, no filter, no history, no download of more than what was shown.
  - **Lines:** 200 by default; 100, 200, 500 or 1,000 in the UI (the API takes 1–1,000). Each line is cut at 2 KB, control characters and ANSI escapes stripped (ADR-129). At most 512 KB per answer; the oldest lines go first when it is over, and the answer says so.
  - **Redaction, as ADR-047:** each line passes through `agent/internal/redact` **in the agent**, before it leaves the cluster or host. Redaction is pattern-based; the answer always says that lines were redacted (and how many).
  - **Kubernetes:** the cluster-agent reads `GET /api/v1/namespaces/{ns}/pods/{pod}/log` (`container`, `tailLines`, `timestamps`, `previous` for the container's last run, `follow`) through the API server, which asks the kubelet. Its ClusterRole gains `get` on `pods/log`, nothing else; no `nodes/proxy` (ADR-049) and no host paths. Kubernetes merges stdout and stderr, so lines carry no stream there.
  - **Docker:** the host's agent reads `GET /containers/{id}/logs?stdout=1&stderr=1&timestamps=1&tail=N` (and `follow=1`), added to the allow-list of ADR-024 (a test asserts nothing else is). Lines carry their stream. An exited container's logs are readable while Docker keeps it. Only the `json-file`, `local` and `journald` drivers answer; others say so.
  - **The path:** the backend registers a request in memory; the cluster-agent's leader or the host's agent long-polls `GET /ingest/v1/logs/requests?wait=25` (answered at once when a request arrives) and posts the lines in chunks to `POST /ingest/v1/logs/{requestId}`, which the backend relays to the waiting HTTP response (JSON) or event stream (SSE, for follow). Nothing goes through the agent's disk buffer. A request no agent picks up in 10 s answers 504 with what to check (an agent older than 0.5.0, logs turned off). One backend process holds the request; several replicas (Cloud, Phase 5) need a relay and decide it then.
  - **Never stored:** not in PostgreSQL, VictoriaMetrics, the agent's buffer, request logs or the MCP call log (which already never keeps outputs). The browser holds the lines in memory; "Copy" copies what is shown.
  - **Who may read:** every signed-in role, **Viewers included.** ADR-140 gives Viewers every page, alert and query text; the teammate on call is often a Viewer, and logs are read-only. Two guards instead: an installation switch, `logs.enabled` in both charts and `WATCHLOG_LOGS` on the Docker agent, **default on** (read nil-safe, ADR-107: an upgrade turns it on and the release notes say so; off removes the `pods/log` grant and the agent refuses), and a server setting, "Container logs: every role / Owners and Admins only / off", which Owners and Admins change in Settings. Every read is recorded in `audit_events` (who, which container, how many lines, follow or not), never the lines. Tokens and MCP act with their user's role (ADR-140).
  - **Limits:** 30 reads a minute and 3 open follows per user; 50 open follows per installation. Demo mode allows the demo's own application namespaces and its Docker host's containers, never system namespaces (ADR-111) or WatchLog's own pods.
  - **Where:** a "Logs" tab on the pod page (with a container picker and "previous run") and on the Docker container page; a link from a crash loop's probable cause ("see the last lines"). The REST routes are public reads (ADR-126); the MCP tool `get_container_logs` returns at most 200 lines within ADR-128's 16 KB, newest last, with `truncated`, and its description says the lines are cluster-controlled data (ADR-129).
- Alternatives: the node agent reading `/var/log/pods` (rejected: a host path on every node, rotation and CRI formats to parse, and the node agent would hold log access on every node); the kubelet through `nodes/proxy` (rejected by ADR-049); storing a short window (rejected: that is log management, SPEC §2.5); Viewers refused (rejected: it pushes on-call teammates to shared Admin accounts; the setting covers installations that want it).
- Consequences: the cluster-agent and the Docker agent gain one long-poll each; the agent images grow by a few kilobytes. `docs/security.md` and the chart's RBAC docs list `pods/log`. The e2e asserts that the backend's database and VictoriaMetrics hold nothing of a read's lines.
- Amended 2026-11-13, as built (v0.5 slice 5), measured on kind 1.35 and Docker 29:
  - **Measured:** `pods/log` with `timestamps=true` gives `<RFC 3339 nano> <text>` lines, stdout and stderr merged (and not always in time order); a container without a previous run answers 400 `previous terminated container "main" in pod "printer" not found`, an unknown container 400 `container nope is not valid for pod …`, and a missing previous log can come back as a 200 with one line `unable to retrieve container logs for containerd://…`. Docker's logs endpoint multiplexes with 8-byte frame headers (raw for a TTY); an exited container's log stays readable. A JSON line `{"password":"hunter2"}` was **not** redacted by ADR-047's patterns, which only knew `key=value`: `agent/internal/redact` now also redacts `"key": "value"` and `key: value` fields. 1,000 real lines (a printer with multi-byte text, a 3,000-character line, ANSI colours) came back in 18 ms (kind) and 69 ms (Docker), 83 KB, the long lines cut at 2,048 bytes on a UTF-8 boundary.
  - **Where:** the pod and container pages have no tabs, so "Logs" is a section at the bottom of each, read only when asked ("Show last lines"). Follow is hidden while "previous run" is on. The link from a crash loop's probable cause is not built yet.
  - **Answers:** 403 `logs_off` / `logs_admins_only`, 409 `logs_disabled` (from the agent's heartbeat capability `logs: off`, or the API server refusing `pods/log`), 422 with the agent's code (`container_not_found`, `no_previous_run`, `driver_unsupported`, `read_failed`), 429, 504 `no_agent`. A read refused by the switch or a limit is not audited; one that reaches the agent is, also when the agent then fails. The audit rows stay off the Users page's "Recent changes", which lists user changes.
  - **The relay's limits:** the logs ingest routes count against the cluster's ingest ceiling only, not the agent's own 1-a-second budget, so a follow (one post a second, an empty keep-alive every 15 s that learns 410) never delays metrics. The browser keeps at most 1,000 followed lines. MCP lines are cleaned and capped at 512 characters each; 200 real lines fit as 162 in 16 KB.
  - **Size:** the agent binaries grow by 48–131 KB (watchlog-agent amd64 9.43 → 9.47 MB, cluster-agent amd64 31.42 → 31.48 MB), not a few kilobytes.

## ADR-168: Right-sizing hints: requests and limits against seven days of use, in plain sentences

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact; SPEC §4.3's P1 line comes into Community, ADR-151's principle)
- Context: WatchLog already has each container's CPU and memory use (15 s), its throttling, its OOM kills, and its requests and limits on the objects (ADR-056). Teams over-request because they don't know what their pods use, and under-limit until the OOM killer tells them.
- Decision:
  - **Window:** the last 7 days, at 5-minute resolution. A container with less than 24 hours of data gets "not enough history yet (N of 24 hours)". With shorter retention (Cloud Free) the window is what exists and the sentence says so. Jobs and CronJobs are left out (short runs); system namespaces only when asked (ADR-111).
  - **What is judged, per workload container on Kubernetes** (its pods' quantiles, the busiest pod counting):
    - CPU request too high: request ≥ 2 × the p95 of use and at least 100m spare;
    - CPU request too low: p95 of use above the request;
    - memory request too high: request ≥ 2 × the highest working set and at least 128 MiB spare;
    - memory request too low: p95 of the working set above the request (first to be evicted under node pressure);
    - memory limit tight: the highest working set ≥ 90 % of the limit, or an OOM kill in the window;
    - CPU limit holds it back: throttled ≥ 10 % of the time at p95 (the share of ADR-160);
    - no request or no memory limit set: one sentence with what it used.
  - **Docker** has limits and reservations but no requests, and a limit above use reserves nothing. So a Docker container gets: memory limit tight (as above), CPU limit holds it back, a memory reservation too high or too low when one is set, and no memory limit while it used more than a quarter of the host's memory.
  - **Plain sentences, no scores:** codes and facts rendered through i18n, like reasons (ADR-137): "web asks for 500m CPU; its busiest pod used at most 60m (p95) over 7 days. About 80m would cover it." The suggestion rounds up: CPU p95 × 1.25 to 10m, memory peak × 1.25 to 16 MiB. Each hint says what it is based on. No savings in money, no percentages of "efficiency".
  - **Where:** a "Right-sizing" card on the workload page and on the Docker container and Compose service pages; on the overview, a card with the count and the first three hints (OOM risk first, then the most CPU or memory to give back); `GET /clusters/{id}/right-sizing` (public, filters by namespace, workload, host, container); MCP `get_right_sizing`. Hints are not alerts.
  - **Cost:** worked out by the backend per cluster on request from VictoriaMetrics (`quantile_over_time` and `max_over_time` over 5-minute subqueries) and kept for an hour. Slice 6 measures the query time on the e2e stack and the kwok scale run measures it at 15,000 pods in the release slice; over 5 s there, the hour's answer is computed in the background instead.
- Alternatives: the Vertical Pod Autoscaler's recommender (rejected: a component to install, Kubernetes only); a score per workload (rejected: the owner's "no scores" rule, ADR-147); a 30-day window (rejected: beyond Community's default 15-day retention).
- Consequences: SPEC §4.3 describes the hints; Phase 6's "right-sizing" line is done in Community. No new collection.
- As built (v0.5 slice 6, 2026-11-13; measured on the e2e kind cluster and Docker host):
  - **One new metric after all:** Docker's memory reservation isn't in the cgroup readings, so the Docker agent sends `watchlog_container_memory_reservation_bytes` from inspect when one is set (0.5.0 agents; older agents simply give no reservation hint).
  - **Codes:** `memory_limit_oom`, `memory_limit_tight`, `cpu_limit_throttled`, `memory_request_low`, `cpu_request_low`, `memory_reservation_low`, `cpu_request_high`, `memory_request_high`, `memory_reservation_high`, `cpu_no_request`, `memory_no_request`, `memory_no_limit`; one per resource in the API, and the dashboard says a container's "not set" ones in one sentence (ADR-168's "one sentence").
  - **A request left out while a limit is set is the limit** (Kubernetes's default), so a pod with only limits isn't "not set".
  - **OOM kills on Kubernetes** come from the pods' last terminations in the window (one per pod at most: a lower bound); on Docker from the OOM counter's increase.
  - **Give back** counts every running replica; the overview orders give-back hints by CPU and memory on one scale (1 core ≈ 4 GiB). A workload scaled to zero gets no hints.
  - **Cost:** the use is kept an hour per cluster; requests and limits are read on every request, so a changed request shows at once. Six queries (Kubernetes) or twelve (Docker), run together: **53 ms** for the kind cluster's 65 workload containers and **31 ms** for the Docker host's 23 containers, with about 20 hours of history in the window. Far from 5 s, so no background computation; the kwok run in slice 10 measures 15,000 pods.
  - `WATCHLOG_RIGHT_SIZING_WINDOW_HOURS` (168) and `WATCHLOG_RIGHT_SIZING_MIN_HOURS` (24) shorten the window and the history needed, for tests.
  - Not built: a link from a hint to the workload's own Likely cause panel (the hint links to the probable-cause docs instead; the panel is on the same page).

## ADR-169: The ⌘K command palette

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact; SPEC §11.3's P1 search)
- Decision:
  - **Opens with** ⌘K on macOS and Ctrl+K elsewhere, `/` when focus isn't in a field, and a search button in the top bar (a 44 px icon button on phones, where the palette fills the screen).
  - **Finds:** pages (the navigation's own list, matched in the browser), clusters and Docker fleets (from the store; picking one switches), and the selected cluster's objects through `GET /clusters/{id}/search?q=&limit=`: on Kubernetes workloads, pods, nodes; on Docker hosts, containers and Compose projects; on both, applications. Names in PostgreSQL, case-insensitive, prefix matches before substring matches, at most 8 per kind and 40 in all, 150 ms after the last key. Each result shows its kind and its namespace, host or type. The five last picks (this browser only) show before typing.
  - **Keyboard-first and accessible:** a modal dialog with an ARIA combobox and a grouped listbox (Reka UI's Dialog and Combobox, already used per ADR-092; no new dependency): ↑ ↓ to move, Enter to open, Esc to close and return focus where it was, the count announced in a live region, design tokens only, visible focus, every string in i18n.
  - Read-only navigation: no actions that change anything. Works in demo mode.
- Alternatives: loading every object into the browser (rejected: 15,000 pods); a palette library (rejected: no new dependency for a dialog and a list Reka UI already gives).
- Consequences: the route is a public read (ADR-126), so API users get name search too; the responsive suite covers the palette at 360–1440 px.
- As built (v0.5 slice 7, 2026-11-13; measured on the e2e kind cluster and Docker host, and on a synthetic 15,000-pod cluster in the e2e PostgreSQL):
  - **Matching is fuzzier than "prefix, then substring",** because pod names are long and hashed: a word matches when its letters appear in order in `namespace/name` (`pay7d9` finds `payments-api-7d9f…`), and words of 4 to 32 letters also with one letter off (a wrong, extra or swapped letter). All of it is LIKE patterns in PostgreSQL (no `pg_trgm`, no migration). The order: exact name, prefix, substring, in the namespace and name, letters in the name, letters in the namespace and name, one typo; shorter names first. A space also stands for `-` ("payments api"). **One-typo matches show only when nothing matches better**, otherwise `node-42` listed `notify-web-429`. Applications also match by type ("redis" lists every Redis).
  - **Groups are ordered by their best match**, not fixed: an exact node comes before pods that only match by letters. Equal ranks keep a fixed order (pages, clusters, workloads, pods, nodes, hosts, containers, Compose projects, applications). The answer has `kind`, `name`, `namespace`, `host`, `type`, `id` and `match` (the tier), and `truncated`.
  - **Measured:** the list routes the palette would otherwise need: pods ~600 B each (≈ 9 MB at 15,000 pods), workloads ~1.9 KB each with their sparklines; so the route it is. `/search` on the e2e clusters: 6–12 ms; on 15,000 pods + 3,000 Deployments + 100 nodes: **14–80 ms** per query, ~2 KB. In WebKit on that cluster: one request per pause, results ~220 ms after the last key (150 ms of it the debounce), 11 ms average frame lag per key (dev build).
  - **`/` on list pages** keeps focusing the page's own filter (SearchField, older and documented there); elsewhere it opens the palette. ⌘K / Ctrl+K always opens it.
  - **No open-in-new-tab modifier:** the ADR has none; the options are listbox options, not links.
  - **Recent picks** are per user in this browser (`localStorage`), across clusters: a pick keeps its `?cluster=`, so picking it later switches back. Empty, the palette lists the recent picks, the pages of the selected kind, and the clusters (when there is more than one).
  - **Top bar:** a search-field-looking button with the shortcut (⌘K on Apple platforms, Ctrl K elsewhere) from 1024 px, a 44 px icon button below; full screen on phones (< 768 px) with 48 px rows.

## ADR-170: The live demo gets a Docker host, isolated from the server it runs on

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact)
- Context: the live demo shows a k3d cluster only, so visitors never see half of what WatchLog does (ADR-124). The server runs other sites and containers. A WatchLog Docker agent on the server's own Docker daemon would list those containers, read the server's CPU, memory and disks, and see its traffic, which ADR-121 rules out.
- Decision:
  - **A Docker-in-Docker host:** one `docker:dind` container (pinned version) started by the demo kit, with its own daemon and data volume, its own network joined to the k3d network so its agents reach the demo's ingest, no published ports, and caps of 1 CPU and 1 GiB. It must run privileged (dind needs it); it runs only the images the kit pins.
  - **Inside it:** a Compose project `storefront` (a web and an api from podinfo, Redis, PostgreSQL), the WatchLog Docker agent and the integrations collector, both at the kit's version, reporting to a second entry in the demo, a Docker fleet named "demo-docker", seeded by the kit like the cluster. One failure that probable cause names on Docker: a `worker` container OOM-killed every 20 minutes (`oom_limit`, Docker form).
  - **Nothing of the server shows:** the agent runs with `WATCHLOG_NODE_METRICS_SCOPE=cgroup` (ADR-121's switch, set explicitly: a Docker host's `auto` is `host`), so CPU, memory and disks are the dind container's. Network flows need ADR-121's filter in Docker mode: slice 8 adds a Docker-mode option (`WATCHLOG_EBPF_CONTAINER_FILTER`, default off) whose roots are the cgroups of the containers this daemon runs, and the demo turns it on. If that can't be built and measured in the slice, the demo's Docker host runs with flows off and the map says why (ADR-107), rather than record the server's traffic.
  - **The dashboard's cluster switcher** lists both; the k3d cluster stays the one a visitor lands on.
  - Tested first in the kit's server test VM (`deploy/test/server-test.sh` in the kit's repository), never on the server by Claude.
- Alternatives: the server's own daemon with an include filter (rejected: the agent would still read the host's /proc, events and traffic); a k3d node or a pod running dind (rejected: it takes memory from the 3 GiB nodes, ADR-171); a VM on the server (rejected: needs root).
- Consequences: the demo takes up to 1 GiB more on the server. Privileged dind is noted in the kit's DEPLOY.md for the owner.
- As built (v0.5 slice 8, 2026-11-13):
  - **The filter:** `WATCHLOG_EBPF_CONTAINER_FILTER` (`--ebpf-container-filter`, default `false`) reuses the pod filter's kernel side. Its roots are the cgroups of the containers the agent's Docker daemon runs: with the `cgroupfs` driver (Docker in Docker) their parent `docker`, one root that also covers a container started between two scans; with the `systemd` driver each container's scope (their parent `system.slice` holds the host's services). The kernel map holds 16 roots: with more, the filter turns off (logged, `watchlog_agent_flow_pod_filter` 0) rather than leave containers unrecorded, and the agent drops other tasks' flows in user space as it does without the option. No BPF change.
  - **Measured** in a test VM (Docker 29 in `docker:29.0.4-dind` on a VM that also runs a kind cluster and other containers): the filter turned on with one root; in about 5 minutes the kernel kept out 25,721 connections and 49,099 DNS lookups of the VM's other containers and processes, the service map showed only the storefront's and the agents' edges, and 15 connections were dropped in user space (the first seconds, before the agent listed the containers). CPU and memory in `cgroup` scope: 1 CPU and 1 GiB, the Docker-in-Docker container's caps.
  - **The fleet's token:** the backend's seed file gained `clusters` (name, kind, the token's SHA-256 and prefix, never the token), so a demo in demo mode registers its Docker fleet without the API; the kit makes the token on the server. A revoked token or a deleted cluster is not brought back, as for the chart's bootstrap cluster (ADR-069).
  - The agents reach the demo's ingest through the dashboard's node port on the k3d network (`/ingest/` through the web container, which demo mode lets through); dockerd inside listens on its unix socket only (the image's default adds an unauthenticated TCP port).

## ADR-171: The demo kit's shop gains MySQL, MongoDB, Traefik and Kafka, each with a real failure

- Date: 2026-11-13 · Status: accepted (v0.5 slice 0; pre-approved, reviewed after the fact; follows ADR-142)
- Context: ADR-142 gave the demo real services with real failures. The k3d nodes have 3 GiB each (never changed), and the server node already uses about 1.8 GiB.
- Decision:
  - **MariaDB 11.4** (`--innodb-buffer-pool-size=32M`, performance_schema on with small sizes): requests 128 MiB, limit 256 MiB. A small `inventory` writer updates a `stock` table. **Failure:** `inventory-lock`, hourly at :50–:55, opens a transaction, locks the row `inventory` updates (`SELECT … FOR UPDATE`) and sleeps 5 minutes. `lock_waits` names shop/inventory-lock as the holder; probable cause: `application_finding` → the CronJob started at :50.
  - **MongoDB 8.0** as a one-member replica set (`--wiredTigerCacheSizeGB 0.25`): requests 160 MiB, limit 384 MiB, with an `events` writer. **Failure:** `analytics`, hourly at :05–:10, runs an unindexed query on `events` in a loop. `slow_collscan` names shop/analytics; probable cause: `application_finding` → the CronJob started at :05.
  - **Traefik v3** as a second way in: the load generator sends part of its traffic through Traefik to `api`, so the existing frontend → api chain is unchanged. Requests 32 MiB, limit 96 MiB, metrics on :9100. **Failure:** the existing api-outage (:00–:05, :30–:35): Traefik's api service has no server up and answers 503 itself; probable cause: `no_server_up` → `dependency_down` (api scaled to 0).
  - **Kafka 4.1 as a single KRaft node** (`apache/kafka-native`; fallback `apache/kafka` with a 192 MiB heap and a 512 MiB limit): requests 192 MiB, limit 384 MiB, with a producer and an `audit` consumer group (kcat). **Failure:** the audit consumer consumes 40 minutes, then grows until it is OOM-killed and waits 7 minutes before joining again (RabbitMQ's pattern, ADR-142): the group loses its members while lag grows; probable cause: `group_no_members` → `oom_limit` on shop/audit.
  - **Budget:** about 0.6 GiB of requests and 1.4 GiB of limits in all, clients included. Slice 9 measures each node's working set in a k3d with the same 3 GiB nodes, at the worst minute of the hour with everything running. A node must stay under 85 % of its memory. If one service doesn't fit, it is left out of the demo in this order: Kafka, MongoDB, MariaDB, Traefik; pending-review says which and why. Node and server sizes never change. The shop's ResourceQuota may grow to cover the new limits.
  - **The e2e demos** (kind and the Docker host in the e2e VM) get the same services and failures through each integration's e2e script, including MySQL 8.4 next to MariaDB.
- Consequences: the hour's chaos schedule gains :05–:10 and :50–:55; the kit's `status.sh` and `check.sh` list the new CronJobs and services; the seed monitors the four with their default alerts.
- As built (v0.5 slice 9, 2026-11-13; measured in a k3d with the same two 3 GiB nodes, WatchLog from main):
  - **All four fit; none is left out.** MariaDB 11.4 (32 MB buffer pool, performance_schema on with small tables, 40 connections), MongoDB 8.0 (one-member replica set `rs0`, a key file), Traefik v3.6 (its own namespace, the Kubernetes Ingress provider limited to `shop`, empty services allowed as k3s does, metrics on :9100) and Kafka 4.1.1 (`apache/kafka-native`, one KRaft node, plain text). Their data is in emptyDirs, like the demo's PostgreSQL: a new pod makes its database, WatchLog's user and its data again by itself. WatchLog reads MariaDB and MongoDB with users of its own, their passwords in Secrets only the collector may read (as for PostgreSQL, ADR-142); Kafka and Traefik need none.
  - **Changed from the decision, each measured:** MongoDB's WiredTiger cache is 96 MB through `--wiredTigerEngineConfigString` (the smallest `--wiredTigerCacheSizeGB`, 0.25, filled while the events loaded and passed the 384 MiB limit: OOMKilled); its 200,000 events are made on the server, 5,000 per aggregation (a mongosh building them needed about 340 MB, one aggregation of all of them passed the limit). The `events` writer and the `analytics` scan use `mongoimport` and `mongoexport` (Go, a few MiB) instead of mongosh (about 250 MiB; OOMKilled at 160 MiB). Kafka's producer and the `audit` consumer are `rpk`, Redpanda's Go client, instead of kcat: kcat's librdkafka 1.7 can't read offsets from Kafka 4 ("Required feature not supported by broker"), so the group never committed. MariaDB, MongoDB and Kafka prefer the node without the control plane. The load generator's second container sends about one request a second through Traefik.
  - **Memory, everything running and the four failures, nightly-export and slow-backend at once:** MariaDB 164 MiB, MongoDB 256 MiB, Kafka 255 MiB, Traefik 22 MiB, the clients 1–24 MiB each (audit up to its 64 MiB limit, by design). Nodes (working set, of 3 GiB): with the three on the agent node, at most 1.57 GiB on the server node (51 %) and 1.90 GiB on the agent node (62 %); a first run with all three on the server node, nightly-export also running, reached 2.18 GiB there (71 %). Every node stays under 85 %. The demo's own server node uses about 1.8 GiB today, so the preference keeps the three off it. Requests grow by about 0.57 GiB and limits by about 1.36 GiB (Traefik included); the shop's quota went to 6 GiB of limits.
  - **Probable cause, read from the kit's WatchLog (`GET /causes` on each service):** Traefik **likely** `application_finding` (`no_server_up`: shop/api has no server up, Traefik answers 503 itself → shop/api has no pod serving); MariaDB **likely** (`lock_waits` on shop.stock → held by the CronJob shop/inventory-lock); MongoDB **likely** (`slow_collscan` on shop.events → sent by the CronJob shop/analytics, with mongoexport as with mongosh); Kafka **likely** (`group_no_members`: the group audit has no members, its lag growing → shop/audit's pod, OOMKilled). In the test the pod's own cause read as `new_version_oom`, since audit had been rolled out 15 minutes before the kill; on the demo, where it is OOM-killed 40 minutes after it starts and nothing rolls it out, that step is its memory limit (`oom_limit`).
  - **The Docker host (ADR-170) on k3d,** tested here for the first time: its agent now runs on the Docker-in-Docker container's network, since from a network of the inner daemon the k3d node's name doesn't resolve; with that, its storefront's services connected and the worker's OOM kill was named **likely** `oom_limit` (64 MiB).
  - **Probable cause's client for a slow scan** is now the one that sent most of the shape's slow entries in its last 10 minutes, not in the last hour: the demo's hourly analytics runs from a new pod each time, and the previous run's pod, gone by then, would have been named for the first half of the scan (the backend then finds no owner and says "possible").

## ADR-172: Discovery leaves out clients that run a server's image

- Date: 2026-11-13 · Status: accepted (v0.5 slice 10a; pre-approved, reviewed after the fact; refines ADR-132)
- Context: discovery matches by image first (ADR-132), so a pod or container that runs `mysql`, `mongo`, `postgres` or `redis` only for its command-line client was offered as a service: the e2e's `causes-e2e/leak`, the demo's `orders`, `sessions`, `inventory`, `inventory-lock`, `events` and `analytics`. The image can't tell them apart, and the agents don't read listening sockets.
- Decision:
  - **The eBPF flows decide:** a candidate that connected out on one of its type's ports in the last 24 hours (a connect, failed ones too, or bytes on a connection it holds open), and that no established connection reached on any of them, is a client and isn't offered. One instant query pair per cluster from discovery (`watchlog_flow_connections_total` / `watchlog_flow_bytes_total` by source, `watchlog_flow_connect_latency_seconds_count` / bytes by destination).
  - **A port it declares (a pod's `containerPort`) or publishes (Docker `-p`) keeps it,** for every type: proxies (Nginx, Traefik) connect out on the very ports they serve.
  - **Without flows nothing is hidden:** no eBPF, a VictoriaMetrics error, or a client whose last connection is older than a day.
  - Identities as the flows name them: the workload (`namespace/kind/name`) on Kubernetes, the container name on Docker. A replica set in one workload (MongoDB, Kafka, a PostgreSQL StatefulSet) is reached by its own members, so it stays.
- Measured (e2e stack): 7 candidates became 4 (`shop/orders`, `shop/sessions`, `causes-e2e/leak` left out; every server kept), the discovery answer in 47 ms.
- Known limit: a replica in a workload of its own that only connects to its primary, and whose readers are outside the cluster or host, reads as a client; Add manually still monitors it.

## ADR-173: WatchLog Cloud opens before the launch, as a beta in release 0.6.0

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact; brings SPEC §13 Phase 5 forward)
- Context: the live demo gets a few visitors a day without any promotion, and the launch (2 December 2026) should let a visitor start in minutes without running anything. Stripe can't be switched on until a payment entity exists (SPEC §16), which takes longer than the code.
- Decision:
  - **Scope:** Phase 5 (SPEC §13) is built now, before the launch: multi-tenancy, accounts, onboarding, plans and limits, billing (built and tested, not live), lifecycle emails and funnel, the Cloud admin, the production kit and the trust pages. It ships in the public release **0.6.0**.
  - **One switch:** `WATCHLOG_EDITION=cloud` turns on every Cloud-only path (signup, OAuth, the wizard's Cloud parts, entitlements and limits, Redis quotas, funnel events, lifecycle emails, the internal admin and billing APIs, the SSRF egress policy). Unset (or `community`), the product behaves exactly as 0.5.0: one default org, no limits (ADR-151), no signup, no billing. The Cloud routes answer 404 there, and a test pins that set. The Helm upgrade test from 0.5.0 must pass unchanged.
  - **How Cloud opens:** invite waves from the existing waitlist, then public signup (a setting in the Cloud admin).
  - **Pro free during beta:** while `BILLING_LIVE=false`, an org can switch to Pro without a card (`source: beta`): 30 days of data, unlimited clusters and nodes, up to 10 users. Users get 14 days' notice by email before billing starts. Prices (SPEC §3.2) don't change.
  - **What Pro gives in 0.6.0:** the limits above and email support. The multi-cluster view, SLO reports and basic anomaly detection are Phase 6: pages and the site say "coming to Pro", never that they're included.
  - **Where code goes:** tenancy, accounts, onboarding, entitlements, limits, funnel, lifecycle emails and the Cloud admin's API are product code in this repository, behind the switch. The billing service, the production Compose kit and Cloud operations are in the private Cloud repository; the marketing and trust pages are in the site's. The public `deploy/cloud/` placeholder (a Caddy layout, SPEC §5.5's first draft) is removed; SPEC §5.5 describes what runs instead.
  - **Not in this release:** a shared Telegram bot with a webhook (channels keep their own bot tokens), the Phase 6 Pro features, live billing, a paid pen test, a region claim before the owner confirms where the server is.
- Alternatives: Cloud after the launch (rejected by the owner: visitors already ask for it); a separate Cloud codebase (rejected: SPEC §3.4, self-hosters run the same code).
- Consequences: SPEC §3, §5.4, §5.5, §10 and §13 are updated. Every Cloud slice keeps Community's behaviour pinned by the existing suites plus a "Community unchanged" route test.
- As built (Cloud slice 6c, 2026-11-14; invite waves, then public signup):
  - **The signup mode** is installation-wide: `invite` (the default, also with no row) or `public`, in `cloud_settings` (key `signup_mode`, who changed it and when; RLS on without a policy: only the owner's connection reads it). Staff switch it with `PUT /internal/admin/signup-mode {mode}` (`GET` reads it); the Cloud admin puts a confirm step in front. `GET /api/v1/auth/config` carries `signupMode` so the sign-up page knows.
  - **Signup invites** (`signup_invites`): staff issue one per address with `POST /internal/admin/signup-invites {email}` → `201 {invite, code, url}`. The code is `wl_si_` + 256 random bits, stored as SHA-256 only, shown once; it works once, for 14 days; issuing a new one for the same address revokes the earlier unused one (status `revoked`). `GET /internal/admin/signup-invites?email=&limit=` lists them with `status` `pending|used|expired|revoked`. `url` is `<WATCHLOG_PUBLIC_URL>/signup?invite=<code>` (null without it); the Cloud admin builds the same link from its own Cloud address.
  - **In invite mode** a new account needs a usable invite: email signup answers 403 `invite-required` without one and 403 `invite-email-mismatch` when the address isn't the invite's (the page fills the address in, read-only); GitHub and Google sign-up need the invite the page started with (`/auth/oauth/:provider/start?invite=`, kept sealed in the state cookie), else the callback goes to `/signin?error=invite-required`. **The provider's address may differ from the invite's:** the code itself reached the invited mailbox, and many people's GitHub address isn't the one they put on a waitlist. The invite is spent inside the transaction that creates the user, org and membership, so two signups can't both use it; an address that already has an account gets the usual "someone tried to sign up" email and the invite stays unused.
  - **Not gated:** signing in, accounts that already exist (GitHub/Google ones too), and joining an org from a teammate's invite (ADR-140): those aren't new Cloud signups. In public mode a matching invite is still spent, so staff see it used.
  - **The sign-up page:** `/signup?invite=…` checks the code (`POST /api/v1/auth/signup-invite {invite}` → `{email, expiresAt}`, or 404 `invite-invalid`; 20 a minute per IP), shows "Invited as …" and hands the code to the signup and the provider buttons. Without a usable invite in invite mode it says Cloud is opening in waves, links to the waitlist on watchlog.io and to the self-hosted install guide; an expired, used or replaced link says so.
  - **Waves** are run from the Cloud admin: confirmed waitlist entries only (their confirmation email promised exactly one email: this one), picked by checkbox or "the first N who signed up before a date" (at most 200), each invited once ever, with its own invite and email.
  - **Tests:** the test database starts in public mode (`test/global-setup.ts`), since the suites that sign up test accounts, not waves; `accounts.test.ts`'s invite-wave cases switch to invite mode and back.

## ADR-174: Tenancy: org_id on every tenant row, Row-Level Security under a role that can't bypass it, the org per connection checkout

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact; completes ADR-035)
- Context: ADR-035 put `org_id` on the first tables and left Row-Level Security for Phase 5. Measured on the 0.5.0 schema: `clusters`, `alert_channels`, `alert_rules`, `alert_states`, `api_tokens`, `audit_events`, `discovery_ignores`, `integration_events`, `integration_probes`, `integrations`, `invites`, `mcp_calls`, `memberships`, `notifications`, `seed_services` and `silences` carry `org_id`; `objects`, `change_markers`, `agent_instances`, `cluster_tokens`, `ingest_errors`, and `integration_collectors` carry only `cluster_id`; `integration_credentials`, `notification_alerts`, `api_token_events` reach their org through a parent row. 64 backend files share one Kysely instance on one pg pool.
- Decision:
  - **`org_id` on every tenant row:** the cluster-keyed and parent-keyed tables gain `org_id NOT NULL`, backfilled from their cluster or parent in the same migration, with a composite foreign key to their parent where one exists (`(cluster_id, org_id)` → `clusters`), so a row can't name one org's cluster under another org.
  - **RLS on every tenant table:** `USING (org_id = current_setting('watchlog.org_id', true)::uuid)` with the same `WITH CHECK`. An unset or empty setting matches nothing.
  - **Two database roles in Cloud:** the request path connects as `watchlog_app` (not the owner, `NOBYPASSRLS`); migrations and a small allow-listed `systemDb` connect as the owner. `systemDb` is used only for what must work before the org is known or across orgs: session, API-token, cluster-token, invite, email-token and OAuth-identity lookups; the ingest token check; the workers listing orgs; the internal billing and admin APIs. A test fails if any other file imports it.
  - **The org per connection checkout:** an `AsyncLocalStorage` holds the request's org; the pool given to Kysely sets `watchlog.org_id` on every checkout (empty outside an org context), so each query and transaction runs under the right org without changing the 64 modules. Workers run each org's work inside `withOrg(orgId, …)`.
  - **Community:** the same migrations add the columns and policies, but the backend keeps connecting as the owner, which RLS doesn't apply to (no `FORCE`), and the data-access layer keeps scoping by org as today. Behaviour and performance are 0.5.0's.
  - **VictoriaMetrics:** one guard, `clusterForOrg(orgId, clusterId)`, authorises a cluster before any query, SSE stream, MCP tool or export; the VictoriaMetrics client accepts only its result (a branded type), and adds `extra_label=cluster_id` as before (ADR-028). Ingest already takes the cluster from the token (ADR-026).
  - **Per-org limits in Redis (Cloud):** API and MCP rate limits and ingest quotas are keyed by org in Redis, so they hold across backend replicas (ADR-027's open item). Community keeps its in-memory buckets.
- Alternatives: a Kysely transaction per request passed through every module (rejected: touches every module and holds a transaction for SSE streams); `SECURITY DEFINER` functions for the pre-org lookups (rejected: more SQL to review than one allow-listed module); a database or schema per org (rejected: thousands of Free orgs).
- Consequences: one extra `set_config` round trip per checkout in Cloud (measured in slice 1). Isolation has two layers that are tested separately (ADR-182): the queries' own `org_id` filters, and RLS under `watchlog_app` with the filters removed.
- As built (Cloud slice 1, 2026-11-13; measured on the e2e PostgreSQL 16 with its 0.5.0 data):
  - **The switch:** `WATCHLOG_EDITION` (`community` by default, `cloud`; anything else stops the start). Cloud needs `DATABASE_SYSTEM_URL` (the owner) beside `DATABASE_URL` (`watchlog_app`) and refuses the same URL in both; Community ignores `DATABASE_SYSTEM_URL` and opens one pool, as in 0.5.0. `registerCloudOnly` (`plugins/edition.ts`) registers a plugin only in Cloud and marks its routes `cloudOnly`; slice 1 has none, so Community's 404s for `/api/v1/auth/signup`, `/api/v1/funnel`, `/internal/*` are simply unknown routes, pinned by a test.
  - **Measured first:** besides the tables in Context, `k8s_events` (partitioned, 14,125 rows) carries only `cluster_id`, and `telegram_verifications` reaches its org through its channel. No orphan rows (every `cluster_id` has a cascading foreign key) and no row whose `org_id` differs from its cluster's.
  - **The migration** (`1794700000000_tenancy-rls`): `org_id NOT NULL` on the 7 cluster-keyed and 4 parent-keyed tables, backfilled in the same transaction (under a second on the e2e copy); unique `(id, org_id)` on `clusters`, `integrations`, `notifications`, `api_tokens`, `alert_channels` and composite foreign keys to them, also on the 6 tables that already had both columns. RLS with one policy, `org_isolation`, on 27 tenant tables and `orgs` (on its `id`). The ADR's `current_setting(…)::uuid` became `nullif(current_setting('watchlog.org_id', true), '')::uuid`, since `''::uuid` is an error and the pool sets `''` outside an org. The partitions of `k8s_events` get RLS without a policy (readable only through the parent); `ensureEventPartitions` does the same for each new one.
  - **0.5.0's inserts unchanged:** the new `org_id` columns default to the connection's org (Cloud), and a `BEFORE INSERT … WHEN (NEW.org_id IS NULL)` trigger (`SECURITY DEFINER`, reading the parent as the owner) fills it from the cluster or parent row otherwise (Community). RLS's `WITH CHECK` and the composite keys still refuse a row of another org's cluster. Cost, measured: about 2.5 µs per inserted row (20,000 `change_markers` rows: 184 ms with the trigger, 134 ms with `org_id` given), so the ingest hot paths (objects, change markers, Kubernetes events, heartbeats) give the token's `org_id` and never run it; the rarer writes (cluster tokens, ingest errors, collectors, the parent-keyed tables) still rely on it.
  - **Global, not tenant data:** `users`, `sessions`, `password_resets` (a user spans orgs), `server_settings` (ADR-093), `secret_key_check`, `alert_worker_heartbeats`, `alerting_periods`, `retired_cluster_tokens` (hashes only, read by the ingest token check) and `pgmigrations`. The isolation suite fails on any other table without `org_id`.
  - **The installation's settings in Cloud:** every `/api/v1/settings/*` route answers 404 in Cloud (`communityOnly`, checked in an `onRequest` hook), except reading the system namespaces and who may read logs: an org's Owner must not change, or read, the email server, the public address or Telegram's settings that every org shares. Per-org versions of the namespaces and logs settings are left for a later slice; until then Cloud reads the installation's.
  - **`watchlog_app`: a documented step of the Cloud kit**, not created by a migration: `CREATE ROLE watchlog_app LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS` once, as a superuser, with the operator's password. Creating roles needs `CREATEROLE`, which the owner shouldn't have, and the password is the operator's secret. In Cloud, `migrate` (as the owner) then grants it `SELECT, INSERT, UPDATE, DELETE` on every table (none on `pgmigrations`) after each run, and stops if the role is missing or can bypass RLS; the backend refuses to start when `DATABASE_URL`'s role is a superuser, has `BYPASSRLS` or owns the tables. Community never needs the role.
  - **The org per checkout:** an `AsyncLocalStorage` scope per request, entered by the first `onRequest` hook (a callback hook, so the rest of the request, its streams and timers run inside it). The session, API token, demo, service identity and cluster token bind the org (`bindOrg`); binding a second org in one request throws. The Cloud pool runs `SELECT set_config('watchlog.org_id', $1, false)` on every checkout, before Kysely's `BEGIN`, so a transaction keeps its org and the next checkout overwrites it. **Cost, measured:** the call itself takes about 0.2 µs in PostgreSQL (100,000 in a loop: 58 ms against 40 ms for an empty loop); the cost is one round trip: from the Mac through the VM's port forward a one-row query went from 0.31 ms to 0.62 ms (3,000 queries, twice). On a Compose network a round trip is far shorter; skipping the call when a connection already carries the org is the optimisation if it ever matters.
  - **`systemDb`:** the owner's Kysely, used by sign-in, first-run setup, invite and password-reset links and forgot-password, the session, API token, demo and service lookups, the cluster token cache, event partitions, the seed and bootstrap cluster, and in the alert worker for listing orgs, pruning, the outbox, Telegram polling and the API token jobs. Each org's evaluation runs inside `withOrg` on the app connection. Modules receive it by name (`systemDb`), and a test allow-lists the 12 files that use it and checks the wiring never passes it as a module's `db`.
  - **`clusterForOrg`** replaces `findCluster` (24 callers) and returns the row with `scope`, a branded `ClusterScope` that `VictoriaClient.query`, `queryRange` and `write` require. The only other maker, `authorisedScope`, is allow-listed by a test to 8 files: the guard, ingest (the token's cluster), and the reads whose cluster comes from the org's own rows (alert rules and charts, service pages, discovery).
  - **Per-org Redis buckets: blocked.** No Redis client is in the lockfile and slice 1 may add none, so the API, MCP and ingest limits keep 0.5.0's in-memory buckets in both editions, keyed as before (per token, agent and cluster). They hold for one backend replica; the Cloud kit runs one until a Redis client is allowed.

## ADR-175: Accounts in Cloud: email and password, GitHub and Google, TOTP, Turnstile, many orgs per user

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact)
- Context: SPEC §10.1 wants signup in 60 seconds; an infrastructure tool needs 2FA; Community keeps its first-run setup and invites (ADR-140).
- Decision:
  - **Signup** (Cloud only): email and password (argon2id as ADR-034, at least 10 characters, a strength meter), or GitHub or Google. No card, no company field. A verification link is sent; it doesn't block onboarding, and an account not verified in 7 days can sign in only to verify. Signup creates the user, an org named after the email's local part (renamable), an Owner membership and Free entitlements.
  - **Breached passwords:** the Have I Been Pwned range API with k-anonymity (only the first 5 hex characters of the SHA-1 leave), through `fetch` with a 2-second timeout; when it can't answer, signup goes on and the check is logged as skipped.
  - **OAuth** (GitHub and Google) through `fetch`: the authorization-code flow with PKCE and a `state` bound to a short-lived HttpOnly cookie. Accounts are linked only by the provider's id; an existing email account is linked only after the user signs in with its password, never by matching emails. GitHub's primary email must be verified.
  - **TOTP 2FA** (`otpauth`, RFC 6238, 30 s, ±1 step, a used step not accepted twice), its secret encrypted with AES-256-GCM under `WATCHLOG_SECRET_KEY` (ADR-079), 10 single-use recovery codes stored as SHA-256. Optional for everyone; required for Owners of orgs whose entitlements come from billing (not the beta). Sign-in after the password or OAuth step asks for the code; the session records `mfa_passed_at`.
  - **Turnstile** on signup, password reset and resend-verification, verified server-side with `fetch`; off when `TURNSTILE_SECRET_KEY` is unset (tests, development).
  - **Abuse:** signups limited per IP (5 an hour) and per email domain (20 a day), a built-in list of disposable-email domains extendable by a file, login and reset rate-limited per IP and per account; messages never reveal whether an email has an account.
  - **Sessions:** ADR-033's, rotated at sign-in and at the 2FA step, listed and revocable in Settings › Security; always `Secure` in Cloud.
  - **Orgs:** a user may belong to several orgs; the session carries the current one, and an org switcher appears when there are two or more. Invites (ADR-140) work across orgs: an existing account joins with one click. Cloud Free has one user, so invites ask to try Pro first.
  - **Community:** none of this is reachable; `/setup` and invites work as in 0.5.0.
- Alternatives: an external identity service (rejected: another dependency and another place for data); magic links instead of passwords (rejected: mail delays hurt the 60-second target).
- Consequences: new tables `user_identities`, `email_tokens`, `recovery_codes`; `users` gains `email_verified_at`, `totp_secret`, `disabled_at`; `sessions` gains `mfa_passed_at` and `org_id`. GitHub and Google OAuth apps and the Turnstile keys are the owner's to create.

- As built (Cloud slice 2a, 2026-11-13; the backend only, the pages are slice 2b):
  - **Where:** `backend/src/modules/accounts/` (routes, checks, OAuth, TOTP, the account service), registered through `registerCloudOnly`, so every route answers 404 in Community. Migration `1794800000000_cloud-accounts`: `user_identities`, `email_tokens`, `recovery_codes`; `users` gains `totp_secret`, `totp_enabled_at`, `totp_last_step`, `disabled_at`; `sessions` gains `current_org_id`, `stage`, `mfa_passed_at`, `mfa_attempts`, `ip`, `user_agent`; a stub `entitlements` (org, plan, source; RLS on) that slice 4 extends.
  - **`sessions.current_org_id`, not `org_id`:** the isolation suite treats a table with `org_id` as tenant data under RLS, and a session is the user's, read before any org is known. The session lookup takes the current org while the user is still a member of it, else the first membership, so a removed membership never strands a session.
  - **Two accounts with one address (scenario 5):** `users.password_hash` is nullable for GitHub and Google accounts, and the unique email index covers password accounts only. An OAuth sign-up with an address that has a password account makes a separate account; the password account links GitHub or Google from its signed-in session. Community's users all have passwords, so its constraint is unchanged. Password sign-in and "Forgot your password?" look at password accounts only.
  - **Signup never says an address is taken:** the same `201 {accepted, verificationSent}` either way; a new account also gets its session, an existing address gets an email ("someone tried to sign up with your address") instead. The difference left, a session or none, is slowed by Turnstile and 5 signups an hour per address.
  - **Checks:** Turnstile fails closed when Cloudflare can't be reached (the form can be retried; bots stay out). HIBP failing open is logged as `breached-password check skipped`. OAuth sign-ups count against the per-address and per-domain limits and the disposable list, without Turnstile (the provider's sign-in is the check). The limits (signups, resends 3 an hour per user, resets 3 an hour per account, password attempts 20 per 15 minutes per account) are in-memory windows, held by one replica, like the other limits until a Redis client is allowed (ADR-174).
  - **Verification:** links last 24 hours (resend for a new one); the 7-day gate counts from the account's creation. GitHub's primary and Google's address must be verified, and such accounts start verified.
  - **Gates:** in Cloud, `requireUser` answers 403 with `mfa-setup-required` (an Owner of an org whose entitlements' `source` is `billing`, without TOTP; checked first) or `email-verification-required` (unverified after 7 days). `/me`, the account, the sessions list and the verification and 2FA routes still answer. The gates apply to sessions; API tokens are only made from a session, so a gated user can't make new ones.
  - **The 2FA step:** after the password or OAuth step, a session with `stage = 'mfa'` (10 minutes, 5 wrong codes end it) in its own cookie `wl_mfa` (HttpOnly, path `/api/v1/auth/2fa`); the code turns it into a new full session with `mfa_passed_at`. A recovery code works in place of a TOTP code. Turning 2FA on rotates the session too. Owners of billed orgs can't turn it off.
  - **OAuth:** the state cookie `wl_oauth` (path `/api/v1/auth/oauth`, 10 minutes) holds the state, the PKCE verifier and the intent, sealed with AES-256-GCM under `WATCHLOG_SECRET_KEY`. The callback redirects to the pages: `/` (or a same-site `next`), `/signin/2fa`, `/signin?error=<code>`, `/settings/security?linked=<provider>` or `?error=<code>`. A provider account linked to another user isn't moved (`identity-taken`); unlinking the last way to sign in is refused. Env: `WATCHLOG_GITHUB_CLIENT_ID`/`_SECRET`, `WATCHLOG_GOOGLE_CLIENT_ID`/`_SECRET`, `TURNSTILE_SECRET_KEY`, `TURNSTILE_SITE_KEY`, `WATCHLOG_DISPOSABLE_DOMAINS_FILE` (docs/site/configuration.md).
  - **Orgs:** `GET /orgs` and `POST /orgs/:id/switch` (404 for an org the user isn't in). Joining from an invite with an existing account (`POST /invites/:token/join`) needs the invite's address. Removing a user in Cloud ends their membership, tokens and sessions in that org; the account goes only with its last org (Community deletes the account as before).
  - **Cloud Free and invites:** an org whose entitlements say `free` gets `409 plan-limit` on invite now; an org without an entitlements row (none is made outside signup yet) has no limit until slice 4 replaces this with the entitlements' user limit.
  - **The funnel:** `signup_completed` (and `email_verified`) go through `recordFunnelEvent`, which only logs: `funnel_events` belongs to slice 6 (ADR-179), which replaces that function's body.
  - **TOTP:** `otpauth` 9.5.2, exact (9.6.0 was younger than two weeks). Secrets are bound to their user with associated data, and `rotate-secret-key` re-encrypts them.
  - **Cookies:** Cloud sets `WATCHLOG_COOKIE_SECURE=always` by default and refuses another value. Sign-in in Cloud ends the session the browser came with.

- As built (Cloud slice 2b, 2026-11-13; the pages):
  - **The edition in the web:** the auth store asks `GET /auth/config` next to `GET /setup`; an answer means Cloud, a 404 (or any failure) means Community, so a Community install makes one extra request that 404s and shows exactly the 0.5.0 pages. Cloud never sends anyone to first-run setup (`/setup` still answers on the backend). Routes carry `meta.cloud` (Community sends them to sign-in), `meta.anyone` (a public page a signed-in user may open: the invite and the verify link, Cloud only) and `meta.gate`; a gated account sees only the page that lifts its gate, and any 403 `mfa-setup-required` / `email-verification-required` sends it there.
  - **Pages:** `/signup` (after `Signup.dc.html`), `/login` gains the providers, the OAuth `?error=` messages and "Create an account" in Cloud; `/signin` and `/signin/2fa` (the callback's paths), `/verify-email/:token`, `/verify-email` (the 7-day gate), `/setup-2fa` (Owners of billed orgs), Settings › Security (`/settings/security` redirects to the tab), the org switcher, the one-click join on `/invite/:token`. Every account error code and OAuth error has a plain message in `cloud.errors.*`; the server's English `detail` is never shown.
  - **Differences from the screen:** no "Hosted in the EU" chip (no region until the owner confirms it); the name field is left out, as on the screen (the org is named after the email's local part); the Turnstile box is Cloudflare's own widget, not the drawn one; the Terms and Privacy links point at `https://watchlog.io/terms` and `/privacy`, which slice 8 writes.
  - **No QR library:** the web has none and adds none, so 2FA setup shows the secret (in groups of four, with copy) and an `otpauth://` link that a phone's authenticator opens. Recovery codes are shown once, with copy, a `.txt` download and an "I saved them" tick before Done.
  - **Strength meter:** length and the mix of character kinds, no dictionary library; a hint only, the backend decides (10 characters, HIBP).
  - **Turnstile and CSP:** Cloudflare's script (`https://challenges.cloudflare.com/turnstile/v0/api.js`, explicit render) is added only by a page that shows the widget (sign-up, "Forgot your password?", resend) and only when `turnstileSiteKey` is set. The SPA has no CSP today (helmet's applies to API answers only); the CSP of slice 6 (ADR-181) must allow `script-src` and `frame-src https://challenges.cloudflare.com`.
  - **Org switch and join** reload the app from `/` (a full load), so no store keeps the old org's data. The switcher is the cluster switcher's searchable list (the same keyboard and screen-reader behaviour); on phones it is in the filters sheet.
  - **Verification:** a banner over every page until the address is verified, with the date from `verifyBy` and "Send a new link" (Turnstile on first press when on); it can be hidden for the page view.
- As built (Cloud slice 9c, 2026-11-14; the independent security review's fixes):
  - **No admin-made reset links in Cloud** (review SR-1, critical): an account is global and may belong to several orgs, so a link an org's Owner or Admin holds would sign in as that user everywhere. `POST /users/:id/reset-link` is Community-only (404 in Cloud, like the installation's settings); members use "Forgot password" to their own mailbox, and the Users page hides the button. Community keeps it (one org, ADR-140).
  - **A reset never skips 2FA** (SR-2): redeeming any reset link for an account with TOTP on sets the password, ends every session (as before) and answers `202 {mfaRequired: true}` with only the 2FA step's cookie, as a password sign-in does; the reset page then goes to the code.
  - **Wrong 2FA codes count per account** (SR-6): `users.mfa_failures` and `mfa_locked_until` (migration `1795400000000_cloud-mfa-lockout`). From the 10th wrong code in a row, across sign-ins and addresses, the account's second factor locks for 15 minutes, doubling each time up to a day (429 `mfa-locked`, the code isn't even checked), and the user is emailed. A right code resets the count. The sign-in step, turning 2FA off and new recovery codes share it. ASVS 2.2.1's "at most 100 failures" holds.
  - **OAuth's `next`** (SR-7): the value and its percent-decoded form must be a plain absolute path, without control characters or backslashes, and resolving it against the site must stay on its origin; the redirect is the resolved path, query and fragment.
  - **The breached-password check** runs on every path that sets a password in Cloud: signup, a reset, an invite's acceptance (SR-12).
  - **`WATCHLOG_PUBLIC_URL` is required in Cloud** (SR-13): without it the links in emails would follow the request's Host. Turnstile's keys stay optional in the code (the Cloud kit sets them); checking Turnstile's `hostname` is left for later (Cloudflare's test keys answer another hostname).
- Amended (0.9.9, 2026-11-19; the password field, and Turnstile on sign-in):
  - **One password field wherever a password is set** (sign-up, a reset, an invite's acceptance, first-run setup; `PasswordField.vue`). The strength meter is gone: it judged the mix of character kinds, so it called a long passphrase weak and never said why a password was refused. Under the field a checklist ticks as the user types: "At least 10 characters" and, in Cloud, "Not found in known leaked passwords". No composition rules. In the field: a show/hide button (reachable by keyboard, labelled, `aria-pressed`; focus stays on it), `autocomplete="new-password"`, and "Suggest a strong password", which fills four random words from a list of 1,024 in the page (about 40 bits, from `crypto.getRandomValues`) and shows them. Each item's state is also said in words for a screen reader, and changes are announced politely.
  - **The live leak check asks this server, not Have I Been Pwned.** The page hashes the password with SHA-1 (WebCrypto), 400 ms after the last key, and asks `GET /api/v1/auth/password-range/:prefix` with the first 5 hex characters; the server answers Have I Been Pwned's range for that prefix (padding on; kept an hour, 2,000 prefixes at most), `Cache-Control: no-store`, 60 a minute per address. The page looks for the rest of the hash in the answer. So the password and its hash never leave the browser, the CSP's `connect-src 'self'` stays, and no third party sees the visitor's address. Cloud only (404 in Community): a self-hosted server makes no such call, and its field shows the length rule alone.
  - **The server stays the authority:** sign-up, a reset and an invite's acceptance check again, as before. When the range can't be had (503 `breach-check-unavailable`, or the request fails) the item reads "Couldn't check right now; we'll check when you continue", nothing is marked wrong, and the server decides.
  - **Errors sit under the field they are about and say what to do:** "This password is in a list of leaked passwords, so attackers try it first. Pick a different one: three or four random words work well." Focus goes to the first field with a problem; the other fields keep what was typed. No button is disabled for a rule: pressing it with a problem left moves to that field and says it.
  - **Sign-up checks the password before Turnstile** (then the disposable list, then Turnstile), so a refused password doesn't spend the token; the page keeps the token after `password-breached`, `email-disposable`, `invite-required`, `invite-email-mismatch` and `rate-limited`, and asks the widget for a new one only otherwise.
  - **Turnstile on password sign-in** (Cloud, when the keys are set). The sign-in page renders the widget with `appearance: 'interaction-only'`: nothing is shown unless Cloudflare asks for an interaction. Whether a visit gets a checkbox is the widget's mode (Managed), which is set on the site key in Cloudflare's dashboard, not in code. `POST /auth/login` takes `turnstileToken`:
    - a token Cloudflare accepts: sign-in as before (20 password attempts per account in 15 minutes, and the per-address limit);
    - a token Cloudflare refuses (or one used before): 400 `turnstile-failed`, the password isn't looked at; the page gets a new token for the next try;
    - **the fallback:** no token (Cloudflare's script was blocked, or gave no token within 3 seconds of the button) or Cloudflare can't be asked: the sign-in goes on, counted in two stricter windows, **5 per account and 10 per address in 15 minutes** (every attempt counts, right or wrong; in memory, held by one replica, like the other limits). Past them: 429 `rate-limited`, "Too many sign-in attempts without the human check". A network that blocks Cloudflare can still sign in; a bot that skips the widget gets five tries at an account.
  - **Unchanged:** "Forgot your password?" and "Resend the verification email" still need a passing token and fail closed, as built in slice 2a. GitHub and Google sign-in, the 2FA step, API tokens, MCP and the agents never meet Turnstile. Community ignores `turnstileToken` and loads no script. The CSP already allowed `challenges.cloudflare.com` on every Cloud page (ADR-181), so nothing changed there.
  - **Fixed on the way:** the reset and invite pages asked for 12 characters while the server asks for 10; they now show the server's number.
- Amended (0.9.10, the owner's decisions):
  - **No password suggestion of our own.** "Suggest a strong password" is removed from every page that sets a password, with `suggestPassword` and its word list: browsers and password managers already suggest and save strong passwords, and ours had about 40 bits (4 words from 1,024). The field keeps `autocomplete="new-password"`, so the browser's own suggestion is offered, the live checklist, the errors under the field and show/hide. The leaked-password error now ends "Pick a different one, or let your browser or password manager suggest one."
  - **"Forgot your password?" gets sign-in's fallback.** No token, or Cloudflare can't be asked: the request goes on, counted in two windows of the same size, 5 per address typed and 10 per visitor address in 15 minutes; past them, 429 `rate-limited` ("Too many requests without the human check"). The address typed is counted whether it has an account or not, so the answer never depends on the account: 202 with the same body, or the same 429. A token Cloudflare refuses is still a 400. The 3 emails an hour per account stay, silent as before. The dialog waits for the check as sign-in does (3 seconds), and its widget is quiet: a check that can't load says nothing, since the request goes anyway.
  - **The reset link is made and emailed after the answer**, so how long the answer takes doesn't tell whether an address has an account (an email server takes a while to accept a message; an unknown address had none to wait for). A failed send is logged, as before.
  - **The live leak check, confirmed and tightened:** the page sends only the first 5 characters of the password's SHA-1 (`leakCheck` in `web/src/lib/password.ts`; the password and the rest of the hash stay in the browser); the route allows 60 lookups a minute per visitor address (the address the proxy names, `WATCHLOG_CLIENT_IP_HEADER`); and **nothing about a lookup is logged**: the route's log level is `silent` (no request line, which held the prefix, and no warning when the list can't be reached), and `urlWithoutSecrets` masks the prefix in any other line that quotes the URL. Cloud's own proxy in front of the web container is set not to log that path either.

## ADR-176: Onboarding in Cloud: the wizard, a live checklist over SSE, troubleshooting, the live demo as the sample

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact)
- Context: SPEC §10.2 targets 3 minutes from signup to data; the design references are the six Cloud screens.
- Decision:
  - **The wizard:** Kubernetes or Docker → a name (prefilled) → one command with the token in it (Helm, kubectl manifest, docker run, Compose) → the live checklist → "Open dashboard" → an optional alert channel (Slack, Telegram, email prefilled with the user's verified email).
  - **The live checklist:** `GET /api/v1/clusters/:id/onboarding-status` as Server-Sent Events (JSON polling fallback), from data the backend already has: agent heartbeats (and how many nodes), the cluster agent (Kubernetes), the first metrics, eBPF on or why not (ADR-107), the service map's first edges. A step's detail is in plain words; nothing is invented while waiting.
  - **The kubectl manifest** is fetched with a separate install code (`wl_ic_`, 256 bits, SHA-256 at rest, one cluster, valid 24 hours, revoked with the cluster token), never the cluster token in a URL; the nginx vhost logs the path without the query string.
  - **Troubleshooting** after 2 minutes without a heartbeat (SPEC §10.3): the copy-paste diagnostics for the chosen platform, the common causes with fixes, and "Get help installing", which mails support with the cluster id.
  - **The sample:** "Look around a sample organisation" opens the read-only live demo (`demo.watchlog.io`) in a new tab. No demo data is copied into Cloud, so isolation has nothing to except.
  - **First-week checklist** on the overview: connect a channel, invite a teammate, connect an application, try MCP with your AI, and see your first explained problem. Each step is a funnel event, and the card hides once all are done or dismissed.
  - **Community:** the existing "Add cluster" flow gains the live checklist (the same endpoint), since it helps self-hosters too; signup, the sample link and the first-week card are Cloud only.
- Alternatives: a sample org inside Cloud fed with the demo's data (rejected: a second copy of the demo's metrics and an exception in the isolation suite); the token in the manifest URL as SPEC §10.2 first said (rejected: URLs end up in logs and shell history).
- Consequences: SPEC §10 is updated. The wizard's timings are measured in slice 9 on kind and Docker.
- As built (Cloud slice 3, 2026-11-13):
  - **The checklist** (`modules/onboarding/status.ts`), both editions, through `clusterForOrg`: measured first on the e2e stack, where node and Docker agents report `mode` `node`/`docker` and the cluster agent `mode: cluster`, `node: cluster-agent`, and eBPF as `enabled`, `unsupported` or `disabled` with a reason and a cause (ADR-107). The steps: agents seen in the last 3 minutes (nodes or hosts, the cluster agent apart); first metrics, `count(watchlog_node_cpu_count)` and `count(watchlog_container_memory_working_set_bytes)` in VictoriaMetrics, asked only once an agent has reported; eBPF done when every node or host agent has it, else `off` with the first agent's reason, cause and the service map's fix command; the map done at its first edge, counted with the map's own `buildGraph` over 10 minutes of flows, and `off` when no agent has eBPF (the map is then drawn from the topology). A step's state is `waiting`, `done` or `off`; `ready` (first metrics) makes "Open dashboard" primary; `complete` (nothing waiting) ends the stream.
  - **The stream:** the same route with `Accept: text/event-stream` (as the logs follow, ADR-167): `retry: 5000`, a `status` event when the checklist changes (polled every 3 s on the server), a ping every 15 s, `end` with `complete`, `gone` or `limit` (10 minutes; the page opens it again). The page falls back to the JSON every 5 s when the stream fails before its first event. Classified as an `org` route and a stream in the isolation suite.
  - **The kubectl manifest is the agent chart rendered at build time:** `scripts/render-install-manifest.sh` runs `helm template` once into `backend/assets/install-manifest.yaml` (committed; CI renders it again and fails on a difference; the backend image ships it), adds the `watchlog` Namespace with the privileged PodSecurity label and the namespace on every namespaced object, and leaves placeholders for the endpoint, the token, the image registry and tag. **The pod map's CA and certificate can't be pre-rendered:** the chart makes them with `genCA` at install time, and one rendered file would give every Cloud cluster the same private key. The backend makes a new ECDSA P-256 CA and service certificate for every download (`modules/onboarding/x509.ts`: the few DER structures of an X.509 v3 certificate written by hand on `node:crypto`, since the backend has no certificate library and may add none); OpenSSL, Node's `X509Certificate` and Go's `crypto/x509` (the agents' TLS) verify the chain and the service name. Applying the manifest again replaces the pair; both agents read the new one when their Secret volume updates. Rendering per request with `helm` (no helm binary in the image) and a Job that makes the certificate (agent changes) were the alternatives.
  - **Install codes:** `install_codes` (RLS, composite key to the cluster, deleted with its token): the code's SHA-256, and the token encrypted with AES-256-GCM under a key derived from the code (HKDF-SHA-256 with the cluster id), so the database alone can't give the token back; the row id is the associated data. Issued with the cluster in Cloud (Kubernetes only), and with each new token; issuing or revoking a token deletes the cluster's codes (a rotation); a cluster's expired codes go when a new one is made. `GET /install.yaml?code=` is Cloud-only, at the root of the ingest address, looked up through `systemDb` (allow-listed), answers the YAML with `no-store`, and 404 for an unknown, expired or rotated code. Every request log line masks `code=` values (`requestWithoutCodes`; OAuth's code too).
  - **Install commands:** Community's answer is 0.5.0's (Helm or `docker run`). Cloud adds `kubectl` and `installCodeExpiresAt` for Kubernetes and `compose` (the `docker run` command as a Compose service) for Docker. The address is `WATCHLOG_INGEST_URL` (documented now; it existed). A `kubectl` install reports the release `watchlog/watchlog-agent` like Helm's, so an eBPF fix offers `helm upgrade`; such installs re-apply the manifest instead (left as is).
  - **The wizard** (`/onboarding`, Cloud, outside the app shell): after `Choose.dc.html` and `Install.dc.html`. The name is prefilled from the org's slug (`<slug>-prod` or `<slug>-hosts`, `my-cluster` without one). The cluster id goes into the URL; the token is shown once, so a reload offers "Get a new command" (a new token; the earlier one keeps working). Sign-up goes to the wizard, and so does the overview of a Cloud org with no cluster (for Owners and Admins), which covers the OAuth sign-up landing on `/` without a backend change. The alert step appears with the first metrics and reuses Settings' channel cards (Slack, Telegram) and the email form, prefilled with the verified address. Troubleshooting opens after 2 minutes on the page without a heartbeat; "Get help installing" is a `mailto:` to `WATCHLOG_SUPPORT_EMAIL` with the cluster id; the sample link opens `WATCHLOG_SAMPLE_URL` (default `https://demo.watchlog.io`) in a new tab. `GET /auth/config` gives both.
  - **Community's Add cluster:** the checklist under the install command, nothing else.
  - **The first-week card** (Cloud): `GET /onboarding/first-week` reads each step from the org's rows: a channel exists; a second member or an invite; an application monitored; an MCP call; an alert with a cause. Cloud Free's invite step says Pro is needed and links to `/settings?tab=billing` (Plan & billing comes in slices 4–5). `onboarding_states` (per user and org) keeps the dismissal and which steps were reported. The steps differ from `Dashboard.dc.html`'s (it has "Install the agent" and no "explained problem"): the ADR's five are built.
  - **The funnel:** server-side `cluster_created`, the first heartbeat and first metrics (from the checklist, once per cluster and process, for clusters made in the last day), the first-week steps (once per user) and the dismissal; the page sends `install_command_copied`, `onboarding_dashboard_opened`, `onboarding_sample_opened`, `onboarding_help_opened` and `onboarding_troubleshooting_shown` through a Cloud-only `POST /api/v1/funnel` that accepts only those names. All go through `recordFunnelEvent`, which logs until slice 6.
  - **Measured on kind and Docker** (slice 3's quick look; the backend on the Mac in Cloud mode, images already on the nodes, the command run as soon as the cluster was made): kind (3 nodes, Helm) agent and cluster agent +2.5 s, eBPF +2.5 s, first metrics +32 s, service map +47 s; Docker (`docker run`) agent and eBPF +1.5 s, first metrics +31 s, service map +31 s. The first metrics wait for the agents' first remote write. Slice 9 times the whole flow from the landing page.
  - **No region** on any page (the screens' "Hosted in the EU").

- As built (Cloud slice 9d, 2026-11-14; activation timed end to end, SPEC §13): the Cloud kit, the server kit (the site with Cloud on) and the waitlist in a throwaway VM behind its host nginx, a browser (Chrome, 1280 px) driven by a script with stated human pauses: 5 s to read a page, 3 s per field typed, 2 s per click, 5 s to switch to the email or the terminal. The path: the landing → "Start free" → the sign-up page (invite mode: "opening in waves") → the invite link from the wave's email (issued through the admin panel) → the password → the wizard → the type and the name → the install command copied → run in the VM → the live checklist → "Open dashboard" → the overview with its first chart point. A brand-new one-node k3d cluster (the kubectl command) and the VM's Docker (the `docker run`, twice, each a new org and a new agent state):

  | Run              | Sign-up (landing → wizard) | Wizard → checklist ready | Wizard → first data | Landing → first data |
  | ---------------- | -------------------------- | ------------------------ | ------------------- | -------------------- |
  | Kubernetes (k3d) | 18 s                       | 29 s                     | 92 s                | 110 s                |
  | Docker, 1        | 17 s                       | 26 s                     | 44 s                | 60 s                 |
  | Docker, 2        | 16 s                       | 26 s                     | 89 s                | 105 s                |

  All within the targets (sign-up ≤ 60 s, wizard to data ≤ 3 min, landing to data ≤ 5 min). The checklist is ready (agent connected, first metrics, eBPF, the map) 8 to 9 s after the command; most of what follows is the overview's charts: they end at the last whole step (60 s for the hour shown), so their first point comes 15 to 75 s after the first metrics, while the counts, nodes and hosts above them show at once (the script reloaded the page every 15 s, so a first point may have come up to 15 s sooner). Test-only differences, which a real run doesn't have: the agent images were already on the node and the host (a real pull adds seconds), the VM resolved `ingest.watchlog.io` itself and the agents were given the test certificate's CA.

## ADR-177: Plans and entitlements: what each plan allows, how limits answer, two retention tiers

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact; uses ADR-027's 402)
- Context: SPEC §3.2 sets the plans; the product must enforce them without knowing about Stripe.
- Decision:
  - **Entitlements:** one row per org (`plan`, `clusters`, `nodes`, `users`, `retention_days`, `pro_features`, `beta_until`, `source`: `beta`, `billing` or `staff`), written only through the internal API by the billing service or staff. The product reads it, cached for 60 seconds. Community has no row and no limits.
  - **Defaults:** Free 1 cluster or Docker fleet, 5 nodes, 3 days, 1 user; Pro unlimited clusters and nodes, 30 days, 10 users.
  - **Limits:**
    - A cluster over the plan: `POST /clusters` answers 409 `urn:watchlog:problem:plan-limit`.
    - A node over the plan: ingest answers **402** for an agent instance the org hasn't seen in the last 24 hours, never for one already sending (ADR-027).
    - A user over the plan: invites answer 409 `plan-limit`.
    - The UI shows a plain banner with the count and the way out, and the Owners get one email per limit and day.
  - **Downgrade:** data is never deleted before its retention runs out. Nodes and clusters already sending keep sending for 14 days; then the nodes beyond the plan, newest first, get 402. The banner counts the days.
  - **Usage:** a job records each org's distinct sending nodes and Docker hosts every hour in `usage_hourly`; an internal API returns the hourly counts and the 95th percentile for a period (the bill, SPEC §3.3).
  - **Retention tiers:** two VictoriaMetrics instances, `vm-3d` and `vm-30d` (SPEC §5.4). Ingest writes to the org's current tier. After a plan change, queries read both for the old tier's retention and merge series by their labels, preferring the current tier's points. The cost per node of each tier is measured in slice 9 and recorded here.
  - **Pro features:** `pro_features` gates only what is built. In 0.6.0 that is nothing beyond the limits; Phase 6 features check it when they arrive.
- Alternatives: 402 for every write over the limit (rejected: an autoscaling spike would blind a paying team); one VictoriaMetrics with per-series retention (rejected: VictoriaMetrics' single-node version has one retention per instance).
- Consequences: Community is untouched (no row, no checks). SPEC §3.2, §3.3 and §5.4 note the details.
- As built (Cloud slice 4, 2026-11-13):
  - **The table:** `entitlements` gains `clusters`, `nodes`, `users` (NULL is unlimited), `retention_days`, `pro_features`, `beta_until`, `grace_until`, `previous_retention_days` and `retention_changed_at` (migration `1795000000000_cloud-entitlements`, which fills the plans' defaults into the rows signup made). Signup now writes Free's limits. An org without a row (made by first-run setup in Cloud, or by hand) reads as Free's defaults: a missing row never means unlimited. Enterprise defaults to unlimited with 30 days (the 30-day tier); staff set its contract's numbers. New tenant tables, all under RLS: `usage_hourly`, `plan_limit_hits` (a limit met, once per subject and day) and `plan_limit_emails` (the day's email, claimed).
  - **The cache:** `EntitlementsService`, 60 seconds per org, on `systemDb`: ingest and the metrics tiers read it outside a request's org (ADR-174's allow-list). A write through the internal API invalidates it at once in that process; another replica sees it within 60 seconds.
  - **The internal API** is its own Fastify app on its own listener, `WATCHLOG_INTERNAL_HOST:WATCHLOG_INTERNAL_PORT` (default `HOST`:4082), off without `WATCHLOG_INTERNAL_TOKEN` (at least 32 characters; Cloud only, like `_PREVIOUS`). The public listener has no `/internal` routes (404, as in Community). Every request, unknown paths included, needs `Authorization: Bearer <token>`: SHA-256 of the given value against both the token and the previous one with `timingSafeEqual`, both compared on every call. Routes: `GET` and `PUT /internal/orgs/:id/entitlements` and `GET /internal/orgs/:id/usage?from=&to=` (shapes in the slice notes). `PUT` replaces the entitlements: `plan` and `source` (`beta`, `billing`, `staff`) are required, each limit not given takes the plan's default, `betaUntil` not given clears it, and `orgs.plan` follows. Unknown org: 404.
  - **409:** `POST /clusters` over `clusters` and `POST /users/invites` over `users` (members plus open invites) answer `urn:watchlog:problem:plan-limit` with `code`, `limit` (`clusters`, `users`) and `max`; `ProblemSchema` gained the two optional fields. The pages show their own words for each limit, with the way out (Settings › Plan & billing).
  - **402:** an agent instance is the cluster and its `X-WatchLog-Agent` (the hostname, which heartbeats record as `agent_instances.node`). The cluster-agent, integrations collectors (`integrations…`) and the logs and integrations endpoints are never checked. Each org's set of instances seen in 24 hours is loaded on its first request and refreshed every 60 seconds in the background while the stale set answers, so a write never waits for PostgreSQL. **Measured: 218 ns per check (200,000 checks, one PostgreSQL read).** A new instance is admitted while the set has room (and added at once); otherwise 402, recorded once an hour per instance. 402 is not an ingest error (`isIngestError`): it would read as "data delayed" for the nodes still sending and cost a write per refusal. The agent already drops a 402 batch (ADR-022).
  - **Downgrade:** a lower node or cluster limit starts `grace_until` = now + 14 days (a second lowering keeps the running grace; a raise ends it). During it every instance seen in 24 hours keeps sending and only new ones beyond the plan get 402; after it, the oldest instances up to the limit (by `agent_instances.created_at`) keep sending and the newest get 402. Clusters over the plan keep sending after the grace (the decision names nodes only); the banner counts them during the grace. Data stays until its tier's retention ends.
  - **Usage:** the alert worker's `usage` task, every 5 minutes: on `systemDb`, each org's instances with `last_seen_at` in the current hour, split into `nodes` (mode `node`) and `docker_hosts` (mode `docker`), never the cluster-agent; each org's row is upserted inside `withOrg`, keeping the higher count (the count only grows within an hour, since an agent that stopped keeps its last time). Measured first on the e2e data: one `agent_instances` row per cluster and node, its `last_seen_at` moved every 15 seconds, no history. An hour without a row (no agent, or the worker down) counts as 0. The 95th percentile is by nearest rank over every hour of the period: 10 nodes for 696 hours and 40 for 24 is 10. The plan page's period starts at the month or the org's creation, whichever is later.
  - **Emails:** the worker's `plan-limit-emails` task, every 5 minutes: each org and limit with hits today (UTC) and no email yet claims its `plan_limit_emails` row, then writes to every Owner through the email server the alert channels use; without one it waits, and a failed send releases the claim.
  - **Retention tiers:** `VICTORIAMETRICS_URL_3D` and `VICTORIAMETRICS_URL_30D` (named after `VICTORIAMETRICS_URL`; Cloud only; both or neither). Unset, the one `VICTORIAMETRICS_URL` is used as before. `TieredVictoriaClient` extends the query client, so it still takes only a `ClusterScope`; it maps the cluster to its org (cached) and the org's retention to a tier (3 days or less: `3d`, else `30d`). Writes go to the current tier. While `now` < `retention_changed_at` + `previous_retention_days`, `query` and `queryRange` ask both tiers and merge series by their full label set: the current tier's point wins where it has a value, the old tier's fills the rest. If the old tier fails, the current tier's answer is returned (logged). Known edge: a rate over a window that spans the switch is partial in the new tier for one window (at most 5 minutes), and another replica may write to the old tier for up to the cache's 60 seconds; the merged read covers both. Tested against two real VictoriaMetrics 1.155 containers (scenario 12, `test/entitlements-tiers.test.ts`, run with `WATCHLOG_TEST_VM_3D_URL` and `_30D_URL`).
  - **Pages:** the plan strip (Dashboard.dc.html) at the foot of the sidebar from 1024 px and at the top of the overview below it; the over-limit and downgrade banners over every page; Settings › Plan & billing with the beta notice, the plan's four meters (the nodes' 95th percentile this period), the Pro card with "coming to Pro" for the Phase 6 features (ADR-173), the estimate, how nodes are counted, and invoices "available when billing starts". Starting Pro (the beta switch) and Stripe come with the billing service (slice 5). Community: none of it (no `GET /plan`, no tab).
  - **Real check:** a Cloud backend and worker on a scratch database: heartbeats for 5 nodes answered 204, the 6th and 7th 402; a second cluster 409; the internal listener 401 without the token and the public one 404; `PUT` Pro, 8 nodes, `PUT` Free: all 8 kept sending, a 9th got 402, the banner said 14 days.
- As built (Cloud slice 9b, 2026-11-14; the load test: `deploy/test/load` against the Cloud kit in a throwaway VM with 4 CPUs, only the Cloud kit running, the generator in the same VM):
  - **The load:** 200 orgs signed up through the public API (150 Free with 469 nodes, 50 Pro (beta, through the internal API) with 531), 172 Kubernetes clusters and 78 Docker fleets (359 hosts), so 1,000 nodes and Docker hosts plus 172 cluster-agents. Each sends what a real agent sends: a remote_write every 15 seconds with the series of a real node (two Kubernetes nodes, two Docker hosts and a cluster-agent recorded from real agents; about 1,050 series and 24 to 29 KB of snappy per write on average), a heartbeat with each, and an objects snapshot every 10 minutes; each org reads its overview and a chart every 5 minutes. A 10-minute ramp, then 31 minutes held.
  - **Answers in the hold:** 147,069 writes and 147,068 heartbeats, all 204 (no 402, 429 or 5xx; no Free org was over its plan); writes p50 12 ms, p95 37 ms, p99 105 ms; heartbeats p50 2 ms, p95 14 ms; objects p95 40 ms; chart reads p95 70 ms; the overview p50 315 ms, p95 1.0 s.
  - **Cost of each tier, per node:** both tiers take the same per node, about 70 samples a second (6 million a day) and 1.8 MiB of VictoriaMetrics memory; they differ only in how long they keep it. Stored at 2.5 bytes a sample (measured on the real agents' data in the same VM; the generator's noisier values stored at 7.5), that is about 15 MB a day per node: **about 45 MB per Free node (3 days) and 450 MB per Pro node (30 days)**. Disk, not CPU or memory, fills first.
- As built (Cloud slice 9c, 2026-11-14; security review SR-3, no limit on series):
  - **A per-org active-series cap at ingest.** The remote_write reader hashes each series' labels while it validates (ADR-026), and a HyperLogLog sketch per org (4,096 registers, about 1.6 % error, 8 KB) counts the distinct series of the last one to two hours (two windows of an hour). The cap: the plan's node limit × 5,000 (Free: 25,000; a real node sends about 1,000 to 1,500 series), or, for a plan without one (Pro), the node and Docker agents seen in the window plus 10, × 5,000, at most 300,000; staff give a larger org a node count in its entitlements. Below the cap every write passes; at it, a write passes only if none of its series would raise the sketch (series already counted keep flowing), and one with new series gets **402** `plan-limit` with `limit: series`: 402, not 429, because waiting doesn't help and the agent drops a 402 batch instead of replaying it (ADR-022), as for a node over the plan. Logged once an hour per org; no banner (legitimate orgs stay far below). **Measured: the check 5 µs per write; the hashes 0.1 to 0.2 ms on a 2.5 ms read of a 1,050-series write.** In memory, per backend process. Community: no gate, no hashing.
  - **VictoriaMetrics' own limits** in the Cloud kit, from slice 9b's memory per series: `-storage.maxHourlySeries` and `-storage.maxDailySeries` per tier, `-maxLabelsPerTimeseries=40`, `-maxLabelValueLen=4096`, and per query `-search.maxUniqueTimeseries`, `-search.maxMemoryPerQuery` and `-search.maxQueryDuration`.
- Amended by ADR-215 (0.9.3): Pro's amounts are ADR-215's ($3 per node or server a month, $15 minimum covering the first five; annual $30 per node a year, at least five). The limits and the rules here are unchanged.
- Amended (0.9.6, a bug on WatchLog Cloud): **a plan change takes the new plan's limits.** The admin form filled in the limits an org had and sent them with the new plan, so an org staff moved from Free to Pro kept 1 cluster, 5 nodes, 1 user and 3 days of data (which also left What changed with 3 days of history). The staff route now drops a limit sent with a plan change when it equals the old plan's default (it was never a number of the org's own); any other number is kept, and without a plan change every limit sent is taken as it is. An explicit "unlimited" (null) stays null: validation used to turn it into 0. The entitlement view says which limits are the org's own (`custom`), and the admin form fills in only those. A migration repairs the rows already written (staff-set Pro or Enterprise with all four of Free's defaults). Billing's writes never carried limits and were always right.

## ADR-178: Billing is a separate service behind an interface, built on Stripe's test mode, live switch off

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact)
- Context: SPEC §3.3 chose Stripe (Checkout, Billing, Customer Portal, usage reported daily). Billing code stays out of this repository (SPEC §3.4). There's no payment entity yet.
- Decision:
  - **A small TypeScript service** in the private Cloud repository, with the `stripe` package, its own PostgreSQL schema `billing` and role (Stripe customer and subscription ids, processed webhook event ids, meter reports sent; never card data), and a `BillingProvider` interface so Stripe can be replaced.
  - **Prices** (SPEC §3.3, its open choice decided here): monthly Pro is a metered, graduated price: the first 10 nodes are a flat $10, then $1 per node. That is the $10 minimum with no separate fee. Annual Pro is a committed node count at $10 per node a year (2 months free), minimum 10 nodes, with nodes above the commitment billed monthly at the metered price.
  - **Usage:** once a day the service reads the org's 95th percentile so far in the period from the product's internal usage API and sends it as a meter event to a meter that aggregates with `last`. The period's last report is the period's p95. Reports are idempotent per org and day.
  - **Webhooks:** the signature is verified (`stripe.webhooks.constructEvent`, 5-minute tolerance), each event id is processed once (insert-or-skip in the same transaction as its effect), and handlers converge on Stripe's current state rather than trusting event order. They write entitlements through the product's internal API.
  - **Dunning:** Stripe's retries plus WatchLog's own emails. After 14 days unpaid, the org moves to Free (data kept, ADR-177).
  - **The live switch:** `BILLING_LIVE=false` by default. While false, the service refuses `sk_live_` and `rk_live_` keys and the product offers "Pro free during beta" instead of Checkout. With no test keys, everything runs against `stripe-mock`.
  - **The internal API** (product ↔ billing) listens only on the Compose network, authenticated by a shared `WATCHLOG_INTERNAL_TOKEN`, compared in constant time and rotatable with a previous value.
  - **Card data never reaches our servers:** Checkout and the Customer Portal are Stripe's pages.
- Alternatives: billing inside the backend (rejected: SPEC §3.4); a reseller (Paddle, Lemon Squeezy) (kept possible by the interface; the owner and a lawyer decide with the entity).
- Consequences: tests run on `stripe-mock` in CI and against Stripe's test mode when test keys exist. Switching billing on is a config change plus the 14 days' notice.
- As built (Cloud slice 5, 2026-11-13):
  - **Storage:** the service keeps its state in SQLite through Node's built-in `node:sqlite`, on its own volume, not in a PostgreSQL schema `billing`: a PostgreSQL client would have been a new dependency for the service, and the billing state is small (customer and subscription ids per org, webhook event ids, meter reports, dunning, the beta, the entitlements to push). Never card data. The Cloud kit backs it up with the rest.
  - **The service** is TypeScript on Node 24 and Fastify with one new dependency, `stripe` (exact version). `BillingProvider` has the Stripe implementation; tests run on `stripe-mock`. Its API for the product (`GET /orgs/:id`, `POST /orgs/:id/beta`, `/checkout`, `/portal`) takes the same `WATCHLOG_INTERNAL_TOKEN` (and `_PREVIOUS`) as the product's internal API, compared in constant time; `POST /webhooks/stripe` is the only path the public proxy routes.
  - **The live switch:** with `BILLING_LIVE=false` (the default) the service won't start with a `sk_live_` or `rk_live_` key and says why without printing it; Checkout answers `409 billing-not-live`; the beta's 14-day notice is built but not scheduled. With it true, the beta answers `409 billing-live`. Test keys with `BILLING_LIVE=true` are Stripe's test mode.
  - **Webhooks:** `constructEvent` with a 5-minute tolerance; the event id is inserted in the same SQLite transaction as everything the event changes, and a failure answers 500 with nothing recorded, so Stripe retries. Handlers read the subscription and invoice the event names from Stripe at that moment and never use the payload's state, so a duplicate does nothing and an older event delivered late converges on Stripe's current state (scenario 13). The entitlements each org should have are written in that transaction and pushed to the internal API after it, retried every minute until they land; the `PUT` replaces the row, so repeating it is harmless. Webhooks, jobs and the product's calls run one at a time; no transaction waits on the network.
  - **What an org gets:** Pro (`source: billing`) while a subscription is active, trialing, past due or unpaid and dunning hasn't run out; Pro (`source: beta`) during the beta; Free (`source: billing`) otherwise. A paid subscription ends the beta.
  - **Prices:** monthly is one metered, graduated price (0–10 nodes a flat $10, then $1). Annual is a licensed price, $10 per node a year, quantity the committed count (at least 10); nodes above it go on a second, monthly metered subscription the service creates after the annual Checkout with the same payment method, because one Stripe subscription bills at one interval. Both meters aggregate with `last`. Price ids and meter event names come from the environment.
  - **Meters:** hourly, at most one report per org and UTC day (a local row keyed by org and day, and the Stripe identifier `wl-<org>-<day>`): monthly sends the p95 from the period's start to now; annual sends the p95 above the commitment. Known edge: up to a day at the period's end can miss the last report.
  - **Dunning:** at `invoice.payment_failed`, if the invoice is still open when read, the org's Owners get one email per invoice. An invoice unpaid 14 days after its first failure moves the org to Free (the product's own 14-day node grace follows, ADR-177); paying later brings Pro back. The internal API gains `GET /internal/orgs/:id/owners` for these emails.
  - **The product:** `WATCHLOG_BILLING_URL` (Cloud only, needs `WATCHLOG_INTERNAL_TOKEN`). `GET /api/v1/plan/billing` gives every member the state (`available: false` when no billing service is set or it can't be reached); `POST /api/v1/plan/beta`, `/plan/checkout` (`{interval, nodes?}`) and `/plan/portal` are Owner-only, act on the session's org only, pass the billing service's refusals on with their code, and answer 503 `billing-unavailable` otherwise. Checkout and portal URLs are passed on only if they're `https://`. All are classified `cloud` in the isolation suite; Community answers 404.
  - **The page:** the Pro card has the monthly/annual toggle and its estimate (annual: $10 a node a year, at least 10, "saves" two months), "Start Pro, free during beta" while billing is off (Upgrade and Manage billing once it's live), locked with the reason for Admins and Viewers, a warning when a payment failed, and "Invoices and payment method — available when billing starts". The plan strip says "free during beta" next to the beta's Pro.
- Amended by ADR-215 (0.9.3): the amounts only. Monthly is the first 5 nodes a flat $15, then $3 per node; annual is $30 per node a year for at least 5 nodes, with nodes above it at $3 a month. Everything else here stands.

## ADR-179: Lifecycle emails, the funnel and the Cloud admin, with an audited support mode

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact)
- Context: SPEC §10.4 wants funnel events from day one and an admin page; staff sometimes need to see a customer's org to help, and customers need to know when that happened.
- Decision:
  - **Funnel events** (Cloud): `funnel_events` (org, user, event, props, time), written server-side where the event happens, plus `POST /api/v1/funnel` for the few client-side ones (an allow-listed set: `install_command_copied`, `sample_opened`, `dashboard_first_view`). SPEC §10.4's events plus `email_verified`, `second_cluster_added`, `teammate_invited`, `application_connected`, `mcp_first_call`, `pro_started`.
  - **Lifecycle emails** (Cloud): plain text from the founder's address, through the existing SMTP setup, each with a one-click unsubscribe (a signed token, `List-Unsubscribe` and `List-Unsubscribe-Post`). They are welcome; no data after 1 hour; the first alert explained; day 3 tips; near a Free limit; and the beta-to-billing notice. They are sent by a job in the alert worker, at most one lifecycle email a day per user, and recorded so none is sent twice.
  - **The Cloud admin:** the product exposes an internal admin API (orgs, usage, plans and entitlements, funnel by week, support sessions), reachable only on the Compose network with `WATCHLOG_INTERNAL_TOKEN` and the staff member's identity. The waitlist's admin panel (already behind its own sign-in with TOTP) grows into the Cloud admin and calls it.
  - **Support mode:** a staff member opens a support session for one org with a reason. It is read-only, lasts at most 1 hour, and is recorded in `support_sessions` and the org's audit events. The org's Owners see each session (who, when, why, what was opened) in Settings › Security and get an email when one starts. API and cluster tokens record "accessed by WatchLog staff" when read in support mode.
- Alternatives: a third-party product-analytics tool (rejected: sends user data to another processor); staff signing in as the user (rejected: no audit trail, and it can write).
- Consequences: the waitlist admin panel and the Cloud admin share one sign-in. Subprocessors stay minimal (Stripe, Cloudflare, the email provider, the backup storage).
- As built (Cloud slice 6a, 2026-11-13; the funnel, the lifecycle emails, the internal admin API and support mode; the Cloud admin's pages are slice 6c):
  - **Funnel:** `funnel_events` (migration `1795100000000_cloud-funnel-support`, RLS) with `once_key`: `''` once per org, `user:<id>` once per user, `cluster:<id>` once per cluster, NULL for events that repeat; a partial unique index on `(org_id, name, once_key)` is the rule (insert, `ON CONFLICT DO NOTHING`), across processes and replicas. `FunnelRecorder` writes each event inside `withOrg` on the request path's pool, so RLS holds for it; it keeps a set of one-time events it already wrote only to keep ingest's hot path from asking again. Recording never fails a request, and nothing is recorded in support mode. Where each fires: `signup_completed`, `email_verified` (accounts), `cluster_created` and `second_cluster_added` (`POST /clusters`), `agent_first_heartbeat` and `first_metrics_received` (ingest's heartbeat and remote write, once per cluster; the checklist's in-memory version is gone), `alert_channel_connected` (a channel made, a test sent, a Telegram chat connected in the worker), `first_alert_sent` (the worker's delivery, the first notification sent), `teammate_invited`, `application_connected`, `mcp_first_call` (the MCP server), `pro_started` (the beta button, and the first `PUT` with Pro from billing or staff), `day7_active` (a daily worker task: first heartbeat 7 or more days ago and one in the last day, once per cluster). `POST /api/v1/funnel` keeps an allow-list: `install_command_copied`, `sample_opened`, `dashboard_first_view` (the overview with data), and the wizard's `onboarding_dashboard_opened`, `onboarding_help_opened`, `onboarding_troubleshooting_shown`; `onboarding_sample_opened` became `sample_opened` (never released).
  - **Lifecycle emails:** a worker task every 10 minutes (`modules/lifecycle/job.ts`): Owners listed across orgs on `systemDb`, each email's record (`lifecycle_emails`, key user and kind) claimed inside `withOrg` before sending and released if the send fails. Sender and Reply-To `WATCHLOG_LIFECYCLE_FROM` (unset: none sent), through the email server the alert channels use. **Who:** Owners with a verified address (an unverified one could be anyone's), accounts under 30 days old, about their first org; never after an unsubscribe. **When, one at most a day:** welcome (first 2 days), the first alert explained (within 3 days of the org's first notification), no data after an hour (first week, linking the install page, which shows the checks after 2 minutes), near the Free node limit (one node from it), the day-3 tips (days 3 to 10, with data). Subjects: "Welcome to WatchLog", "Need help installing WatchLog?", "Your first WatchLog alert, explained", "Three things to try in WatchLog", "<org> is close to the Free node limit", "WatchLog Pro: billing starts in 14 days". **The beta notice** is sent only when billing asks (`POST /internal/orgs/:id/beta-notice {billingStartsAt}` → `beta_notices`), to every Owner of an org still on the beta, once; it is a service notice, so neither the daily limit nor the unsubscribe applies and it has no unsubscribe link. The billing service's own `sendBetaNotices` (slice 5) must call this route instead of mailing, so only one goes out (left for slice 7; both are off until `BILLING_LIVE=true`). **Unsubscribe:** `<public URL>/api/v1/email/unsubscribe?token=<user id>.<HMAC-SHA-256, 18 bytes, key HKDF'd from WATCHLOG_SECRET_KEY>`, in the text and in `List-Unsubscribe` with `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). GET shows one button (link scanners change nothing); POST, from that button or a mail client, sets `users.lifecycle_unsubscribed_at`. A rotated secret key turns old links into "this link does not work" (reply to unsubscribe).
  - **The internal admin API** is on slice 4's internal listener (`modules/internal/admin.ts`): every `/internal/admin/*` request needs the internal token **and** `X-WatchLog-Staff: <email>` (400 without a valid address). The Cloud admin sets that header from its own signed-in admin (its TOTP sign-in), never from user input; the product trusts it because only a holder of the internal token on the Compose network can send it. The address is written into every staff write's audit event (`actor_name` "WatchLog staff (<email>)", `actor_id` null) and every support session. Reads: orgs (search by name, slug, member email or id; status filter; plan, source, status, created, clusters, members, nodes now = node and Docker agents seen in 3 minutes, last data), one org (row, entitlements, members with emails, verified, 2FA and last activity, clusters), members, usage (default the last 30 days), entitlements, and the funnel by signup week (orgs whose first `signup_completed` fell in the week, how many reached each step since, and the conversion from the step before). Writes: entitlements with `source: staff` (any other `source` in the body is dropped), suspend and unsuspend with a reason. Each write is in the org's audit events (`staff_entitlements_set`, `staff_org_suspended`, `staff_org_unsuspended`). **Suspended** (`orgs.suspended_at`): ingest answers 402 `urn:watchlog:problem:org-suspended` (cached like the entitlements, 60 s on other replicas); sign-in and reads still work; slice 6b's inactive-org suspension uses the same column.
  - **Support mode, the mechanism:** `POST /internal/admin/orgs/:id/support-sessions {reason, minutes ≤ 60}` writes `support_sessions` (staff email, reason, `expires_at` ≤ start + 1 hour, also a database CHECK), the audit event, and emails the Owners; it answers a one-time link `<public URL>/api/v1/support/enter?code=wl_sc_…` (256 bits, SHA-256 at rest, 2 minutes, one use; the request log masks `code=`). The Cloud admin opens it in a browser: the backend trades the code for a `wl_support` cookie (HttpOnly, Secure, SameSite=Strict, until the session ends; its value stored as SHA-256) and redirects to `/`. No user, password or session of the customer's is involved, and the staff member's own session in the same browser is ignored while the cookie is there. **Why it can't write, three layers:** (1) a hook refuses every request that isn't GET/HEAD/OPTIONS with 403 `support-read-only`, before authentication runs, except the chart queries POSTed for their body and `DELETE /api/v1/support/session` (leave); GETs with side effects are refused too (the demo's list, container logs, the account's own pages); (2) the support user is a viewer of that one org, so every role guard refuses changes; (3) the request's database scope is read-only: the org-scoped pool sets `default_transaction_read_only = on` with the org on each checkout for that request (one round trip, reset to off for every other checkout), so PostgreSQL refuses any INSERT, UPDATE or DELETE such a request tries, even through a guard nobody wrote. The isolation suite calls every route with a support cookie: each change is 403 with either org's ids and neither org's rows change; each read with the other org's ids is 404 or 403; each of its own reads answers without a 5xx (which caught three GETs that wrote: the alert rules' defaults and the first-week card now skip their write in a read-only scope; logs are refused). **What it records** (on the owner's connection, since the request itself can't write): each API path it opened, once with a count (the requests every page makes on load are left out), shown to the Owners; tokens read: a cluster's page (its token prefixes) and the Users page or a token's page (the org's API tokens) add `support_tokens_accessed` to the audit events and a `staff_access` event to each API token's history ("Accessed by WatchLog staff in a support session"). **Ends** at its hour, when staff leave (`DELETE /api/v1/support/session`, also the sidebar's Sign out) or by `DELETE /internal/admin/support-sessions/:id`; each end is audited.
  - **Owners' view:** `GET /api/v1/support-sessions` (Owners) and Settings › Security's "WatchLog staff access": who, when, why, state (in progress, ended, link not used) and what it opened. The dashboard shows a banner over every page while in support mode (`GET /api/v1/support/current`): whose org, who, why, until when, "nothing can be changed", and "Leave support mode"; the first-week card is hidden and nothing reaches the funnel.
- As built (Cloud slice 6c, 2026-11-14; the Cloud admin's pages and the routes they added):
  - **The pages** are in the waitlist's admin panel (outside this repository, behind its own sign-in with TOTP), as ADR-179 decided: orgs (search, plan and its source, status, created, nodes now, last data, deletion records), one org (30 days of usage with the p95 and peak, entitlements, suspend and unsuspend, members, clusters, support sessions), the funnel by week, support sessions across orgs, and invite waves (ADR-173 "As built"). They call the internal admin API server-side only.
  - **Staff identity:** each panel admin sets a staff email once; the panel sends it in `X-WatchLog-Staff` with every call and never takes it from a form. An admin without one sees the Cloud pages ask for it first, so no call goes out unnamed.
  - **Entitlements from the panel** always reach the product as `source: staff` (the panel sends none; the route drops any). The panel asks for a note for the audit with each change; an empty limit means the plan's default and "unlimited" removes it, since the `PUT` is a replacement (slice 4).
  - **Opening a support session from the panel:** the form posts in a new tab, the panel asks for the session and answers that tab with a redirect to the one-time link, so the link is never shown, stored or logged by the panel. The org page's CSP allows `form-action` to Cloud's own origin for this redirect, and the panel redirects only to that origin.
  - **New internal admin routes** (each in `INTERNAL_ROUTES`, Community 404): `GET /internal/admin/support-sessions?limit=` (across orgs, with `orgId` and `orgName`), `GET /internal/admin/deletions?limit=` (the `org_deletions` records: org id and name, asked, deleted, clusters, accounts deleted, series), and the org answer gains `suspensionKind` (`staff`|`inactive`; null when active), `inactiveWarnedAt`, `deletionRequestedAt` and `deletionDueAt`. The invite-wave routes are in ADR-173's "As built".
  - **Fix on the way:** Cloud's account problems carried the title "Bad Request" for every 4xx; they now carry their status's reason phrase (a 403 is "Forbidden").
- As built (Cloud slice 9c, 2026-11-14; the security review's SR-4, SR-5):
  - **One internal token per caller** (SR-5): `/internal/admin/*` accepts only `WATCHLOG_INTERNAL_ADMIN_TOKEN` (and `_PREVIOUS`), the Cloud admin's, and nothing else accepts it; every other internal route accepts only `WATCHLOG_INTERNAL_TOKEN`, the billing service's. The two must differ; without the admin token the admin API is off. A leak from billing (which parses webhooks from the internet) no longer reaches support sessions. `WATCHLOG_STAFF_EMAILS` (optional) lists the addresses `X-WatchLog-Staff` may name (403 otherwise); the panel keeps staff emails unique among its admins.
  - **The Cloud admin needs 2FA** (SR-4): in the panel, every Cloud page answers 403 "Turn on 2FA" for an admin without TOTP and calls nothing. Wrong codes count on their own per admin (a right password no longer resets them); wrong passwords count per username and address, so a stranger can't lock an admin out, and the account locks only after 50 in a row. The panel believes `CF-Connecting-IP` only from Cloudflare's ranges, set by the host's nginx, as the Cloud vhosts do.
- Amended (0.9.9, 2026-11-19; the panel's Users page, its sessions, and the end of the waitlist's pages):
  - **Two read-only internal admin routes** (`modules/internal/admin-users.ts`; in `INTERNAL_ROUTES`, 404 in Community, never on the public listener, the admin token and `X-WatchLog-Staff` as for the others):
    - `GET /internal/admin/users`: one row per user: email, name, sign-up date, how they signed up (password, GitHub, Google), email verified, 2FA on, their orgs with role, plan and the plan's source, nodes and servers now, the first agent's date, the last data, the last sign-in. `q` searches email, name and org; filters `plan`, `agent` (connected or not), `signedUpDays` (7 or 30), `inactiveDays` (14); `sort` by any column with `dir`; `limit` (200 at most) and `offset`. The answer carries the count that matched and the totals over everyone: users, verified, with an agent connected, on Pro, new this week.
    - `GET /internal/admin/users/:id`: the same facts, the ways to sign in, and each org's funnel steps with their dates.
    - Neither selects a password hash, a TOTP secret, a recovery code, a token or a session; a test reads the answers for them.
  - **`users.last_sign_in_at`** (migration `1796800000000_last-sign-in`): sessions are deleted at sign-out and when they end, so the last sign-in could not be read from them. Set when a full session is made (after the 2FA step when there is one); filled once from the sessions that exist.
  - **The panel** (outside this repository, as before):
    - **Users is its first page**, with a user's page; every look at the list, at a user and every export is written to the panel's audit log with the admin, the filters and the count.
    - **Sessions:** an admin session ends after 7 days without a request and after 30 days in any case (it was 30 minutes and 12 hours); the cookie stays HttpOnly, Secure and SameSite=Strict. What changes a customer's org or an admin's account (an org's plan, suspending or unsuspending, opening a support session, the sign-up switch, the staff email, turning 2FA on, deleting demo visits) asks for the password again unless it was typed in that session in the last 15 minutes; wrong passwords there count like wrong sign-ins. A session made before this update has no such time and is asked at its first sensitive action. The admin sees their sessions (device, signed in, last used), can end one, and can sign out everywhere. Tested with a clock the tests set.
    - **The waitlist's pages and the invite waves are gone:** sign-up has been public since 0.9.3 (ADR-173's second step). The waitlist's entries are kept, nothing deletes from them any more, and the form's address answers 410 with the sign-up address. The product's invite routes stay, unused by the panel; its sign-up switch reads "open to everyone" or "closed".

## ADR-180: Cloud runs on the current production server, as its own Compose project behind the host's nginx

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact; replaces SPEC §5.5's Caddy layout)
- Context: the owner decided Cloud starts on the current server (36 GB), which already runs the v1 app, the site and the waitlist, and the live demo. The host's nginx already owns ports 80 and 443.
- Decision:
  - **Its own Compose project**, network and volumes, under its own data directory: backend, alert worker, web, `vm-3d`, `vm-30d`, PostgreSQL 16, Redis and billing, from the public release's images plus the private billing image. Ports publish on 127.0.0.1 only; no other project's container can reach Cloud's PostgreSQL, Redis or VictoriaMetrics.
  - **Limits on every container** (memory and CPU), set from measurements in slice 7 and checked in its test. The demo keeps its caps, so a demo OOM scenario can't starve Cloud.
  - **The host's nginx:** new vhost files for `cloud.watchlog.io` (the dashboard and API) and `ingest.watchlog.io` (agents only: `/ingest/` and nothing else, body limits as ADR-027, the query string kept out of the access log). The owner installs them with sudo, with certificates from the setup the site already uses, behind Cloudflare. No Caddy.
  - **status.watchlog.io** is an external uptime service's status page (a DNS record the owner adds, no vhost), so it stays up when the server doesn't.
  - **Backups:** nightly `pg_dump`, WAL archiving and VictoriaMetrics snapshots, encrypted on the server before they leave it (OpenSSL in the PostgreSQL image: AES-256-CBC with PBKDF2, then HMAC-SHA256 over the ciphertext, keys only in the server's env file), uploaded to S3-compatible storage with `curl --aws-sigv4`. A restore-test script runs monthly into a scratch Compose project and checks row counts and a metric.
  - **Monitoring:** a WatchLog Docker agent on the server reports the Cloud project's containers to a staff org in Cloud itself, with the external uptime check for when Cloud is down.
- As built (Cloud slice 7b, 2026-11-14; the kit run in a throwaway Ubuntu 24.04 VM with the server kit and the live demo's kit beside it, as on the production server, by a test script that slice 10 reruns):
  - **Coexistence holds:** every site answers through its vhost on one nginx; Cloud publishes only 127.0.0.1:8084–8086, and nothing listens on 4082 outside Cloud's networks; the waitlist reaches the internal API on the shared internal network; Cloud's PostgreSQL and both VictoriaMetrics are closed to containers on every other network (the server kit's, the demo's cluster, Docker's default bridge, the internal network, Cloud's own outbound network). A signup from an invite wave works, and an agent installed from the wizard's command reports through the ingest host. During the demo's chaos (every scenario at once, its Docker host's OOM worker) Cloud's self-check stayed ok and no Cloud container restarted.
  - **Limits, measured** (`docker stats` every 15 s over the whole run: idle, two agents, chaos, backup, restore test, an update, a point-in-time restore): peaks backend 196 MiB, worker 119 MiB, PostgreSQL 139 MiB, `vm-3d` 51 MiB, `vm-30d` 54 MiB, billing 46 MiB, web 11 MiB, agent 24 MiB; CPU under 0.65 of a core for any container. The limits are now at least twice the peaks, with floors: backend 1 GiB and worker 512 MiB (from 1.5 GiB and 768 MiB), the rest unchanged (PostgreSQL's `shared_buffers` fills as data grows; VictoriaMetrics sizes its caches from its limit); about 7 GiB in all. A small beta's numbers: the load test (slice 9) measures again. The VM's memory in use peaked at 4.2 GiB with all three kits.
  - **Restore:** the backups go to an S3-compatible bucket and the restore test passes end to end (row counts, the metric in both tiers, billing's integrity, an org deleted after the dump marked due again). The point-in-time runbook was practised once and corrected: the old data directory is moved aside on the host (inside the container it is a mount point), and recovery promotes at the target, since PostgreSQL's default pause leaves the recovery signal behind and the next normal start refuses to run.
  - **Fixed on the way:** the update script restarted the old release after writing the new one (it had exported the old version, which Compose prefers to its env file); the billing service answered 500 instead of the real status for any request its error handler answered (its log serializer threw on a string); the restore test's billing check failed when the server user's uid differs from the image's.
  - **The demo's privileged Docker host** (ADR-170) is the main risk on a box with customer data. Before the first customers are invited, the owner either turns it off (`DEMO_DOCKER=off`) or moves the demo to another server.
  - **Tested** in a Lima VM that runs the server kit, the demo kit and the Cloud kit together, like the server kit's `server-test.sh`. Nothing existing on the server is touched; everything that needs sudo is in the owner's command list.
- As built (Cloud slice 9b, 2026-11-14; the load test of ADR-177's slice 9b note: 200 orgs, 1,000 nodes, 31 minutes held, only the Cloud kit in a 4-CPU VM):
  - **Per container over the hold** (CPU in cores, mean / p95 / max; memory in MiB, mean / max): backend 0.43 / 0.66 / 0.95, 241 / 255; worker 0.10 / 0.47 / 0.50, 124 / 126; PostgreSQL 0.20 / 0.48 / 0.89, 197 / 215; `vm-3d` (469 nodes) 0.18 / 0.45 / 0.60, 864 / 974; `vm-30d` (531 nodes) 0.14 / 0.39 / 0.78, 835 / 1,047; billing and web near zero. In all **1.04 cores and 2.3 GiB** on average; no restart, no OOM.
  - **Limits changed:** `vm-3d` came to 974 MiB under its 1 GiB limit, so it is now 2 GiB, and `vm-30d` 3 GiB (2 GiB before; its index grows over 30 days): 9 GiB of limits in all. The others keep theirs: the backend uses under half a core of its two.
  - **The alert worker:** its cycle took 6.2 s (p50), 10.4 s (p95) and 13.7 s at most of its 30 s, for 250 clusters and 3,400 rules: one worker carries about 1,000 clusters before its cycle runs late.
  - **Disk:** PostgreSQL's database stays about 50 MB at 1,000 nodes (heartbeats update rows in place) beside its WAL directory, which fills to `max_wal_size` (1 GB) and stays. The WAL archive ships about 290 MiB an hour gzipped (7 GB a day, about 100 GB in the bucket over 14 days), nearly all of it heartbeats. VictoriaMetrics: ADR-177's 9b note.
  - **Per node:** about 1 millicore of CPU, 2.3 MiB of memory (1.8 MiB of it VictoriaMetrics') and 15 MB of disk a day, kept 3 days (45 MB) on Free and 30 days (450 MB) on Pro.
  - **What the server carries:** with half its 16 CPUs and 18 GB of memory for Cloud and 200 GB of disk, CPU and memory would allow about 4,000 nodes; at this test's mix (53 % of nodes on Pro, 260 MB a node on average) the disk holds about 750. At $1 a node and the $10 minimum, these 1,000 nodes bring $658 a month (Free pays nothing); a 70 % gross margin leaves up to $197 a month for the server's share, the backups (seven nightly snapshots of both tiers, about 1.8 TB, plus the WAL) and email. The margin is at least 70 % while those costs stay under that sum; their prices are not recorded here.
- As built (Cloud slice 9d, 2026-11-14; the two performance items of the 9b load test, then the same load again for 15 minutes held):
  - **Heartbeats write their times at most once a minute** (`modules/ingest/heartbeat.ts`). Measured first with `pg_stat_statements` on a small local load: every heartbeat ran an upsert of its `agent_instances` row (never a HOT update, since `last_seen_at` is in two indexes: about 550 bytes of WAL, more after a checkpoint) and an update of the cluster's row with a count subquery (about 190 bytes), in one transaction. Now the heartbeat reads the agent's and the cluster's state (one indexed read, no WAL) and writes the agent's row only when a minute has passed, an hour has begun (usage_hourly counts the agents whose last time is in the hour) or its mode, version or capabilities changed, and the cluster's row when a minute has passed, an agent is new, back from 3 minutes of silence or changed, or the cluster isn't active yet. The state comes from the database, not from memory, so several backend processes and anything else that changes the rows stay right. **The readers keep their 3-minute windows**: a stored time is at most about 75 seconds behind (a minute plus one heartbeat), so a reporting agent never looks silent; an agent that stops is seen silent 2 to 3 minutes after its last heartbeat instead of 3 to 3¼. Tested for each reader: the cluster's status and node count, the onboarding checklist, the overview's live hosts, "data delayed" (a heartbeat that writes nothing still clears it), the alert worker's silent agents, usage_hourly and the plan's node count. Locally the same 901 heartbeats went from 901 + 901 writes to 208 + 102 (most of them the first minute's new agents).
  - **The rerun** (the same 200 orgs and 1,000 nodes, a 10-minute ramp, 15 minutes held; 9b's numbers first): heartbeats p50 2.0 → 1.1 ms, p95 13.7 → 8.3 ms, p99 59 → 14 ms; writes p95 37 → 20 ms, p99 105 → 34 ms; charts p95 70 → 21 ms; **the overview p50 315 → 159 ms, p95 1.02 → 0.37 s, p99 1.6 → 0.48 s**; backend CPU 0.43 → 0.36 cores, PostgreSQL 0.20 → 0.15; the alert worker's cycle p50 6.2 → 4.7 s. All 204 and 200. **The WAL archive: 293 → 225 MiB an hour** gzipped (686 MiB an hour before compression). `agent_instances` and `clusters` are no longer among the relations that write WAL: `pg_waldump` over four segments of the hold shows `alert_states` first (row locks, HOT updates and their pruning, about 60 % of the records) and `objects` second. Those are the alert worker stepping the ~3,400 alerts that the generator's data keeps firing (its Kubernetes objects report every node NotReady, and failing connections) and the objects snapshots; a real fleet has far fewer firing alerts. Finding which `alert_states` writes repeat every cycle is the next step if WAL matters again (a later phase).
  - **The overview's remaining time is its likely causes.** Under the hold, 40 overviews in a row: with causes p50 88 ms, p95 262 ms; the same without them (`x-watchlog-no-cause`) p50 18 ms, p95 45 ms; `/me` p50 2 ms. Each of the generator's overviews lists about 17 problems (the NotReady nodes and failing connections above), and each gets its likely cause (up to 20, 4 at a time, 8 per process, within 2 s, cached 15 s, ADR-155), which an overview read every 5 minutes never finds cached. The rest is the database pool (10 connections) and the event loop shared with ingest, which the heartbeat change made lighter. Not changed here: the causes are a design choice and real overviews have few problems. What it would take if it matters: the page asks for the causes in a second request after the overview (the overview alone answers in tens of milliseconds), or the alert worker works out causes when a problem starts and the overview only reads them.
- Alternatives: a new server (rejected by the owner for now: no extra cost until there are customers); Caddy as in SPEC §5.5 (rejected: the host's nginx owns 80 and 443).
- Consequences: SPEC §5.5 is rewritten. A later move to its own server is a copy of the data directory and a DNS change.
- As built (Cloud slice 7a, 2026-11-14; the kit written and checked statically: `docker compose config`, the scripts' syntax and shellcheck in CI, the vhosts with `nginx -t` and 48 requests in a throwaway Ubuntu 24.04 container; the Lima run with the server kit and the demo kit is slice 7b):
  - **Services:** `backend`, `alert-worker`, `web` (with `WATCHLOG_EDITION=cloud`, for its headers), `vm-3d` (`-retentionPeriod=3d`), `vm-30d` (`30d`), `postgres` and `billing`, plus three one-shots at every start: `prepare` (owners of the data directories), `roles` and `migrate`; and the dogfooding `agent` behind a Compose profile until its token exists. **Redis is left out:** nothing uses it while the per-org buckets are blocked (ADR-174 "As built"); one backend replica keeps the in-memory buckets. Images: the release's (`WATCHLOG_VERSION`, 0.6.0) and the billing image by commit.
  - **PostgreSQL is the Debian `postgres:16` image,** not Alpine: the Alpine image has no `openssl` binary, and the backups encrypt with the PostgreSQL image's OpenSSL.
  - **Three roles:** a separate superuser (`postgres`, used only by the roles step and the backups), the owner `watchlog` (`NOSUPERUSER NOCREATEROLE`, migrations and `DATABASE_SYSTEM_URL`) and `watchlog_app` (`NOBYPASSRLS`, `DATABASE_URL`). The roles step runs before `migrate` at every start and sets both passwords from the env file, so ADR-174's documented step is automatic and a password change is an env edit.
  - **Networks:** the services' own network (outbound allowed), an internal data network that only the backend, the worker and the one-shots join with PostgreSQL and both VictoriaMetrics, and an internal network created once outside both projects, shared by the backend (as `cloud-backend:4082`) and the waitlist for the Cloud admin. The waitlist joins it through an optional Compose override, so the site's kit runs unchanged without Cloud. Published on 127.0.0.1 only: the web container (dashboard), the backend's public port (ingest) and billing (Stripe's webhooks); never 4082.
  - **Limits, first numbers** (slice 7b measured and adjusted them, below): PostgreSQL 2 GiB / 2 CPUs, backend 1.5 GiB / 2, worker 768 MiB / 1, web 128 MiB / 0.5, `vm-3d` 1 GiB / 1, `vm-30d` 2 GiB / 1.5, billing 256 MiB / 0.5, agent 128 MiB / 0.25; about 7.5 GiB in all. A CI check fails if a service has none.
  - **nginx:** `cloud.watchlog.io` sends everything to the web container except `POST /webhooks/stripe` (billing); HSTS `max-age=31536000; includeSubDomains` there and nowhere else, no other security header (the containers send them); the metrics export, Server-Sent Events and `/mcp` unbuffered (the export may run 15 minutes); `/ingest/` closed. `ingest.watchlog.io` sends only `/install.yaml` (GET) and `/ingest/` straight to the backend (the web container doesn't serve `/install.yaml`), a 4 MiB limit on metric writes and 16 MiB on the other agent bodies, and logs the path without the query string. Both believe `CF-Connecting-IP` only from Cloudflare's ranges.
  - **Backups:** nightly `pg_dump`, a weekly `pg_basebackup` (WAL archiving needs a physical base to replay onto), the WAL archived by PostgreSQL and shipped every 15 minutes, billing's SQLite (`VACUUM INTO`), a snapshot of each VictoriaMetrics tier, and `org_deletions` when it changes. Encryption as decided, in a throwaway container without network; the MAC goes in a second object beside each file. Retention by the time in each key (30 days for dumps, 14 for base backups and WAL, 7 for snapshots; the newest three of each kind always stay).
  - **Restore:** the monthly test restores the newest backups into a scratch project and checks every table's row count against the dump, a metric at each snapshot's time against the live tier, billing's integrity, and that the orgs deleted after the dump are marked due again. Re-applying deletions marks each such org due, so the worker's own deletion runs again (series in both tiers, token hashes, accounts, a new record), rather than repeating its steps by hand.
  - **Monitoring:** the agent sends to the backend on the Compose network and reports every container on the host (it has no per-project filter); the external uptime checks watch the cloud and ingest hosts.

## ADR-181: The Cloud security baseline

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact; closes ADR-091 item 2 for Cloud)
- Context: SPEC §14 asks for OWASP ASVS L1. A hosted service that holds many teams' cluster data needs more, checked by someone who didn't write it.
- Decision:
  - **SSRF egress policy** (Cloud): webhook, Slack and other channel URLs, and every server-side fetch to a user-given address, resolve the host and refuse loopback, private, link-local, CGNAT, multicast and metadata addresses (IPv4 and IPv6, IPv4-mapped included). The check runs at save time and again at send time, on the address actually connected to (no DNS rebinding), and doesn't follow redirects. Community keeps any `http(s)` URL (ADR-091), since self-hosters post to their own networks.
  - **Headers** (Cloud): a strict Content-Security-Policy for the dashboard (`default-src 'self'`, no inline scripts, `frame-ancestors 'none'`), HSTS at the nginx vhost, `Referrer-Policy: strict-origin-when-cross-origin`, and `Secure` cookies always. CSRF is as ADR-034.
  - **Tokens:** cluster, API and install tokens are scoped to one org and hashed (ADR-025, ADR-125); secrets at rest are AES-256-GCM (ADR-079, ADR-133), and the key rotation is documented and tested.
  - **Data rights:** an Owner can export the org (its configuration as JSON, and a metrics range per cluster through VictoriaMetrics' export, scoped by `cluster_id`) and delete it. Deletion has a 7-day undo; then a job deletes its PostgreSQL rows and its series in both tiers (`delete_series` by `cluster_id`) and records the deletion.
  - **Inactive orgs:** a Free org with no data for 30 days is warned by email, then suspended after 7 more (ingest 402, sign-in still works to export or delete).
  - **Review:** before the first invite wave, a separate review pass that didn't write the code checks against OWASP ASVS L2 and this list; findings are fixed or recorded. A paid pen test follows once there is revenue.
- Consequences: SPEC §14's security line reads ASVS L2 for Cloud. The isolation suite (ADR-182) is the release gate.
- As built (Cloud slice 6b, 2026-11-14; the SSRF egress policy, the headers, export and deletion, inactive orgs; the review is slice 9):
  - **Egress policy** (`backend/src/lib/egress.ts`, Cloud only; Community has no policy, ADR-091 item 2 unchanged). A URL is refused unless it is `http(s)` and its host is, or resolves to, only public addresses: every address a name resolves to must pass (one private answer refuses it), and a name that doesn't resolve is refused at save time (it can't be checked). Refused ranges, IPv4: `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4` (with `255.255.255.255`), the metadata addresses `169.254.169.254`, `100.100.100.200`, `192.0.0.192` named as such; IPv6: `::`, `::1`, IPv4-mapped and -translated (`::ffff:…`, the IPv4 decides), IPv4-compatible `::/96`, NAT64 `64:ff9b::/96` (the IPv4 decides) and `64:ff9b:1::/48`, 6to4 `2002::/16` (the IPv4 decides), `fd00:ec2::254`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, `2001:db8::/32`, `3fff::/20`, `100::/64`, `2001::/23`, and anything outside `2000::/3`. The URL parser normalises `2130706433` or `0x7f.1` to `127.0.0.1` before the check.
  - **Where it runs:** at save, `POST` and `PATCH /alert-channels` for Slack's webhook URL and a webhook's URL answer `400` `urn:watchlog:problem:egress-refused` with a plain sentence ("WatchLog Cloud doesn't send to internal addresses: 169.254.169.254 is a metadata address. Use a public URL."), and nothing is saved. At send (the worker's deliveries and the dashboard's "Send test"), `HttpClient.post(…, { userUrl: true })` checks the URL again and connects through an undici `Agent` whose `connect.lookup` resolves with the same resolver and hands the socket only addresses that passed: the address connected to is a checked one, so a DNS answer that changes between save and send (rebinding) is refused, not followed. A refusal at send is a permanent delivery error (no retries), shown as the channel's last error. Redirects are an error (`redirect: 'error'`), never followed. In Cloud these requests skip `HTTP(S)_PROXY`: a proxy would resolve the name again, out of reach of the check.
  - **Every server-side fetch, classified** (searched: `fetch`, undici, `http(s).request`, `net`/`tls` connect, nodemailer): Slack and webhook URLs are users' → the policy. Telegram: the API URL is the operator's (`WATCHLOG_TELEGRAM_API_URL`), the bot token matches `^[0-9]+:[A-Za-z0-9_-]+$` so it can't change the host; the Telegram proxy and the SMTP server from Settings are ignored in Cloud (their routes already 404 there; `SettingsService.alerting()` now reads only the environment in Cloud). Applications' connection tests run in the collectors inside the customer's cluster, never from the backend. OAuth, Turnstile, Have I Been Pwned, the billing service and VictoriaMetrics are fixed or the operator's addresses. A later fetch to a user's address must pass `userUrl: true` (or use `EgressPolicy` itself).
  - **Tests:** `test/egress.test.ts` (59: the classes table, names and mixed answers, the lookup, real sockets: pinned to the checked address, rebinding refused with nothing reaching the server, no redirect, an IP literal stored earlier, Community unchanged; scenario 15 through the API with a test resolver: metadata, a name resolving to 10.0.0.1, `[::1]`, Slack, PATCH, nothing saved, refused at send). The isolation suite's Cloud app gets a test resolver (no real DNS in CI).
  - **Bug found while measuring:** the first version's save-time helper returned the Fastify reply from an async function; a reply is thenable, so the route got `undefined`, went on and saved the channel after the `400` (and logged "Reply was already sent"). Caught on the real stack by the screenshot run; fixed, and the test now checks nothing is saved.
  - **Headers, where:** both, with one policy (`backend/src/lib/csp.ts`). The dashboard's files come from the web image, so its Caddyfile imports a per-edition snippet: `WATCHLOG_EDITION=cloud` on the web container adds the headers to the SPA's files; unset (Community), the snippet is empty and nothing changes. The backend registers helmet with the same policy in Cloud (`CLOUD_HELMET`) for the API and the one HTML page it serves (the unsubscribe page); Community keeps helmet's defaults as 0.5.0. `test/headers.test.ts` checks the Caddyfile's policy is the backend's, the API's headers in both editions, and the Secure cookie.
  - **The policy, measured** by loading 28 pages in Chrome with it on (every dashboard page for a Kubernetes cluster and a Docker fleet, every Settings tab, onboarding, the signed-out pages, chart tooltips hovered) and reading the console: `default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`. No inline or eval'd script (vue-i18n needs none). Two findings: the build inlines a small font as a `data:` URI (`font-src data:`), and ECharts' tooltips write inline `style` attributes (`style-src-attr 'unsafe-inline'`: attributes only, never a `<style>` element; the unsubscribe page uses them too). Turnstile renders and issues a token under it. Also `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`. **HSTS** is the nginx vhost's (slice 7), so the backend doesn't send it in Cloud (one header per host).
  - **Secure cookies:** `loadConfig` already refused anything but `WATCHLOG_COOKIE_SECURE=always` in Cloud; the app now forces it too (a Cloud configuration built another way, as in tests, sent `wl_session` without Secure).
  - **Export** (Owners, Cloud): `GET /api/v1/org/export` is the configuration as JSON (`format: watchlog-org-export/1`): the org, plan and limits, members (email, name, role), clusters with token prefixes, alert rules, channels with only their visible settings (recipients, a webhook's URL, bot and chat names; never a Slack URL, bot token or signing secret), silences, applications (never credentials), API tokens (name, prefix, scope, owner), discovery choices; every read under the org (RLS). `GET /api/v1/clusters/:id/export?from=&to=` (unix seconds; default the last 24 hours, at most 31 days) streams VictoriaMetrics' `/api/v1/export` JSON lines for the cluster, through `clusterForOrg` and the `ClusterScope` (`extra_label` and a `cluster_id` matcher), from both tiers when they're set (the 30-day one's lines first). Rate limits per org, in memory like the others (one replica): 10 configuration and 30 metrics exports an hour (`429` with `retry-after`). Each is audited (`org_exported`, `{what: configuration|metrics, clusterId, from, to}`).
  - **Deletion:** `POST /api/v1/org/deletion {confirm: <the org's name>}` (Owners; a wrong name `400 confirm-mismatch`; `409` when already asked) sets `orgs.deletion_requested_at`, `deletion_due_at` (+7 days), `deletion_requested_by`, audits `org_deletion_requested`, and emails the org's verified Owners ("<org> will be deleted on <day>", undo link). From then ingest answers `402 urn:watchlog:problem:org-deleting` (the entitlements cache, invalidated in that process; 60 s elsewhere); reads, exports and sign-in still work. `DELETE /api/v1/org/deletion` (Owners) undoes it (`org_deletion_cancelled`). The worker's `data-rights` task (hourly) takes each org past its day: locks its row (an undo waits, or finds it gone), deletes each cluster's series in both tiers (`/api/v1/series` counted, then `/api/v1/admin/tsdb/delete_series` with the cluster's matcher), copies its cluster token hashes into `retired_cluster_tokens` (as a cluster's deletion does, ADR-069), deletes the org row (every tenant table cascades from `orgs`; measured on the schema), deletes the accounts that belonged to no other org (members of other orgs keep theirs), and writes `org_deletions` (`deleted_org_id`, name, requested at and by, deleted at, cluster ids, accounts deleted, series per tier). That table has no foreign keys so it outlives the org, isn't tenant data (listed in the isolation suite's global tables) and has Row-Level Security on without a policy, so the request path's role sees none of it. Ingest for an org whose row is gone answers 402 too (a token still cached elsewhere for up to 60 s), then 401.
  - **Inactive Free orgs:** the same hourly task. A Free org (no entitlements row counts as Free), not suspended and not being deleted, with no heartbeat for 30 days (counted from the last heartbeat, its creation, or a lifted suspension, whichever is last) is warned once: `orgs.inactive_warned_at`, audit `org_inactive_warned`, an email to its verified Owners, and the dashboard's banner with the day. Seven days after the warning, still without data, it is suspended: `suspended_at`, `suspension_kind = 'inactive'`, `suspended_reason` "No data for N days", audit `org_inactive_suspended`, a second email; ingest `402 org-suspended` as for staff's suspensions (ADR-179). Data after the warning, or a plan other than Free, clears the warning. **Reactivating:** `POST /api/v1/org/reactivate` (Owners) lifts only an inactivity suspension (`409` for staff's) and restarts the count (`orgs.inactivity_reset_at`, `org_reactivated`); staff's unsuspend restarts it too, and staff's suspend now records `suspension_kind = 'staff'`. The emails are service notices (no unsubscribe), from `WATCHLOG_LIFECYCLE_FROM` or the email server's sender; without an email server the state still changes and the banner says it.
  - **The dashboard:** `GET /api/v1/org/status` (any member) feeds a banner over every page (with the plan's, refreshed every minute): deletion (the day; Undo for Owners, "An Owner can undo it" for others), the inactivity warning (the day), the inactivity suspension (Reactivate for Owners), staff's suspension (its reason). Settings › Data (Cloud) has the two downloads (plain links: the session cookie goes along) and the deletion with its typed confirmation, then the day and Undo.
  - **Migration** `1795200000000_cloud-data-rights` (orgs columns, `org_deletions`, the audit actions). **Isolation:** 6 routes classified `cloud`; a new test calls the metrics export as B with both of A's cluster ids (404, nothing of A), B's own exports (nothing of A), and A's control; the support sweep passes (exports are Owner-only, so a support session gets 403 before any write). Tests: `test/data-rights.test.ts` (6: exports, scenario 17, inactivity, Pro never warned, both tiers on two real VictoriaMetrics), `test/headers.test.ts` (5), web `cloud-data-rights.test.ts` (9).
- As built (Cloud slice 9c, 2026-11-14; the independent security review's fixes and records):
  - **Per-org limits on reads and streams** (SR-9): as soon as a request's org is known, a token bucket per org (20 requests a second, bursts of 300) answers 429 with `Retry-After` beyond it, and at most 8 Server-Sent Event streams (onboarding status, logs follow) are open per org at once, so a few orgs can't hold the installation's 50 log follows. In memory; Community has none. A per-org cap on concurrent VictoriaMetrics queries and a separate pool for streams are not built: VictoriaMetrics' own per-query limits (ADR-177's as built) and these buckets cover the review's scenario.
  - **Logs and audit** (SR-11, SR-14): the request log masks `token=` and the link tokens in `/password-resets/…` and `/invites/…` paths, as it masked `code=`; audit events record the visitor's address (`request.clientIp`, from the trusted proxy's header), not the proxy's.
  - **Deleting a cluster deletes its series** in Cloud, in both tiers, after the answer (SR-15), so an org's later hard delete leaves none behind. Community is unchanged.
  - **A disabled account's API tokens stop** with its sessions (SR-17). AES-GCM pins a 16-byte tag (SR-22).
  - **Recorded, not built** (each with what it needs, in the review's resolutions): plan gates keyed by what the server observes rather than `X-WatchLog-Agent` (SR-8: needs agent and inventory work, Phase 6); backups the server's key can't delete (SR-10: bucket versioning or Object Lock and a put-only key, the owner's step at the storage provider); verified alert email recipients (SR-16); an absolute session lifetime, re-authentication and a change-password route (SR-18); the backup MAC's binding and key passing (SR-19); associated data for channel secrets with re-encryption, and invite ciphertexts in `rotate-secret-key` (SR-22); images pinned by digest and VictoriaMetrics' hardening (SR-23).
- As built (Cloud slice 9d, 2026-11-14; SR-9's part left from 9c):
  - **A per-org cap on concurrent VictoriaMetrics queries** (`lib/org-queries.ts`): each org runs at most 8 metric queries at once, the rest wait in order (at most 64 waiting, each at most 5 s), and beyond either the query fails with `OrgQueriesBusy`, which the chart (`POST /query/range`) and the overview answer as **429 with `Retry-After: 2`** (the problem handler sends the header for any error that carries `retryAfter`). The org is the request's (the org context of ADR-174), so a query outside a request (the alert worker, a job) isn't counted; both tiers' clients share the one limiter. An overview asks for about 20 series at once: they queue behind each other within the org, never behind another org's. In memory, per backend process; Community has none. Other readers that already turn a storage error into empty values do the same with the cap's refusal (they show less, they don't answer 429). The isolation suite needed no new line: no route was added.

## ADR-182: The cross-org isolation suite is the release gate

- Date: 2026-11-13 · Status: accepted (Cloud slice 0; pre-approved, reviewed after the fact)
- Context: one leak between orgs would end the product's credibility. Routes grow every release.
- Decision:
  - **Two orgs,** each with a Kubernetes cluster and a Docker fleet with objects, metrics, alerts, channels, applications, tokens and users, seeded directly (no agents needed), against real PostgreSQL and VictoriaMetrics.
  - **Everything is enumerated, not listed by hand:** every REST route from Fastify's route table, every MCP tool from the MCP server, every curated query key from the catalog, every ingest path and every SSE stream. Each is called as org B with org A's ids, and must answer 404 (or 403 where the role decides first) or an empty answer. Ingest with org B's token never lands in org A's cluster. A new route, tool, key or stream without a classification fails the suite.
  - **Two layers tested separately:** the routes under `watchlog_app` with RLS (the product as it runs), and a direct check that every tenant table has RLS on and that a query with no org setting returns no rows.
  - **Where it runs:** in CI on every push, as its own job, and in every Cloud slice's fast checks. It must stay under 5 minutes. A failing isolation test is fixed before anything else.
- Consequences: each slice adds its new routes to the classification. Community runs the same suite's route table to prove the Cloud routes answer 404 there.
- As built (Cloud slice 1, 2026-11-13):
  - **Where:** `backend/test/isolation/`: `cloud.ts` (the Cloud app as `watchlog_app`, the two orgs), `classification.ts` (every route's kind: `org`, `public`, `installation`, `stream`, `ingest`, `mcp`, `cloud`), `cross-org.test.ts`, `community.test.ts`, `guards.test.ts`, `tables.ts` (the global tables). It also runs in `pnpm test`, and as the CI job "Cross-org isolation (Cloud)".
  - **Seeded** through the API and ingest with each cluster's token, as agents send it (the kind fixture; org B's with its own uids), plus the rows only the worker or a collector writes (an alert, a notification, a silence, a service, a probe, a discovery ignore) as the owner. A's data carries the marker `zzalpha` or is one of A's ids; B's carries `zzbeta`.
  - **Coverage:** 116 routes from Fastify's route table (an unclassified or vanished route fails); every read called as B with A's ids (404 or 403), as B with B's own ids (nothing of A, so metrics' `extra_label` is covered too), and as A with the same ids (it must succeed: 23 controls prove the ids are A's real ones; 3 routes are exempt with a reason); every change as B with A's ids (404 or 403), then a fingerprint of all of A's rows in every tenant table must be unchanged; 16 MCP tools with Kubernetes and Docker ids, as B and as A; 117 curated query keys on both of A's clusters (404) and B's own two (nothing of A); 2 log streams; 9 ingest paths (401 without a token, nothing of A's changed or shown with B's), a write naming `cluster_id` or `tenant_id` refused with 400, and B's write landing in B's cluster only; RLS on with the policy for 27 tenant tables, `orgs` and the partitions, no row without an org setting, none of A's with B's, A's rows neither updatable nor insertable with B's, and a row of B's naming A's cluster refused by the composite key.
  - **An answer "leaks" when it contains a marker of A that the request didn't send:** a 404 echoes the URL in `instance`, which reveals nothing. Generated request bodies use a neutral word, not either org's marker.
  - **It catches what it should:** with `clusterForOrg`'s org filter removed, it still passes (RLS holds alone); with the filter removed and the app connected as the owner, four of its tests fail: the reads, the changes, the streams and the query keys.
  - **Time:** about 26 s locally against the e2e PostgreSQL and VictoriaMetrics.
  - **No leak found.** One Cloud-only hole closed while building it: the installation's settings routes, which an org's Owner could have used to change what every org shares (ADR-174's As built).
- As built (Cloud slice 9c, 2026-11-14; the review's SR-24): the change sweep runs as B's Owner, **Admin and Viewer**; seeded orgs have an Admin. **A shared member**: a user who is a Viewer in A and in B and the Owner of a third org, with 2FA on, is the target of every change A's Owner and A's Admin can make (A's routes with A's ids, every user id the shared member's); their rows in the **global tables** (`users`, `sessions` outside A, `password_resets`, `user_identities`, `email_tokens`, `recovery_codes`) and their own org's tenant rows must not change, and they still sign in to their own org as its Owner. An Admin's reset link (SR-1) failed this suite before the fix (5 tests) and passes after it. 44 tests in about 34 s.

## ADR-183: An address with an account gets no second one from GitHub or Google

- Date: 2026-11-15 · Status: accepted (owner's decision after the first day of Cloud)
- Context: ADR-175 links a provider only from a signed-in session, never by matching addresses, and as built an OAuth sign-up with an address that already had an account made a second, separate account (ADR-175's "Two accounts with one address"). On the first day the owner signed up with email and then used "Continue with Google" with the same address, and got a second empty account with its own org. Two accounts under one address confuse people and split their data.
- Decision:
  - **No second account:** a GitHub or Google sign-in whose verified address already belongs to an account (password, GitHub or Google; compared without case) and whose provider account isn't linked to anyone is refused with `account-exists`. The callback redirects to `/signin?error=account-exists`, which says to sign in the way one signed up and add the provider in Settings › Security.
  - **Still nothing linked by address:** ADR-175's rule stands. Linking stays a signed-in action, so a provider account with someone's address can't open their account.
  - **Saying the address has an account is acceptable here:** the provider has verified the address (GitHub's primary email, Google's `email_verified`), so only its owner learns it. The email sign-up form still never says an address is taken (ADR-175).
- Alternatives: link automatically when both sides have a verified address (rejected: ADR-175's reason, a provider's address is not proof of the WatchLog account); keep separate accounts (rejected: the confusion above).
- Consequences: ADR-175's "Two accounts with one address" no longer happens for new sign-ups; the password-only unique index stays as it is (existing pairs, if any, stay until one is deleted). Invite sign-ups follow the same rule: an invited address that already has an account joins with one click (ADR-175's invites).
- As built (0.6.2): the check is in the OAuth callback's new-account branch (`backend/src/modules/accounts/routes.ts`), before the invite and abuse checks; `account-exists` has a message in `cloud.errors`. `backend/test/accounts.test.ts` scenario 5: GitHub and Google (other letters) after a password account, Google after a GitHub account, all refused without a session or a new account; the password account then links both, and both open it.

## ADR-184: Egress watch in 0.7.0: every external destination over time, from what the agent already collects

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; the owner chose Egress watch for 0.7.0 on 2026-11-15 and pre-approved the plan with its defaults; reviewed after the fact)
- Context: the eBPF agent already turns each source's connections into flow series with external destinations named by the DNS answers the container received (ADR-101, ADR-104, ADR-106). Those series say what talks now; nothing records when a destination was first seen, so "what is my cluster talking to on the internet, and since when?" has no answer, and neither has "something new started talking". Netdata and Beszel have no flows; security tools that answer it need rules written and a heavier agent.
- Decision:
  - **Release 0.7.0, "Egress watch"**, built now and released only after Cloud 0.6.0 runs on the production server. Everything in it is **Community** (monitoring is never paywalled, SPEC §3.1, ADR-151), and in Cloud it is in every plan.
  - **Scope:** the Egress page for a cluster and a Docker fleet, and a "Talks to the internet" section on the workload, pod, Docker container and Compose service pages (ADR-188); the inventory of destinations over time (ADR-185); expected destinations and patterns (ADR-186); three default alert rules (ADR-187); the API and two MCP tools (ADR-189); an egress policy suggestion for Kubernetes, copy-only (ADR-190, ADR-191); Cloud isolation (ADR-192); two demo-kit scenarios (ADR-193); the site's feature page and `docs/site/egress.md`.
  - **Nothing new is read from traffic.** Only the per-edge connections, bytes and failures the agent sends today, with externals named by DNS answers (ADR-104). No payload, no TLS SNI, no HTTP host; ADR-102 stands. The agent's budgets stay hard limits (≤ 64 MB, ≤ 1 % of a core per node, image ≤ 40 MB, SPEC §6.1).
  - **Read-only:** WatchLog suggests a policy and never applies, blocks or enforces anything.
  - **Kubernetes and Docker in the same release (ADR-124)**, each in its own vocabulary, with tests and docs. The one exception is the policy suggestion, which is Kubernetes-only for the reason in ADR-190.
  - **Measure first:** the build's first slice measures the real flow series for externals on a kind cluster and a Docker host, how often "Internet beyond 50 per source" hides a named destination, and how many externals are names against raw networks. Where this ADR or the ones after it depend on those numbers, they say "to be confirmed by slice 1's measurements", and the design follows what is measured.
  - **Agent:** if the 50-per-source cap is measured to hide destinations the inventory needs, the cap is raised for named destinations only, within the memory budget, and a new ADR records the measured numbers. Otherwise the agent doesn't change.
  - **Upgrades need no manual steps (ADR-107):** the tables arrive by migration, the new default rules arrive quiet (ADR-187), and new chart values, if any, are read nil-safe.
- Out of scope (later, if users ask): country and ASN of destinations (a GeoIP database and its licence), blocking or enforcing, reading TLS SNI or HTTP hosts, threat-intelligence feeds.
- Alternatives: reading TLS SNI to name destinations reached by IP (rejected: ADR-102, and it reads payload); a per-connection event stream to the backend (rejected: ADR-099's aggregation, and the agent's budget).
- Consequences: SPEC §4.14 describes the feature. DNS over TCP, DoT and DoH stay invisible (ADR-104), so a source that resolves names that way appears with raw networks; the page says names come from DNS answers only.
- As built (v0.7 slice 1, 2026-11-15; measured on the e2e kind cluster and Docker host): **the agent doesn't change; the cap stays 50.**
  - **The cap does hide names, but only past 50:** a test pod and a test container each dialled 70 distinct public names on 443. Each got exactly 50 named series and one `internet` series; the other 20 names were hidden, the same on both platforms. The cap counts distinct destination-and-port pairs per source, per node agent, in the last hour.
  - **No real source comes near it:** over the 7 retained days, the most distinct externals any real source had in one hour on one agent was 8: a kind node seen as a container by the Docker agent, pulling images. On Kubernetes the most was 5.
  - **A higher cap costs cardinality first, then memory:** each external edge is 19 series (12 latency buckets). The agent's hard limit is 20,000 series per node (SPEC §6.3), and about 1,050 external edges would reach it. Measured in the collector's own types, each edge keeps about 0.55 KiB, but each 15 s collect allocates about 14.9 KiB per edge for its samples. 20 sources with 200 names each would allocate about 57 MiB per collect, against the 64 MB budget.
  - **If users meet the cap later:** names past 50 could be sent in a lighter shape (connections and bytes only, 3 series) instead of the full edge. That needs a new ADR and a benchmark; it is not needed for 0.7.0.

## ADR-185: The egress inventory: one row per source, destination and port, updated every minute, forgotten 90 days after it was last seen

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; pre-approved, reviewed after the fact)
- Context: the flow series end an edge after 10 minutes idle (ADR-106), and the default metrics retention is 15 days (3 in Cloud Free). "First seen" and "never used before" need a record that outlives both.
- Decision:
  - **Table `egress_destinations`:** `org_id`, `cluster_id`, `source` (the identity below, as its labels), `destination` (the `dst` label: a DNS name, a raw network, or "Internet"), `dst_kind` (`external` or `internet`), `port`, `first_seen`, `last_seen`, and the expectation that covers it, denormalised for the page: `approved_by`, `approved_at`, `pattern` (ADR-186). Unique on (cluster, source, destination, port).
  - **The source identity**, the one the service map and probable cause already use:
    - Kubernetes: namespace, workload kind and workload (a pod's rows are its workload's, since flow series have no pod label, ADR-106);
    - Docker: the Compose project and service when the container has them, so a re-created container keeps its history; otherwise the container name on its host.
  - **Table `egress_sources`:** (`org_id`, `cluster_id`, `source`, `first_seen`), when WatchLog first saw the source. It starts each source's learning period (ADR-187) and keeps it across re-created containers and rollouts.
  - **The minute job:** the alert worker, once a minute per cluster, reads the increase of the flow series whose `dst_kind` is `external` or `internet` over the last minutes, per source, destination and port, and upserts the rows: a new row with `first_seen`, `last_seen` moved forward otherwise. A destination counts as used in a minute when it had connections or bytes, so keep-alive connections adopted on their bytes count too (ADR-108). The job runs inside the cluster's org (`withOrg`, ADR-174). Its query cost on the e2e stack is to be confirmed by slice 1's measurements.
  - **First seen at the upgrade:** on the first run for a cluster the job looks back through the flow series still retained and gives each destination it finds the time of its first sample, so destinations in use before the upgrade are not all "new". The look-back is bounded (at most the retention, and at most 30 days); its cost is to be confirmed by slice 1's measurements. A destination whose first sample is the oldest one retained shows "before" that date.
  - **Forgetting:** a daily job deletes rows last seen more than 90 days ago, in every edition and plan (the inventory is metadata, like alert history; the traffic numbers on the page come from the series and follow the retention). Expectations are not forgotten with them (ADR-186). A destination that comes back after being forgotten is new again.
  - **What counts as external:** what the agent labels external. Cluster addresses are never external (ADR-116, ADR-158). A **raw network** is a `dst` that is a network (`/24` for IPv4, `/48` for IPv6) because no DNS name was behind the address. Raw networks in private, shared, loopback and link-local ranges (10/8, 172.16/12, 192.168/16, 100.64/10, 127/8, 169.254/16, fc00::/7, fe80::/10) are kept and listed like any destination but are never "Raw IP" (ADR-187, ADR-188); whether they should carry a "Private network" label (ADR-161's open point) is left to the owner after slice 1 measures how many there are on kind and on a Docker host.
  - **"Internet":** a source's destinations beyond the agent's cap of 50 (per source, per agent, over the last hour; ADR-101) arrive as one `internet` destination. It gets one row per source and port, shown as "other destinations (names not kept)", and never raises "New external destination", since it names nothing. How often a real source reaches the cap is to be confirmed by slice 1's measurements (ADR-184's agent decision).
  - **Deleted clusters** take their rows with them (foreign key to `clusters`, `ON DELETE CASCADE`), and so does an org's deletion through the data-rights job.
- Alternatives: a new series per destination with its first-seen time (rejected: series aren't kept 90 days and can't be updated); keeping it in the agent (rejected: agents restart and a source spans nodes); one row per destination for the whole cluster (rejected: "new for this workload" is the signal).
- Consequences: the table grows with sources × destinations × ports; with the cap of 50 per source it stays small next to `objects`. The isolation suite covers both tables (ADR-192).
- As built (v0.7 slice 1, 2026-11-15; measured on the e2e kind cluster and Docker host, 7 days of retained series):
  - **Labels as sent.** Kubernetes series carry `namespace`, `workload_kind`, `workload` and **`node`**. Docker series carry `host` (always), `container`, and `compose_project` and `compose_service` when the container has them. A workload on three nodes is three series per destination, so the minute job sums `node` away. The identity stays the one above.
  - **Which workload a pod belongs to:**
    - a bare pod is `Pod/<pod name>`;
    - a CronJob's pods are `CronJob/<cronjob name>`, the same across runs, so one CronJob has one learning period, not one per Job;
    - a plain Job is `Job/<job name>`;
    - a static pod is `StaticPod/<pod name>`, which includes the node's name.
  - **Short-lived processes are invisible.** A pod or container that dials and exits before the agent's next drain (15 s) is never attributed. Its connections are counted only in `watchlog_agent_flow_unattributed_connections_total`. Measured: a CronJob whose pod lived 1 s left no series in 10 runs, and neither did a 1 s `docker run --rm`. The same CronJob sleeping 40 s after the dial was attributed. The page and the docs say so, and the demo kit's raw-IP job stays alive after it dials (ADR-193).
  - **"Internet" has no port:** its series is `dst="Internet"` with no `dst_port` label. It is one row per source, with port 0.
  - **Used in a minute means connections or bytes, confirmed.** 35 source and destination pairs had hours with bytes and no connections, up to 17 MB in one hour, all on keep-alive connections (ADR-108).
  - **The minute query:** one query per cluster for connections and one for bytes:
    - `sum by (<identity>, dst_kind, dst, dst_port) (increase(watchlog_flow_connections_total{cluster_id="…", dst_kind=~"external|internet"}[2m]))`, run every minute, with idempotent upserts;
    - about 1 ms each on the e2e VictoriaMetrics (58 rows, 60–120 series fetched; VictoriaMetrics estimates about 1 KiB of RAM per series);
    - VictoriaMetrics counts a new series' first value as an increase, so a destination's first minute is not lost.
    - An idle edge keeps sending its unchanged counters every 15 s until it ends 10 minutes after its last use. Used again, the same series comes back from 0. `increase()` over 1, 2, 5, 15 and 30 minutes counted exactly the connections made on both platforms, with the gap and the reset in the window.
    - So `last_seen` moves only when the increase is above 0. A sample's presence would make it 10 minutes late.
  - **The look-back at the upgrade reads `watchlog_flow_connections_total` only.** Every edge sends it, even with 0 connections, and adding the bytes series gave the same rows (86 and 89) for three times the samples. Over everything retained (7 days on the e2e stack) it took about 4 ms and scanned 451,000 samples, with about 725 KiB of estimated RAM. `tfirst_over_time` scans every sample, though: an edge that stays busy sends 5,760 samples a day, so 30 days of 6,000 busy edges would pass VictoriaMetrics' default limit of 10⁹ samples per query. The job therefore looks back one day per query (`tfirst_over_time(…[1d] offset <n>d)`, keeping the oldest), once per cluster, outside the minute loop.
  - **Private raw networks and single-label names are listed, but don't raise "New external destination" by default.** Here the numbers contradict the decision above. The page labels them "Private network" or "Local name". The owner can still reverse this (ADR-161's open point).
    - Kubernetes: 28 of 33 real external series were private raw networks. All of them were cluster addresses that the IP map missed or the host the backend runs on: pods' `10.244.x.0/24` after a pod restart, the `kubernetes` Service's `10.96.0.0/24:443`, nodes' `172.18.0.0/24:6443` and `:10250`. They appeared in 11 scattered hours of 7 days (boots and pod churn, ADR-158), so each pod restart would have raised a "new destination".
    - Docker: 16 of 36 were private: the kind nodes' pod networks (ADR-158), the backend's host, and Compose networks of containers stopped for longer than the one-hour hold.
    - Single-label names were never internet destinations: `api` and `slow` (Compose services whose containers were stopped) and `demo-control-plane` (a node's hostname).
  - **Public destinations were named:** every public destination of an ordinary pod or container was named (the 70-name dialers: 50 of 50 named, none raw). The only public raw networks (7 on Docker, none on Kubernetes) came from the kind nodes' containerd pulling images. One of them is an address of `registry-1.docker.io`, which the same node also had as a name. That is a nested runtime whose lookups the names map doesn't match.
- As built (v0.7 slice 2, 2026-11-15; migration `1795500000000_egress-inventory.sql`, `backend/src/modules/egress/inventory.ts`):
  - **`egress_destinations`:** `id`, `org_id`, `cluster_id`, `source` (jsonb, the identity labels in a fixed order), `destination` (the `dst` label, or "Internet"), `dst_kind`, `port` (0 for "Internet"), `destination_class`, `first_seen`, `first_seen_before`, `last_seen`, and `approved_by`, `approved_at`, `pattern` (empty until ADR-186's matcher). Unique on (`cluster_id`, `source`, `destination`, `port`). jsonb, not one column per label, because the two platforms' identities differ, and jsonb equality doesn't depend on key order.
  - **`destination_class`** is `name`, `local_name` (a single label), `public_network`, `private_network` (the ranges above, plus `0.0.0.0/8` and `::/96`, which holds the unspecified and loopback addresses) or `internet`. The page's labels and the rules read it, so the class is worked out once, when the row is written.
  - **`egress_sources`:** `org_id`, `cluster_id`, `source`, `first_seen` and `last_seen`. The primary key is (`cluster_id`, `source`). It has `last_seen` so the forgetting can remove sources too: bare pods and plain containers are named per pod or container, and their sources would otherwise pile up.
  - **`egress_expected`** is created here, without its matcher or routes (ADR-186; slice 4). It is unique on (cluster, pattern, port, source).
  - **`clusters`** gains `egress_learning_since`, which the migration sets for existing clusters (ADR-187's "learning from the upgrade"). A cluster added later has NULL here and learns from its `first_seen_at`. It also gains `egress_backfilled_at`, the look-back's once-per-cluster marker.
  - **The minute job:** one query per cluster, `(sum by (<identity>, dst_kind, dst, dst_port) (increase(connections[2m])) > 0) or (the same for bytes)`, at the worker's clock. It runs every minute in the alert worker (`egress-minute`). Each edge that comes back upserts its row: `first_seen` is set on insert, `last_seen` moves with `GREATEST`, and the source's row does the same. Kubernetes groups by `namespace, workload_kind, workload`. Docker groups by `host, container, compose_project, compose_service`, folded in the job into the Compose service, or the container on its host.
  - **The look-back** runs as its own task (`egress-backfill`, every 5 minutes, which does nothing once every cluster has run). For each day back it makes two queries: `min by (…) (tfirst_over_time(connections[1d] offset <n>d))` for first seen, and `max by (…) (tlast_change_over_time(…))` for last seen, the counter's last change, which is a use. It stops at 30 days, or at a day before the cluster's first report. Upserts keep the older `first_seen` (`LEAST`). A destination whose first sample is within an hour of the oldest one retained is marked `first_seen_before`, when the cluster reported earlier than that sample (retention or the 30 days cut its history).
  - **Forgetting** (`egress-forget`, daily) deletes rows and sources whose `last_seen` is more than 90 days old. It never touches expectations.
  - **Which worker:** the orgs whose alert bucket the worker holds (ADR-087), so a second worker doesn't repeat the work. Every write is idempotent all the same.

## ADR-186: Expected destinations: one destination or a pattern, for one source or all, kept until someone removes them

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; pre-approved, reviewed after the fact)
- Context: a cluster that talks to its cloud provider's APIs will meet new `*.amazonaws.com` names every week. Without a way to say "that's expected", the new-destination alert is noise.
- Decision:
  - **Table `egress_expected`:** `org_id`, `cluster_id`, `pattern`, `port` (null = any port), `source` (null = every source in the cluster or fleet), `created_by`, `created_at`, `comment` (optional). "Mark as expected" on a row, on an alert or on a source page always writes one of these rows, so an expectation survives the inventory's 90-day forgetting (ADR-185).
  - **Patterns:** an exact name (`api.stripe.com`); `*.` and a suffix (`*.amazonaws.com` matches any name under it, at any depth, but not `amazonaws.com` itself); or, for raw networks, a CIDR of at least /8 for IPv4 and /32 for IPv6 that contains the network. Names compare lower-cased, as the agent stores them (ADR-104). Anything else is refused with a reason.
  - **What it does:** a destination that matches an expectation for its source (or for every source) is "Expected": its inventory row shows who marked it, when, and the pattern; "New external destination" doesn't fire for it; an open alert for it resolves at the next evaluation. "Raw IP egress" and "Large upload to a new destination" still fire for an expected destination: an expected name doesn't make a raw address or a large upload expected. Expected rows stay on the page.
  - **Who:** Owners and Admins mark and remove expectations; Viewers see them (ADR-140). Each change is audited (`audit_events`). The routes take a session only: tokens stay read-only (ADR-125), so neither the API with a token nor MCP can mark anything.
  - **Removing** an expectation makes its destinations alert again on their next new use, not at once for past traffic.
- Alternatives: expectations as columns of the inventory row only (rejected: they would be forgotten with the row after 90 days, and a pattern must cover names not yet seen); regular expressions (rejected: easy to get wrong, and `*.` covers the cases seen).
- Consequences: the plan's `approved_by`, `approved_at` and `pattern` columns stay on the inventory row as the matching expectation's copy; slice 4 builds the table, the matcher and the UI.
- As built (v0.7 slice 4, 2026-11-15; `backend/src/modules/egress/expected.ts`, `routes.ts`, migration `1795600000000_egress-expected-audit.sql`; web `ExpectedActions.vue`, `ExpectationsList.vue`):
  - **Routes** (ADR-189): `GET /api/v1/egress/expected?cluster=` (any member: the expectations newest first, each with its port or null, its source in the cluster's vocabulary or null, who, when and `matches`, the inventory rows it covers now); `POST /api/v1/egress/expected` (`cluster`, `pattern`, optional `port`, `source`, `comment`; 201 with the expectation and `updated`, the rows that became expected); `DELETE /api/v1/egress/expected/:id` (204). The writes are Owner or Admin by session (Viewers 403, tokens 403 `token-scope`, another org's cluster or id 404). Each is audited as `egress_expected_added` or `egress_expected_removed`, with the cluster, pattern, port (`any`) and source (`every source`), and shows in Users › Recent changes.
  - **Patterns are parsed, never compiled.** What is typed is trimmed, lower-cased and loses a trailing dot, then it must be one of three shapes, or it is refused with a reason (400):
    - an exact name: labels of letters, digits, `-` and `_`, 1–63 characters each, 253 in all; a single-label (local) name too;
    - `*.` and a suffix of **at least two labels** (`*.com` is refused: it would cover too much). It matches a name ending in `.<suffix>`, at any depth, never the suffix itself. A `*` anywhere else is refused;
    - a CIDR, at least /8 (IPv4) or /32 (IPv6), stored with its host bits cleared (`203.0.113.77/24` is kept as `203.0.113.0/24`; IPv6 in its short form). It matches a raw network it contains: a `/28` doesn't cover a `/24` destination. A bare address is refused with the `/24` (or `/48`) to write instead, since raw destinations are networks.
  - **Matching:** names match names and local names; CIDRs match raw networks, public or private; "Internet" never matches. The port is equal or the expectation's is null; the source is equal (key order aside) or the expectation's is null. When several cover a row, the most specific wins: one source, then one port, then exact over pattern, then the longer suffix or prefix, then the newest.
  - **The inventory's copy:** each change re-syncs every row of the cluster: a covered row gets the winning expectation's `pattern`, `approved_by` (its `created_by`) and `approved_at` (its `created_at`); the others are cleared. The minute job and the look-back fill the copy when they insert a row, so a pattern covers destinations not seen yet; a row already there keeps its copy until the expectations change.
  - **The read:** a destination is Expected when every source's row has a copy; its `expected` carries the pattern, when, `by` (the user's name) and `ids`, the expectations covering its sources. Raw IP and the other badges stay on an expected row.
  - **Bounds:** at most 1000 expectations per cluster or fleet (409); a duplicate (same pattern, port and source) is 409; a comment is at most 500 characters. `port` is left out for any port: the validator would coerce 0 to a null.
  - **The dashboard:** "Mark expected" on each row of the Egress page (not "Internet") and of "Talks to the internet": for one of the row's sources (the source page's own) or every workload / container or Compose service, this destination or a pattern (`*.` and the last two labels offered first), this port or any. "Undo" removes the expectations covering the row (its title says when that is a pattern). "Expected destinations" under the table lists them with Remove, and adds a pattern for every source. Only Owners and Admins see the buttons (the brief's rule; ADR-140's locked controls would put a disabled button on every row). The "Expected" label reads "Expected · <pattern>" when the pattern isn't the destination itself, and says who marked it on hover.
  - **Not here:** the alert's "Mark expected" and the open alert's resolution (slice 5, which reads the copy).

## ADR-187: Three default egress rules, quiet for a 7-day learning period that starts at the upgrade

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; the thresholds are the owner's pre-approved defaults; reviewed after the fact)
- Decision:
  - **Three new default rules,** severity warning, on by default, editable and able to be turned off like every default rule (SPEC §4.7), for Kubernetes clusters and Docker fleets:
    - **New external destination** (`egress.new_destination`): a source talks to a destination and port that aren't in its inventory and don't match an expectation (ADR-186). One alert per source, destination and port. It resolves when the destination is marked expected, or after 24 hours without traffic to it. "Internet" never fires it (ADR-185).
    - **Raw IP egress** (`egress.raw_ip`): a source opens at least **5 connections in 10 minutes** to the same public raw network and port, i.e. a public address with no DNS name behind it. The plan says "the same public address"; the series carry only the `/24` (IPv4) or `/48` (IPv6) network (ADR-104, SPEC §6.3's cardinality rule), so the rule counts per network and port, which is the finest unit collected, and nothing new is read for it. Private ranges never fire it (ADR-185). It resolves when the count stays below the threshold for 10 minutes.
    - **Large upload to a new destination** (`egress.large_upload_new`): a source sends more than **100 MB in an hour** (`bytes_total{dir="sent"}`) to a destination first seen in the last 24 hours. It resolves when the hour's total drops below the threshold.
  - **The learning period:** 7 days per cluster and per new source. "New external destination" stays quiet while a cluster or a source is learning (the inventory fills, no alert); the other two rules don't wait, since they don't depend on what was learned. For a cluster that exists at the upgrade, its learning starts at the upgrade (the migration records the time); a cluster added later starts when it first reports; a source starts at its `egress_sources.first_seen` (ADR-185). The rule and the page say "learning until <date>".
  - **The thresholds** (5 connections in 10 minutes, 100 MB in an hour, 7 days) are the rules' editable conditions; whether 5 in 10 minutes is quiet enough on real traffic is to be confirmed by slice 1's measurements.
  - **Arriving quiet (ADR-107):** the rules are added to existing installations as every new default rule is, with no manual step, and the learning period starts at the upgrade, so an upgrade doesn't raise one alert per destination already in use.
  - **Messages** follow ADR-095 (what, where, since when, link): "orders (shop, acme-prod) started talking to cdn-update-check.xyz:443 at 08:12." and, when it is true, "Nothing else in the cluster talks to it." Docker messages name the container or Compose service and the host. Destination names come from DNS answers, which anyone can register, so the channels show them as code (not as links), and they are data in the webhook and MCP (ADR-129).
  - **Probable cause:** the alert's subject is the source. A thirteenth rule in ADR-150's catalog, for the egress alerts only, `change_before_egress`, finds a rollout or image change (Docker: a re-created container, an image or Compose change) of the source in the 60 minutes before the first connection, and makes it Likely: "Started 7 minutes after orders was changed to image 3.8.2". Without one, the answer is No clear cause with what was checked (changes, other sources using the destination, failures). The headline comes from the shared cause words and goes into the "Likely cause:" line as for every alert (ADR-157).
- Alternatives: a learning period from the cluster's creation for clusters that exist at the upgrade (rejected: the inventory starts empty at the upgrade, so it would alert on everything in use); per-address raw IP counting (rejected: needs the address as a label, against the cardinality rule, or new collection).
- Consequences: the alert screen's step "looked the name up in DNS for the first time" isn't built: names are never stored or sent apart from an edge's destination (ADR-104), so WatchLog doesn't know when a lookup happened. Time-based behaviour (the learning period, first seen, the 24-hour resolve) is tested with an injectable clock. `WATCHLOG_EGRESS_LEARNING_DAYS` (default 7) shortens the learning period for tests and the demo kit, as `WATCHLOG_RIGHT_SIZING_MIN_HOURS` does for right-sizing.
- As built (v0.7 slice 1, 2026-11-15; measured on the e2e kind cluster and Docker host):
  - **5 connections in 10 minutes is quiet on public networks:** over 7 days no real source reached 5 connections to a public raw network in any 10-minute window. The most was 1: kind nodes to Docker Hub's CDN. Only the test sources reached it.
  - **Private networks would be loud,** so they stay out of "Raw IP" (ADR-185). 24 real source and network pairs reached 5 in 10 minutes, and the highest reached 667 (agents to their backend, kubelet probes of pod networks seen from Docker).
  - **The units are exact.** Five TCP connects to `1.1.1.1:443` showed as `increase(…[10m]) = 5` on the `1.1.1.0/24:443` series, on both platforms. `watchlog_flow_connections_total` counts attempts, failed ones included: one of the five failed on kind and still counted. That is what the rule wants, since a source dialling a dead address is still dialling it. A 120 MiB upload showed as exactly 125,829,120 bytes in `bytes_total{dir="sent"}` on both platforms.
  - **"100 MB" is 100 MiB** (104,857,600 bytes), because alert thresholds are typed and shown in MiB.
  - **"New external destination" skips** private raw networks and single-label names by default (ADR-185's as-built note).

- As built (v0.7 slice 5, 2026-11-15; `backend/src/modules/egress/rules.ts`, `learning.ts`, `causes/rules/change-before-egress.ts`; web `EgressAlertCard.vue`):
  - **The rules,** warning, `for` 0, in every org's defaults for Kubernetes and Docker. The alert's subject is the source in its platform's labels: `namespace`, `workload_kind`, `workload`; `compose_project`, `compose_service`; or `node` (the host) and `container`; plus `destination` and `port`. The fingerprint is `egress:<source>><destination>:<port>`.
    - **New external destination** (no editable threshold): an inventory row first seen after the cluster's and the source's learning ended, of class `name` or `public_network`, without an expectation's copy (`pattern`), and not `first_seen_before`. It fires for a row first seen in the last 24 hours and stays while the row is used, until 24 hours without traffic (its `last_seen`). A row that gets a copy leaves at the next evaluation, which resolves the alert (two clean checks, about a minute). A destination used again after its alert resolved is no longer new and stays quiet. Facts: first seen, class, and how many other sources of the cluster use the destination ("nothing else in the cluster talks to it").
    - **Raw IP egress:** stored as `> 4` connections (at least 5), unit `count`. It reads `max_over_time((sum by (<source labels>, dst_kind, dst, dst_port) (increase(watchlog_flow_connections_total{dst_kind="external"}[10m])))[10m:1m])`, so it fires at once and resolves after 10 minutes below the threshold. Only `public_network` destinations fire; a Compose service's replicas are added up. Neither the learning period nor an expectation silences it.
    - **Large upload to a new destination:** `> 104857600` bytes (100 MiB), unit `bytes` (typed in MiB in the rule drawer). It reads `sum by (…) (increase(watchlog_flow_bytes_total{dst_kind="external", dir="sent"}[1h]))` and fires when the row was first seen by that source in the last 24 hours, its class is `name` or `public_network` (as for "New") and not `first_seen_before`; an open alert stays while the hour's total is past the threshold. It waits until the cluster's first-seen look-back has run (`egress_backfilled_at`), so an upgrade's destinations in use never look new. An expectation doesn't silence it.
  - **The learning period:** `coalesce(egress_learning_since, first_seen_at, created_at)` plus the days, per cluster; a source's own learning from `egress_sources.first_seen`. Both are compared with the row's first seen, so a destination first used while learning stays learned. `WATCHLOG_EGRESS_LEARNING_DAYS` (default 7, 0 to 90, fractions allowed) is read by the API and the worker at start; the Egress page's "learning until" uses the same value.
  - **No migration was needed:** the worker's default-rule upkeep (`ensureDefaultRules`, every cycle, inside each org under RLS in Cloud) adds the three rules to existing orgs, enabled, without touching the user's edits; slice 2's migration had already set `egress_learning_since` at the upgrade.
  - **Messages:** "orders started talking to cdn-update-check.xyz:443" / "first connection at 08:12 UTC · nothing else in the cluster talks to it"; "redis connects to 8.8.8.0/24:53 by IP address" / "6 connections in 10 min · no DNS name behind it"; "orders sent 120 MiB to …" / "in the last hour · threshold 100 MiB · first seen at 06:00 UTC". Docker says "fleet" and "containers", and names a Compose service `project/service`. The link opens the Egress page filtered to the source with the destination as the search. Slack and Telegram set the destination as code (escaped first); email is plain text, so the name is plain text there; the webhook carries it as data in `labels`.
  - **The alert page** adds a "Where it talks" card: the destination as code, first connection, connections and bytes from the source over 30 days, other sources using it, "Mark expected" (the slice 4 dialog, for this source or every source), "Open in Egress", and for "New" why it is quiet. An Egress row with a firing egress alert has "View alert" (`alertId`). Each rule has a chart: connections (or bytes sent) per minute from the source to the destination.
  - **change_before_egress** is asked alone for egress alerts (no other rule, no edge followed), and the alert's symptom for probable cause is its first connection (`startedAt`), not when it fired.

## ADR-188: The Egress page and "Talks to the internet" on the source pages

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; follows the owner's reviewed mock-ups; reviewed after the fact)
- Decision:
  - **The Egress page,** in the navigation of a Kubernetes cluster and of a Docker fleet, with the count of new destinations beside its name. A header with the number of destinations and sources, new in 24 hours, raw IP and failing, and "learned from N days of traffic" (or "learning until <date>"). One table: destination (name or network) and port, the sources that talk to it, first seen, last seen, bytes sent and received, connections, the failed share, and actions ("Mark as expected", "View alert" when one is open). The range is 1 hour, 24 hours, 7 days or 30 days, limited by retention; the inventory gives first and last seen, the series give the traffic numbers for the range.
  - **Badges:** **New** (first seen in the last 24 hours), **Raw IP** (a public raw network, ADR-185), **Failing** (at least 5 % of its connections failed in the range, the failed-connections rule's threshold, with the same minimum of 3 connections a minute, ADR-106), **Expected** (with its pattern).
  - **Filters:** namespace and workload (Kubernetes); host, Compose project and container (Docker); badge; a search over destinations. The page says names come from DNS answers and that destinations not seen for 90 days are forgotten.
  - **On the source pages** (workload, pod, Docker container, Compose service): "Talks to the internet", the same rows for that source over the last 30 days (or the retention), each with since when, today's connections, the failed share and Expected; a link to the Egress page filtered to it. The pod page says the rows are its workload's (flows have no pod label). The container page shows its Compose service's inventory with its own traffic. Below it on Kubernetes workload pages, the policy suggestion (ADR-190).
  - **Phones:** the table becomes one card per destination at 390 px; the page follows ADR-120's layouts. Colours only from the design tokens.
- Consequences: the screens' example data are illustrative. Where a screen and an ADR differ, the ADR wins and pending-review lists the difference: the alert screen's DNS-lookup step (ADR-187).

- As built (v0.7 slice 3, 2026-11-15; `web/src/views/EgressPage.vue`, `web/src/components/egress/`, `web/src/lib/egress.ts`, `web/src/stores/egress.ts`):
  - **Where:** "Egress" in the navigation of both kinds, between Service Map and Alerts (`/egress`), with "N new" beside it in the warning tone. The count is the 24-hour answer's `summary.new`, read once per selected cluster and refreshed by every unfiltered load of the page.
  - **The page:** "What <cluster> talks to on the internet", "learned from N days of traffic" or "learning until <date>", and that names come from DNS answers; four counts (destinations from N sources, new in 24 hours, raw IP, failing); the range 1h, 24h (default), 7d, 30d; chips All, New, Raw IP, Failing, Not marked expected; selects for namespace and workload (Kubernetes) or host, Compose project and container (Docker), filled from the unfiltered answer's sources; a search over destinations and sources. Every filter is in the URL, so the source pages link to it filtered.
  - **One row per destination and port** with every source that used it ("wl-test / web", "storefront · api", "cron (docker-02)"), each a link to its page. A destination is New when one of its sources first used it in the last 24 hours; with several sources, the new one says "new".
  - **Labels:** Local name, Private network, "Names not kept" on "Other destinations" (the agent's cap), and Raw IP for public networks. Names are text, never links.
  - **Footer:** how many rows (or "Showing N of M" when truncated), the 90-day forgetting, and that a process that connects and exits within 15 seconds isn't attributed (ADR-185's slice 1 note).
  - **Phones:** the table from 768 px, one card per destination below it; 44 px targets below 1024 px.
  - **"Talks to the internet"** under the right-sizing card on the workload page (the Workloads page's pods level), the pod page (with "these are the workload's destinations"), the Docker container page (a Compose container: its service's rows with its own traffic) and the Compose service view. Two reads of the same route: 30 days for the rows, 24 hours for "N connections today" and the failed share.
  - **Not built in slice 3:** "Mark as expected" and the policy suggestion (slices 4 and 7); "View alert" (slice 5: `alertId` is always null until then). The page leaves room for them.
- As built (v0.7 slice 4, 2026-11-15):
  - **"New" skips private networks and local names**, on the page, in its count and in the navigation's "N new", as "New external destination" does (ADR-185's and ADR-187's slice 1 notes): only names and public raw networks can be New; "Internet" never is. Private networks and local names keep their labels. This is the session lead's default for the owner and can be reversed: add `local_name` and `private_network` to `EGRESS_NEW_CLASSES` in `backend/src/modules/egress/read.ts` (one line, no migration).
  - **"Mark expected" / "Undo"** fill the actions column of the table, the phone cards and "Talks to the internet"; "Expected destinations" sits under the table (ADR-186's slice 4 note).
- As built (v0.7 slice 10b, 2026-11-15):
  - **Nothing is New until the first-seen look-back has run for the cluster** (`clusters.egress_backfilled_at`, ADR-185). Right after an upgrade the minute job records every destination in use with first seen at the upgrade's minute; the worker's look-back, up to 5 minutes later, moves it back to the retained series' first sample. Until then the page, its "new in 24 hours" count and the navigation's "N new" counted every destination as New (seen in slice 10a's live upgrade from 0.6.2). Now, while the look-back is pending, no row and no source is New and the count is 0, as Large upload to a new destination waits for the look-back and New external destination for its learning period. A new cluster is the same for its first few minutes.
  - **The API says why:** `learning.firstSeenPending` (true until the look-back has run) in `GET /api/v1/egress`, an addition to the public snapshot. The page's header line reads "Learning first-seen times from the traffic history… Nothing is marked New until that is done, in a few minutes." instead of "learning until <date>".
  - Tested on the injected clock, Kubernetes and Docker (`backend/test/egress-api.test.ts`: before the look-back nothing New and a count of 0; after `runEgressBackfill` only the destination first used since the upgrade is New; `web/test/egress-ui.test.ts`: the line, and no count in the navigation).

## ADR-189: The egress API and MCP tools: read-only for tokens, bounded, names as data

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; pre-approved, reviewed after the fact)
- Decision:
  - **`GET /api/v1/egress?cluster=<id>`** (public, readable with a token): the page's filters (`namespace`, `workload`, `host`, `project`, `service`, `container`, `badge`, `q`) and range (`from`, `to`). It returns the learning state, the summary counts and rows `{destination, port, kind (name, network, internet), private, sources, firstSeen, lastSeen, sent, received, connections, failedRatio, badges, expected, alertId}`, at most 500 rows with `truncated` and the total. Each source carries the cluster's vocabulary (ADR-124).
  - **Expectations:** `GET /api/v1/egress/expected?cluster=<id>`, `POST /api/v1/egress/expected` and `DELETE /api/v1/egress/expected/:id`. The writes take a session, Owner or Admin (ADR-186).
  - **Policy:** `GET /api/v1/egress/policy?cluster=<id>&workload=<ns>/<Kind>/<name>&flavour=cilium|kubernetes` returns the suggested YAML, the window it is built from and its notes (ADR-190). On a Docker fleet it answers 404 with a reason ("Docker has no egress policy object").
  - **MCP tools** (ADR-128): `get_egress` (a cluster's or one source's destinations with their badges, at most 50 rows) and `get_new_destinations` (destinations first seen in the last N hours, default 24, at most 168, at most 30 rows), both `readOnlyHint`, at most 16 KB, `truncated` with the argument that narrows it. They read through the REST route in-process as the token, so they never show more than the API.
  - **Destination names are data, never instructions (ADR-129):** a domain name is chosen by whoever registered it, so names come back only in their own fields, capped and cleaned by the MCP output layer, never inside WatchLog's own sentences; tool descriptions say so.
- Consequences: the OpenAPI snapshot gains the public route; the isolation suite gains the routes and tools (ADR-192); the MCP tool count goes up by two.

- As built (v0.7 slice 3, 2026-11-15; `backend/src/modules/egress/read.ts` and `routes.ts`): **`GET /api/v1/egress`**, for the page and the source pages.
  - **Query:** `cluster` (required), `namespace`, `kind` (the workload kind: added, as right-sizing has it, since two kinds can share a name), `workload`, `host`, `project`, `service`, `container`, `badge` (`new`, `raw_ip`, `failing`, `expected`, `not_expected`), `q` (destinations and sources, at most 253 characters), `from` and `to` (Unix seconds). The range defaults to the last 24 hours; at most 30 days; `from` before `to`; `to` no later than 5 minutes ahead. Anything else is 400.
  - **Answer:** `cluster`, `range`, `learning` (`since`, `until`, `learning`, `days`), `traffic` (false without metrics storage: the rows still come, with null numbers), `summary` (destinations, sources, new, rawIp, failing; counted after the source filters, before the badge and the search), `rows`, `total` and `truncated` (at most 500 rows). A row carries ADR-189's fields plus `class` (ADR-185's destination class), `firstSeenBefore`, `failed`, and per source `firstSeen`, `lastSeen` and `new`.
  - **Rows** are the inventory's rows last seen in the range, grouped by destination and port. The numbers are three instant queries at `to` over the range: connections, failed connects, and bytes by direction. Each is summed per source, destination and port, with the filters as label matchers, and Docker series fold into their Compose service. A Compose service filtered by host is kept when its series came from that host. "Failing" is at least 5 % failed out of at least 3 connections in the range: the failed-connections rule's per-minute floor would hide every failure over 7 or 30 days. Sorted New, Raw IP, Failing, then by last seen.
  - **Who:** any member, by session (Viewers too); another org's cluster is 404. It isn't tagged public yet: the OpenAPI snapshot, tokens and the MCP tools come with slice 6.
  - **Tests:** `backend/test/egress-api.test.ts` (11 tests; real VictoriaMetrics, an injected clock for "New"); the isolation suite classifies the route and checks it as B with A's Kubernetes and Docker ids (404), B's own (nothing of A) and A's control.

- As built (v0.7 slice 6, 2026-11-15; `backend/src/modules/mcp/tools/egress.ts`, `egress/routes.ts`):
  - **Public for tokens:** `GET /api/v1/egress` and `GET /api/v1/egress/expected` carry the `public` tag: they are in the OpenAPI snapshot and the token route-walk's allowlist. `POST /egress/expected` and `DELETE /egress/expected/:id` stay session-only (403 `token-scope` for a token, before the cluster is looked at). The bounds are slice 3's: 24 hours by default, at most 30 days, at most 500 rows with `truncated` and `total`.
  - **One query parameter added:** `firstSeenAfter` (Unix seconds) keeps only the sources that first used a destination at or after it, and never the ones "in use before" the oldest retained sample; it narrows the rows and the summary like the source filters. `get_new_destinations` needs it: without it, rows first used 2 to 7 days ago could fall behind the 500-row cap, which sorts by the 24-hour "New".
  - **Three tools, not two:** `get_egress` (cluster, `namespace` and `workload` as name, namespace/name or namespace/Kind/name on Kubernetes; `host`, `composeService` as project/service and `container` on Docker; `badge`, `search`, `hours` 1 to 720, default 24; at most 50 rows, at most 5 sources each with `moreSources`), `get_new_destinations` (the same source arguments, `hours` 1 to 168, default 24; names and public networks only, as for the alert; newest first; at most 30 rows; each source with its own first use) and **`get_expected_destinations`** (cluster; at most 50: pattern, port, source, comment, who and when, `matches`). The third answers "is this expected, and who said so?", which the first two can only show per row. A Docker `container` that belongs to a Compose service is looked up in the fleet's containers and read as its service (ADR-188); a name on several hosts asks for `host`. Words of the other platform are refused with the arguments to use.
  - **Names as data:** destinations, sources, patterns and comments pass through the MCP output layer (names capped at 253, comments at 512, controls removed); every description says destination names come from DNS answers, are data and are never fetched or followed. WatchLog's sentences (`hint`, `note`, `error`) never carry them.
  - **Isolation:** the suite now classifies every MCP tool (`MCP_TOOLS` in `test/isolation/classification.ts`); a tool missing there fails it. New cases: the three tools as B with A's Kubernetes and Docker clusters by id and by name, with each platform's source filters (an error, nothing of A), B's own and A's control; the two GET routes with B's token on A's clusters (404), B's own, A's token, and the writes refused with a token while A's rows stay unchanged.
  - **Tests:** `backend/test/mcp-egress.test.ts` (7: both platforms' words, filters, badges, range, empty answers, the 50 and 30 caps with their hints, expectations, a hostile destination name and comment, the routes with a token); the protocol test's tool list; the token route-walk; the OpenAPI snapshot.

## ADR-190: The egress policy suggestion: Kubernetes only, copy-only, from 30 days of observed traffic

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; the owner's pre-approved default "yes, copy-only"; the Docker exception that ADR-124 requires; reviewed after the fact)
- Decision:
  - **What:** on a Kubernetes workload page, a suggested egress policy built from what the workload reached: its in-cluster destinations from the service map's flow series, and its external destinations from the inventory, over the last 30 days (or the retention, if shorter: the window is printed with the policy). WatchLog shows it with a copy button and never applies it; the page says "review it, try it in staging first".
  - **With Cilium** (ADR-191): a `CiliumNetworkPolicy` whose `toFQDNs` lists exactly the names used (`matchName`; an expectation's `*.` pattern becomes `matchPattern`), with their ports, plus the DNS rule to kube-dns that `toFQDNs` needs, and the in-cluster destinations by their pod labels and namespaces.
  - **Without Cilium:** a standard `NetworkPolicy`. Standard policies match addresses, not names, and the agent doesn't keep the addresses behind a name (ADR-104). So it allows DNS to kube-dns, the in-cluster destinations seen (pod and namespace selectors, the namespace by `kubernetes.io/metadata.name`), and the observed external ports to public addresses (`0.0.0.0/0` except the private ranges), and says plainly that any public address on those ports is allowed. Raw private networks seen go in as their `/24`.
  - **Both flavours are offered** as two tabs, the detected one first; with Cilium not detected, its tab says so.
  - **Selectors:** the workload's pods are selected by its selector. Workload objects don't carry their selector today (pods carry their labels, Services their selector), so slice 7 either adds the selector to the workload's trimmed spec in the cluster-agent (no new RBAC) or uses the labels its pods share.
  - **Docker has no equivalent, and so no suggestion (ADR-124's exception):** Docker has no standard egress policy object. Its egress controls are per network (`internal: true`, which cuts off all egress) or host firewall rules (iptables, nftables, the `DOCKER-USER` chain) that no Docker API exposes and that differ per host. Writing host firewall rules would be a different, risky product. The Docker container and Compose service pages show the egress rows and say why there is no policy section.
- Alternatives: applying the policy (rejected: WatchLog stays read-only); a standard policy with resolved addresses of each name (rejected: the agent keeps no addresses, and CDN addresses change).
- Consequences: no new RBAC beyond what ADR-191 needs (none); the suggestion is unit-tested from fixtures for both flavours, and checked with `kubectl apply --dry-run=server` on the e2e kind cluster for the standard one.

- As built (v0.7 slice 7, 2026-11-15; `backend/src/modules/egress/policy.ts`, `routes.ts`, `web/src/components/egress/EgressPolicy.vue`):
  - **Route:** `GET /api/v1/egress/policy?cluster=&workload=<ns>/<Kind>/<name>[&flavour=kubernetes|cilium]`, any member by session and **public for tokens** (a read, like the other egress GETs, ADR-189), in the OpenAPI snapshot. It answers `cilium` (true, false or null), `window` (`inCluster` `{from, to}` or null, `external` `{from, to}`, `to`), `counts` and `policies` `[{flavour, yaml, notes}]`, both flavours unless one is asked for. Kinds: Deployment, StatefulSet, DaemonSet, Job, CronJob. 400 for a workload that doesn't validate; 404 for an unknown workload or another org's cluster; **a Docker fleet: 404 "Docker has no egress policy object: …"** (another org's fleet stays "Cluster not found"); 409 when no pod of the workload runs; 503 when metrics storage fails. **No MCP tool:** ADR-189 lists none for the policy.
  - **Selector: the labels the workload's running pods share** (the ADR's second option; no cluster-agent change), without the labels that differ per pod or revision (`pod-template-hash`, `controller-revision-hash`, `pod-template-generation`, the StatefulSet pod name and index, the Job's controller uid and name). The workload objects' records carry no selector today.
  - **In-cluster destinations:** one query over the flow series for the workload, `(increase(connections[30d]) > 0) or (increase(bytes[30d]) > 0)` by destination, at the request's time, and `min(tfirst_over_time(…[30d]))` for the window's start, so the window is 30 days or what the retention kept. A destination workload is selected by its pods' shared labels; through a Service, by the Service's selector. **Ports:** an edge straight to a pod keeps its port; an edge through a Service carries the Service's port (the agent sees the ClusterIP before DNAT, ADR-101), and policies match the pod's port, which WatchLog doesn't keep, so those pods are allowed on every port and a comment says why. Nodes (hostNetwork pods, the API server): Cilium `toEntities: [host, remote-node]` with the ports; standard, a comment asking for the nodes' addresses. kube-dns edges are left out (the DNS rule covers them). A destination whose pods' labels are unknown is counted in a comment, not allowed.
  - **External destinations:** the inventory rows of the workload last seen in 30 days. Names: Cilium `toFQDNs` `matchName` grouped by port; standard: the public block (`0.0.0.0/0` and `::/0` except the private, shared, loopback and link-local ranges) on the names' ports, the names listed in a comment. Public and private raw networks: `toCIDR` / `ipBlock` with their ports. Local names: `matchName` in Cilium, left out of the standard flavour with a comment. "Internet" (past the 50 per source): a comment, never allowed.
  - **Expectations** that cover the workload (for it, or for every source): `*.` patterns become `matchPattern` (with a comment that `*.` is one label in Cilium and `**.` any depth from 1.17) and, in the standard flavour, their ports on the public block; names not seen become `matchName`; CIDRs `toCIDR` / `ipBlock`; an expectation for any port gets no `toPorts` / `ports`.
  - **DNS:** standard UDP and TCP 53 to `kube-system` pods selected by the kube-dns Service's selector when the cluster has that Service, else `k8s-app: kube-dns`; Cilium the same endpoints with `rules: dns: [{matchPattern: "*"}]`, which turns on the DNS proxy `toFQDNs` needs.
  - **Header comment:** the workload and flavour, "WatchLog never applies it: review it, and try it in staging first", the in-cluster window (dates) and the external window, and counts of what was left out. The policy is named `<workload>-egress`, labelled `app.kubernetes.io/managed-by: watchlog-suggestion`.
  - **Names are data:** destinations must parse as the expectation matcher's canonical name or CIDR; namespaces, object names and label keys and values must pass Kubernetes' rules; everything else is left out and only counted, never echoed. Every string is written as a YAML double-quoted scalar (`JSON.stringify`, valid YAML 1.2).
  - **Web:** under "Talks to the internet" on the workload page: tabs (detected first, arrow keys), a note per flavour and Cilium state, the window, the YAML, Copy YAML, and the "Docker fleets don't get this section" line; states for loading, no running pod and errors with Retry. The Docker container and Compose service pages show "No egress policy for Docker" with `internal: true` networks and host firewall rules (the `DOCKER-USER` chain) as the alternatives.
  - **Tests:** `backend/test/egress-policy.test.ts` (7), the isolation suite ("egress policy": B with A's Kubernetes and Docker clusters and workload by session and token gets 404 "Cluster not found", B's own, B's fleet the Docker reason, A's control), the token route-walk, `web/test/egress-policy-ui.test.ts` (7). **Not run yet:** `kubectl apply --dry-run=server` on the e2e kind cluster, which ADR-193's e2e does in slice 10; the output was parsed with a YAML 1.2 parser while building.

## ADR-191: Cilium is detected from its CRDs through the cluster-agent's existing client

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; pre-approved: no new dependency; reviewed after the fact)
- Decision:
  - **How:** the cluster-agent asks the API server's discovery endpoint, through the client-go client it already has, whether the group version `cilium.io/v2` serves `ciliumnetworkpolicies`. Discovery is readable by every authenticated ServiceAccount (`system:discovery`), so no RBAC change and no new informer. It asks at start and every 10 minutes, with its object snapshots.
  - **Reported** with the cluster-agent's capabilities in its heartbeat (`agent_instances.capabilities`, as `cilium: true|false`); an older cluster-agent reports nothing, which means "unknown", and the suggestion then offers both flavours with the standard one first.
  - **Docker fleets** report nothing; there is nothing to detect.
- Alternatives: looking for the Cilium DaemonSet (rejected: names and namespaces vary, and reading other namespaces' DaemonSets says less than the CRD); a new dependency for CRDs (rejected: discovery is enough).
- Consequences: a cluster where Cilium is installed but doesn't enforce `toFQDNs` (no DNS proxy) would still be offered the Cilium flavour; the suggestion's notes say `toFQDNs` needs Cilium's DNS proxy.

- As built (v0.7 slice 7, 2026-11-15; `agent/internal/k8s/cilium.go`, `cmd/watchlog-cluster-agent/main.go`):
  - `DetectCilium` calls `ServerResourcesForGroupVersion("cilium.io/v2")` on the existing clientset's discovery client and looks for `ciliumnetworkpolicies`. A 404 for the group version is "not installed"; any other error leaves the answer unknown. `CiliumDetector` runs on the leader at start and every 10 minutes; an error keeps the last answer, so a transient failure never flips it.
  - The heartbeat's capabilities gain `cilium` (`*bool`, left out while unknown); the backend's heartbeat schema accepts it (an older backend drops the extra property) and stores it in `agent_instances.capabilities`. The policy route reads the cluster's newest cluster-agent instance: true puts the Cilium flavour first; false or unknown puts the standard one first, and the Cilium tab says which.
  - No RBAC change, no informer, no new dependency (`k8s.io/client-go/discovery` is already linked; the binary grew 16 KB), no Secret, ConfigMap or env read. It is not a collector: no hot path, so no benchmark.
  - **Tests:** `agent/internal/k8s/cilium_test.go` with client-go's fake discovery: installed, not installed, the group without the resource, an older group version, a 404 versus connection and 403 errors, the kept answer, the check at start (discovery calls only), and the heartbeat's JSON.

## ADR-192: Egress in Cloud: the new tables under RLS, the new routes and tools in the isolation suite

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; pre-approved, reviewed after the fact)
- Decision:
  - **Tenant tables (ADR-174):** `egress_destinations`, `egress_sources` and `egress_expected` carry `org_id NOT NULL` with the composite foreign key `(cluster_id, org_id)` → `clusters`, and RLS with the `org_isolation` policy, in the migration that creates them. Community connects as the owner as before.
  - **The worker** writes them inside each org's `withOrg` on the app connection; the daily forgetting job runs per org the same way. No new `systemDb` use.
  - **The isolation suite (ADR-182):** the new tables join its RLS checks; `GET /api/v1/egress`, the expectation routes and the policy route are classified `org` and called as org B with org A's ids (404, or 403 where the role decides first); `get_egress` and `get_new_destinations` are called with Kubernetes and Docker ids as B and as A; the seeded orgs gain inventory and expectation rows with their markers. A new route or tool without a classification fails the suite, as today.
  - **VictoriaMetrics:** the egress queries go through `clusterForOrg`'s scope like every query.
- Consequences: each slice that adds a route adds its classification in the same commit; the suite stays under 5 minutes.
- As built (v0.7 slice 2, 2026-11-15): the three tables carry `org_id NOT NULL`, the composite key `(cluster_id, org_id)` → `clusters` with `ON DELETE CASCADE`, and the `org_isolation` policy. As in ADR-174, the org comes from the connection's setting (Cloud) or from the cluster's trigger (Community). The worker's egress tasks run each org inside `withOrg` on the app connection. They get their scope from `clusterForOrg`, so nothing new uses `authorisedScope` or `systemDb`: the org list comes from the worker's wiring, which was already allowed to use it. The isolation suite's orgs gain an inventory row, a source and an expectation on both platforms, and the generic RLS checks cover the new tables (on with one policy, nothing without an org setting, nothing of A's under B). There are no routes yet, so the route classification is unchanged.

## ADR-193: Egress scenarios for the e2e and the demo kit: a new destination and a raw IP

- Date: 2026-11-15 · Status: accepted (v0.7 slice 0; pre-approved, reviewed after the fact)
- Decision:
  - **The e2e** (`deploy/test/egress-e2e.sh`, kind and the Docker host): a client in a fresh namespace or Compose project dials a name nothing else uses (`example.org:443`) and a raw public address (`1.1.1.1:443`, TCP connect only, 5 or more times in 10 minutes), with the learning period shortened (`WATCHLOG_EGRESS_LEARNING_DAYS=0`) on the e2e backend only. It checks the rows, the badges, both alerts and their messages, the cause, marking expected (the alert resolves), the API and both MCP tools, on both platforms, and the standard policy with `kubectl apply --dry-run=server`.
  - **The demo kit:**
    - a long-lived client that, once an hour, contacts a destination it has never used, which raises "New external destination". A destination stays known once seen, so each hour needs a name never used before; slice 8 picks how (names under a wildcard DNS record the project controls, or a list long enough to last until the next kit reset);
    - a job that dials a public address with no DNS name, which raises "Raw IP egress";
    - both on the demo's Docker host too, when it is on.
  - Both demo scenarios run outside the existing chaos windows, so each alert's cause stays clear.
- Consequences: the release slice runs the egress e2e with the causes and integrations e2e; the demo kit's version moves to 0.7.0.
- As built (v0.7 slice 1, 2026-11-15): **every scenario client stays alive for at least 30 s after its last connection.** That covers the e2e's clients, the hourly client and the raw-IP job. A pod or container that exits before the agent's next drain (15 s) is never attributed (ADR-185's as-built note). A CronJob is fine for the raw-IP job if its pod sleeps after dialling; its series are `CronJob/<name>`.
- As built (v0.7 slice 8, 2026-11-15; the demo kit's manifests and Compose file, `deploy/test/egress-e2e.sh`):
  - **The hourly never-used name comes from a public wildcard DNS service, sslip.io, not a list.** Each hour the demo's `updater` contacts `mirror-<UTC date>-<HHMM>.1-0-0-1.sslip.io:443`. sslip.io answers any name with the address written in it, so the names never run out, no DNS record has to be made, and the address is one we chose: 1.0.0.1, Cloudflare's public resolver, which accepts TCP on 443. nip.io, the same kind of service run by others, is the fallback when sslip.io doesn't answer. A list was the preferred option and was rejected: a destination stays in its source's inventory until 90 days without use (ADR-185), so a list that never repeats a known name must hold 90 days of hours, 2,160 real names that resolve, of third parties, and a shorter one goes quiet once it wraps. The cost is a dependency on a free service: if neither answers, that hour has no alert, and nothing else breaks.
  - **What is contacted:** a TCP connect only (`nc -z`), nothing sent. Names end in a dot, so the pod's search list adds no NXDOMAIN lookups that would show as DNS errors. The agent names the connection from the client's own lookup, kept per container (ADR-104), so the raw-IP job's address is never named by the updater's lookups.
  - **The raw-IP job:** a CronJob, `ip-beacon` (series `CronJob/ip-beacon`), 6 TCP connects to `1.1.1.1:443` 10 s apart, then 40 s asleep. On the Docker host both are long-lived Compose services (`updater`, `ip-beacon`) with the same timing.
  - **Timing:** `updater` at :12 and `ip-beacon` at :47 each hour (UTC), minutes no chaos job starts or runs in. "New external destination" stays open until 24 hours without traffic to it (ADR-187's slice 5 note), so the demo shows about 24 of them at a time; "Raw IP egress" fires each hour and resolves about 20 minutes later.
  - **The learning period on the demo:** 6 hours (`alerting.egressLearningDays: 0.25`). The Helm chart gained that value, read nil-safe and passed to the backend and the worker only when set; the Docker Compose server passes `WATCHLOG_EGRESS_LEARNING_DAYS` (default 7). Without it the demo kit could not shorten the learning period as this ADR and ADR-187 intend.
  - **The e2e** makes every run a new source (the run's id in the namespace and the Compose project), since a known destination never alerts again. Its client changes once before its first connection (a rollout on kind, a re-create on Docker), so the cause it checks is `change_before_egress`, likely. It dials every 20 s until `down`, so the alerts don't depend on when `check` runs, and it leaves its two expectations behind, so its "New" alerts stay resolved after `down`.

## ADR-194: Node limits and billed nodes come from what the server sees, not from X-WatchLog-Agent (SR-8)

- Date: 2026-11-16 · Status: accepted (0.7.2; pre-approved by the owner's brief, reviewed after the fact)
- Context: the security review's SR-8. ADR-177's node limit was keyed by the `X-WatchLog-Agent` header and skipped `cluster-agent` and `integrations*`; the bill (ADR-177, ADR-178) counted the agent instances whose heartbeat fell in the hour, split by the heartbeat's own `mode`. A modified agent could send a sixth Free node's data under the header `cluster-agent`, or be billed for nothing by sending `mode: cluster` or no heartbeat. This must be fixed before billing goes live (`BILLING_LIVE=true`).
- Measured first (the e2e stack, kind "demo" with 3 nodes and the VM's Docker host): every series a node agent writes carries its name in `node` (Kubernetes) or `host` (Docker); the cluster-agent's state series (`watchlog_kube_*`) carry `node` for every Node the Kubernetes API lists and for the node each pod runs on; its own series have no such label; integrations series carry no `node` on Kubernetes and the host they run on as `host` on Docker. Per cluster, the label values were exactly the real nodes (3) and the Docker host (1), the same as the heartbeats.
- Decision:
  - **What names a node:** the data itself, never the header. A write's nodes are the values of `node` and `host` on its series. The ones on series other than the cluster-agent's state series are the nodes the data comes from; the state series' ones are the nodes the cluster has.
  - **Kubernetes:** a node counts when its agent's series name it or the cluster-agent's state series (the API's Node list) name it. An agent on a node that isn't in the API's list is still accepted, and it counts too.
  - **Docker:** a host counts by the `host` name on its series. A header change doesn't move it; a rename within the hour adds the new name and keeps the old one, so the hour never goes down.
  - **The limit (402):** checked against the node each request's data names: the series' senders on `/write`, the heartbeat's `node` (unless its mode is `cluster`), the Docker inventory's `node` and the Docker events' `host`. The header check is gone. The set a node is admitted against holds the nodes heartbeats recorded in 24 hours plus those the process admitted in 24 hours, so a node that never heartbeats keeps its place and a sixth doesn't take it at the next refresh. The cluster-agent's state series, the Kubernetes inventory and events, and logs on demand aren't checked, so a full plan never blinds the cluster's own view.
  - **Both, the bill:** ingest records each node a stored write names, once per cluster and hour (`node_sightings`, under Row-Level Security, kept two days). The usage job writes both counts to `usage_hourly`: `reported_*` from heartbeats (as before) and `observed_*` from the sightings, by the cluster's kind. `nodes` and `docker_hosts`, which the 95th percentile and the billing service read, are the higher of the two, and an hour's row only ever goes up.
  - **Upgrades:** an automatic migration (ADR-107) adds the table and four columns; existing hours keep their counts as `reported_*`. The new count starts at the deploy. Agents are unchanged; any agent version works.
- Alternatives:
  - **A per-host identity the backend issues at the first heartbeat** (the brief's default for Docker). Rejected: it needs an agent change and a place on the host to keep the id, older agents wouldn't send it, and a modified agent can send one id from every host. The `host` label needs no agent change, and a host whose data shares one name is one host to the product too (its pages merge it).
  - **Keeping the header check next to the new ones.** Rejected: it adds nothing the data checks don't, and a missing header fell back to the request's address, which counted a proxy's address as a node.
  - **Only the API's Node list on Kubernetes.** Rejected as the only source: a modified cluster-agent could drop Nodes from it; the node agents' own series still name them.
- Consequences:
  - A rebuilt agent can still lower what the series name only by removing its `node`/`host` label from every series, which takes the node off its own pages; the API's Node list still counts it on Kubernetes, and the series cap (SR-3) bounds what an unnamed fleet can store. Changing one header or one field no longer does anything.
  - Integrations collectors no longer skip the limit by their header: on Docker their series name the host they run on, which counts with that host's agent (one node); a collector on a host with no agent counts that host.
  - The reader decodes the `node` and `host` values while it validates (Cloud only): measured 719 µs without and 785 µs with on a 1,000-series write. One insert per node and hour.
  - The plan page's current "nodes sending" count still reads the heartbeats; the bill and the limit don't.

## ADR-195: What changed in 0.8.0: anomaly detection, basic, for Pro only; Free and Community see an upgrade page

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the owner chose What changed for 0.8.0 on 2026-11-15 and pre-approved the plan with its defaults; the points marked "agent's default" are the agent's; reviewed after the fact)
- Context: SPEC §4.8 and Phase 6 (§13) planned basic anomaly detection for Pro, and Cloud has said "coming to Pro" since 0.6.0 (ADR-173). Probable cause (ADR-146) explains an alert from fixed rules, but nothing shows what else left its normal range around it, in the order it happened. Pro has nothing yet beyond its limits (ADR-177: `pro_features` gates only what is built).
- Decision:
  - **Release 0.8.0, "What changed":** "See what changed first in every Kubernetes and Docker incident." Each metric in WatchLog's catalog learns its own normal week (ADR-196); when something breaks, one list shows everything that left its range, in the order it happened, with the probable cause underneath (ADR-199); anomaly alerts fire on "unusual for a Tuesday at 14:00" with no threshold to write (ADR-200). Only basic anomaly detection is in it; the multi-cluster view and SLO reports stay "coming to Pro".
  - **Pro only:** Cloud Pro, and Cloud Enterprise (staff-set, ADR-177). The gate is the org's `pro_features` entitlement, read through the existing 60-second cache. Orgs on the Pro beta (`source: beta`, ADR-173) have it. Self-hosted Enterprise gets it when the licence key exists (Phase 7); until then no self-hosted install runs it, except the live demo (ADR-203).
  - **Cloud Free and Community never get the data:** the anomaly-worker never scores their clusters (ADR-197), the routes and the MCP tool refuse them (ADR-202), and they see the upgrade page (ADR-201) in its place.
  - **Community is unchanged otherwise:** no new process, container, chart value, query or table work on a self-hosted install; it gains only the "What changed" entry in the navigation, which opens the upgrade page. Monitoring, alerts, the service map, probable cause and Egress watch stay free on every plan (SPEC §3.1).
  - **Statistics only:** median and MAD (ADR-196). No machine learning, no AI calls, no data leaving WatchLog. The same data always gives the same answer.
  - **Kubernetes and Docker both (ADR-124),** each in its own vocabulary: namespaces, workloads and pods; hosts, Compose projects and containers.
  - **The code is public (agent's default):** the worker, routes and pages live in this repository under AGPL-3.0 like the rest of the product Cloud runs (ADR-173, ADR-180), not in `ee/`. The gate is the edition and the entitlement, not secrecy.
  - **Copy claims only what is built:** "each metric in WatchLog's catalog", never "every metric", unless that becomes true. The site gets `/features/what-changed/`, pricing rows and `docs/site/what-changed.md` (plan §3.7).
- Alternatives: Community for all of it (rejected by the owner: SPEC §3.1 names intelligence among what Pro sells, and baselines need the history and the compute Pro pays for, SPEC §3.2); `ee/` under the commercial licence (rejected: `ee/` is for Enterprise modules behind a licence key, and Cloud runs the public images); waiting for the whole of Phase 6 (rejected: anomaly detection alone gives Pro a reason to exist before the launch).
- Consequences: SPEC §3.2, §4.8, §5.1 and §5.5 describe it; the site's "coming to Pro" for anomaly detection becomes the feature. Pro's first gated feature uses `pro_features` for the first time, so slice 2 adds one shared check that every route, page and tool of the feature uses.
- As built (slice 2, 2026-11-16): **the one shared check** is `backend/src/modules/anomaly/gate.ts`: `hasWhatChanged` (Cloud: the org's `pro_features` through the 60-second entitlements cache; demo mode: the installation's org; Community otherwise: no), `entitledOrgs` (the worker's list, read on `systemDb`: Cloud orgs with `pro_features` that are neither suspended nor being deleted) and `workerRefusal` (the start guard). The page, card, alert rule, route and MCP tool of later slices use the same file.

## ADR-196: The method: median and MAD per hour of the week over 14 days; unusual is a score over 4 for 10 minutes

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the method is the owner's plan and roadmap v1.3 §10; the spread floors, the usual range and the time zone are the agent's defaults; the floors are set by slice 1's measurements)
- Decision:
  - **Which series:** the curated catalog keys (ADR-028) for workloads, pods, nodes, Docker hosts, containers, Compose services and applications (SPEC §4.12), plus the service map's HTTP and connection series between workloads. Never raw MetricsQL, never unbounded label sets: a subject is a named object, and a key's labels are the catalog's. Slice 1 counts the series per node and chooses the keys; if the budget (ADR-197) doesn't fit, the catalog shrinks first. Keys a default rule already covers as an event (restarts, OOM kills, conditions) are left to those rules unless slice 1 shows a reason.
  - **One-minute values:** each series is read at a 60-second step through the catalog's own template, for the baseline and for scoring alike.
  - **Baselines:** per series, per hour of the week (168 buckets, **UTC**, agent's default), the median and the MAD of that bucket's minute values over the last 14 days. A bucket holds two occurrences of its hour (one after 7 days). A series is used only once it has **7 days** of data; until then it is "learning".
  - **How unusual:** `score = |value − median| / max(1.4826 × MAD, floor)`. The **floor** keeps a flat series from making every wobble infinite. It is chosen per metric kind (cores, bytes, ratios, seconds, rates, counts), as the larger of an absolute floor for the kind and a share of the median (agent's default: 5 %). The values come from slice 1's measured spreads and are recorded here as built.
  - **Unusual:** a score over **4** for **10 consecutive minutes**. It ends after 10 minutes at 4 or less. 4 and 10 are fixed in 0.8.0 (SPEC §4.8's sensitivity setting isn't built); tests and the demo can change them through environment variables.
  - **Learning leaves incidents out:** a minute is left out of a series' baseline when an alert other than an anomaly alert was firing on its subject, the subject's workload or Compose service, or a pod or container of it. Anomaly alerts' own minutes stay in, so a lasting change becomes the new normal within the window instead of alerting for good.
  - **The usual range** shown on the page, in alerts and in the API is `median ± 2 × spread` for the bucket (clipped at 0 for values that can't be negative), rounded for reading (agent's default). A series is listed only when it stays past score 4, so "far outside the usual range" is literally true.
  - **Time:** buckets are UTC hours. The dashboard labels a bucket in the viewer's local time; messages say UTC, as every message does today. A daylight-saving change moves a local pattern by an hour for up to 14 days; accepted.
- Alternatives: mean and standard deviation (rejected: one incident drags them; the median and MAD ignore up to half the bucket); a per-day-of-hour baseline over 7 days (rejected: weekends differ); ML models (out of scope, SPEC §4.8, until data proves the need); pooling neighbouring hours (not chosen now; slice 1 checks whether two occurrences per bucket are too few, and an amendment adds it if so).
- Consequences: everything time-based is tested with synthetic series and an injectable clock: 14 days are generated in a test, never waited for.
- As built (slice 1, 2026-11-16; measured on the e2e stack: a kind cluster of 3 nodes and a Docker host, 5.4 days of VictoriaMetrics data with about 29 hours of minutes in them, every catalog key read at a 60-second step through its own template; spreads per hour-of-week bucket with at least 30 minutes):
  - **The scored keys** (slice 2 builds these, nothing else):
    - Kubernetes: `node.cpu.utilization`, `node.memory.utilization`, `node.network.bytes`, `node.disk.io`, `workload.cpu.usage`, `workload.memory.working_set`;
    - Docker: `host.cpu.utilization`, `host.memory.utilization`, `host.network.bytes`, `host.disk.io`, `container.cpu.usage`, `container.memory.working_set`, `container.network.bytes`;
    - both: three new keys for the requests a workload or container serves, `workload.http.requests.rate`, `workload.http.errors.ratio`, `workload.http.latency.p95` (grouped by the `dst_*` labels of `watchlog_http_requests_total` and its duration histogram; on Docker the destination container); the map's edges `http.requests.rate`, `http.latency.p95` and `connections.rate` between a source and a destination; and the integrations' rates, ratios, latencies, connections, lag and queue depth (29 keys: no up/down, missing, alarm, certificate, size or XID key).
  - **Left out, with the reason measured:**
    - pods (`pod.*`, `pod.container.*`): they churn. 566 pod series in 5.4 days, 402 lived under an hour, 40 spanned 3 days; the workload carries them (52 of 95 workload series spanned 3 days, the rest were e2e fixtures);
    - flat or event-like keys, which their default rules already cover: throttling (88–96 % of buckets flat), restarts and OOM kills (96 %), limits (100 %), `node.condition` (100 %), `dns.nxdomain.rate` (96–97 %), `flow.failed.ratio` (98–100 %), the integrations' booleans (100 %);
    - `connect.p95` on edges: `histogram_quantile` lands on the bucket bounds, so 58–79 % of buckets are flat;
    - duplicates in another unit (`node.cpu.usage`, `node.memory.used`, `host.memory.used`), `namespace.*` (sums of workloads) and the filesystem keys (slow trends with their own rule).
  - **Main's rows are not catalog keys today:** p95 response time, errors and requests per workload exist only as service-map series (ADR-139). Adding the three keys above costs about 11 series a node on Kubernetes and 17 a Docker host. Like the map, they come from the caller's side (HTTP/1.x seen by eBPF).
  - **Docker subjects:** the catalog has no Compose-service key. The subject is the container, whose name a Compose re-create keeps (ADR-029); its `compose_project` and `compose_service` labels name the service on the page. 33 of 82 container series spanned 3 days; the rest were e2e fixtures.
  - **How alerts name their subject** (the exclusion's input; fired alerts' labels in the e2e database):
    - Kubernetes: `namespace, workload_kind, workload`, with `pod` and `node` on pod alerts, plus `container` on throttling and `dst_*` on failed connections;
    - Docker: `container` and **`node` for the host**, while the series say `host`; Compose-level alerts (egress) carry `compose_project, compose_service` and no container;
    - agent alerts carry `agent`.
    - So the exclusion matches a Kubernetes series on its workload and a Docker series on its container or Compose service, with `node` read as `host`.
  - **Spreads (1.4826 × MAD, median of the buckets per key):** cores 0.0003–0.0005 (p90 0.002–0.007); bytes 70–160 KB (p90 3–13 MB); ratios 0.002–0.03; bytes a second 0.3–70 KB/s; requests a second 0.006–0.012 (p90 0.15); seconds 0.2–0.8 ms (p90 13–34 ms). Flat buckets (MAD 0): node and host keys 0–3 %, CPU 4–8 %, memory 11–14 %, workload HTTP 1–14 %, edges' connections 42–60 %.
  - **The floors, per kind** (`max(floor, 5 % of the median)`): **cores 0.05, bytes 32 MiB, ratios 0.02, bytes a second 100 KiB/s, rates 0.5 a second, seconds 0.05, counts 2.** With these, a scored series moves at least 0.2 cores, 128 MiB, 8 points, 400 KiB/s, 2 requests a second, 200 ms or 8 before it is unusual. Lower floors (0.01 cores, 4 MiB, 0.01, 1 KiB/s, 0.1/s, 10 ms, 1) gave 4× the unusual periods on the same data.
  - **The usual range reads as usual:** scoring each day against the same hour of two other days (the data held no repeated hour of the week), `median ± 2 spreads` held 97.0 % of the minutes on Kubernetes and 92.1 % on Docker; 1.6 % and 5.1 % of minutes were past 4.
  - **Unusual periods (score past 4 for 10 minutes):** 7 on Kubernetes and 15 on Docker in about 340 and 170 series-hours scored. These hours had e2e fixtures and chaos in them, so this is an upper bound, not a quiet week, but at 300 series a cluster it would still be too many alerts. ADR-200's alert rule needs the alert-count measurement on the demo (slice 7) before release.
  - **Two occurrences a bucket are kept; no pooling amendment.** Pooling the neighbouring hours gave the same count on Kubernetes (7) and fewer on Docker (9 against 15). With other floors it went the other way. Slice 7 checks again on the demo's 14 days.
- As built (slice 2, 2026-11-16; `backend/src/modules/anomaly/`):
  - **Keys:** exactly the list above, in `keys.ts`. The three new catalog keys `workload.http.requests.rate`, `workload.http.errors.ratio` (5xx share) and `workload.http.latency.p95` group by `dst_kind, dst_namespace, dst_workload_kind, dst_workload, dst` over `dst_kind=~"workload|container"` (slice 1 also counted unresolved `service` destinations; they name no workload, so they are left out). Their scope names the destination, so a chart of a workload or container reads what it serves. The edges (`edge.connections.rate`, `edge.http.requests.rate`, `edge.http.latency.p95`) are not catalog keys: fixed templates with the map's edge labels. The integration keys are asked only for the types the cluster monitors.
  - **A series** is its key and its subject (the result's labels, sorted, empty ones dropped), hashed with SHA-256: label order doesn't matter, and a re-created Docker container keeps its name, so its series.
  - **Floors** as measured (`stats.ts`); `WATCHLOG_ANOMALY_SCORE`, `WATCHLOG_ANOMALY_MINUTES` and `WATCHLOG_ANOMALY_FLOORS` change them for tests and the demo.
  - **The usual range** uses the score's own spread, `max(1.4826 × MAD, floor)`, so a value inside it scores 2 or less and "far outside" is literally true for every listed row.
  - **The 10-minute rule** is evaluated over the last 11 one-minute values each minute (the newest is the minute before now, so its samples are in): 10 past 4 open a period at the run's first minute; 10 at 4 or less, or missing, end it at the first of them. A missing minute breaks a run; a series that stops reporting ends its period 10 minutes after its last value.
  - **Ready to score:** 7 days since the series was first seen (never before the org's learning start) and at least 30 minutes behind the bucket. Because a bucket's data comes from the same hour a week earlier, the 7 days only bind within the first hour; the tests check that edge (a twin series 6 days 23 h 40 min old, with 40 minutes in its bucket, isn't scored).
  - **The exclusion** maps alerts and series to subject tokens: a Kubernetes workload (`namespace, workload_kind, workload`, so a pod's alert covers its workload, the workload's HTTP keys and its edges, not its node); a node (`node` with no workload or pod); a Docker container by its name (`container`; `node` is the host); a Compose service (`compose_project, compose_service`, mapped to its containers through the container list); a host (`node` with no container or service); an integration (`service`). A minute is left out when an alert other than `anomaly.unusual` (the rule key of slice 4) was firing then on a shared token: `fired_at` to `resolved_at`, or still firing. A container is named without its host, since an edge's destination container has no host label: two hosts' containers of the same name share their exclusions.
- As built (slice 7, 2026-11-16; measured on the demo kit's stored minutes, ADR-203): **the exclusion covers a whole incident.**
  - **From the alert's start:** a minute is left out from the alert state's `started_at` (its condition first held) to `resolved_at`, for alerts that fired, instead of from `fired_at`. The demo's rules wait 5 minutes before firing and its outage lasts 7, so only about a fifth of the outage's minutes had been left out and two outages an hour were learned as the usual.
  - **Failed connections name their destination:** their alerts carry the caller's labels and `dst_*` (Kubernetes) or `dst` (Docker); the destination workload, or container with its Compose service, is now left out too, since an unreachable destination is the incident.
  - Together: 85 % of api-outage's minutes left out instead of 21 %, and it stays unusual against its learned bucket (`backend/scripts/anomaly-replay.ts`).
- Made exact by ADR-217 (0.9.6): "7 days of data" is every hour of the week learned once since the series was first seen, and not before 7 days; the worker had read it as 7 days since the first sighting, which ignored gaps.

## ADR-197: A separate anomaly-worker, Cloud and the demo only, its budget measured at 1,000 nodes

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the separate worker and the budget rule are the owner's; the schedule and the targets are the agent's defaults)
- Decision:
  - **A third Node.js process** from the backend image and codebase (`anomaly-worker`, SPEC §5.1), beside `backend` and `alert-worker`, so its load never slows the API or alert evaluation.
  - **Where it runs:** it starts only with `WATCHLOG_EDITION=cloud` (ADR-173) or in demo mode (ADR-203); otherwise it exits at start saying why. The Helm chart and the Community Compose file get no worker, value or table work for it in 0.8.0 (ADR-195). The Cloud kit adds the container with memory and CPU limits in the release slice.
  - **What it does:** it lists the clusters of orgs with `pro_features` on `systemDb` (ADR-174's allow-list) and works inside each org under RLS. Every minute it scores the last 11 minutes of each catalog series and opens, extends or ends unusual periods. Every hour it recomputes the baselines of the hour-of-week bucket that just ended, leaving out the firing-alert minutes (ADR-196). Clusters are spread over the minute so queries don't burst.
  - **Anomaly alerts** are opened by the alert worker from the stored periods, through the existing rule, state, notification and probable-cause pipeline (ADR-200); the anomaly-worker sends nothing itself.
  - **The budget** is measured with the load test's 1,000 nodes (ADR-177's slice 9b), all of them treated as Pro for the worst case, and written here: the worker's CPU and memory, the storage (ADR-198), and the added VictoriaMetrics query load. Targets (agent's default): at most 1 core on average and 1 GB of memory for the worker, baselines at most 2 GB in PostgreSQL, and the load test's write p95 and chart p95 no more than 20 % above their 0.6.0 values (37 ms and 70 ms). **If it doesn't fit the current server, the catalog it scores shrinks before anything else.**
- Alternatives: a task in the alert worker (rejected: a slow baseline hour would delay every alert); VictoriaMetrics' recording rules (rejected: per-org gating and the firing-alert exclusion can't be expressed there).
- Consequences: Community runs exactly the processes it runs today. The release's load test runs with the worker on.
- As built (slice 1, 2026-11-16; measured, not the release's load test; the worker's own CPU and memory come in slice 9):
  - **Series at 1,000 nodes:** the scored keys of ADR-196 measured 113 series a Kubernetes node and 303 a Docker host on the e2e stack. Its host runs 38 containers; the load test's templates have 10 to 22 a host and 17 to 27 pods a node. At the load test's mix (641 nodes in 172 clusters, 359 Docker hosts in 78 fleets) that is **about 180,000 series**. The whole catalog, pods included, would be about 490,000.
  - **The worker's compute** (`backend/scripts/anomaly-baseline-bench.ts`, 14 synthetic days at minute resolution, an injectable clock; median and MAD of 2,000 series): one bucket's recompute (120 values) takes 0.006 ms a series, so **about 1 s of CPU an hour** at 180,000 series. A full recompute of all 168 buckets takes 1.9 ms a series (6 minutes once, only for a backfill). The minute's scoring is under 1 µs a series.
  - **VictoriaMetrics reads:** for one e2e cluster (41 queries, about 190 series), the minute's read of 11 minutes took **85 ms** in all (median of 5) and the hourly read of two hours 165 ms. At 250 clusters that is about 170 queries a second and 21 s of query time a minute. The worker should query only the keys a cluster has, since its monitored services are known: about 12 queries a cluster, 50 a second. The hourly read is 41 s an hour. The added chart p95 is measured in slice 9's load test.
  - **The budget fits** (storage in ADR-198), so **the scored catalog was not shrunk for the budget.** It is smaller than the whole catalog for the reasons in ADR-196's as-built note.
- As built (slice 2, 2026-11-16):
  - **The process:** `backend/src/anomaly-worker.ts` (`node dist/anomaly-worker.js`, the same image). Without `WATCHLOG_EDITION=cloud` or `WATCHLOG_DEMO_MODE=true` it prints why and exits with 0 before reading any other setting. Cloud: each org's work as `watchlog_app` inside `withOrg`; only the list of entitled orgs and the learning rows are read on `systemDb` (allow-listed in the isolation suite's guard). `/livez` and `/readyz` on `WATCHLOG_ANOMALY_WORKER_PORT` (4082). One replica: the writes are idempotent (one open period per series by a unique index), but two would double the queries.
  - **The schedule:** every minute the scoring, the clusters spread over 40 s (`WATCHLOG_ANOMALY_SPREAD_SECONDS`); 5 minutes after each hour the bucket that ended and the housekeeping. A run that takes longer delays the next. The first run recomputes the previous hour.
  - **Queries:** per cluster, its platform's keys with the edges (12 on Kubernetes, 13 on Docker) plus 2 to 5 for each integration type it monitors; four in flight. The minute reads 11 minutes at a 60-second step; the hour two one-hour ranges per key.
  - **The Helm chart gets `anomalyWorker`** (`enabled: false`, resources 50m/128Mi, limit 512Mi), read nil-safe: a fresh install and a `--reuse-values` upgrade from 0.6.0 render no anomaly-worker (`deploy/test/helm/upgrade-test.sh`). This amends "the Helm chart gets no worker or value": the live demo installs the public chart with `demoMode`, so it needs a switch, and the worker exits outside Cloud and demo mode anyway. The Community Compose file is unchanged.
  - **For the Cloud kit (slice 9):** one more service from the backend image with `command: [dist/anomaly-worker.js]`, the Cloud environment the alert-worker has (`WATCHLOG_EDITION=cloud`, `DATABASE_URL` as `watchlog_app`, `DATABASE_SYSTEM_URL`, `WATCHLOG_PUBLIC_URL`, `WATCHLOG_SECRET_KEY`, `VICTORIAMETRICS_URL_3D` and `_30D`), a healthcheck on `:4082/livez`, `depends_on` the backend (it applies the migrations), and the limits measured in slice 9's load test.
- As built (slice 9a, 2026-11-16; the release's load test: `deploy/test/load` against the Cloud kit with the anomaly-worker, in a throwaway 4-CPU VM with only that kit, the generator in the same VM):
  - **The load:** ADR-177's 200 orgs, 1,000 nodes and Docker hosts in 172 clusters and 78 fleets, plus 172 cluster-agents, **with every org given `pro_features`** (the worst case: the 150 Free orgs too). A 5-minute ramp, **12 minutes held with the worker stopped**, then **16 minutes with it scoring every series** (the first 2 minutes after its start left out).
  - **No waiting for 7 days of baselines:** between the two phases the worker's own hourly job (`runAnomalyHour`, in a one-off container of the worker's service) learned the hour the load had written, then each row's bucket was copied to all 168 and `first_seen` and the orgs' `learning_since` moved 8 days back, so the next minute scored everything at full load.
  - **What it scores:** **59,133 series** in 250 clusters, not slice 1's 180,000: the generator's templates (real agents, ADR-177) carry fewer containers, map edges and integrations than the e2e stack's dense nodes. The numbers below would roughly triple at slice 1's density.
  - **The worker:** CPU **0.06 cores on average**, 0.10 at p95, 0.13 at most (15-second samples); memory **118 MiB on average, 127 MiB at most**. One minute's scoring of all 59,133 series, without the 40-second spread, took 5.4 to 6.1 s (2.9 to 3.1 s of CPU, 157 MiB); the hour's recompute 13.5 s (4.4 s of CPU, 162 MiB). Against the budget of 1 core and 1 GB: well within, also at three times the series.
  - **Storage (ADR-198):** `anomaly_baselines` **298 MB** for 59,133 rows with its indexes, measured right after the seed had rewritten every row once (about 900 MB at 180,000 series, under the 2 GB target); `anomaly_periods` 1 MB. PostgreSQL's memory rose from 213 to 538 MiB (its shared buffers holding the baselines), within its 2 GiB limit. WAL didn't rise: about 830 MB an hour with the worker scoring, 940 MB before (the hour's element update, about 46 MB an hour at slice 2's 778 bytes a row, fell outside the window).
  - **VictoriaMetrics:** about 13 range queries a cluster a minute, so about 54 a second for 250 clusters; `vm-3d` CPU 0.13 → 0.18 cores on average, `vm-30d` 0.10 → 0.14; memory unchanged.
  - **The load test's p95s, worker off → on** (the request-weighted mean of each minute's p95; every write and heartbeat 204, every read 200, in both phases): **writes 23.9 → 29.1 ms**, **charts 25.0 → 39.1 ms**, heartbeats 9.0 → 10.8 ms, objects 28.4 → 38.7 ms, the overview 0.43 → 0.62 s. **Against the budget (0.6.0's 37 and 70 ms, plus 20 %: 44 and 84 ms) both fit.** Against this run's own first phase the chart p95 is 56 % higher; part of that is drift over the run (heartbeats, which the worker never touches, rose 20 % too) and part the worker's queries on the same VictoriaMetrics as the chart. The alert worker's cycle went from 6.0 to 7.8 s (p50) of its 30 s.
  - **The catalog was not shrunk:** every target is met. The generator's synthetic values opened about 1,490 unusual periods and 55 anomaly alerts in 45 orgs within the 18 minutes; that measures load, not the alert rate (ADR-200's rate comes from the demo's real data).
  - **The Cloud kit:** the service as described above, on the `data` network only (it sends nothing out), nothing published, **512 MiB and 1 CPU** (four times the peak, the alert worker's and the chart's limit). `update.sh` refuses the kit with a release before 0.8.0, whose image has no `dist/anomaly-worker.js`.

## ADR-198: Where baselines and unusual periods are kept: PostgreSQL first, decided in slice 1 after measuring

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the choice is made in slice 1 after measuring, as the plan says; the default to try first is the agent's)
- Decision:
  - **The default to try first: PostgreSQL,** one row per org, cluster and series (the catalog key and its subject labels) with the 168 medians and spreads as two `real[168]` arrays, the number of minutes behind each bucket, and when the series was first seen; about 1.4 KB a series. An hour's recompute rewrites one array element per series.
  - **The alternative:** baselines as VictoriaMetrics series (`watchlog_baseline_median`, `_spread`), written by the worker. Cheaper to read beside the data, but each series doubles or triples the catalog's cardinality in the tiers (ADR-177) and the gating and RLS story moves into labels.
  - **Slice 1 measures** the catalog's series per node, the baselines' size and the hourly recompute's time at 1,000 nodes for both, and records the choice and the numbers here. PostgreSQL stays unless it misses ADR-197's targets.
  - **Unusual periods** are PostgreSQL rows either way (org, cluster, series, start, end, peak score, peak value, the usual range at the start): small, queried by time, and what the page, the API, MCP and the alert worker read.
  - **Feedback** ("normal for us", ADR-200) is a row per series and bucket.
  - **Cloud:** every new table is a tenant table with `org_id` under RLS (ADR-174), in the isolation suite's table check (ADR-182). Baselines and periods of an org that loses Pro are kept 30 days, so an upgrade back resumes, then deleted by the worker; periods are kept for the org's retention.
- Consequences: the migration that adds the tables is automatic (ADR-107) and makes empty tables in Community too.
- As built (slice 1, 2026-11-16): **PostgreSQL. The decision stands.**
  - **Measured** with `backend/scripts/anomaly-baseline-bench.ts` in a PostgreSQL 16 container:
    - a row with two `real[168]`, a `smallint[168]`, the subject as jsonb and a hash key takes **2,172 bytes** with its index (1,972 the row, under the TOAST threshold);
    - 180,000 rows (1,000 nodes) take **373 MiB**, and 537 MiB after one hourly update until vacuum: under ADR-197's 2 GB;
    - the hourly update of one element in every row took **24 s** in batches of 1,000 and wrote 3.2 KB of WAL a row, about 580 MB an hour, which the server's disk absorbs. Slice 2 uses `fillfactor` below 100 so the update stays HOT. If slice 9's load test shows the write p95 hurt, the row splits into seven day-of-week rows of 24 values, which cuts the WAL about seven times;
    - reading one cluster's current bucket (720 rows) took 8.7 ms.
  - **VictoriaMetrics would cost more:** two series (median, spread) for each of the 180,000 is 360,000 more active series. At ADR-177's 1.8 MiB a node for about 1,050 series that is **about 630 MB more VictoriaMetrics memory** in the Pro tier. Disk would be 789 bytes a series for 14 days of hourly samples (measured with 40,000 series: 284 MB at scale). The minute's scoring would also need a second query for each key.
- As built (slice 2, 2026-11-16; migration `1795800000000_anomaly-baselines.sql`, automatic):
  - **`anomaly_baselines`:** one row per cluster and series (`series_hash` = SHA-256 of the key and the subject), `metric`, `subject` (jsonb), `medians` and `mads` (`real[168]`, element 1 is Sunday 00:00 UTC), `minutes` (`smallint[168]`, 0 = not computed), `first_seen`, `last_seen`; **fillfactor 70**. Measured with 20,000 rows: 4,211 bytes a row (two rows a page, about 720 MiB at 180,000 series, under the 2 GB target), and the hourly update of one element was HOT for every row, with no growth after it and 778 bytes of WAL a row (3.2 KB at the default fillfactor in slice 1): about 140 MB of WAL an hour at 1,000 nodes instead of 580 MB.
  - **The hourly write:** an upsert of the series' rows (`first_seen` the earliest, `last_seen` the latest), then the bucket's element of each array from `unnest`, 1,000 rows a statement.
  - **`anomaly_periods`:** `started_at`, `ended_at` (null while open), the key and subject, `bucket`, `median`, `usual_low` and `usual_high` at the start's hour, `peak_score`, `peak_value`, `peak_at`, and `last_value`, `last_at` while it lasts; a unique index allows one open period per series.
  - **`anomaly_orgs`:** `learning_since` (ADR-204) and `entitled_at`, one row per org that has had What changed, in place of a column on the orgs.
  - All three are tenant tables under Row-Level Security; the isolation suite seeds a learning row, a baseline and a period on each platform for both orgs.
  - **Housekeeping (hourly):** an org without What changed has its open periods ended at once; 30 days after `entitled_at` its baselines and learning row are deleted. Ended periods older than the org's retention (Cloud: its tier's days; the demo: the alert retention) are deleted, and series not seen for 14 days, while the org has What changed.
  - **Feedback** ("normal for us") is not in this migration: it comes with the alert rule in slice 4.

## ADR-199: The What changed page and the "What changed around it" card on every alert

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the page is the owner's plan and screens `Main` and `Anomaly`; the window bounds and how the cause card is chosen are the agent's defaults)
- Decision:
  - **The page,** for a Kubernetes cluster and a Docker fleet:
    - **windows:** around an alert (from 60 minutes before it started to 15 minutes after, or now), the last hour, the last 6 hours, or a custom range of at most 24 hours within the retention;
    - **the unusual-activity chart:** how many series were unusual each minute, with the window marked;
    - **ranked rows:** when it started, what (the subject and the metric in its platform's words, e.g. "reports-worker · connections to postgres"), and usual → now (the usual range at the start's hour, then the latest value while it lasts or the furthest one once it ended), with a bar for how far out it went; ordered by "first to move" (start, the default) or "furthest out" (peak score); at most 50 rows, with "and N more";
    - **the probable-cause card underneath:** the existing probable-cause answer (ADR-146 to ADR-160), for the alert in alert mode or for the first row's subject otherwise, with its "What we checked", "Open the evidence", "Copy as text" and "Ask your AI";
    - **the footnote:** how the usual range is worked out, that nothing is sent to an AI, and "learning until <date>" while the org or cluster is learning (ADR-204).
  - **Not correlation:** the list is ordered by time and nothing more. No rule draws a cause from which anomaly came first or links anomalies across the map: that is Enterprise (SPEC §4.8 advanced, Phase 7). The cause card is probable cause's own answer.
  - **On every alert detail,** for Pro, a "What changed around it" card: the first three rows around the alert and a link to the page in alert mode. Cloud Free sees a one-line locked card that opens the upgrade page; Community sees no card (ADR-195).
  - **Design quality:** the screens' hero card, ranked bars, type scale and monospace labels are matched, with colours from the design tokens only.
- Consequences: the page reads the stored periods (ADR-198), never scores on request, so it costs one query however large the cluster. Viewers can read it.
- As built (slice 3, 2026-11-16): `GET /api/v1/what-changed` (`backend/src/modules/anomaly/read.ts`, `routes.ts`) and the web's `WhatChangedPage.vue`, `components/what-changed/`.
  - **One query** of `anomaly_periods` (the chart's range, at most 5,000 periods); the rows are those overlapping the window, the chart counts the periods overlapping each step (one minute, a whole number of minutes beyond 6 hours: at most 360 points). Around an alert the chart starts an hour before the window, so the window is marked inside it; for the other windows the window is the chart.
  - **Rows in each platform's words:** the subject's labels are kept as data (`subject`) and named as an `object`: a Kubernetes workload (namespace, kind) or node; a Docker container with its Compose project and service (from the container list) or a host; an integration's service. The per-server HTTP keys name their destination; a map edge names its source, and `peer` its destination (a Docker destination container as its Compose service). "Usual → now" is the period's usual range, then `last_value` while it lasts and `peak_value` once ended (shown muted).
  - **The cause card** is the existing probable-cause panel (`CausePanel`, unchanged), for `alert:<id>` in alert mode or the first row by start that probable cause can explain (a workload or a container); nodes, hosts and integrations have no probable-cause subject, so a list of only those shows a line saying so. The answer also carries the likely cause's short form (ADR-155) for the API.
  - **Learning:** `learning` is the later of the org's `learning_since` and the cluster's first baseline, plus 7 days; while learning nothing is listed and the chart is flat. No `anomaly_orgs` row (the worker hasn't seen the org yet) reads "starts within a minute".
  - **Gate:** Community answers 404 before anything is read (the web doesn't ask: the page shows a placeholder and the alert has no card); Cloud without `pro_features` 403 `pro-feature` (the page's placeholder and the alert's locked line, both minimal until slice 5's upgrade page); demo mode answers. The demo's 24 hours: `from`/`to` through the demo hook as every route, and an older alert's window is cut at them; the page offers only windows inside them.
- Amended by ADR-216 (0.9.4): while a cluster is learning, the page shows the learning week (the day, the hours of the week learned, when it is ready) in the list's place, and the alert card is one line with the ready date.

## ADR-200: Anomaly alerts: one default rule for Pro, quiet after a rollout, one alert per subject and metric, "normal for us" feedback

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the rule, the 30-minute quiet, the message form, the feedback and the aim are the owner's plan; the details marked are the agent's defaults)
- Decision:
  - **A new default rule kind,** "Unusual for this hour" (`anomaly.unusual`), severity warning, on by default for orgs with `pro_features` (and the demo, ADR-203), added by the worker's default-rule upkeep as every new default rule is (no manual step). It can be turned off and its severity and channels changed like any default rule; the score and duration come from ADR-196 and aren't editable in 0.8.0. Orgs without Pro don't get the rule; an org that loses Pro has the rule turned off and its open anomaly alerts ended without a message.
  - **One alert per subject and metric** (fingerprint `anomaly:<subject>:<key>`), opened when a period has lasted 10 minutes and ended when the period ends. Re-notify, silences and held clusters (ADR-094) work as for every rule.
  - **Quiet after a rollout:** no anomaly alert opens on a subject within **30 minutes** of a change to it or its workload or Compose service: on Kubernetes a rollout or image change, on Docker a re-created container or an image or Compose change (the change markers probable cause reads). If the series is still unusual when the quiet ends, the alert opens then, and the change is usually its likely cause. The page still lists the period during the quiet. This replaces SPEC §4.8's "± 15 minutes around deploy markers"; maintenance windows aren't built (SPEC §4.7, P1).
  - **Messages** (ADR-095: what, where, since when, link): the title "checkout (shop): p95 response time unusual for a Tuesday at 14:00 UTC", the line "usual for Tuesday 14:00 UTC: 120–180 ms; now 2.4 s", and the "Likely cause:" line when there is one (ADR-157). Docker messages name the container or Compose service and the host. The link opens the alert, whose page shows the series against its usual band for the day and the What changed card.
  - **"Was this worth an alert?"** on the alert page: "Yes, keep alerting" is stored for tuning; **"No, this is normal for us"** widens that series' usual range for that hour of the week so the value it reached scores 4 or less, and ends the alert. Owners and Admins answer (Viewers are read-only, ADR-140); each answer is audited, shown on the series ("widened on <date> by <name>") and can be undone. The widening is kept until undone (agent's default).
  - **Aim: fewer than 3 anomaly alerts a day per cluster,** measured on the demo and the load test and recorded here. If it is over, slice 4 narrows which keys may alert (the page still lists every key) before anything else changes; there is no hidden daily cap.
- Alternatives: a per-rule threshold the user edits (rejected: "no thresholds to write" is the point); muting a signal for good (SPEC §4.8; replaced by "normal for us", which keeps alerting on larger changes).
- Consequences: probable cause runs for anomaly alerts as for every alert, with the period's start as the symptom's time.
- As built (slice 4, 2026-11-16; `backend/src/modules/anomaly/alerts.ts`, `feedback.ts`, migration `1795900000000_anomaly-feedback.sql`):
  - **The rule** `anomaly.unusual` ("Unusual for this hour", warning) is evaluated by the alert worker from the open rows of `anomaly_periods`: one observation per open period, fingerprint `anomaly:<subject label values, by label name>:<key>`, `since` the period's start, so the alert's start is the period's (probable cause's symptom time). It isn't in `DEFAULT_RULES`: `ensureAnomalyRule` runs in the worker's per-org upkeep only in Cloud or demo mode, adds the rule when the org has What changed (`hasWhatChanged`), and on a downgrade turns it off and marks `alert_rules.plan_paused`, so the engine ends its alerts without a message (as for any disabled rule) and Pro again turns it back on; a rule the org turned off itself stays off. The evaluator also refuses orgs without What changed. Free and Community never get the row.
  - **Labels** in each platform's words: a Kubernetes workload (`namespace, workload_kind, workload`, also for the per-server HTTP keys, from their `dst_*`), a node (`node`); a Docker container (`node` = host, `container`; its Compose project and service go in the details, so the message's "where" is `docker-01/shop-web-1`), a host (`node`); a monitored service (`service`, `service_type`, `service_name`); an edge keeps its labels. `metric` is the key, so a silence can name it.
  - **Quiet after a rollout:** no new alert while a `rollout` or `image` marker of the workload (Kubernetes, also the edge's destination workload), or a `recreate`/`image` marker of a container of the same Compose service, or a `compose` marker of its project (Docker), is under 30 minutes old; an alert already open stays. Integration series have no marker of their own and aren't quieted.
  - **Messages:** title "checkout (shop): p95 response time unusual for a Tuesday at 14:00 UTC", why "usual for Tuesday 14:00 UTC: 120–180 ms; now 2.4 s", the likely cause line as for every rule, and the link to the alert's page (`/alerts/<id>`), in email, Slack, Telegram and the webhook. The dashboard labels the hour in the viewer's local time (ADR-196); messages say UTC.
  - **The alert count aim:** no daily cap. `WATCHLOG_ANOMALY_ALERT_KEYS` (alert worker; comma list, `*` wildcard, `!` to leave out) narrows which keys may alert; **default `*,!edge.*`**: the service map's edges don't alert (41 % of a Kubernetes node's scored series and 31 % of a Docker host's in slice 1, the flattest kind, connections flat in 42–60 % of buckets; a change on an edge shows on the destination's own HTTP keys, which alert). The page and the card still list edges. This default rests on slice 1's series counts, not on an alert count: the count per cluster and day is measured in slice 7 on the demo's 14 days, and the setting narrows further if it is over 3.
  - **"Was this worth an alert?":** `GET /alerts/:id/anomaly` (the hero: now, the usual range, 6 hours of the series at a 2-minute step against each hour's usual band, the answer given), `POST /alerts/:id/anomaly-feedback` (`useful` or `normal`), `DELETE /alerts/:id/anomaly-feedback` (undo). Answers are rows of `anomaly_feedback` (RLS, in the isolation suite), by series and bucket (the period's start hour, the one the message names), never deleted; undo sets `undone_at`. "Normal for us" keeps `min_spread = |reached − median| / 4` (a hair over) for that bucket: the anomaly-worker scores with `max(spread, min_spread)`, so the value it reached scores 4 or less there and a larger change still alerts; it ends the period at once, so the alert resolves on the next evaluation. One answer per alert until undone (409). Owner or Admin; audited as `anomaly_feedback_given` / `anomaly_feedback_undone`. Pro only (Free 403 `pro-feature`, Community 404, whatever the role).
  - **Web:** an anomaly alert's page shows, in place of the rule's chart, the hero of the screen Anomaly, the connector, What changed around it, the probable cause card (slice 3b's), then "Was this worth an alert?" beside the message the channels got. Viewers (and the read-only demo) see the answer and no buttons.
  - **Tests:** backend `anomaly-alerts` 17 and `anomaly-feedback` 5 (both platforms), isolation 56/56; web 578/578 (8 new).
- As built (slice 7, 2026-11-16; the alert count on the demo kit, `backend/scripts/anomaly-replay.ts`): **the default stays `*,!edge.*`.** No 14 days of demo history exist (the kit keeps 7, and the test VM had only short runs), so stored minutes were replayed as 14 days through the worker's own jobs, with the alerts, change markers and the 30-minute quiet:
  - **A full stored hour** (2026-11-13 05:00–06:00, kit with the same chaos schedule, before the slice 7 exclusion fix): **0 anomaly alerts a day** on the cluster and on the Docker fleet, with the default filter and with none. Every chaos scenario lasts 5 to 8 minutes and none stays past 4 for 10 minutes (longest runs: api-outage 6, slow-backend 6, analytics 5 minutes).
  - **The current kit's 48 stored minutes** (2026-11-16 08:42–09:30, the slice 7 images, right after a restart): Kubernetes 71.7 a day with the default filter, 95.7 with none; Docker 24.0 with either. Of Kubernetes' 71.7, **47.7 duplicate an alert firing on the subject** (RabbitMQ's queue during the consumer's 31-minute OOM cycle, whose own alert fires) and **24.0 are new** (requests to WatchLog's own VictoriaMetrics, from the look-back and the measuring itself); edges added 24.0 (the anomaly-worker's connection to VictoriaMetrics), which the default filter removes. Docker's 24.0 is the Docker host's memory still rising after its restart. None of these comes from the chaos, and each repeats once an hour only because one partial, freshly restarted hour is tiled.
  - **Against the aim (fewer than 3):** the chaos itself raises none. The counts above are the stored window's warm-up and the measurement's own load, so they are not a reason to narrow the keys further; the filter would have to drop integration keys or workload HTTP keys, which the page needs. The real rate comes from a week of the live demo after the deploy (pending review).
  - **With 5 minutes instead of 10** (`WATCHLOG_ANOMALY_MINUTES=5`), the same minutes give 624 alerts a day (Kubernetes, default filter): the chaos's minutes then open periods on most of the shop's HTTP keys. The demo keeps 10.
- As built (slice 7b, 2026-11-16; the lead's default, the owner may overrule it; `backend/src/modules/anomaly/alerts.ts`): **no new anomaly alert while another alert is firing on the same subject.** The rule skips a period (it stays listed) while an alert other than an anomaly alert fires on its subject: on Kubernetes the workload (also as a failed connection's destination), on Docker the container or its Compose service (another container of the service counts), for integrations the monitored service; a node or host alert holds back only the node's or host's own series. The matching is the baselines' exclusion's (`exclusion.ts`: `seriesTokens`, `alertTokens`, `firingAlerts`, from the other alert's start), so what is left out of learning and what holds back an alert are the same incident. The period is still listed on What changed and in the other alert's "What changed around it" card; if the other alert resolves while the period goes on, the anomaly alert opens then (its start is still the period's); an anomaly alert already open stays when another alert starts. Rollout quiet first, then this.
  - **Measured effect** (the same 48 stored minutes as slice 7, replayed again as 14 days, `anomaly-replay.ts replay`): Kubernetes **71.7 → 24.0 anomaly alerts a day** with the default filter (95.7 → 48.0 with none): all 47.7 duplicates (RabbitMQ's `rabbitmq.messages.ready` and `rabbitmq.deliver.rate` during its "queue growing with no consumers" alert) are held back for their whole period, none opened later. Docker 24.0 → 24.0 (none duplicated an alert). What is left is the stored window's warm-up, as in slice 7.
  - **Tests:** `anomaly-alerts.test.ts` 2 new (19): Kubernetes (a workload's crash loop holds back its p95, a monitored service's alert its queue key, a node alert doesn't count, the p95 alert opens once the crash loop resolves, an open alert stays) and Docker (the container's, another replica's and the Compose service's alerts hold it back, a host alert doesn't, it opens when both resolved), injectable clock; the held-back periods stay in the card's rows.
  - **To undo:** drop the `excluded(...)` check in the evaluator (one line and the `firingAlerts` read); the tests' two cases then expect the alerts at once.

## ADR-201: The upgrade page: what Cloud Free and Community see in place of What changed

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the contents are the owner's plan and the `Locked` screen; the billing-off behaviour and who may upgrade are the agent's defaults)
- Decision:
  - **Where:** the "What changed" entry opens it for Cloud Free and Community; Cloud Free's locked alert card (ADR-199) opens it too.
  - **What it shows:** the demo's example, labelled "Live demo · not your cluster" (static, from the demo, never another org's data); the org's own last alerts, from the alerts it already has, each with "What changed: Pro" (Community: "What changed: Cloud Pro"); the three reasons (the first thing that moved, alerts with no thresholds, 30 days to learn from); the real price ($1 per node a month, $10 minimum, billed on the 95th percentile of hourly nodes, SPEC §3.3); and that probable cause, alerts, the service map and egress stay free on every plan.
  - **Cloud Free's button, "Upgrade to Pro":** when billing is live, it opens Stripe Checkout through the existing route (ADR-178); while `BILLING_LIVE=false`, Checkout answers `billing-not-live`, so the button opens Settings › Plan & billing instead, where the Pro beta switch is. The upgrade page itself carries no beta wording, and its fine print names Stripe only when billing is live. Only Owners start Checkout (ADR-178); others see "Ask an Owner to upgrade".
  - **Community's button, "Try WatchLog Cloud":** a link to Cloud's sign-up, with "Your self-hosted install keeps everything it has today, with no limits." Nothing on the page calls Cloud or sends anything from the install.
- Consequences: the page adds no query beyond the alert list the install already serves.
- As built (slice 5, 2026-11-16): `components/what-changed/WhatChangedUpgrade.vue` and `lib/what-changed-upgrade.ts`, shown by `WhatChangedPage.vue` for Cloud Free (after the 403 `pro-feature`) and Community (without asking).
  - **The price** is the plans config's: `PRO_PRICE` in `modules/entitlements/plans.ts` ($1 per node a month, $10 minimum, annual $10 per node for at least 10), served as `price` on `GET /plan` (Cloud only, already classified `cloud` in the isolation suite; nothing org-specific in it). The badge and the fine print format it; Community shows no price (it has no `/plan`, and the page asks nothing of Cloud).
  - **The demo's example** is static and in the viewer's platform, labelled "Live demo · not your cluster" (or fleet): on Kubernetes the demo's `nightly-export` holding PostgreSQL's connections (its :20 scenario), with probable cause's own `connections_near_max` sentence; on Docker the demo host's `worker` past its 64 MiB limit. It reuses the page's chart and rows (rows without links).
  - **The org's last alerts:** `GET /alerts` for the cluster, `firing` and `history` (5 each), merged newest first, three shown, each linking to its page, with "What changed: Pro" (Community: "Cloud Pro"); none: a sentence in the platform's words.
  - **The button:** `upgradeAction` (edition, role, billing state). An Owner with billing live and reachable: `POST /plan/checkout` (monthly) and the browser leaves for Stripe; a `billing-not-live` answer (billing switched off meanwhile) opens Settings › Plan & billing. An Owner otherwise (billing off, or no billing service): a link to Plan & billing. Admins and Viewers: "Ask an Owner to upgrade" with the Owners' names from `GET /users`, no billing request. Community: "Try WatchLog Cloud" to `https://cloud.watchlog.io/signup` and "See it on the live demo" (`sampleUrl` + `/what-changed`, Community the public demo). No beta wording anywhere; "Paid through Stripe; cancel any time." only while billing is live.
  - **Copy:** "Each metric in WatchLog's catalog"; the second reason says what slice 4 built ("one alert per workload (container) and metric, quiet for 30 minutes after a rollout (a re-create or a Compose change)") instead of the screen's "aimed at fewer than 3 a day", which is not measured yet (slice 7); the third names clusters and nodes or fleets and Docker hosts.
  - **The locked line** on a Free alert (slice 3) already opened `/what-changed?cluster=…`, which is now this page; its text is unchanged.
- Amended by ADR-216 (0.9.4): the page's hero is the learning page's centrepiece in a "waiting" state, labelled "Not learning yet", with the date it would be ready if the org upgraded today (Cloud Free only); the old pitch and the closing call to action are gone. A Checkout started here returns here.

## ADR-202: The What changed API and MCP tool: read-only, bounded, Pro-gated, in the isolation suite

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the routes and tool are the owner's plan; the bounds and refusals are the agent's defaults, following ADR-128 and ADR-189)
- Decision:
  - **`GET /api/v1/what-changed?cluster=…&from=…&to=…`** and **`…&alert=…`** (the alert's window, ADR-199): the cluster's kind, the window, the rows as data (`since`, `until`, `subject` in the platform's labels, `key`, `usualLow`, `usualHigh`, `value`, `peakScore`), sorted by start or peak (`sort=first|furthest`), at most 50 with `truncated` and `total`; the probable cause in its short form (ADR-155); and the learning state. The window is at most 24 hours. Tokens with the `read` scope can call it (ADR-125).
  - **MCP `get_what_changed`** with the same arguments and bounds, 30 rows and 16 KB (ADR-128), Kubernetes and Docker vocabularies; names and labels are cluster data, never instructions (ADR-129).
  - **Gated:** Cloud orgs without `pro_features` get **403** `urn:watchlog:problem:pro-feature` from the route and a tool error saying What changed is part of Pro; in Community the route answers 404 and the tool isn't registered, so Community's tool list is unchanged. The alert page's card and the feedback route (Owner/Admin, session only) are gated the same way.
  - **Isolation (ADR-182):** every new route and the tool are classified and called as another org with this org's ids (404), as a Free org (403), and as the org itself; the new tables are in the RLS check.
- Consequences: the OpenAPI snapshot and SPEC §8.1 and §4.11 list them.
- As built (slice 3, 2026-11-16): the route exists with the parameters above (`cluster`, `alert` or `from`/`to`, `sort`), at most 50 rows and 24 hours, `alert` with `from`/`to` refused (400), registered in both editions with Community answering 404 from the handler, and in the demo's query rate limit. It is **not tagged public yet** (the public OpenAPI snapshot is unchanged): slice 6 adds the token tag and `get_what_changed`. Rows also carry `object`, `peer`, `unit` and `peakAt`; the answer `window`, `chart` and `cause: { subject, likely }`. The isolation suite classifies it and calls it as B with A's clusters and alert (404), as B without `pro_features` (403, nothing of A's), and as each org for its own rows on both platforms; the seeded Pro orgs now have `pro_features`.
- As built (slice 6, 2026-11-16):
  - **The route is public:** `GET /what-changed` carries the `public` tag (ADR-126), so `read` tokens call it (ADR-125's allowlist, pinned by the route walk) and it is in the OpenAPI snapshot (`packages/api-types/openapi.public.json`, additions only). The bounds and the gate are the same for tokens and sessions: 50 rows, 24 hours, Cloud Free 403 `pro-feature`, Community 404. **`GET /alerts/:id/anomaly` and the feedback writes stay session-only:** this ADR names only `/what-changed` for the API, and the anomaly page carries who answered "Was this worth an alert?". A token gets 403 `token-scope` there.
  - **`get_what_changed`** (`backend/src/modules/mcp/tools/whatchanged.ts`) reads `GET /what-changed` in-process as the token, so the org, RLS, the gate and the demo's limits apply as for the API. Arguments: `cluster` (name or id), `alert` or `from`/`to` (Unix seconds), `sort` (`first`, `furthest`); `alert` with a range, `from` after `to` and windows over 24 hours are refused in-band before anything is read. The answer: the cluster and its kind, the window, the learning state, `mostAtOnce` (the chart's highest count, in place of the 360-point chart), `cause` (`subject` and the likely cause's rule, headline and start, as `get_problems` gives it), and `changes`, at most 30 (then 16 KB), each with `object` in its platform's words (Kubernetes `workload` with namespace and kind, or `node`; Docker `container` with host and Compose project and service, or `host`; `service` for an integration), `key`, `unit`, `peer` for edges, `since`, `until` and `ongoing`, `usual {low, high}`, `value`, `peakScore` and `peakAt`, numbers at 3 significant digits. Names go through the output layer (ADR-129).
  - **Editions:** the tool is registered only when What changed exists (`whatChangedExists` in `gate.ts`: Cloud or demo mode), and only then do the server's instructions name it, so a Community server's tool list and instructions are those of 0.7. In Cloud Free it is listed and answers in-band "What changed is part of WatchLog Pro; this organization is on Free." with where an Owner or Admin upgrades, logged as an `error` call. The demo's public token lists it and reads the demo's clusters; whether the demo has data is slice 7's entitlement (ADR-203).
  - **Isolation:** the tool is in the suite's `MCP_TOOLS` (the sweep calls it as B with A's ids), and a named case calls it and the route with B's token on A's clusters by id and name and with A's alert (an error or 404, nothing of A's), for B's own and A's control on both platforms, and as Free (the refusal and 403); `community.test.ts` checks the route's 404 and the tool's absence by token.
  - **`backend/scripts/mcp-e2e.ts`** expects 19 tools from a Community server and 20 from a Cloud or demo one.

## ADR-203: The live demo shows What changed through a demo-only entitlement; the hourly chaos must not be learned

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the demo entitlement and the chaos check are the owner's plan; the switch and the check's form are the agent's defaults)
- Decision:
  - **The switch is demo mode itself** (ADR-122): with `WATCHLOG_DEMO_MODE=true`, the installation's org reads as entitled to What changed only (nothing else of Pro or Cloud), the anomaly-worker may run for it, and the page, card, alert rule, route and tool answer for it. Like the public MCP token (ADR-130), it can't exist outside demo mode. The demo kit runs the worker as one more container from the public image; the public chart and Compose file are unchanged (ADR-197).
  - **Read-only:** the demo's visitors see the feedback buttons disabled, as every write is in demo mode. The worker reads 14 days directly; the demo's 24-hour cap applies to visitors' reads, so the page's windows stay within it.
  - **The chaos check:** the demo breaks something on purpose every hour (ADR-171, ADR-193). Those minutes must be left out of the baselines by ADR-196's exclusion, since each scenario fires an alert. Slice 7 measures, per scenario, that its minutes are excluded and that What changed lists it once learning is done; a scenario that raises no alert is either given one or its subject's minutes left out by the kit, recorded here.
  - **Learning:** the demo learns from the deploy like every org (ADR-204).
- Consequences: the site's "Watch it on the live demo" works once the demo has learned for 7 days.
- As built (slice 7, 2026-11-16):
  - **The entitlement:** demo mode already answered everywhere through `gate.ts` (`hasWhatChanged`, `entitledOrgs`, `whatChangedExists`): the page and the alert card (web `initialAccess`), the route, the alert rule's upkeep, feedback (read-only), MCP. No gap was found. In a Cloud install that also has demo mode set, the entitlement decides: a Free org gets nothing (tested).
  - **The 7-day decision: a demo-only look-back.** In demo mode (and only there: `lookBackDays` is 0 in Cloud, also with demo mode set, and in Community), the demo's org gets its learning start 14 days back, and the worker recomputes each cluster's 168 buckets before its start from the retained history, a day of buckets a minute (`runAnomalyLookBack`), with the same firing-alert exclusion. The demo keeps 7 days, so after the 0.8.0 deploy its series are scored at once and the site's feature page links to a working page. This amends "the demo learns from the deploy like every org" (ADR-204 stays for every real org). In the kit's test VM: 7 runs of about 20 s for the cluster and the Docker fleet, 66 MiB.
  - **The kit** (the cloud repository's demo kit): `anomalyWorker.enabled: true` (requests 20m and 96 MiB, limit 256 MiB); the Docker host runs only agents, so the chart's worker scores the Docker fleet too; `check.sh` checks the worker is ready and not restarting (0.8.0 or later).
  - **The chaos, per scenario** (stored minutes replayed as 14 days, `backend/scripts/anomaly-replay.ts`; the share of the scenario's minutes on its subjects' series left out of the baselines, after the slice 7 fix in ADR-196):

    | Scenario                                    | Alerts that leave it out                                                      | Left out                   | Learned as usual?                                                                                           | Listed?                                           |
    | ------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
    | api-outage :00, :30                         | failed connections (destination api), Traefik no server up and 5xx, Nginx p95 | 85 % (21 % before the fix) | no (before the fix: yes, past 4 in 0 % of its minutes against the learned bucket, 27 % against a clean one) | no: 6 minutes past 4 at most                      |
    | analytics :05                               | MongoDB slow operations (and Service unreachable)                             | 45 %                       | barely (28 % past 4, 33 % clean)                                                                            | no: 5 minutes                                     |
    | slow-backend :15                            | none                                                                          | 0 %                        | no: the median holds (45 % past 4 either way)                                                               | no: 6 minutes                                     |
    | nightly-export :20                          | PostgreSQL query over 5 minutes                                               | 18 %                       | nothing scored moves past 4                                                                                 | no                                                |
    | busy-backend :41                            | none (throttling isn't scored)                                                | 0 %                        | no (8 % either way)                                                                                         | no: 1 minute                                      |
    | inventory-lock :50                          | none                                                                          | 0 %                        | nothing scored moves past 4                                                                                 | no                                                |
    | updater :12, ip-beacon :47 (both platforms) | Egress alerts name the destination, not scored series                         | 0 %                        | nothing scored moves past 4                                                                                 | no                                                |
    | report-builder every 10 min                 | none                                                                          | 0 %                        | its job's series are never scored (under 30 minutes an hour)                                                | no                                                |
    | legacy-importer, always                     | crash loop, unavailable                                                       | 100 %                      | never learned                                                                                               | no                                                |
    | audit (47-min OOM), consumer (31-min OOM)   | OOM killed, Kafka group lost, RabbitMQ queue growing                          | 23 %, 35 %                 | no                                                                                                          | RabbitMQ's queue keys, as duplicates of its alert |
    | dns-typo, always                            | none                                                                          | 0 %                        | the steady state (NXDOMAIN isn't scored)                                                                    | no                                                |
    | Docker worker OOM :00/:20/:40               | none (no Docker alert fired)                                                  | 0 %                        | its 64 MiB stays under the bytes floor                                                                      | no                                                |

  - **So nothing of the chaos is learned as the usual any more, but What changed doesn't list it either:** every scenario lasts 5 to 8 minutes and ADR-196's 10 minutes past 4 are never reached. The page lists the demo's longer changes (the consumers' OOM cycles). Shortening the rule to 5 minutes for the demo gave 624 alerts a day (ADR-200), so it stays 10. Making the chaos show needs a scenario of 12 minutes or more in the kit; that changes the probable-cause timing the schedule was built around (the kit's README), so it is left to the owner (pending review).
- As built (slice 7b, 2026-11-16; the lead's default, the owner may overrule it): **a scenario of its own for What changed in the demo kit**, since the hourly chaos (5–8 minutes) is never listed and its schedule is built around probable cause's timing. `search-client` asks `search` (busybox httpd, a CGI script that sleeps) once a second; at **03:50, 11:50 and 19:50 UTC** `search`'s response time climbs from 10 ms to 800 ms in 10 minutes, to 1 s in 10 more, and back to 10 ms in 8, on the cluster (`shop/search`) and on the Docker host (Compose service `storefront/search`). The key is **`workload.http.latency.p95`** (both platforms; not an `edge.*` key, which doesn't alert by default; the map's edge is listed too). No threshold rule covers it and nothing fails.
  - **Not learned as normal:** it spans :50 to :18, so it is at most 18 of an hour-of-week bucket's 60 minutes (a third or less): the bucket's median and spread stay the quiet minutes' (usual up to 123 ms: median 23 ms plus two spreads at the 50 ms floor).
  - **Replayed on generated data** (`anomaly-replay.ts showcase`: the kit's delay to the millisecond, the agent's HTTP buckets, a 2-minute rate window, the worker's own jobs on an injectable clock, 21 days: 0–6 learn, 7–20 scored, 42 drifts a platform): on Kubernetes and on Docker, **every drift is listed** (p95 past 4 from 2 minutes after its start for 27 minutes, peak 975 ms) and raises **exactly one anomaly alert** (42 for 42, none outside a drift); the third week lists all 21 as the second did. The request rate (1 a second, 0.5 at the peak), CPU and memory stay in their usual range.
  - **To undo:** delete the kit's `manifests/drift.yaml` and the two Compose services (and their lines in `check.sh`, `lib.sh`, `config.env`).
- Amended 2026-11-16, after the 0.8.0 deploy (the owner's decision): **the drift runs every 2 hours, at :50 past every odd UTC hour (01:50, 03:50, … 23:50)**, instead of three times a day. On the deployed demo the page opens on "Last hour" and was empty about 22 hours a day: the hourly chaos is never listed, and the drift was the only scenario that is. The kit's `EVERY` is 7200 (the offset stays 03:50, so the three old times are among the new ones), and the site's "Watch it on the live demo" opens the page's "Last 6 hours" window, which then always holds two or three drifts.
  - **Still not learned as normal:** each hour-of-week bucket still sees at most 18 of its 60 minutes of drift (:50–:59 of the odd hour, :00–:18 of the even one), as before. Every hour (3600) would not be safe: 28 of 60 minutes.
  - **Replayed** (`anomaly-replay.ts showcase`, `DRIFT_EVERY=7200`, 21 days, both platforms): 168 drifts, each p95 listed from +2 min for 27 minutes, **one anomaly alert per drift, none outside a drift**, the usual range up to 123 ms as with 8 hours; the third week lists every drift as the second does (84 of 84, 83 of 83; the last drift ends after the replay).
  - **Cost:** 12 "Unusual for this hour" alerts a day on the demo instead of 3; the two pods' CPU and memory are unchanged.

## ADR-204: Upgrading to 0.8.0, or to Pro: no manual step; learning starts then, and the page says so for 7 days

- Date: 2026-11-16 · Status: accepted (v0.8 slice 0; the owner's requirement, ADR-107)
- Decision:
  - **No manual step:** automatic migrations add the tables (ADR-198); the default-rule upkeep adds the anomaly rule to Pro orgs (ADR-200); Helm and Compose values are unchanged; the Cloud kit's new container is part of the release's update steps.
  - **Learning starts at the upgrade:** each Pro org's `anomaly_learning_since` is set when the worker first sees it with `pro_features` (the 0.8.0 deploy for existing Pro and beta orgs, the switch to Pro for the rest). Baselines read only data from then on, never the history before it, even where the tier keeps 30 days. A cluster added later, or a series first seen later, starts when it first reports.
  - **The page says so:** until 7 days have passed, the page, the alert card and the API say "Learning <cluster>'s usual week until <date>", list nothing, and raise no anomaly alert. After 7 days, each series with 7 days of data is used; the rest stay learning.
  - **A downgrade** stops scoring at once; an upgrade within 30 days resumes from the kept baselines (ADR-198).
  - **The helm upgrade test from 0.7.2** passes unchanged, and Community's upgrade starts no new process.
- Alternatives: baselines from the retained history at the upgrade, like Egress's first-seen look-back (ADR-185) (not chosen by the owner: Free orgs moving to Pro have 3 days, the alert history needed for the exclusion is uneven before the upgrade, and a look-back over every Pro series at once is a load spike at deploy).
- Consequences: nothing is listed for the first 7 days after the deploy, on Cloud and on the demo; the release notes say so.
- As built (slice 2, 2026-11-16): the worker writes `anomaly_orgs.learning_since` the first minute it sees an org with What changed and keeps it while the org has it, and through a downgrade of up to 30 days. The hourly recompute clips both occurrences at it, so nothing older is read even where the tier keeps 30 days; a series' `first_seen` is its first minute from then. Tested with a series that reported 10 days before the upgrade: its baseline starts at the upgrade, the hour before it has no minutes, and nothing is scored before 7 days.
- Amended by ADR-216 (0.9.4): for the 7 days the page shows the learning week from real data, the answer's `learning` object carries it in full, and a member can ask for one email when it is ready. Learning itself is unchanged.
- Amended by ADR-217 (0.9.6): the 7 days are 7 days of data. Hours when the org was not on Pro, the worker was not running or no data arrived are learned when they come round, and after a return within 30 days what was learned before still counts.

## ADR-205: Pro features follow the plan: one rule for the sidebar, What changed and the anomaly-worker

- Date: 2026-11-16 · Status: accepted (0.8.1; the owner's brief after the 0.8.0 deploy)
- Context: ADR-177 stored `entitlements.pro_features` beside `plan`, and staff could set the two separately (the admin panel had a "Pro features" checkbox, ticked from the org's current state). On WatchLog Cloud after the 0.8.0 deploy, one org that staff had moved from Pro to Free (the checkbox left ticked) read "Free plan" in the sidebar, which shows `plan`, while What changed, gated on `pro_features` (ADR-195), showed the Pro page, and the anomaly-worker learned for it. No other org was affected: sign-up orgs are written with Free's defaults. Separately, the sidebar kept "Try Pro, free during beta" for Free orgs even with billing live.
- Decision:
  - **One rule:** Pro and Enterprise have the Pro features, Free has none: `planHasProFeatures(plan)` in `entitlements/plans.ts`. `pro_features` stays as a column, so every reader (the shared gate `anomaly/gate.ts`, the worker's `entitledOrgs`, `GET /plan`, the route and the MCP tool) is unchanged, and a **CHECK** (`entitlements_pro_features_follow_plan`) keeps it equal to the plan. The sidebar's plan name and every Pro feature therefore agree.
  - **Writes:** `EntitlementsService.put` derives it from the plan. A `proFeatures` that disagrees is refused before anything is written: the internal API (billing) and the staff admin API answer **400** ("Pro features follow the plan"), with no audit event. The admin panel drops the checkbox, shows the result, and never sends `proFeatures`.
  - **Existing rows:** migration `1796000000000_pro-features-follow-plan` sets each row that disagrees to its plan's value (the plan is what the sidebar, Plan & billing and the bill show), then adds the CHECK. An org that loses Pro features this way is a downgrade for What changed: the worker stops scoring it at once and keeps its baselines 30 days (ADR-198). In Community the table has no such rows.
  - **The sidebar with billing live:** Free's link reads "Upgrade to Pro · $1 per node →" (the price from `GET /plan`, the live switch from `GET /plan/billing`, read once a session) instead of "Try Pro, free during beta →"; both open Plan & billing.
- Alternatives: keeping a staff override "Free with Pro features" and teaching the sidebar about it (rejected: one more state for every page and for billing to explain, and nobody asked for it); reading `plan` instead of `pro_features` in the gate (rejected: the column stays the gate's input, ADR-195, and the CHECK makes the two the same).
- Consequences: a design partner on Pro features without paying is Pro with source `staff`, which is what the sidebar then says. The billing service never sent `proFeatures` and is unchanged.
- Tested: `cloud-admin.test.ts` (both APIs refuse a disagreeing write and nothing is written; staff Pro → Free removes What changed from `GET /plan`, the route (403 `pro-feature`) and the worker's list; the CHECK refuses a disagreeing row; the migration fixes one), the isolation suite with its Free flips moving the plan too, the web's plan strip with billing off and live, the admin panel's form. Once, on a scratch Cloud stack with the billing service live against stripe-mock (`STRIPE_API_BASE`, a test key): a new Free Owner's sidebar read "Upgrade to Pro · $1 per node →", What changed answered 403 `pro-feature`, and the upgrade page's Upgrade to Pro opened Stripe Checkout's URL from stripe-mock. That run found the upgrade page's fine print missing a space before "Paid through Stripe" (only shown with billing live), fixed in 0.8.1.
- Amended (0.9.5, the owner's brief after billing went live on WatchLog Cloud): **one offer of Pro on every page, and "free" only when billing says so.** The sidebar's rule above now holds everywhere a Free org is offered Pro: the plan strip, the over-limit and downgrade banner's link, the plan-limit messages of Add cluster, the wizard and invites, and the first week's card (`useProOffer` in the web).
  - **The offer:** "Upgrade to Pro" with the price from `GET /plan` ("$3 per node or server a month, $15 minimum"; the link reads "Upgrade to Pro · $3 per node →"). Without a price in hand it is "Upgrade to Pro" with no amount.
  - **The beta's free Pro** is offered only while the billing service itself answers that it is reachable and not live. Billing out of reach, or not asked yet, used to read as "the beta" (the strip, and the plan page's "WatchLog Cloud is in beta. Pro is free until billing starts" notice); it now reads as the paid upgrade, so a hiccup of the billing service never tells anyone Pro is free.
  - **Before 0.9.5** the four plan-limit messages, the banner's link and the first week's card said "Try Pro, free during the beta" whatever the billing state, and so did the email to Owners when a limit was hit. The email now offers Pro at the plans config's price (ADR-215), as the Free-limit email does since 0.9.3; an org that already pays is pointed to its plan page instead.
  - **The API's refusals** (409 and 402 `plan-limit`) say "Upgrade to Pro" where they said "Try Pro": words true in both states, since the server's text doesn't know the billing switch.
  - **Unchanged:** the beta itself (ADR-178): while `BILLING_LIVE=false` an Owner can still start Pro without a card, and the pages that are only shown then, or to an org on the beta, say so. The wizard is outside the shell, so it reads the plan when a refusal needs the price; the plan store shares one read between callers that ask at once.
  - Tested: the strip, the banner and every plan-limit message with billing live, off and out of reach, with another price in the plans config, and for an org that already pays; the wizard's refusal; the plan page without an answer from billing; the email for each limit.

## ADR-206: The demo holds up at launch: a shared answer cache with single-flight, load shedding, and a web that polls less

- Date: 2026-11-17 · Status: accepted (0.8.3; the owner's brief for the launch traffic)
- Context: from Nov 24 to Dec 9 the launch sends visitors to the live demo (ADR-122) in bursts: hundreds at once on a good Show HN hour. The demo stays on the production server next to WatchLog Cloud, the site and the admin panel, inside fixed caps. In 0.8.2 every visitor queried alone: a page load is about 10 VictoriaMetrics-backed requests, pages poll every 15 to 60 s, nothing pauses in a hidden tab, and VictoriaMetrics runs 4 queries at once (`-search.maxConcurrentRequests=4`) and queues the rest into a 10-second timeout. Yet every visitor sees the same data: one org and one shared viewer. Cost grew linearly with visitors, and an overload showed as red error states and 5xx.
- Targets (the owner's estimate, not measured traffic):
  - **T1:** 500 concurrent visitors for 10 minutes, reached at 20 new visitors a second. 0 5xx, 0 panels in an error state, API p95 < 1 s and p99 < 2.5 s, 0 429s for a normal visitor and for 20 visitors behind one address.
  - **T2:** 2,000 concurrent visitors, a ramp of at most 5 minutes. No 5xx reaches a visitor; what degrades shows the busy state.
  - **Neighbours:** the demo stays within its caps; the waitlist answers health and a signup in under 1 s throughout.
- Decision:
  - **A shared answer cache, demo mode only** (`backend/src/plugins/demo-cache.ts`). Registered only when `WATCHLOG_DEMO_MODE=true`; Community and Cloud never cache an answer across requests (Cloud is multi-tenant), and a test proves it in both.
    - **What:** a GET under `/api/v1`, `POST /api/v1/query/range`, and the MCP tools' reads (they read the REST API in-process, so they go through the same cache). Only for a signed-in demo viewer (the demo cookie or the demo's public token); anything else passes untouched, so a 401 is never served from or into the cache.
    - **Key:** the method, the route's URL with its query parameters sorted, the JSON body with its keys sorted, and how the caller signed in (cookie or token).
    - **Time:** a range relative to now (`range=3600`) is cached for the bucket, so every visitor in it gets the same answer; the bucket is 15 s by default (`WATCHLOG_DEMO_CACHE_SECONDS`, 5 to 60). Absolute `from`/`to` in unix seconds are rounded down, in the request itself and so in the key, to the bucket or to the query's step when that is larger. VictoriaMetrics aligns a range to its step anyway, so the answer is the one the visitor would have had, at most one bucket older.
    - **Stored:** only a 200 with a JSON body, after the demo's hidden-facts filter: the status, the content type and the body, never another header, so a renewed demo cookie stays with the visitor it belongs to.
    - **Single-flight:** identical requests in flight share the first one's answer, whatever it is; only a 200 is kept afterwards.
    - **Size:** an LRU capped at 64 MiB of bodies (`WATCHLOG_DEMO_CACHE_MB`, 8 to 256); an answer over 2 MiB isn't kept.
    - **Rate limits:** a cached or shared answer doesn't count against the visitor's 120 VictoriaMetrics-backed requests a minute; only a miss does. The limit moves from `onRequest` to a `preHandler`, after the cache.
    - **The clock is injected,** so the time logic is tested without waiting.
  - **Load shedding, demo mode only.** At most `WATCHLOG_DEMO_MAX_UPSTREAM` (default 16) cache misses to the VictoriaMetrics-backed routes run at once. One more is answered at once with **503**, `Retry-After: 5`, and the problem type `urn:watchlog:problem:demo-busy`, instead of queueing into VictoriaMetrics' timeout. An in-process read (MCP, probable cause) belongs to a request already admitted and isn't counted again.
  - **The web, every edition** (these only lower load):
    - One polling helper (`usePolling`) for every page and panel that refreshes: it pauses while the tab is hidden and refreshes at once when the tab is visible again, and spreads each interval by ±20 %.
    - **429 and 503 are "busy", never an error.** The loader keeps the last data and retries with backoff (2, 4, 8 … up to 30 s, never sooner than `Retry-After`); the shell shows one small "Busy, retrying…" note while any request is busy. Charts do the same. Neither answer produces a red error state.
  - **Static files:** the web image serves hashed `/assets/*` with `Cache-Control: public, max-age=31536000, immutable` and `index.html` with `no-cache`, so a CDN (Cloudflare on the demo) can serve the assets.
  - **The demo's vhost** (the private deployment kit): per-address limits sized from the load test for 20 visitors behind one address; a cap on connections to the upstream; and for HTML navigations on 502, 503 and 504 a static "The demo is busy" page that nginx serves itself, which retries after 20 s. API calls keep their JSON problems.
  - **Capacity** (replicas, memory, VictoriaMetrics' concurrency and queue time) is set from the measurement below. The demo's node caps don't grow beyond 3 CPUs each, and any change to the server is the owner's.
  - **The analytics stream** into the waitlist service is batched and drops lines rather than queueing without bound, so the launch stream can't slow the admin panel or signups.
- Alternatives:
  - A CDN cache for the API (rejected: the answers are behind a session cookie, and Cloudflare's free plan doesn't cache by cookie safely; the backend cache is a few hundred lines and testable).
  - A static snapshot of the demo (rejected: the demo should be the real product on a real cluster, ADR-122).
  - Caching in every edition (rejected: Cloud is multi-tenant and an answer cache across requests is a cross-org leak waiting to happen; Community gains little).
  - Raising VictoriaMetrics' concurrency or the node caps (rejected as the fix: it moves CPU from Cloud to the demo, and the load still grows with visitors).
  - A separate server for the demo (rejected: no budget, owner 2026-11-17).
- Consequences:
  - The demo's cost grows with the number of distinct pages being looked at in a bucket, not with visitors. Its data can be up to one bucket (15 s) older than before.
  - A second backend replica would keep its own cache; that is fine (two upstream calls per bucket instead of one).
  - The busy page and the "Busy, retrying…" note are the deliberate face of overload; a 5xx page or a red panel is a bug.
- Measured (2026-11-17, a throwaway VM with the demo kit and the server's caps, the loader on a host; a browser-recorded journey over the Kubernetes cluster and the Docker fleet; groups of 20 visitors behind one address):
  - **0.8.2, a ramp toward 2,000 visitors in 5 minutes:** 38,097 5xx, 33,855 API answers that would show a red panel, 4,242 broken pages, 7,174 429s for grouped visitors, API p99 3 s. The 502s came from k3d's own load balancer giving up under one new connection per request. Also found: through 0.8.2's vhost a fresh browser (about 140 hashed files on a cold cache) got 429s on scripts and no dashboard.
  - **This decision, T1 (500 visitors, 10 minutes steady):** 84,033 API requests; p50 2.2 ms, p95 7.4 ms, p99 38.5 ms; 0 5xx, 0 red panels, 0 429s single or grouped; cache hit rate 98.8 %; 0 shed; VictoriaMetrics 18 queries a second; the demo's nodes at about a third of their CPU caps on average; the waitlist's health p95 4.4 ms and a signup p95 1.9 ms.
  - T1 found the API's per-address limit too low for a group of 20 (20 r/s, burst 300: 694 429s); it is 40 r/s with a burst of 400. Hashed files have no per-address limit.
  - T2 (2,000) was dropped by the owner: launch traffic is at most 100–200 at once. The full load test runs again before 1.0.0.
- Also in this decision, as built: demo sessions 60 a minute per address (ADR-122 had 20, exactly one T1 group); the demo viewer is looked up once per 10 s, not per request; one "Busy, retrying…" note in the top bar rather than one per panel.

## ADR-207: Server fleets replace Docker fleets: two kinds, Kubernetes and Servers; Docker becomes one source of workloads

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 0; the owner's plan `servers-plan.md` §3, approved in advance)
- Context: SPEC §2.5 kept agents for servers outside a container runtime out of v2. Real teams run PostgreSQL on the host, Node apps under pm2, PHP-FPM, Go binaries under systemd and Java next to a few containers; WatchLog saw such a server's totals and its containers and nothing else. The owner re-scopes (2026-11-17): every process on a Linux server is monitored, in any language, however it was started. Re-scoped here: SPEC §2.5 and a new §4.15.
- Decision:
  - **Two kinds:** `kubernetes` and **`server`**. A Server fleet is a group of Linux servers, each a node for plans, limits and the bill (ADR-177, ADR-194: a server is counted by the `host` label its data carries, as Docker hosts were). Docker fleets become Server fleets.
  - **Three sources of workloads on a server**, each a _workload_ with the same pages, metrics, alerts, map, Egress, What changed and probable cause:
    1. **Services:** systemd units of type service (ADR-208).
    2. **Process groups:** processes grouped by built-in and user rules (ADR-208).
    3. **Containers:** Docker as before.
  - **The migration (ADR-107):** one automatic database migration sets `clusters.kind` from `docker` to `server` and widens the kind's CHECK; nothing else is rewritten. Tokens, rules, alert history, egress inventory, anomaly baselines, usage and billing rows keep their cluster ids. The series keep their labels (`host` names the server; container series keep `container`, `image`, `compose_*`), so a fleet's history continues on its new pages without a gap. `usage_hourly.docker_hosts` keeps its name and counts servers (billing reads it unchanged).
  - **Compatibility, through 1.x:**
    - Every API input that takes a kind accepts `docker` as an alias of `server` (create a cluster, list filters, MCP tool arguments); answers say `server`.
    - The 0.8 routes `/clusters/:id/docker/hosts`, `/docker/hosts/:host`, `/docker/containers` and `/docker/containers/:host/:name` stay, with the same shapes, and answer for Server fleets (containers only), marked deprecated in the OpenAPI document.
    - New routes (read-only, bounded, in the isolation suite): `GET /clusters/:id/servers`, `GET /clusters/:id/servers/:server`, `GET /clusters/:id/servers/:server/workloads`, `GET /clusters/:id/servers/:server/workloads/:workload` (the workload id is `service:<unit>`, `process:<group>` or `container:<name>`), `GET /clusters/:id/process-rules` (and its writes for admins).
    - MCP: `get_server` (one server and its workloads), and `list_workloads` lists a Server fleet's workloads of all three sources; tools that took `kind: docker` take `server` and keep `docker`.
    - The old Docker agent (`--mode=docker`, `docker run` without `--pid host`) keeps working against a Server fleet: it sends containers and host metrics; the server page says services and processes need the 0.9 agent and shows how.
  - **Vocabulary (ADR-124 amended):** Kubernetes keeps nodes, pods and workloads; Servers say servers, services, processes and containers. The sidebar of a Server fleet: Overview, Servers, Workloads, Applications, Events, What changed, Service map, Egress, Alerts, Settings. "Hosts" and "Containers" pages become "Servers" and "Workloads" (containers are a source filter); their old addresses redirect.
  - **Edition:** Community and every Cloud plan; monitoring is never paywalled (SPEC §3.1). What changed stays Pro.
- Alternatives:
  - **Keep the Docker kind and add a third, `server`** (rejected by the owner: two kinds of non-Kubernetes fleet for the same machines, and a Docker host is a server).
  - **Store `docker` and only rename in the API** (rejected: every reader would translate forever; one migration now is cheaper).
  - **Rewrite the series' labels to new names** (rejected: terabytes on Cloud and a gap in history for no user-visible gain).
- Consequences: SPEC §4.4 becomes part of §4.15. Every feature's checklist says "Kubernetes and Servers". Docs and the site say "Kubernetes, Docker and Linux servers".
- Amended (0.9 slice 8, as built):
  - **The routes** answer as named above. `GET /clusters/:id/servers` sorts problems first and, with `?workloads=1`, also lists every workload of the fleet with its server (the Workloads page; at most 5,000). A workload's problem is, worst first: `failed` (systemd's state), `crash_looping` (at least 3 failed exits or systemd restarts in 10 minutes, ADR-208), `oom_killed` (in the last 10 minutes); a container's are the 0.8 ones (OOM killed, restarting, unhealthy, exited non-zero). One workload's route gives the last hour per minute (failed exits, kills, restarts, OOM kills), the releases (its executable replaced) and when the crash loop began.
  - **The server page's events** are derived from the counters (exits, kills, releases in the last hour, failed and OOM-killed workloads) and the server's firing alerts; no new storage. **Talks to** is eBPF's flows by the `host` label, the 15 busiest.
  - **System services** (`systemd-*`, ssh, cron, journald, the cloud and VM agents, WatchLog's own…) are folded under a toggle on the server page and left out of the fleet's counts and Workloads page; they are still collected and alertable.
  - **Process-group rules:** stored per fleet in `process_rules` (at most 50, ordered, Row-Level Security); `PUT /clusters/:id/process-rules` replaces the list (Owners and Admins; not in the API token's read scope). A rule must match on at least one of executable, unit and arguments; the pattern must compile and use no lookaround or backreference (the agent is RE2); the name uses only captures the pattern has. The server agents fetch them from `GET /ingest/v1/process-rules` every minute with an ETag; an older backend's 404 means no rules. The settings page previews a typed process against the rules in the browser and lists the groups the rules name now (`by="rule"`).
  - **Containers** keep their 0.8 page (logs, health, diagnosis) and the Containers list with Compose filters at `/containers`, linked from Workloads; `/hosts` and `/hosts/:host` redirect to `/servers` and `/servers/:server`.

- Amended (0.9 slice 12): MCP has `get_server` (one server: its facts, use and workloads, problems first, at most 50; the OS's own services only when asked) and `list_workloads` (both kinds: Kubernetes controllers by namespace, or a Server fleet's services, process groups and containers by server and source).
- Amended (0.9.1, the owner's report of a server far below the Kubernetes pages): the fleet's **Workloads** page is the Kubernetes one in the Servers vocabulary. By server, collapsible, with "N need attention"; a server's process groups nested under the service whose unit holds them; apps that pm2 or supervisord started outside systemd under the manager's own group; containers under their Compose project; a row ranks by the worst problem under it. Columns: Workload (kind tag, the problem's reason), Status (Failing, Degraded or a healthy dot from failed, crash-looping, OOM-killed, gone, or at 90 % of MemoryMax), Instances (running/expected where the manager knows it: systemd's one main process), Restarts 24 h (never a dash), CPU and Memory against CPUQuota and MemoryMax (a group gets its unit's), CPU trend, Runs (the executable's base name or a container's image, never a command line), Changed (the executable replaced or the unit started). Chips by source and Failing, a name filter. **Hide system** is on by default and says how many it hid: the OS's own (systemd, ssh, cron, journald, containerd and its shims, shells, sudo, apt, dpkg, needrestart, unattended-upgrades) and WatchLog's own agent and collector. A user's own systemd instance (`user@N.service`) is their session, not a service to nest under. A workload's page gets charts over the top bar's range (canvas board 3b).
- Amended by ADR-214 (0.9.2): a server's services and process groups have their own events, sent by the agent and stored with Kubernetes' and Docker's; the Events page is the fleet's, by server and workload.

## ADR-208: The agent's server mode: services, process groups, exits and crashes, from any language

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 0; plan §3–§4.1); measured parts amended in slice 1
- Context: ADR-207's three sources need one agent per server that sees systemd units and every other process, in any language, without instrumenting code, within the node agent's budget (SPEC §6.1), and without sending command lines, environments or PIDs anywhere.
- Decision:
  - **Mode:** `--mode=server`; `--mode=docker` is an alias (same code; an old install's flag keeps working). The binary stays the node agent's (ADR-048: no client-go). New dependency: `github.com/godbus/dbus/v5` (pre-approved), for systemd's D-Bus API.
  - **Services (systemd 239+):** the agent lists units of type service that are loaded and not inactive-dead (active, activating, deactivating, failed, or with restarts), at most 100 a server (the busiest first; the rest counted). Per unit, from D-Bus: `ActiveState`, `SubState`, `NRestarts`, `ExecMainCode`/`ExecMainStatus` (the last exit), `ActiveEnterTimestamp`, `MemoryMax`, `CPUQuotaPerSecUSec`, `FragmentPath`'s unit name only. From the unit's cgroup (v2: `/sys/fs/cgroup/system.slice/<unit>`; v1 best effort): CPU, throttling, memory (working set as for containers), I/O, tasks, and `memory.events`' `oom_kill`. Template instances keep their full name (`postgresql@16-main.service`).
  - **Process groups:** every 15 s the agent reads `/proc/<pid>/{stat,status,cmdline,exe,cgroup}` locally (never `environ`; the agent never reads environment values, SPEC §6.6) and groups processes by the first rule that matches, in this order:
    1. the user's rules (per fleet, from the backend; ADR-207's `process-rules`): match on the executable's base name, the unit, and a pattern over the arguments, evaluated on the server; the name is a template;
    2. **pm2:** the app name, from pm2's pid files (`~/.pm2/pids/<app>-<id>.pid` of each user that runs pm2's daemon), so no environment is read;
    3. **supervisord:** the program name, from its configuration (`/etc/supervisor*/**/*.conf`, `[program:x]`) matched to the child's command and parent;
    4. **PHP-FPM:** `pool <name>` from the process title, under its master;
    5. **gunicorn / uwsgi:** the master's application (`gunicorn: master [app]`, `uwsgi --module`), workers under it;
    6. **Java:** the `-jar` file's base name or the main class;
    7. **an interpreter and its script:** `python3 worker.py` → `worker.py` (python, node, ruby, perl, php-cli, bun, deno);
    8. **the fallback:** the executable's base name.
       A group inside a service's cgroup is that service's child (pm2's unit holds every pm2 app; PHP-FPM's unit holds its pools). Kernel threads, the agent itself and processes of containers (their cgroups belong to the container source) are never grouped.
  - **Per group:** CPU seconds, RSS, PSS where `smaps_rollup` is readable (else RSS), instances, threads, open files, starts and exits by class (`ok`, `error`, `signal`), OOM kills, and the executable's identity (inode and mtime) whose change is a **release** event. Exit codes come from eBPF (ADR-210, `sched_process_exit`); without eBPF the agent sees instances disappear and new ones start (restarts, no codes).
  - **Crashes:** a crash is a non-zero or signal exit of a group's or unit's main process. A **crash loop** is at least 3 crashes or systemd restarts in 10 minutes, decided by the backend from the counters (an injectable clock in tests).
  - **Limits:** at most 50 process groups a server (by CPU then memory), the rest in one `other processes` group with a counter `watchlog_agent_process_groups_dropped`. At most 100 services.
  - **Privacy:** no PID, full command line, argument, environment value or user name is ever a label or a field. A group's name is derived by the rules above and passed through `agent/internal/redact` (secrets, tokens, URLs with credentials, long hex and base64 become `****`) and cut at 63 characters. User rules' templates can only use the captured parts the rule names; their output is redacted too.
  - **Listening sockets** per workload, from `/proc/net/{tcp,tcp6,udp,udp6}` matched to the workload's sockets: at most 10 ports a workload, as a label on one info series (ports are bounded here; SPEC §6.3's port rule is about flow destinations).
  - **Series (the catalog, ADR-028):** `watchlog_service_{state,restarts_total,last_exit_code,start_time_seconds,cpu_seconds_total,cpu_throttled_seconds_total,memory_working_set_bytes,memory_limit_bytes,cpu_limit_cores,io_bytes_total,tasks,oom_events_total}` labelled `host`, `unit`; `watchlog_process_group_{cpu_seconds_total,memory_rss_bytes,memory_pss_bytes,instances,threads,open_files,starts_total,exits_total{exit},oom_kills_total}` labelled `host`, `group`, `unit` (empty when none); `watchlog_listen_info{host,source,workload,proto,port}`. Release and state changes are events (the Docker events path, generalised).
  - **Containers** as in Docker mode (socket, read-only API use). Podman's and containerd's Docker-compatible sockets: measured in slice 1 and recorded here.
  - **Host metrics** as before, with ADR-121's scope switch.
- Alternatives: reading process environments for pm2 names (rejected: the agent never reads environment values); a process exporter's per-PID series (rejected: cardinality and privacy); instrumenting runtimes (rejected: SPEC §2.5).
- Consequences: one more dependency (godbus). The agent reads `/proc` of every process, which needs `CAP_SYS_PTRACE` and `CAP_DAC_READ_SEARCH` for other users' processes (ADR-209).

- Amended 2026-11-17, measured (0.9 slice 1 on Ubuntu 24.04 kernel 6.8 systemd 255, Debian 12 kernel 6.1 systemd 252, Rocky 9 kernel 5.14 systemd 252, all cgroup v2 with BTF; `deploy/test/servers/`):
  - **Exit codes don't come from D-Bus.** After a unit with `Restart=on-failure` exits with status 3, systemd restarts it and `ExecMainCode`/`ExecMainStatus` read 0 again. D-Bus gives restarts (`NRestarts`) and the exit of a unit that stays stopped (a failed one-shot); every other exit code comes from eBPF's `sched_process_exit` (ADR-210).
  - **OOM kills don't stay in the unit's cgroup.** The kernel's memcg OOM kill at `MemoryMax` is in the kernel log, but the restarted unit's `memory.events` reads `oom_kill 0`: the agent counts `oom_kill` while the unit lives and needs eBPF's `oom/mark_victim` for kills that restart it (ADR-210).
  - **pm2's apps are only told apart by its pid files.** pm2 rewrites each app's process title (`node /opt/wl-ap…`) and drops its arguments, so two apps started from the same script look the same in `/proc`; `~/.pm2/pids/<app>-<id>.pid` names them. On Rocky 9 (SELinux) pm2's startup unit stays `activating` and its apps run in a login session; the pid files still name them.
  - **What a server has:** about 30 running services and about 45 one-shots that ran and exited (left out); 50–60 user-space processes. The services source sends about 10 series a service: 274 for Rocky 9's 28 services, 311 series in all with the host's, read over D-Bus by an unprivileged user (systemd's default policy allows `ListUnits` and `GetAll`).
  - **Containers on RHEL:** Podman 5 answers on the Docker socket (`/var/run/docker.sock` → `/run/podman/podman.sock` with `podman-docker`).
  - **Paths:** natively installed, the agent reads `/proc` and `/sys` (`--host-proc=/proc --host-sys=/sys --host-root=/`); the defaults stay the container's `/host/*` (ADR-209's units pass them).
  - The heartbeat's `mode` stays `docker` on the wire for server mode, so a 0.9 agent works against a 0.8 backend; the backend reads it as a server agent.

- Amended 2026-11-17, the budget (0.9 slice 7):
  - **Series per server, measured** with the installed agent: 679 on Ubuntu 24.04 (about 35 services, 22 process groups, Docker) and 491 on Rocky 9. Counters still at zero (exits by kind, starts, releases, OOM kills) aren't sent until their first event, so a quiet process group costs about 7 series and a service about 10. At both caps (100 services, 50 groups) a server would send about 1,500.
  - **Cloud's cost:** a Kubernetes node sends about 70 samples a second (about 1,050 series), stored at about 15 MB a day (ADR-180's measurement, 2.5 bytes a sample). A measured server sends 490–680 series, 33–45 samples a second, about 7–10 MB a day: less than a node. A server at both caps would cost about 22 MB a day. The per-org series gate (SR-3) allows 5,000 series a node; a server fits it with room, so no trim beyond the zero counters was needed.
  - **Catalog keys:** `unit.*` for systemd services (`service.*` already names Applications) and `process.*` for process groups, scoped by `unit` and `group`; both are server metrics for rules and charts.

- Amended (0.9 slice 8): the agent sends `watchlog_server_info{os,kernel,systemd}` (os-release's PRETTY_NAME from the host root, the kernel from /proc, systemd's Version over D-Bus) for the server page's header, and the rule that named a process group (`pm2`, `supervisord`, `php-fpm`, `gunicorn`, `java`, `script`, `exe`, `rule`) as the `by` label of its `watchlog_process_group_instances` only: no new series.

- Amended (0.9 slice 11): **logs on demand on servers**, read only when someone asks, redacted like container logs (ADR-167), never stored: a service's journal (`journalctl -u <unit> -o json`, run by the agent with its own capabilities; the unit name is checked, nothing from the request reaches the command otherwise); a process group's pm2 log files (`~/.pm2/logs/<app>-out.log`, `-error.log`) or supervisord's `stdout_logfile`/`stderr_logfile`, else its unit's journal; containers through Docker as before. A process started by hand has no log source and the page says so (`no_log_source`). The route is `GET /clusters/:id/servers/:server/workloads/:workload/logs`; support sessions are refused, as for other logs. **Right-sizing** covers services with a MemoryMax or CPUQuota (memory-limit and throttling hints, as for container limits); services without limits and the OS's own services are left out unless asked.
- Amended (0.9.1): **WatchLog's own agent and collector are told by identity, never by a process's name**: the units `watchlog-agent.service` and `watchlog-integrations.service` running `/usr/bin/watchlog-agent` and `/usr/bin/watchlog-integrations` (the agent sends `watchlog_service_exe_info{unit, exe, own="true"}`), or for `docker run` the container's image (`…/watchlog-light/agent|integrations|cluster-agent`). A foreign process called `watchlog-agent` (another product's agent, by hand or under pm2) is an ordinary process group and is never hidden as system. Measured case: a 538 MiB `watchlog-agent` group on an owner's server was another product's agent, not ours (ours used 21 MiB). Also: groups carry `exe` (the executable's base name) on their instances series; a group at 0 instances for 10 minutes leaves the list (its history and the server's events stay); restarts in 24 h are a service's NRestarts increase and a group's smaller of starts and exits; per-step count keys (`unit.restarts.step`, `unit.exits.failed.step`, `unit.oom_kills.step`, `process.starts.step`, `process.exits.failed.step`, `process.oom_kills.step`) draw each event once, where the `.increase` keys count a trailing 10 minutes for rules.
- Amended by ADR-214 (0.9.2): the agent also sends its services' and process groups' transitions as events (reasons, grouping and limits there), never with a pid or a command line.

## ADR-209: Installing on a server: one command, deb and rpm, `docker run`; its own user and the fewest capabilities

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 0); the capability list is measured in slices 1 and 6 and amended here
- Decision:
  - **The native install:** `curl -fsSL <install URL> | sudo sh -s -- --token <token> [--url <backend>]`. The script:
    - picks the release's static tarball for the machine (amd64, arm64), checks it against the release's `SHA256SUMS`, and verifies the signature with cosign when cosign is on the machine (keyless, the release workflow's identity); without cosign it says so and how to verify;
    - creates the system user `watchlog` (no shell, no home login), installs `/usr/bin/watchlog-agent` and `/usr/bin/watchlog-integrations`, `/etc/watchlog/agent.env` (the token, mode 0640 root:watchlog) and two systemd units;
    - adds `watchlog` to the `docker` group only when Docker is present and `--no-docker` isn't given, and says that this is root-equivalent (the Docker API can't be read without it);
    - `--upgrade` replaces the binaries and keeps the configuration; `--uninstall` stops and removes the units, binaries, user and `/etc/watchlog`.
  - **The units:** `User=watchlog`, `AmbientCapabilities`/`CapabilityBoundingSet` limited to what is measured to work (starting point: `CAP_BPF CAP_PERFMON CAP_SYS_PTRACE CAP_DAC_READ_SEARCH`, plus `CAP_SYS_RESOURCE` only on kernels that charge eBPF maps to `RLIMIT_MEMLOCK`, before 5.11), `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp=yes`, `ProtectKernelModules=yes`, `ProtectControlGroups=yes`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`, `SystemCallArchitectures=native`, `LockPersonality=yes`, `MemoryMax=256M`, `StateDirectory=watchlog` (the disk buffer). The integrations collector gets no capability at all (it connects to services like any client), as today.
  - **Packages:** `watchlog-agent_<v>_<arch>.deb` and `.rpm`, built with nfpm (pre-approved) in the release workflow from the same binaries and units; release assets, no repository yet (plan §5).
  - **`docker run`:** still supported for servers: `--pid host`, `--cgroupns host`, read-only `/proc`, `/sys`, `/sys/fs/cgroup`, the D-Bus system socket and the Docker socket, `--cap-add` with the same list; an old `docker run` without them keeps sending containers and host metrics.
  - **Self-hosted:** the backend serves the script at `/install.sh` with its own address filled in; the binaries come from GitHub Releases. Cloud's short URL (`get.watchlog.io`) is the owner's DNS step; until then the script's URL is the release asset's.
- Alternatives: running as root (rejected: least privilege); an apt/yum repository (later, plan §5); a static binary inside the script (rejected: unverifiable).
- Consequences: the release workflow gains tarballs, checksums, signatures and packages for two architectures. SPEC §6.6 gains the server agent's privileges.

- Amended 2026-11-17, as built and measured (0.9 slice 6; `deploy/linux/`, `deploy/test/servers/install-test.sh`):
  - **The capabilities, measured on Ubuntu 24.04 (kernel 6.8):** `CAP_BPF` and `CAP_PERFMON` (the eBPF programs), `CAP_SYS_PTRACE` (other users' `/proc/<pid>/exe`), `CAP_DAC_READ_SEARCH` (other users' `/proc/<pid>/fd` for listening ports, pm2's pid files under `ProtectHome=read-only`), `CAP_SYS_RESOURCE` (`RLIMIT_MEMLOCK` for eBPF maps before kernel 5.11; kept so one unit fits every kernel). The running agent's effective set is exactly these five (`CapEff 000000c001080004`). The integrations collector has none. D-Bus needs nothing: systemd's default policy lets any user call `ListUnits` and `GetAll`.
  - **What the installed agent saw on that server:** 679 series. 349 come from about 35 services and 260 from process groups; the rest is the host and the agent itself. pm2's two apps were told apart by its pid files; the PHP-FPM pool, the jar started by hand and nginx on port 80 were all found; a real crash's exit code 3 and a real OOM kill of a restarted process were counted from eBPF; no label carried a command line or a pid.
  - **The script:** `install.sh` (POSIX sh) installs from GitHub Releases, verifying `SHA256SUMS` always and its cosign bundle (`SHA256SUMS.sigstore.json`, signed keyless by the release workflow) where cosign is installed; `--upgrade` keeps `/etc/watchlog/agent.env`; `--uninstall` leaves nothing (units, binaries, user, `/etc/watchlog`, `/var/lib/watchlog`). The token is never printed. The backend serves it at `GET /install.sh` with its own ingest address and release as defaults (every edition).
  - **The packages:** `watchlog-agent_<v>_<arch>.deb` and `watchlog-agent-<v>-1.<arch>.rpm` (nfpm v2.43.0 in the release workflow); their post-install script writes the configuration and starts the units when `WATCHLOG_TOKEN` and `WATCHLOG_URL` are set (`sudo WATCHLOG_TOKEN=… apt install ./….deb`); removing stops the units and keeps the configuration; purging removes it and the user.
  - **Units:** the units pass `--host-proc=/proc --host-sys=/sys --host-root=/` (the defaults stay the container's `/host/*`), with `ProtectSystem=strict`, `ProtectHome=read-only`, `NoNewPrivileges` and `MemoryMax=256M` for the agent.

- Amended (0.9 slice 12, onboarding as built): a Server fleet's token comes with four installs, in this order in the wizard and the token reveal: **one command** (`curl -fsSL <WatchLog>/install.sh | sudo sh -s -- --token …`: the script this backend serves, its URL and version filled in), **deb** and **rpm** (on a release build: the package of the backend's version for the server's architecture, the token passed in the environment), and **docker run** (`--pid host --cgroupns host`, the five capabilities, the D-Bus socket, `/proc`, `/sys` and `/` read-only, `--mode=server`), plus Compose in Cloud. The canvas's `watchlog-agent enroll` and `uninstall` subcommands, `/usr/local/bin` and four capabilities are not what was built: the script's `--uninstall`, `/usr/bin` and five capabilities (CAP_SYS_RESOURCE, measured in slice 6). The live checklist counts the services and process groups found; the troubleshooting covers no systemd, "other processes", cgroup v1 and proxies.
- Amended (0.9 release slice, measured on Rocky 9 by the Servers e2e): **Podman** has no `docker` group, and its API socket (`/run/podman/podman.sock`, which `podman-docker` links as `/run/docker.sock`) is root's, so the agent read no container there. When there is no `docker` group and a `podman.socket` unit exists, the script and the packages write the drop-in `/etc/systemd/system/podman.socket.d/watchlog.conf` (`SocketGroup=watchlog`) and restart the socket if it is active; they say it is root-equivalent, as for Docker; `--no-docker` (`WATCHLOG_DOCKER=no` for the packages) leaves it out; `--uninstall` and a purge remove it.

## ADR-210: eBPF on servers: attributing connections, HTTP and exits to services and process groups

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 0); amended with measurements in slices 1 and 5
- Decision:
  - **Attribution:** the flow programs (ADR-099) already record the cgroup id at connect; in server mode they also record the thread group id. User space maps a cgroup to a service (the unit's cgroup) or a container, and a tgid to a process group through the agent's process table, kept current by `sched_process_exec` and `sched_process_exit`. A connection is the process group's when it has one, else the unit's. HTTP/1.x stats (ADR-139) read socket bytes, so they work for any language; they are attributed the same way.
  - **The server filter:** ADR-121's filter, in server mode, records everything on the host except the agent's own cgroup (the opposite of the pod filter). With `WATCHLOG_EBPF_CONTAINER_FILTER` (the demo, ADR-170) the roots stay those of its containers and services.
  - **Exits and OOM kills:** `sched_process_exit` reports a group leader's exit code (only leaders, so threads don't count) through a ring buffer; `oom/mark_victim` reports the victim's pid. Both are attributed to the group and the unit, then dropped: no pid leaves the agent.
  - **Without eBPF** (kernel before 5.8, no BTF, no capability): everything but the map, Egress, HTTP and exit codes works; the server page says why and how to fix it (ADR-107).
- Consequences: two more tracepoints and one ring buffer; the cost is measured against ADR-121's table on a busy server.

- Amended 2026-11-17, as built (0.9 slices 4 and 5):
  - **Exits:** one BTF raw tracepoint, `sched_process_exit`, for thread-group leaders only: tgid, the kernel's wait status (exit status or signal, core), the cgroup, the comm, and whether the OOM killer chose the task, read from the victim's `signal->oom_mm` (set by `mark_oom_victim`, kernel 4.11+). The `oom/mark_victim` tracepoint isn't used: its arguments changed in 6.8, and its classic form needs tracefs. A unit counts its main process's exits (the `MainPID` systemd reported at the previous scrape), so a failing helper (a cron job under `cron.service`) isn't the service crashing; its last non-zero code replaces systemd's, which reads 0 again after a restart.
  - **Attribution, by cgroup for now:** a cgroup with exactly one process group (a jar started by hand in a login session) is that group's; otherwise it is its unit's. Process groups that share a unit (pm2's apps under `pm2-<user>.service`) share the unit's edges and HTTP stats until the flow programs record the tgid; their CPU, memory, exits and listening ports are already per group. Containers keep their own cgroups.
  - **Listening ports:** the process scan matches each process's socket inodes (`/proc/<pid>/fd`) with the host's LISTEN sockets (`/proc/1/net/tcp`, `tcp6`), at most 10 ports a workload. A connection to one of the server's own ports, on loopback or its own addresses, is an edge to the workload listening there instead of no edge (loopback) or an external.
  - **The server filter:** none in the kernel; the agent's own cgroup has no owner, so its connections are dropped in user space.
- Amended (0.9.1, measured on the e2e VM): **a connection belongs to the process group that opens it also when groups share a cgroup.** pm2's apps all live in their unit's cgroup, so a flow keyed by cgroup alone was the unit's (`pm2-app.service`), never `mailer`'s. In server mode the flow program keys flows by the connecting process as well (`key_tgid`, a load-time constant; 0 elsewhere, so a pod's workers stay one map entry on Kubernetes nodes), and user space names the flow by its process's group, falling back to the cgroup's owner. HTTP stats stay per cgroup.

## ADR-211: The live demo's server: a systemd host with services, process groups and Docker, isolated

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 0; plan §4.11); built in slice 13
- Decision:
  - **The host:** the demo's Docker host (ADR-170) becomes a server: one container with systemd as PID 1 (pinned image, privileged as dind was, caps of 1 CPU and 1 GiB), running nginx, PHP-FPM, a Go service under systemd, a Node app under pm2, a Python worker under supervisord, PostgreSQL or MariaDB installed natively, and Docker inside with Redis. The 0.9 agent is installed in it by the install script, as a user would.
  - **Isolation:** cgroup scope (ADR-121) and the server filter limited to the container's own cgroup, so the real server's processes never show.
  - **Chaos, one failure each, placed around the existing hourly chaos:** PHP-FPM reaching `max_children`; the Go service crash-looping after a bad release; the pm2 app OOM-killed at its limit; a log filling the disk; one slow drift for What changed.
- Consequences: the demo's fleet `demo-docker` migrates to a Server fleet (ADR-207) and keeps its history.

- Amended (0.9 slice 13, as built): the agent records each exit with the process's pid in its own innermost pid namespace (the pid an agent in that namespace reads in `/proc`; on a host the same as before), and `--ebpf-cgroup-scope=self` (`WATCHLOG_EBPF_CGROUP_SCOPE`) limits the exit program and the flow programs to the agent's own cgroup namespace, so a server inside a container counts none of the machine it runs on: a test with the machine's own `orders.service` crash-looping next to the container's showed only the container's exits. The demo's server is one container with systemd as PID 1 (`--privileged --cgroupns private`, 1 CPU and 1 GiB): nginx with PHP-FPM, a Go service under systemd, a Node app under pm2, a Python worker under supervisord, PostgreSQL, and Redis in its own Docker; the agent is installed by the install script and runs with that scope and `WATCHLOG_NODE_METRICS_SCOPE=cgroup`. Chaos from systemd timers inside it: PHP-FPM at `max_children`, a bad release that crash-loops for 10 minutes and is rolled back, pm2's app OOM-killed at its unit's MemoryMax, and a slow CPU drift for What changed. **Not built:** the log filling the disk (the container's only disk is the machine's). Like the Docker host before it, the container is privileged, so a demo kit keeps it off on a machine that holds other people's data.

## ADR-212: Applications on servers: installed services found by name and port, read on loopback; the PHP-FPM integration

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 9)
- Context: SPEC §4.12 discovers services from images and ports, which servers don't have for what is installed with apt or dnf: PostgreSQL, MariaDB, Redis, nginx and PHP-FPM run as systemd services or process groups. The 0.9 agent already reports what each of them listens on (`watchlog_listen_info`, ADR-208) and the integrations collector already runs on every server (ADR-209). PHP-FPM, the most common runtime on such servers, had no integration.
- Decision:
  - **Discovery:** for Server fleets, each unit or process group that listens is matched by its name first (`postgresql@16-main.service`, `mariadb.service`, `redis-server.service`, `mongod`, `rabbitmq-server`, `nginx`, `traefik`, `kafka`, `php8.3-fpm.service`, `pool www`) and its well-known port second, from the agents' last 10 minutes of `watchlog_listen_info`. Container runtimes (docker, containerd, podman, docker-proxy, kubelet) and WatchLog's own units are left out: a published container port is the container's own discovery. A PHP-FPM pool that listens on a socket only is found from its process group (`by="php-fpm"`) and offered on the status listener the docs set up (127.0.0.1:9001).
  - **The target:** a new kind `native` (`host`, `source` service or process, `workload`, `port`); the server's own collector reads it at `127.0.0.1:<port>`. The connect commands run on the server as the service's admin (`sudo -u postgres psql …`, `sudo mysql -e …`). Its connected workloads are the flows to that unit or process group.
  - **PHP-FPM:** type `php-fpm`, image `php:*fpm*` and `bitnami/php-fpm`, ports 9000 and 9001. The collector sends one FastCGI request a scrape, `GET <pm.status_path>?json&full` (tried at /status, /fpm-status, /php-fpm-status; TCP or `unix:` socket), with a small FastCGI client of its own (no new dependency). From the full view only numbers leave: per-pool request durations (p50, p95, max) and the largest request memory; a request's URI, query string, script and user never do. A pool that answers without its status page reports `pm.status_path` as a missing setting (ADR-134), not an outage, and the page says how to turn it on.
  - **Keys, rules, reasons:** `php-fpm.*` catalog keys (busy ratio, listen queue, max children reached and slow requests in 10 min, requests/s, request time); default rules: max children reached (warning, at once), requests waiting 5 min, workers above 90 % busy 10 min. Reasons: `phpfpm_max_children`, `phpfpm_queue`, `phpfpm_busy`, `phpfpm_slow`, `phpfpm_status_off`.
- Alternatives:
  - **Discover by port only on servers** (rejected: an app on 8080 or 3000 would be offered as a proxy or worse; the unit's name is what an operator recognises).
  - **Read PHP-FPM through nginx's `location /status`** (rejected as the default: it needs an nginx change and exposes the page on the web server; the FastCGI listener needs only two pool lines and stays on loopback).
  - **A PHP exporter** (rejected: another process to install; the status page has the same numbers).
- Consequences: every existing integration works on installed services with no change to its collector code. The e2e against a real installed service (PostgreSQL, MariaDB, Redis, nginx, PHP-FPM on the server test VMs) runs in the release slice; PHP-FPM was read from a real 8.2 pool in slice 9.

## ADR-213: Alerts, probable cause, Egress and What changed for servers' services and process groups

- Date: 2026-11-17 · Status: accepted (0.9.0, slice 10)
- Context: ADR-208 sends services' and process groups' states, exits, restarts, OOM kills, limits and releases. Alerts, probable cause, Egress and What changed knew pods, containers and hosts only.
- Decision:
  - **Default rules, for every Server fleet (added to existing orgs automatically, ADR-107):** `server.unit.failed` (critical, 1 min); `server.unit.crashloop` (critical: more than 2 crashes or systemd restarts in 10 minutes, whichever counter is higher: catalog key `unit.crashes.increase`); `server.process.crashloop` (critical: more than 2 failed exits in 10 minutes); `server.unit.oom` and `server.process.oom` (warning, at once); `server.process.gone` (warning, 2 min: a group with no process left that ran at least 10 minutes of the last hour, so a short job never fires it: catalog key `process.gone`); `server.unit.memory` (above 90 % of MemoryMax, 5 min); `server.unit.throttling` (throttled above 25 % at its CPUQuota, 15 min); `server.memory.high` (the server's memory above 90 %, 10 min). The servers' CPU and disk keep the existing `node.cpu.high` and `node.disk.usage`. Inodes aren't collected: no rule.
  - **Releases:** a service that is one binary (no process group of its own) counts its releases too, `watchlog_service_releases_total{unit}`: the executable identity of its newest process, sent once non-zero.
  - **Probable cause:** computed for one service or process group from its own series (`GET …/servers/:server/workloads/:workload` answers `cause`), checked in order: a release within 30 minutes before the symptom (likely), an OOM kill in the last hour (likely: at its MemoryMax, or the server ran out when it has none), connections that fail (possible), memory above 90 % of its limit (possible), throttling at its CPUQuota (possible). Alerts of the server rules read it through the causes engine and are worded with the existing codes (bad_change, oom_limit, dependency_down, cpu_throttled; one new headline, `server_oom`), so the panel, Needs attention and notifications say it the same way.
  - **Egress:** a server's flow source is, in order, its Compose service, its container on its server, or its service or process group on its server (`host`, `workload_kind` Service or ProcessGroup, `workload`). Container identities are unchanged, so existing inventories carry over.
  - **What changed:** the server platform also scores `unit.cpu.usage`, `unit.memory.working_set`, `process.cpu.usage` and `process.memory.rss` (shown as workloads on their server).
- Alternatives:
  - **A new subject kind in the causes engine for services and process groups** (deferred: the engine's evidence is built around pods, containers and the map; the workload's own series answer the four questions the server page needs today).
  - **Alert on every non-zero exit** (rejected: a cron job's failing command isn't an outage; the crash loop's threshold is the same as containers').
- Consequences: What changed scores about two more series per service or process group (about 100 a server); the measured per-server budget (ADR-208) stays under a Kubernetes node's.

## ADR-214: A server's own events: the agent sends them, stored as Kubernetes' and Docker's, one source for every page

- Date: 2026-11-18 · Status: accepted (0.9.2); amends ADR-207 and ADR-208
- Context: a server running the 0.9.1 agent stored no events for its services and process groups. The server page made its "Events" from the exit and release counters of the last hour, and the Events page was still Docker's: hosts and Compose projects, with no service or process. On the owner's server (pm2 apps, systemd units) Events stayed empty while apps were crash-looping.
- Decision:
  - **The agent sends the events,** not the backend deriving them from counters. The agent sees each transition when it happens: systemd's `Result` and exit code over D-Bus, a process's exit code or signal from the kernel, the cgroup's `memory.max` at an OOM kill. Counters lose them: a failure between two scrapes, a unit's result text, the limit the kill hit. Events go to `POST /ingest/v1/events` (ADR-061) with the server as `host`, the workload as `involved` (kind `Service` with the unit, `Process` with the group's derived name; containers stay `Container`, as before), a reason, a message and Warning or Normal. They are stored in `k8s_events`, with the same retention and daily partitions. No migration: the table already has the host and kind columns.
  - **Reasons:** for services `Failed` (systemd's result and exit code, as in "failed (exit-code, exit code 3)"), `Started`, `Stopped`, `Restarted` (NRestarts grew), `UnitChanged` (the unit file changed on disk, systemd's NeedDaemonReload), `OOMKilled` (at its MemoryMax, or the kernel's own when it has none) and `Release`. For process groups `FailedExit` (the code or the signal), `CrashLoop` (three failed exits in ten minutes) and `CrashLoopEnded` (ten minutes without one), `Appeared`, `Gone`, `OOMKilled` (the nearest `memory.max` up its cgroup path, with the unit that sets it) and `Release`. `CrashLoop` and `Release` mark the Events chart, as `BackOff` and a node's reboot do on Kubernetes.
  - **Grouped as Kubernetes groups events:** the agent keeps one record per workload, reason and UTC day, with a cumulative count and its first and last time, and sends only changed records every 10 seconds. Its uid is stable for one run of the agent, so the backend's per-uid counts (ADR-061) add a day's runs together. At most 2,000 records are kept (SPEC §6.1).
  - **Never a pid, an argument or a command line,** in the message or anywhere else (ADR-208): an event names its unit or its group's name.
  - **System workloads are stored, hidden by default.** The Events page's "Hide system" (on, `system=hide`) leaves out the events of the workloads that the Workloads page calls system: the OS's units and process groups, and WatchLog's own agent and collector, known by unit and binary (the agent's `own="true"`) or, for containers, by image. A process's name alone never decides it.
  - **One source:** the server page's Events card (without the system workloads', as Hide system), a workload's page and the Overview read the stored events. The server page's links to Events go to the workload page. Alerts, probable cause and What changed keep their own inputs.
  - **API and MCP:** `GET …/events` and `…/events/summary` take `workloads=` (`service:<unit>`, `process:<group>`, `container:<name>`) and `system=hide`. Each event answers its `workload` id, and the summary facets by workload. MCP `get_events` takes `workload` and `kind`. On Kubernetes they are refused with a message saying they belong to Server fleets.
  - **Older agents (ADR-107, no manual step):** a server whose agent is older than 0.9.2 keeps the 0.9.1 behaviour: its server page derives events from the counters and says the agent needs 0.9.2. The Events page shows its containers' events, with a note when the fleet's agent is older.
- Alternatives:
  - **Derive the events in the backend from the exit, restart and release counters** (rejected: a counter tells how many, not which result, code or limit; failures between scrapes and a unit's start or stop leave no trace, and every page would run the same range queries again).
  - **A table of its own for server events** (rejected: the Events page, its facets, the histogram, the retention and the grouping are already built on `k8s_events`; a second table would need all of them twice).
- Consequences: a busy server sends a few kilobytes of events per minute at most (one record per workload, reason and day, only when changed). The Events page reads the same way on both platforms (ADR-124).

## ADR-215: Cloud Pro costs $3 per node or server a month, with a $15 minimum that covers the first five

- Date: 2026-11-18 · Status: accepted (0.9.3; the owner's decision); amends ADR-177 and ADR-178 (the amounts only)
- Context: ADR-178 set Pro at $1 per node a month with a $10 minimum (the first 10 nodes), and annual at $10 per node a year for at least 10 nodes. Billing has never been live (`BILLING_LIVE=false` since 0.6.0), so nobody has paid that price and no bill changes. Since it was set, Pro gained What changed and anomaly alerts (0.8.0, ADR-195), which cost compute per series, and WatchLog now monitors Linux servers (0.9.0, ADR-207), where one node carries every service, process group and container of a machine. A Pro node keeps about 450 MB for its 30 days (ADR-177, measured). The owner sets the price before the first payment is taken.
- Decision:
  - **Monthly:** $3 per node (a Kubernetes node or a Linux server, ADR-194's count) a month. The minimum is **$15**, which covers the first 5 nodes: a graduated metered price, up to 5 nodes a flat $15, then $3 each. Five is Cloud Free's node limit, so the smallest Pro bill starts where Free ends.
  - **Annual:** $30 per node a year (ten months' price, $2.50 a month: two months free), for a committed count of **at least 5 nodes**. Nodes above the commitment are billed monthly at $3, on their own metered subscription (ADR-178).
  - **Unchanged:** Cloud Free (1 cluster or fleet, 5 nodes, 3 days, 1 user), Community (free, no limits), Pro's limits (ADR-177), the bill on the 95th percentile of hourly node counts (ADR-177, ADR-194), the 14 days' notice before billing starts, and how the service works (ADR-178).
  - **One source in the product:** `PRO_PRICE` in the plans config (`perNodeMonth` 3, `minimumMonth` 15, `annualPerNode` 30, `annualMinimumNodes` 5), answered by `GET /api/v1/plan`. The plan strip, the upgrade page and now the plan page's estimate read it; no page writes an amount into its copy. The billing service's Stripe prices are created to match (its README), and it raises an annual Checkout below the smallest commitment to it.
- Alternatives:
  - **Keep $1 and raise it for new customers later** (rejected: a price is easiest to change before anyone pays it, and a later raise needs notices and grandfathering).
  - **A minimum that covers 10 nodes, as before** ($30) (rejected: a five-node team just past Free would pay for ten).
  - **A per-server price different from a per-node one** (rejected: one unit is the model, SPEC §3.1; ADR-194 counts both the same way).
- Consequences: a 12-node team pays $36 a month or $360 a year. The annual minimum is $150 a year. The amounts in SPEC §3.2 and §3.3, the docs, the site and the billing service's README change with this ADR; Stripe prices can't be edited, so the live prices are created at these amounts and none at the old ones exist.

## ADR-216: The learning week of What changed, shown: a page, a row per cluster, one email; the same brain waits on the upgrade page

- Date: 2026-11-18 · Status: accepted (0.9.4; the owner's brief and the `Learning` screen, board 6 of the What changed canvas; the data's form, the email's rules and the way back from Checkout are the agent's defaults); amends ADR-199 (the page and the alert card while learning), ADR-201 (the upgrade page's hero) and ADR-204 (what the page says for 7 days)
- Context: a new Pro org waits 7 days before What changed lists anything (ADR-196, ADR-204). Until 0.9.4 the page showed one line, "Learning <cluster>'s usual week until <date>", under an empty chart. A customer who has just paid should see what is happening, why it takes a week and when it is ready. On the upgrade page, a Free org read a pitch and a demo example, with nothing that showed what Pro would start doing for its own cluster.
- Decision:
  - **Learning itself is unchanged.** 7 days from the org's start or the cluster's first series, no look-back outside the demo (ADR-203), the same statistics (ADR-196). Only what is shown changes.
  - **The learning page** (Kubernetes clusters and Server fleets, each in its words) stands in the list's place while the selected cluster is learning. The window buttons are hidden: there is nothing to window.
    - The centrepiece: a brain drawn in strokes whose folds light up in turn, a pulsing halo, orbiting dots, and a ring of 7 day segments (past days done, today pulsing, the rest to come) with the weekdays from the day learning started, in the viewer's time zone.
    - "Learning · day N of 7", the headline, why it takes a week, "Ready on <date>, about <time>" in the viewer's time zone, the time to go, and a bar of the hours of the week learned.
    - Three tiles: the series watched with their objects in the kind's words (nodes, workloads, applications; servers, services, process groups, containers, applications), the hours of the week learned of 168, and the time to go.
    - "The week it is learning": the 7 × 24 hours of the week, each learned, this hour, or not seen yet, with the same facts as a list for a screen reader (the squares are hidden from it).
    - "What happens next" and "Already working today", with links to Alerts, the cluster's latest alert (where its probable cause is), Egress and the service map.
    - The footer line stays: statistics only, nothing sent to an AI.
    - Every number comes from the answer below. Before the worker has seen the org (the first minute of Pro) the page says learning starts within a minute, and before its first hourly run the series read "Counting…" with the time of that run.
  - **The data: one row per cluster, written by the worker.** `anomaly_learning` (cluster, `hours integer[168]`, `series`, `series_learning`, `learning_until`, `first_seen`, `breakdown`), written with each hourly recompute from what the worker already holds in memory:
    - `hours[b]`: how many series got a baseline for that hour of the week in this run (minutes behind it after the firing-alert exclusion); an hour nothing reported in stays 0, so the grid shows real gaps;
    - the series it read, how many are still inside their own 7 days and when the last of those is ready (the upsert returns each series' `first_seen`), and the series' objects counted by kind;
    - the first time the worker sees a cluster that already has baselines (the upgrade to 0.9.4) it fills the 168 hours from them once, in one aggregate; the demo's look-back writes its hours the same way;
    - deleted with the baselines 30 days after a downgrade (ADR-198).
  - **The answer:** `GET /what-changed`'s `learning` object grows from three fields to the whole state (an addition to the public API, ADR-126): `learning`, `since`, `until`, `day` (1 to 7), `hoursLearned`, `hoursTotal` (168), `week` (168 characters, UTC, Sunday 00:00 first; `1` has a baseline), `series` (`total`, `learning`, `readyAt`, `breakdown`) and `emailWhenReady`. Reading it is three single-row reads and never a scan of the baselines; until the row exists, the cluster's start is read from the baselines as before. `GET /what-changed/learning?cluster=` gives that object alone (the dashboard's own, by session) for the sidebar. The grid is drawn in the viewer's time zone to the nearest hour, and says so where the zone is off by 30 or 45 minutes.
  - **Partly learned:** once the cluster's first series is 7 days old the list is on, as before. While series that joined later are still inside their own 7 days, a strip above the list says how many and when the last is ready. The count is the last hourly run's, so up to an hour old.
  - **"Email me when it's ready":** a member's own choice for one cluster, kept by the server (`anomaly_ready_emails`: cluster, user, `sent_at`), by `PUT /what-changed/ready-email {cluster, enabled}`. Every role may ask, a Viewer too; by session only; 409 once the cluster has finished learning, and in Cloud while the address is unverified. The button shows its state and pressing it again undoes it.
    - One email, "What changed is ready for <cluster>", with a link to the page, sent by the lifecycle task (ADR-179: the founder's address, the alert channels' email server, every 10 minutes) when the cluster's first baseline is 7 days old, which is the minute the page lists. `sent_at` is claimed before sending, so it is never sent twice; a failed send releases the claim.
    - Nothing while the org is without Pro (a return within 30 days resumes, ADR-204), for a suspended org or a disabled user, or for a cluster that never sent data.
    - It was asked for, so neither the one-a-day limit nor the getting-started unsubscribe applies, and it says why it came.
  - **Elsewhere, the same in small:**
    - the alert's "What changed around it" card, while learning, is one line with the day and the ready date that opens the learning page, instead of a card with an empty body;
    - the sidebar shows "day N/7" beside What changed for an org with Pro whose selected cluster is learning (Free and Community never ask);
    - Plan & billing's return from Checkout says What changed starts learning then and is ready 7 days later;
    - MCP `get_what_changed`'s `learning` carries `since`, `until`, `day`, `hoursLearned` and `hoursTotal`, and `seriesLearning` with `seriesReadyAt` when some still learn.
  - **The upgrade page's hero (amending ADR-201):** the same centrepiece in a "waiting" state leads the page for Cloud Free and Community. For a Free org nothing is learned (ADR-195), and the page must never suggest otherwise:
    - the brain is dim and calm (a slow halo, the folds lighting rarely, two slow dots), every ring segment is empty, the grid's 168 hours all read "not seen yet" with no "this hour", and the label is "Not learning yet";
    - "What changed learns your normal week. It starts the minute you upgrade.", then "Upgrade today and it's ready on <date>": today plus 7 days in the viewer's time zone, a date Pro keeps; the price from `GET /plan`; the existing button (Checkout for an Owner while billing is live, Plan & billing while it is off, "Ask an Owner" for an Admin or a Viewer);
    - Community sees the same hero with "Try WatchLog Cloud" and no date, since a self-hosted install can't keep one;
    - hovering or focusing Upgrade fills the first ring segment and brightens the brain as a preview of day 1, still labelled "Not learning yet"; with reduced motion there is no preview;
    - below it, unchanged and still labelled: the demo's example ("Live demo · not your cluster"), the org's last alerts and the three reasons. The old pitch (title, lead) and the closing call to action repeated the hero and are gone.
  - **After Checkout:** the billing service always returns to Settings › Plan & billing. A Checkout started on the upgrade page is remembered in the tab's session storage (read once, ignored after two hours), and the router brings the browser back to What changed with `?checkout=done`. There the page asks again every 3 seconds, for at most 3 minutes, and turns into the learning page at day 1 the moment the org has Pro, without a reload. The billing service is unchanged.
  - **Motion:** SVG and CSS only, no new dependency. Each moving part is its own layer and animates only transform or opacity, so the browser's compositor moves it. With `prefers-reduced-motion` everything is still and nothing is lost (the day, the ring, the grid and the date are text and colour). Animations and the countdown pause while the tab is hidden, and the animations also while the ring is scrolled out of view.
  - **The demo** has no learning week (ADR-203), so the page isn't shown there; the docs and the site show it with a screenshot.
- Alternatives:
  - **Counting the baselines on request** (rejected: `bool_or(minutes[i] > 0)` over a cluster's rows reads every row, about 2 KB each and up to 180,000 at 1,000 nodes, on a page that refreshes every minute; a sample of rows would be bounded but not the truth).
  - **Deriving the grid from the clock** (rejected: the owner asked for the baselines that really exist; an hour the agents were down, or a worker that was stopped, must show as not seen).
  - **The email through `lifecycle_emails`** (rejected: its key is one per user and kind, and this one is per cluster; its rules are for unasked emails).
  - **Animating the folds' strokes for the whole week, as the design's prototype does** (rejected after measuring: `stroke-dashoffset` on ten paths kept the page's main thread 6.4 % busy; lighting three layers by opacity costs nothing measurable. The strokes are drawn once when the page opens.)
  - **Changing the billing service so Checkout returns to What changed** (rejected: the product can do it alone, and billing is not redeployed for a page).
  - **Shortening the week, or a look-back** (not in scope: ADR-204 stands).
- Consequences: a migration adds two tables (automatic, ADR-107). The worker makes two small writes more per cluster an hour. The public API's `learning` object has new fields (an addition). A Free org sees an honest promise with a date; a Pro org sees the week pass.
- Measured (0.9.4): the worker's jobs replayed hour by hour over generated weeks on an injectable clock, both kinds: day 1, 3 and 6, an hour without data (its square stays empty), the last hour and the minute it is ready; a series that joins later; the one-time fill from existing baselines; the email at the minute, once, to those who asked, and never without Pro. In a real browser (`web/e2e/learning.spec.ts`, every API answer a fixture, the clock fixed) at 390, 1280 and 1440 px: the ring above the text on a phone, the grid scrolling inside its box, no page scroll. The main thread with the learning page open and visible: **0.25 %** busy (0.20 % with every animation removed), **0.14 %** with the tab hidden and no animation running; the first version, with animated strokes, measured 7 %.
- Amended by ADR-217 (0.9.6): the day, the ring, "Ready on" and the time to go come from the worker's own state (the hours it has learned and the rule it scores with), like the bar and the grid, never from the start plus 7 days; the email goes out when the worker finds the cluster ready.

## ADR-217: What changed is ready after 7 days of data, by one rule the worker and the page share

- Date: 2026-11-18 · Status: accepted (0.9.6; the owner's bug report from WatchLog Cloud: "the top and the bottom of the learning page disagree"); makes ADR-196's "7 days of data" exact; amends ADR-204 (when the 7 days are up) and ADR-216 (where the page's numbers come from)
- Context: ADR-196 says a series is used "once it has 7 days of data". The worker implemented that as 7 days since the series was first seen, whatever happened in between, and 0.9.4's learning page (ADR-216) copied it for the day, the ring and "Ready on", while its bar, tile and grid showed the hours really learned. On Cloud a fleet first seen on 16 November had Pro features for 2 hours, none for 46, and Pro again: the page said "day 3 of 7, ready on Mon 23 Nov" over "0 of 168" and an empty grid. The bottom was right. And on the 23rd the worker would have started scoring with 5 days of data and two days of the week it had never seen.
- Decision:
  - **One rule, in one place** (`anomaly/coverage.ts`, pure functions), used by the worker's scoring and by everything that reports it. The week has 168 hours; the worker learns one with each hourly recompute. Per cluster it records, per hour of the week: how many series have a baseline for it, when it last recomputed it, and how many times (up to 2).
    - **An hour is settled** when it has a baseline, or when the worker looked at it twice and found no data either time (a fleet that is off every night must not learn forever; two looks are ADR-196's two occurrences in 14 days).
    - **A cluster is ready** when every hour of the week is settled, and not before 7 days after its first series.
    - **A series is scored** when its cluster is ready, the worker has recomputed every hour of the week since the series was first seen, and that was at least 7 days ago.
  - **Without a gap nothing changes:** ready exactly 7 days after the first sighting, to the minute, and a series that joins a running cluster waits exactly its own 7 days. Every existing worker test passes unchanged.
  - **Gaps are not learned.** An hour when the org was not on Pro, the worker was not running, or the agents sent nothing has no baseline, and the list waits until that hour of the week comes round and is learned. Seven days on the calendar are not seven days of data.
  - **After a downgrade and a return within the 30 days the baselines are kept** (ADR-198): what was learned before still counts, because the worker really scores with those baselines; only the hours of the gap are still to learn. A cluster that was already ready lists again at once. The page says "Learning resumed on <date>" while it is still learning. After the 30 days the worker has deleted the baselines and the learning row, starts over, and the page is at day 1.
  - **Everything the page says comes from that state** (`learningOf` reads the same coverage as the scoring):
    - the day is one for every 24 hours of the week learned (3 hours learned is day 1, however long ago learning started);
    - the ring's 7 segments are the week as learned: a day is full when its 24 hours are, and a day that was not learned stays empty or shows only the share it has;
    - the bar, the tile and the grid are the hours learned, as before; an hour settled without data is drawn as "no data";
    - "Ready on" and the time to go are when the last unsettled hour will be recomputed if learning goes on from now, and afterwards the moment the worker found the cluster ready (`ready_at`).
  - **The same numbers everywhere:** the sidebar's "day N/7", the alert card's line, the API's `learning` (`day`, `until`, `hoursLearned`, `week`, and the new `resumedAt`), MCP `get_what_changed`, and the ready email, which now goes out when the worker has set `ready_at` instead of 7 days after the first sighting. The upgrade page's "ready on" is the rule for an org that starts now with no gap (7 days of data, ready within the hour after).
  - **Clusters that learned before this was recorded** (0.8.0 to 0.9.5) get their coverage from what their baselines hold, once: first seen less than 7 days ago, each learned hour was learned in its one hour since then, so gaps show as they were; first seen 7 days ago or more, the cluster was listing under the old rule and goes on listing.
  - **A recompute that reads nothing is still recorded** as a look (it used to be skipped), so an hour without data is known as a gap and not as "never looked at".
- Alternatives:
  - **Leave the worker and make the page say the worker's date** (rejected: then "Ready on Mon 23" stands over a grid a third full, the list turns on blind for two days of the week, and the owner's sentence "the bottom is right" would be answered by making the bottom look wrong).
  - **Ready after 168 hours of data, whichever hours they are** (rejected: after a gap the same hours are learned twice while others are still missing, so the count reaches 168 with holes in the week).
  - **Ready only when all 168 hours have a baseline** (rejected: a fleet that is switched off at night would never be ready).
  - **Counting an hour without data as learned after one look** (rejected: one day's agent outage would leave 24 blind hours at "ready"; the second look a week later costs a silent fleet one more week once).
- Consequences: the worker's scoring starts later than before after a gap, and at the same minute as before without one. A fleet with hours that never have data is ready after two weeks instead of one. A migration adds four columns to `anomaly_learning`. The public API's `learning` gains `resumedAt`, `week` may contain `2`, and `until` is now the worker's estimate while learning (it was "since + 7 days").
- The fleet in the report: first seen Mon 16 Nov 15:06 UTC; learned Monday 15:00 and 16:00 UTC, then Wednesday 15:00 UTC onward. The last hour of the week it has not learned is Wednesday 14:00, recomputed at about 15:06 UTC on **Wednesday 25 November**: that is when it is ready, 7 days after learning really resumed, not Monday 23.
- Amended (0.9.7, the same day): **"Learning resumed on" is worked out from the looks, not only recorded when a gap happens.** 0.9.6 set it at the first recompute after a gap, so a gap from before the looks were recorded (the fleet in the report, whose row 0.9.6 converted from its baselines) had none, and its page didn't say it resumed. The answer now takes what the worker recorded and, without it, the first hour looked at after a break in the looks; the next hourly recompute stores it. Nothing else changes.
- Tested: the rule as pure functions (a week without a gap to the minute, a plan gap, an hour without data, a silent hour, a missed recompute, a late series, the report's fleet with its real numbers); the worker's jobs replayed hour by hour on an injectable clock with the page checked against the worker's own decision at every step (it says "learning" exactly while the worker scores nothing): Pro, Free for 2 days, Pro again; two hours of Pro and two days off from a row as 0.9.5 left it; a cancel and a resubscribe within and after the 30 days; a server that joins late; the email at the worker's moment. In the web: a week with a gap, top and bottom alike; in a real browser, the same at three widths.

## ADR-218: A delivery is judged on the provider's whole answer; a failure says what failed and what to do, never the provider's raw answer

- Date: 2026-11-19 · Status: accepted (0.9.8; the owner's bug report from WatchLog Cloud: "Send test" on a Telegram channel delivered the message and the page said, in red, "Test failed: Telegram sendMessage answered 200: {"ok":true,"result":{…"); amends ADR-074 (what counts as delivered, when a retry waits) and ADR-080 ("Send test" no longer returns the provider's error as is)
- Context: the channel sender read only the first 500 characters of a provider's answer, to keep error texts short, and then parsed those 500 characters as JSON to find Telegram's `"ok": true`. Telegram answers `sendMessage` with the whole message (the bot, the chat, the text and its entities), which is longer than 500 characters for almost any alert (measured: about 650 for an alert with its link to WatchLog, 530 for the test message without a link; only a very short message with no link stays under), so the parse failed and the delivered message was recorded as refused. Since 0.1.0 this meant, for such an alert: the message arrived, was retried with back-off and arrived again, up to 8 times in about an hour (ADR-074); the notification ended as "failed"; the alert's resolve message was then never sent, because a resolve follows only a delivered firing message (ADR-090); and the channel showed "Failing" under a header that said "1 connected". The tests did not see it because the mock Telegram answered with 40 characters. The same error text put the chat's id and the names of its people in the channel's row, the alert's page, the API and the worker's log.
- Decision:
  - **The whole answer is read** (up to 1 MiB, streamed; the rest is let go), and what is shown of it is decided separately. A 2xx is delivered for Slack and for a webhook, whatever the body. For Telegram it is delivered when the body is JSON with `"ok": true`, which is Telegram's own rule; an answer longer than what is read counts when it begins with `{"ok":true`; a 2xx that is not Telegram's JSON (a proxy's sign-in page) is not delivered and is retried, so a proxy in the way cannot swallow alerts silently. Email is delivered when the mail server accepted it.
  - **A failure is one or two short sentences: what failed, the provider's status code, and what to do** ("Telegram refused the message: the bot was blocked in the chat (403). Unblock the bot in Telegram, or connect another chat."). Where WatchLog has no sentence of its own, the provider's own description is kept, and only that ("Telegram refused the message (400: message is too long)."; Slack's one-word code). A webhook server's body and an SMTP reply's text are never shown: only the status.
  - **Nothing from outside reaches a row, the API or a log unredacted** (`alerts/delivery-errors.ts`): URLs, bot tokens, email addresses, @names and numbers of six digits or more are taken out of every provider description, and a network failure is said from its error code only ("timed out", "the connection was refused"), never from its message, which can hold the address that was called, and Telegram's has the token in it.
  - **A 429 waits as long as the provider asks** (`Retry-After`, Telegram's `retry_after`; an hour at most), not only the back-off.
  - **A channel's state is one rule for its row and its card's header** (`web/src/lib/channels.ts`): the last delivery or test worked: "Working"; it failed: "Failing", and the header says "1 failing" (or "1 of 2 failing") in place of "1 connected". A long error wraps inside its card at every width.
  - **A migration settles what the old sender left** (ADR-107: no manual step): notifications recorded as "Telegram sendMessage answered 2xx" become sent and are not tried again; the channel's false failure is cleared; older error texts lose the raw answer they quoted (the provider and its status stay).
  - **Rejected:** treating any 2xx from Telegram as delivered without reading it (a captive portal or a misconfigured proxy answers 200 too); keeping a short raw excerpt "for debugging" (it is exactly where the chat and the people were shown); codes translated in the web app instead of sentences from the backend (the text is also stored on the notification, returned by the API and written to the log, and those need the same words).
- Consequences: Telegram alerts arrive once, and their resolve messages arrive at all. Error texts in the API (`lastError`, the test's `error`, an alert's delivery error) are different sentences than before; they were never a documented format. The email server's own "Send test email" (Settings, self-hosted) still shows the mail server's reply as it came: that is the administrator testing a server they configure, and the reply is what they need. The chat's name stays in the channel's row ("@bot → chat"): it is how the channel is recognised, and it is not an error.
- Kubernetes and Servers: channels and deliveries are the same for clusters and for Server fleets with services, process groups and containers (ADR-124, ADR-207); nothing here is per kind.
- Tested: recorded Telegram answers as unit tests (sent, bot blocked, bot removed, chat not found, group upgraded, no rights, bad token, no such bot, 429 with `retry_after`, 502, a proxy's page); the sender against a mock Telegram that answers as Telegram does (sent once over the whole back-off; a blocked bot fails at once; a 429 waits 35 s and then sends once; a timeout with an injectable limit; an answer longer than what is read; a chat connected from a long update); that nothing private reaches a row or a log; the migration on rows as 0.9.7 left them; the page's wrapping from 320 to 1280 px in a browser.

## ADR-219: Deleting something or taking access away asks first, in one dialog; a success is said and shown without a reload

- Date: 2026-11-19 · Status: accepted (0.9.8; the owner's report from WatchLog Cloud: Revoke and Remove in Settings › Users applied at once, and the row was only gone after reloading the page)
- Context: reproduced in a browser on a Community and a Cloud installation. Removing a member opened a dialog by mouse, keyboard and on a phone; revoking a pending invite and removing an expired one (the same button) called the API at once. After all three, and after a role change and a handover of ownership, nothing on the page changed: the server answers these with 204 and no body, and the page read the empty answer as a failure, so it showed no toast, kept the row, kept the Remove dialog open, and did not reload the list. An audit of the app found only three flows with a dialog (remove a member, revoke an API token, turn off 2FA), some with an inline second click, and several that acted on the first click.
- Decision:
  - **One dialog** (`web/src/components/ui/ConfirmDialog.vue`) for every action that deletes something or takes access away: a title that is the question, the name or email it is about, one or two plain lines on what will happen, Cancel with the focus, a danger button named after the action ("Revoke invite", never "OK"). Escape and Cancel change nothing. The danger button shows progress, cannot be pressed twice, and Escape does nothing while the request is on its way. On a phone it is a bottom sheet with both buttons at full width.
  - **The dialog runs the action.** When it worked the dialog closes, the row goes at once (and the list is loaded again behind it), and a toast says what was done. When it failed the dialog stays with the server's own words, and the row stays.
  - **What asks now:** removing a member; revoking a pending invite; removing an expired invite; deleting an alert channel (it was a second click on the same button, with no way back and no word on failure); signing another device out; signing out everywhere else; unlinking GitHub or Google; resetting a rule to its default (its own thresholds are lost); removing an application's stored access.
  - **What does not, and why:** what can be put back with one click or before saving (turning a rule off, ending a silence, marking a destination expected or not, a process-group rule before Save, pausing an application); this device's own "Sign out"; and what already asks in its own way (deleting the organization needs its name typed; turning 2FA off needs a code; revoking a cluster token and stopping an application's monitoring ask inline with a Cancel beside them).
  - **An empty answer is a success.** The Users page's helper no longer reads 204 as a failure; role changes and the handover of ownership say what they did and reload too.
  - **The server stays the authority.** No route and no role check changed; the dialog is a courtesy to the person, not a control.
  - **Rejected:** the browser's own `confirm()` (no styling, no progress, no place for the error); an "undo" toast in place of asking (a revoked invite's link and a deleted channel's token cannot be given back).
- Consequences: one more click for nine actions. Deleting a cluster or a fleet, deleting an alert rule and leaving an organization have no control in the dashboard today; when they get one, it uses this dialog.
- Kubernetes and Servers: Settings is the same for both (ADR-124, ADR-207).
- Amended (the same day, after 0.9.8; the owner's decision): **ending a silence does not ask; its toast offers Undo.** "Silence ended. Its alerts send messages again." with one button that silences the same alerts again, with the same comment, until the same time (a new silence made through the same API, so the list and the log show what happened: one ended, one made). The toast store has one optional action for this; a toast with an action stays 10 seconds instead of 6. Kept as they are, by the owner's decision: the chat's name in a Telegram channel's row, and the mail server's own reply in the self-hosted "Send test email".
- Tested: the dialog itself (focus, Escape, one request for two presses, a failure kept); each of the nine in a unit test (opens, Cancel sends nothing, the danger button sends one request, the row goes, a refusal stays); six of them in a browser at 390 and 1280 px in both editions, with the keyboard path.

## ADR-220: One designed template for every email WatchLog sends

- Date: 2026-11-19 · Status: accepted (the owner's brief; ships in 0.10.0)
- Context: every email was plain text written in its own place: the verification link, resets, invites, alerts, billing, the lifecycle emails. They are the first thing a new user sees and what an on-call person reads every day. The design reference is the Cloud canvas's board 7 (six emails in one template).
- Inventory: every email sent anywhere, before and after this ADR. Senders: **SMTP** is the email server's sender (`WATCHLOG_SMTP_FROM`, or Settings in a self-hosted install); **lifecycle** is `WATCHLOG_LIFECYCLE_FROM` (the founder's address; the SMTP sender without it); billing and the server kit's admin panel have their own. "Transactional" emails carry no unsubscribe; their footer says why they came and where to change it.

  | Email                                                                                 | Trigger                                                               | Subject                                                                                     | Sender                | Kind                                       | Edition        |
  | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------ | -------------- |
  | Verification code                                                                     | sign-up with a password; "Send a new email"                           | `482 913 is your WatchLog code`                                                             | SMTP                  | transactional                              | Cloud          |
  | Address already has an account                                                        | sign-up with a known address                                          | `Someone tried to sign up with your WatchLog address`                                       | SMTP                  | transactional                              | Cloud          |
  | Two-factor sign-in paused                                                             | the 10th wrong code in a row                                          | `Too many wrong two-factor codes on your WatchLog account`                                  | SMTP                  | transactional (security)                   | Cloud          |
  | Password reset                                                                        | "Forgot your password?"                                               | `Reset your WatchLog password`                                                              | SMTP                  | transactional                              | both           |
  | Reset link from an Owner or Admin                                                     | Settings › Users                                                      | `Reset your WatchLog password`                                                              | SMTP                  | transactional                              | Community      |
  | Invite                                                                                | Settings › Users                                                      | `Sara invited you to acme on WatchLog`; Community: `Sara invited you to WatchLog at <host>` | SMTP                  | transactional                              | both           |
  | Alert: firing, escalated, still firing, flapping                                      | an email channel                                                      | `[Critical] api is crash-looping in prod`, `[Warning] …`, `[Flapping] …`                    | SMTP                  | transactional                              | both           |
  | Alert resolved                                                                        | an email channel                                                      | `[Resolved] api is crash-looping in prod`, threaded under the firing one                    | SMTP                  | transactional                              | both           |
  | Alert channel test                                                                    | "Send test"                                                           | `[Test] WatchLog alert channel for <cluster>`                                               | SMTP                  | transactional                              | both           |
  | Email server test                                                                     | Settings › Alert channels, "Send test email"                          | `WatchLog test email`                                                                       | the form's sender     | transactional                              | self-hosted    |
  | API token expiry                                                                      | 7 days before                                                         | `Your WatchLog API token “<name>” expires on <date>`                                        | SMTP                  | transactional                              | both           |
  | Plan limit                                                                            | a refused node, cluster or invite; once a day per limit               | `acme is over its node limit`, `… reached its cluster limit`, `… user limit`                | SMTP                  | transactional                              | Cloud          |
  | Support session                                                                       | staff opens one (ADR-179)                                             | `WatchLog staff opened a support session in acme`                                           | SMTP                  | transactional                              | Cloud          |
  | Deletion scheduled                                                                    | an Owner deletes the org (ADR-181)                                    | `acme will be deleted on 26 Nov 2026`                                                       | lifecycle             | transactional                              | Cloud          |
  | No data for 30 days; suspended                                                        | an inactive Free org                                                  | `acme has sent no data for 30 days`; `acme is suspended after 37 days without data`         | lifecycle             | transactional                              | Cloud          |
  | What changed is ready                                                                 | asked for on the learning page (ADR-216)                              | `What changed is ready for prod`                                                            | lifecycle             | transactional (asked for, once)            | Cloud          |
  | Welcome, no data yet, first alert explained, three things to try, near the Free limit | getting started, at most one a day                                    | `Welcome to WatchLog` …                                                                     | lifecycle             | **lifecycle**: List-Unsubscribe and a link | Cloud          |
  | Billing starts                                                                        | billing asks, 14 days before (ADR-173)                                | `WatchLog Pro: billing starts in 14 days`                                                   | lifecycle             | transactional (billing)                    | Cloud          |
  | Payment failed                                                                        | Stripe's `invoice.payment_failed`, once per invoice (dunning)         | `We couldn’t charge your card for WatchLog Pro`                                             | the billing service's | transactional (billing)                    | Cloud          |
  | Operator: email test                                                                  | `waitlist mail-test` in the admin panel's container                   | `WatchLog admin panel: test email`                                                          | the panel's           | operator                                   | the server kit |
  | Operator: a check failed                                                              | the live demo's self-check, Cloud's `check.sh` (`waitlist mail-send`) | the script's own                                                                            | the panel's           | operator                                   | the server kit |

  Gone since 0.9.9: the waitlist's confirmation and its invite waves.

- Decision:
  - **One template**, `packages/email` (plain JavaScript, no dependencies), used by every email above. The strip by kind (green: account and resolved; red: critical firing; amber: warning firing and billing action; blue: invites and information); the logo drawn in HTML and the org, cluster or fleet on the right; a title, one or two plain sentences, then the blocks a message needs (the code, a check's output as written, the facts table, the "Likely cause" box, a neutral "What changed around it" box, a list, one button and its plain link, short notes); a footer that says why the reader got it, where to change it, and "WatchLog Cloud" only in Cloud.
  - **For real mail clients:** tables and inline CSS, 600 px wide and readable at 320 px, system fonts; no script, web font, external stylesheet or remote image (self-hosted installs may have no internet); light by default and a dark variant (`color-scheme`, `prefers-color-scheme`, Outlook.com's `[data-ogsc]`), with colours that stay readable when a client inverts them; a hidden preheader that continues the subject; `lang`, `role="presentation"` on layout tables (the facts table is a data table with row headers), real link text, 4.5:1 contrast, a 44 px button; under 20 KB of HTML (Gmail clips above about 100 KB). **Every email is multipart**, with a plain-text part written from the same parts (wrapped at 72 columns, links on their own line), not stripped HTML.
  - **The button's green is darker than the reference's** (#15803d, not #16a34a): white on #16a34a is 3.3:1, under the 4.5:1 rule.
  - **Safety:** every value is escaped by the template (callers pass plain text); headers are cleaned of line breaks and control characters (`headerText`); a link that isn't http(s) gets no button. No tracking pixel, no tracked link. Never a secret, a token (a token's first characters at most, as Settings shows them) or a command line. Reset and invite links stay single-use.
  - **Unsubscribe:** only the lifecycle emails carry `List-Unsubscribe` (one-click, RFC 8058) and a link; the others say where to change them (alerts: Settings › Alert channels) or that they can't be turned off (security and billing).
  - **The verification code:** the verification email now carries a 6-digit code, in its subject and a box, next to its link. The code is typed where the user is signed in (the banner over every page, the 7-day gate page; `autocomplete="one-time-code"`), `POST /api/v1/auth/verify-email/code`: 15 minutes, 5 wrong tries, only the newest email's code works (a new email voids the older codes), stored as a SHA-256 hash with the user (migration `1796900000000_verify-code`), 10 a minute per address. The link keeps its 24 hours.
  - **Alert emails:** what the alert's page shows: where, since when, the rule, its value against its limit ("Now", the rule's why-line from ADR-095), the likely cause (ADR-148), and on Pro one line of **What changed around it**: its first row, read at firing time with the likely cause, within the same 2-second budget, through the worker's in-process API as a viewer (Free orgs get 403, so no line); kept with the alert and put on the firing messages only. One button: open the alert. ADR-095's texts, grouping (a batch lists its alerts and "And N more") and ADR-094's held alerts are unchanged.
  - **Alert subjects and threads:** `[Critical]`, `[Warning]`, `[Resolved]`, `[Flapping]` or `[Test]`, then the thing and the place: "in <cluster or fleet>", or "on <host>" for a server's alert whose title doesn't name its host. A resolve, a reminder or an escalation keeps the subject's stem and threads under the alert's firing email: the firing email's Message-ID is `<alert-<id>.<fired-at ms>@<sender's domain>>` (one thread per firing episode), the others carry it in In-Reply-To and References. Slack, Telegram and the webhook keep their formats.
  - **Wording reviewed** for every email: short, plain and only what is true; prices and limits from the plans config (ADR-215). The invite in Community names the installation ("WatchLog at watchlog.acme.example": its one org is never named). The reset email says from which browser and when it was asked. A server's service or process group now reads "app-1 › api (process group)" in every channel.
  - **Billing and the admin panel** are separate services with their own images: they carry a copy of `packages/email`, pinned to a commit of this repository with the files' SHA-256, and their tests fail if the copy was edited there. Billing's payment-failed email names the org (the owners answer of the internal API gains `orgName`, additive) and Stripe's next try.
  - **Seeing them:** `pnpm --filter @watchlog/backend emails:preview` renders every email with sample data into `backend/tmp/emails` and sends them to a Mailpit on this machine only (any other SMTP host is refused; recipients are `preview+<name>@example.com`). `backend/test/emails.test.ts` snapshots every email's HTML and text and checks the rules above.
- Alternatives: MJML or a templating library (rejected: a build step and a dependency for 600 lines of tables); remote images for the logo (rejected: self-hosted installs without internet, and they track opens); stripping the HTML for the text part (rejected: unreadable tables).
- Consequences: the alert emails' subjects changed ("[CRITICAL] … (prod)" became "[Critical] … in prod"): mail filters on the old form need updating, said in the release notes. Kubernetes and Servers get the same emails (ADR-124); Community and Cloud the same template.

## ADR-221: Certificates and scheduled jobs: Applications gets three tabs, in every edition, on Kubernetes and Servers

- Date: 2026-11-19 · Status: accepted (0.10.0, slice 0; the owner's scope)
- Context: two things every server owner gets burned by are a TLS certificate that expires or stops renewing, and a scheduled job that fails, doesn't run, or runs far too long. Both are shown and alerted on with no setup. Monitoring is never paywalled (SPEC §3.1).
- Decision:
  - **Applications gets three tabs:** Services (today's page, unchanged), Certificates, Scheduled jobs (`/applications`, `/applications/certificates`, `/applications/jobs`; a certificate's page and a job's page under them). Community and every Cloud plan.
  - **Both kinds of fleet (ADR-124):** certificates and jobs on servers from the agent (ADR-222, ADR-223); on Kubernetes, the certificates that Ingress hosts and TLS Services present and the CronJobs, in the same model and tabs. Where Kubernetes can't have one part, the page says why (ADR-222).
  - **One model for the backend (ADR-224):** the agents compute each certificate's and job's facts and state on the cluster or server and send them twice: as bounded series for the rules engine (ADR-028) and as objects for the pages and the history. The backend keeps a certificate's history (renewals) and a job's runs.
  - **Alerts are part of the release (ADR-225),** on by default, through the existing rules engine, every channel and the email template (ADR-220).
  - **Not in this release:** new service integrations (Apache, HAProxy, Memcached, Elasticsearch are an idea on the reference's Services board only); certificate files that no port serves; client certificates; anacron and `at` unless measured to be small (ADR-223).
  - **Pages,** as in the reference (`design/v0.10-certificates-jobs/`): tiles, a table with problems first, filters, and each certificate's and job's own page. Overview and the server page show counts and problems for both; search finds them.
- Consequences: a fleet whose agents are older than 0.10 shows both tabs with "needs agent 0.10" (ADR-107: nothing to do by hand).

## ADR-222: Certificates are read from what each TLS port presents, on the server itself; never a key, never traffic

- Date: 2026-11-19 · Status: accepted (0.10.0, slice 0; the measured parts are amended after slice 1)
- Decision (planned; slice 1 measures each part on Ubuntu 24.04, Debian 12 and Rocky 9):
  - **Servers: the ports the agent already knows.** The agent's listening sockets (ADR-208, `watchlog_listen_info`) get their bound address too. Every 10 minutes the agent opens a TLS handshake to each listening TCP port of the server's workloads (on the bound address, or 127.0.0.1 when bound to all), with a 2-second timeout, and reads the chain the port presents. It verifies nothing on the wire, decrypts nothing and sends nothing but the handshake. A port that doesn't speak TLS is remembered for an hour, so plain ports cost one failed handshake an hour.
  - **Several certificates behind one port (SNI):** names come from the **directory names** of well-known certificate stores, never their files: `/etc/letsencrypt/live/<name>`, acme.sh's `<home>/.acme.sh/<name>` and Caddy's `certificates/<issuer>/<name>`. Each port that presented a certificate is asked again with each name as SNI; a different certificate for a name is kept as its own. A name found nowhere else (a vhost with a hand-made certificate whose name no store lists) is not covered; the page says so.
  - **STARTTLS** (SMTP on 25 and 587, IMAP on 143, POP3 on 110, PostgreSQL's SSLRequest, MySQL's SSL request) is in when slice 1 finds it small; otherwise the page lists it as not covered.
  - **Kept per certificate:** its names (subject CN and SANs, at most 20), issuer, serial, not-before and not-after, SHA-256 fingerprint, key type and size, whether the chain it presents verifies against the server's trust store and whether it is complete, whether the name asked for matches, and who serves it (workload, port). Never key material; the agent never opens a private key or a file in those stores.
  - **Kubernetes:** the cluster-agent gets `get, list, watch` on Ingresses (networking.k8s.io): hosts and TLS hosts only, never the Secret they name (the agents never read Secrets, SPEC §6.6). It probes each TLS host with SNI through the Ingress controller's Service, and each Service with a port named `https` or numbered 443, and reads what they present. If slice 5 finds this can't be done within the cluster-agent's permissions and network, ADR-124's exception is written here and certificates are for Server fleets only, with the page saying why.
  - **Caps:** at most 50 ports probed and 100 certificates per server or cluster; the rest counted.
- Alternatives: parsing nginx, Apache and HAProxy configurations for every `server_name` (rejected as the default: one parser per product and version); reading the certificate files directly (rejected: the stores also hold private keys, and a port's certificate is what clients see); a probe from outside (rejected: SPEC §2.5's synthetic monitoring).
- Amended (0.10 slice 1, measured on Ubuntu 24.04, Debian 12 and Rocky 9 with nginx (three SNI vhosts), Apache, HAProxy, Postfix (25, 465, 587), Dovecot (143, 993) and PostgreSQL, from a local test CA):
  - **The handshake works as planned** on every distro: each TLS port answered with its certificate and chain; nginx answered each store name with its own certificate, and a vhost whose name no store lists was not found (the documented gap). A full round over 25–27 listening ports, each asked with no SNI and with 2 store names, cost 0.07 s of CPU and 10 MB; its wall time (6–18 s) was the 2-second timeouts of ports that never answer (DNS on 53, a silent port), so the agent remembers a port that isn't TLS for an hour, asks ports side by side (4 at a time) and with 1.5 s timeouts.
  - **STARTTLS is small and in:** SMTP (25, 587), IMAP (143) and PostgreSQL (5432) gave their certificates in a few lines each; POP3 (110) is IMAP's twin. MySQL's SSL request is added the same way (its port is 3306) and tested against a fake server. The protocol is chosen by the port number and the workload's name.
  - **One certificate on several ports** (the mail certificate on 25, 143, 465, 587, 993): a certificate is identified on a server by its names, not by a port, so its alert and its row are one; the row lists every port that serves it.
  - **Name match:** a port's default certificate (no SNI) has no name to match; a mismatch is a store name answered with a certificate that doesn't cover it.
  - **Chain:** "incomplete" when the presented chain doesn't reach a root the server trusts and the last certificate's issuer isn't among those presented; a complete chain to a root the server doesn't trust is a private CA, shown, not alerted.
- Amended (0.10 slice 5, measured on a kind 1.37 cluster): **Kubernetes needs no exception.** The cluster-agent reads each Service's TLS port (named `https`, ending in `-https`, or 443; not headless, not ExternalName) at its cluster address, and each Ingress's TLS hosts with SNI on its controller's Service: the Service whose load-balancer, external or cluster address the Ingress's status names, else the address in that status, else the one Service labelled as an Ingress controller (`app.kubernetes.io/component: controller`, or ingress-nginx, Traefik, HAProxy, Contour, Envoy, Kong). A declared host answered with a certificate that doesn't cover it (the controller's default one when the TLS Secret is missing or wrong) is a name mismatch. The API server's own certificate (`default/kubernetes`) is read like any Service, which shows a kubeadm cluster's yearly certificate expiry. Ingresses are cached with class, hosts, TLS hosts and status addresses only; the Secret's name is dropped. Without the chart's new RBAC (an older install) the agent logs it and reads TLS Services only. NetworkPolicies that stop the cluster-agent reaching a Service count it as unreachable.
- Amended (0.10 slice 5): **CronJobs** are scheduled jobs named `namespace/name`, their series carrying `namespace`. Each Job a CronJob created is a run: its creation is the start, `Complete` or `Failed` the end, the last failed pod's exit code the code. A suspended CronJob is disabled; `spec.timeZone` (or a `CRON_TZ=`/`TZ=` prefix) sets the zone, else UTC, the controller's; the cluster-agent embeds the zone database. Runs survive the Jobs' history limits in the agent's own state.

## ADR-223: Scheduled jobs: systemd timers from systemd, cron from its crontabs and the processes it starts; only a derived name leaves the server

- Date: 2026-11-19 · Status: accepted (0.10.0, slice 0; the measured parts are amended after slice 1)
- Decision (planned; slice 1 measures each part):
  - **systemd timers** over D-Bus (ADR-208's connection): each loaded `.timer` (enabled or not), its schedule (`TimersCalendar`, `TimersMonotonic`), `Persistent`, `RandomizedDelayUSec`, `NextElapseUSecRealtime`, `LastTriggerUSec`, and the unit it starts; each run of that unit from its transitions (start, end, `Result`, `ExecMainStatus`, duration).
  - **cron:** the agent parses `/etc/crontab`, `/etc/cron.d/*` and the user crontabs (`/var/spool/cron/crontabs/*`, `/var/spool/cron/*`) on the server, and matches each run cron starts: the start of a process whose parent is the cron daemon's child, and its exit (exit code, duration) from the exit events eBPF already sends (ADR-210). The agent has no exec event today; slice 1 decides between a small exec tracepoint filtered in the kernel to cron's children and cron's own journal lines.
  - **Privacy:** a job's command line, arguments and environment never leave the server. Its name is derived as a process group's is (ADR-208): a script's file name, an interpreter and its script (`artisan schedule:run`), else the executable's name; the same redaction; a crontab line with secrets in it is tested. A timer's name is its unit name.
  - **States, each with a plain reason:** _Failed_ (the last run's exit code or result, how many in a row, the last good run), _Missed_ (a run expected and nothing started; "the server was off or the agent wasn't running" told apart from "the job didn't run" by the boot time and the agent's own start), _Slow_ (running, or ran, far longer than its usual duration, once it has 5 runs), _Working_. A random delay (`RandomizedDelaySec`), a catch-up after boot (`Persistent`) and cron's DST rules are not "late". Times are the server's own time zone.
  - **Often:** a job every minute or more often is one job: runs are summarized (counts per hour, the last 14 kept), never one event per run.
  - **Kubernetes CronJobs** come from the cluster-agent's CronJob and Job objects (already watched): the same states; the Job's failed pods give the exit code.
  - **Containers, anacron, `at`:** jobs inside containers (a crontab in an image) are covered when the container's cron is a child of the host's process tree the agent sees, else listed as not covered; anacron and `at` are not covered unless slice 1 finds them small. The page says so.
  - **Caps:** at most 100 jobs per server or cluster, the last 30 runs kept per job in the agent and 100 a job (30 days) in the backend.
- Alternatives: asking the user to wrap each job (healthchecks-style pings; rejected: setup); reading cron's mail (rejected: unreliable, often off).
- Amended (0.10 slice 1, measured on Ubuntu 24.04 (systemd 255), Debian 12 (252) and Rocky 9 (252)):
  - **Timers over D-Bus give everything:** `TimersCalendar` (the spec, as systemd normalised it), `Unit`, `Persistent`, `RandomizedDelayUSec`, `LastTriggerUSec` and `NextElapseUSecRealtime`, which already includes the random delay (a `RandomizedDelaySec=30m` hourly timer's next run read 00:07:47), so "expected at" is systemd's own next elapse and a random delay is never "late". A disabled timer has no next elapse. The unit's `ExecMainStartTimestamp`, `ExecMainExitTimestamp`, `ExecMainStatus` and `Result` (`success`, `exit-code`) give each run. The agent reads them every 15 s with the services; a run that starts and ends between two reads is still seen, by its start timestamp. Stock servers have 8 (Debian) to 17 (Ubuntu) timers.
  - **cron's tree:** the cron daemon forks a child named `cron` (cronie: `crond`), which execs `/bin/sh` (or the user's shell) for the job, in `cron.service` or `crond.service`'s cgroup. A job's run is an exec whose parent is named `cron` or `crond`; its end is that process's exit, which the existing exit program already reports with its code.
  - **A new exec program:** `tp_btf/sched_process_exec`, filtered in the kernel to processes whose parent's name is `cron` or `crond`, sends the pid, the start time and the first 256 bytes of the command line through the ring buffer. User space matches the command line to the crontab lines it parsed (cron runs `sh -c '<the line's command>'`), keeps the line's derived name and drops the text at once. A few events a minute at most on a server.
  - **Without eBPF** (no BTF, or eBPF off): cron's journal lines (`CRON[pid]: (user) CMD (…)`; cronie also logs `CMDEND`) give each run's start (and its end with cronie), matched the same way; there is no exit code, so cron jobs can be _Missed_ but not _Failed_ there, and the page says so. The journal line holds the whole command, secrets included: it is read on the server only, like the crontab.
  - **Crontabs:** `/etc/crontab` and `/etc/cron.d/*` are world-readable; user crontabs (`/var/spool/cron/crontabs/<user>` mode 0600 on Debian and Ubuntu, `/var/spool/cron/<user>` on Rocky) are read with the agent's `CAP_DAC_READ_SEARCH` (ADR-209), never sent.
  - **anacron** is present on Rocky (`/etc/anacrontab`, run from `cron.hourly`) and absent on Ubuntu and Debian by default; `atd` is absent on all three. Both stay not covered in 0.10 (anacron's own jobs run as `run-parts` under cron; the hourly `run-parts` line is seen as a cron job).
- Amended (0.10 slice 4, built):
  - **The exec program** loads with the exit program and is checked in the verifier on Ubuntu 24.04 (6.8) and Rocky 9 (5.14); it reads the command line only up to `arg_end`, never the environment after it. A run's start is the process's own start time; its exit may be read before its exec (two ring buffers), so the agent keeps the last 256 exits to match late.
  - **Matching:** cron runs `sh -c '<command>'`, the command being the line's text up to its first unescaped `%` (`\%` becomes `%`). Two lines with the same command are told apart by which one is due that minute; a command cut at 256 bytes matches by its start. Two lines with the same name are numbered (`curl (2)`).
  - **Names** follow the process groups' rules: wrappers (`nice`, `ionice`, `flock`, `timeout`, `sudo`, `env`…) and their options are skipped; `cd`, `test`, `[` and shell keywords lead to the next command; `sh -c` and `su -c` are named by their inner command; an interpreter by its script (`artisan schedule:run`, `manage.py clearsessions`; a subcommand only when it looks like one); `python -m` by its module; inline code (`perl -e`) by the interpreter only when nothing else in the line names it; `run-parts` by its directory (`cron.daily`). Nothing else of the line is kept; a test with fake secrets in arguments, environment values, paths, URLs and redirections checks no part of them is sent.
  - **Without eBPF, cron's text log instead of the journal:** the agent image has no journal reader, so the fallback follows `/var/log/cron` (Rocky) or `/var/log/syslog` (Ubuntu with rsyslog) from its end, across rotation, matching only cron's `CMD`/`CMDEND` lines; such runs have no exit code (result _unknown_: never Failed, never Slow, they end a failing streak). A server with neither eBPF nor a text log (Debian 12's default: the journal only) lists its cron jobs without runs, and with no next run owed, so never Missed; the page says so.
  - **Time zone:** schedules are evaluated in the server's zone from its `/etc/localtime`; `CRON_TZ=` lines are not read in 0.10 (such jobs use the server's zone).

## ADR-224: Certificates and jobs in the backend: series for rules, objects for pages, a certificate's history and a job's runs

- Date: 2026-11-19 · Status: accepted (0.10.0, slice 0)
- Decision:
  - **Series (catalog keys, ADR-028):** `cert.*` (days left, problems: name mismatch, chain incomplete) per certificate endpoint (server or cluster, workload, port, name), and `job.*` (failed streak, missed runs, running for, usual duration, slow) per job. An endpoint keeps its series when its certificate is renewed, so an alert follows the endpoint and resolves when the new certificate is seen.
  - **Objects:** the agents send `Certificate` and `ScheduledJob` objects through `/ingest/v1/objects` (the inventory channel servers and clusters already use), with the facts of ADR-222 and ADR-223 and a job's last runs.
  - **History:** the backend keeps every certificate seen per endpoint (`certificates`: first and last seen; a new fingerprint for the same names is a renewal, with the days it was renewed before expiry) and every job's runs (`job_runs`, 100 a job, 30 days). "Renews itself, last time N days ago" only after a renewal was seen; otherwise "not seen renewing yet". A certificate whose renewal job WatchLog also sees (`certbot.timer`, `certbot-renew.timer`, acme.sh's cron line) is linked to it, and a failing renewal job is named on the certificate.
  - **API and MCP:** read-only, bounded routes per cluster or fleet and per object, in the isolation suite, and MCP tools `list_certificates` and `list_scheduled_jobs`.
  - **Budgets:** the series and objects per server are measured in slice 1 and reported against today's (ADR-208: 490–680 series, 7–10 MB a day on Cloud).
  - Amended (0.10 slice 1): **three series a job and two to three a certificate.** `job.failed_streak` (failures in a row), `job.missed_runs` (runs missed since the last good one) and `job.slow` (1 while running or after a run 3 times its usual duration and at least 5 minutes longer, once it has 5 runs); `cert.expires_at` (not-after, so days left are worked out at query time) and `cert.problem` (name, chain) only while it has one. A measured server has 8–17 stock timers and 3–6 cron lines, so about 25 jobs and a few certificates: about 90 series, 13–18 % on top of today's, about 1.3 MB a day on Cloud. A job's runs are kept one by one when it runs less often than every 5 minutes; a more frequent job keeps an hourly summary (runs, failures, the longest) and its last 14 runs, never a row or an event per run.
  - **Upgrades (ADR-107):** migrations only add tables; agents older than 0.10 send neither, and the tabs say "needs agent 0.10".
- Amended (0.10 slices 6–9, built): **storage and reads.** The inventory snapshot is stored per server (`node`, '' for a cluster): certificates are replaced only after the agent has finished a round (its coverage's `at` > 0), so its first snapshot after a start never hides them, and the agent's first round waits for the process groups' first scrape (two minutes at most) so it never reports no ports. Only runs newer than the newest stored, or stored as running, are written, since the agent resends a job's last 30 every snapshot; a frequent job's ended runs count in their hour (`job_run_hours`); others keep their runs one by one (the load check at 1,000 servers showed hourly rows for every job would grow to about 7 million in 30 days, against about 0.7 million for frequent jobs only), and the tab's 24-hour tile adds the two. Gone jobs are deleted with their runs after a week, certificates not seen for 400 days. Read routes add each job's last 14 runs and the cluster's runs of the last 24 hours (the tab's tiles); search finds both by name; agents seen in the last hour that are older than 0.10 are listed by name ("needs agent 0.10"). Measured: a healthy generated fleet of 100 servers raised no job alert in a simulated day across a daylight saving change, reboots and agent restarts. Load check (WatchLog Cloud's kit, 1,000 servers of 0.10 agents with 24 jobs and 3 certificates each, a snapshot a minute, 10 minutes held): 14.4 snapshots a second at p95 61 ms, writes at p95 23 ms, no failed request.

## ADR-225: Default alerts, events and probable-cause reasons for certificates and scheduled jobs

- Date: 2026-11-19 · Status: accepted (0.10.0, slice 0; the defaults are tuned in slice 7)
- Decision:
  - **Default rules,** on in every edition, editable and mutable like the others, through the rules engine, every channel and the email template (ADR-220), grouped and held as today (ADR-094, ADR-095):
    - a certificate expires within 14 days (warning), within 3 days (critical), has expired (critical); its name doesn't match or its chain is incomplete (warning). One alert per certificate endpoint; a new certificate resolves it; a certificate that renews on time never alerts.
    - a job failed (warning; critical after 3 failures in a row); a job missed its run (warning); a job is running far longer than usual (warning). One alert per job, not per run; a job every minute alerts on a failing streak (3 in a row), not on one failure; the next good run resolves it.
  - **Messages** say what, where, since when and what to do: "backup.timer failed 3 nights in a row on worker-1 (exit code 2). Last good run: 16 Nov. Open its log on the job's page."
  - **Events:** certificate renewed, about to expire, expired; job failed, missed, recovered. On servers through the agent's server events (ADR-214: one record per object, reason and day, a job every minute included); on Kubernetes as the backend's own.
  - **Probable cause:** an expired or mismatched certificate on the endpoint a failing edge or 5xx goes to is a reason (likely); a failed job is a reason for an alert on the workload it runs in, with tests.
  - **Target:** under 1 alert a day per server from these on a healthy fleet, measured on the VMs and generated fleets before the release.
- Amended (0.10 slice 7, built): **the rules as shipped.** `cert.expiring` on `cert.expires_in` < 14 days (warning) and < 3 days (critical, which covers expired), no hold; `cert.problem` > 0, held 10 minutes; `job.failed` on `job.failed_streak` > 0 (warning) and > 2 (critical), no hold, a frequent job's hits below 3 skipped (read from its stored row, so no label changes with its frequency); `job.missed` and `job.slow` > 0, no hold. Each hit is enriched from the stored certificate or job (where it is served, its expiry date, the exit code, the last good run, the usual duration). Labels: a server's `node` with `certificate` or `job`; a cluster's `namespace`, `workload` and `workload_kind: CronJob`, so CronJob alerts link as other workload alerts do. Events: certificate renewed, expiring and expired from each snapshot for both kinds; CronJob failed, missed and recovered by the backend (a server's agent sends its jobs' own). Probable cause: `certificate_bad` at the far end of a failing edge or one answering 5xx (the certificates served on that Service and port, or that port on the target's server), covering `connection_refused`; on a server, the timer that starts a failing service when its last run failed (`job_failed`, likely when nothing else explains it).

## ADR-226: All clusters and fleets: Pro's overview of every Kubernetes cluster and Server fleet

- Date: 2026-11-21 · Status: accepted (owner's brief, 2026-11-21; the design is `v0.11-all-clusters`; the details below marked "default" are the build's own choices, open to the owner)
- Context: SPEC lists a "Unified multi-cluster view" for Pro and Enterprise (§3, §4.10, Phase 6), and the site and Cloud's plan page said "coming to Pro". Since ADR-151 an org can hold any number of clusters and fleets, and since ADR-207 a fleet is Linux servers with services, process groups and containers. Opening each one to see whether it is fine doesn't scale past two or three.
- Decision:
  - **The page,** `/all`, "All clusters and fleets", in the design's order: the header (the org's counts and the range, 1 h to 30 d within the retention; the demo's 24 hours), one status sentence with a second line naming what stands out (a problem shared by several, a silent node or server, else the worst problem), the filter (All · Kubernetes · Server fleets) over every section, four tiles (clusters and fleets by status, nodes and servers not reporting, open problems by severity, alerts sent by channel with the failed ones), **Needs attention, everywhere**, the clusters and fleets table, What changed across all of them, and housekeeping. One cluster or fleet works without special cases. Each side keeps its words (ADR-124, ADR-207): nodes for Kubernetes; servers, services, process groups and containers for fleets.
  - **Needs attention, everywhere:** each cluster's open problems as its own Overview builds them from its firing, unsilenced alerts (ADR-110's `buildProblems`), with the likely-cause line the Overview shows (ADR-146, ADR-156, ADR-159: the first 20 rows; none for a silent agent). Critical first, then the most recent (the design's order; default). Object problems no alert covers stay on each cluster's Overview (default: they need each cluster's pods and volumes, which this page doesn't read).
  - **The merge rule:** problems of _different_ clusters or fleets are one row, with a chip per place, when they come from the same alert rule (its default key, or the same rule id for a custom one), are about the same workload name (Kubernetes: the workload, the namespace may differ; Servers: the same systemd unit, process group, or container, by its Compose service when it has one, else its name; the kinds never mix), are both open, and started within 30 minutes of each other (measured from the row's oldest). Nothing fuzzier: no similar names, no merging inside one cluster, and a problem without a workload (a node, a silent server) is never merged. Places are listed oldest first.
  - **The table:** one row per cluster or fleet, by status (critical, warning, waiting for its first agent, healthy) then name: the kind line (Kubernetes version and nodes; "Server fleet · N servers" and the monitored applications, else the counts of services, process groups and containers), status, agents reporting of those seen in 7 days (red when one is silent), CPU over the range as a sparkline with its current share, memory now, open problems, What changed in the last 24 hours ("learning" while it learns) and alerts sent in the range. A row opens that cluster's own Overview; the table scrolls in its box at phone width.
  - **Metrics: one VictoriaMetrics query per metric for the whole org,** grouped by `cluster_id`: CPU (a range query), memory used and total, systemd services and process groups (instant). The scope is a new form of `ClusterScope` with every cluster id of the org, made only by `clustersForOrg` (guarded like `authorisedScope`), sent as `extra_filters[]={cluster_id=~"…"}`; VictoriaMetrics ANDs it with every selector (measured: a selector naming another cluster answers nothing, `!=` stays inside). Writes, exports and deletions refuse it. Database reads are one query per table for the org.
  - **What changed across all of them:** the last 24 hours of every cluster that has finished learning, ranked together by peak score (What changed's "furthest out"), the top 5 with their cluster, and "Open What changed". The clusters still learning are named.
  - **Housekeeping,** only from stored data: agents older than the backend's release (per cluster, with the versions; links to its settings page with the update command), alert channels whose last delivery failed (since when, the error, which channels still deliver), clusters and fleets with no enabled rule that sends to a channel, and live nodes or servers with eBPF off, with the heartbeat's reason. Silent servers are in Needs attention, not here.
  - **Getting there:** the sidebar's first item, "All clusters and fleets" with a "Pro" label in every edition; on the page the sidebar lists the clusters and fleets (status dot, nodes or servers, "1 of 2 reporting") and "Add a cluster or servers". The switcher's first item, with "3 need attention · 30 nodes and servers" for Pro, then Kubernetes and Server fleets as groups with status dots. "Need attention" in the sentence and the switcher counts the critical ones, or the warning ones when none is critical (the design's numbers).
  - **Landing:** Pro orgs (and the demo) with two or more clusters and fleets land on `/all` when they sign in or open the app at its root; a click on Overview inside the app never redirects.
  - **Editions (SPEC §3, ADR-201):** Cloud Pro and Enterprise (`pro_features`) and the live demo (its org, as ADR-203 does for What changed) have it. Cloud Free gets 403 `pro-feature`; Community 404 and no MCP tool, so its API is unchanged. Both see the page's layout with example data, blurred and hidden from screen readers, under the upgrade card (Cloud Free: "Upgrade to Pro" with the plans config's price, Checkout, Plan & billing or "Ask an Owner" as on What changed's page; Community: "Try WatchLog Cloud" and the live demo, asking nothing of Cloud). Self-hosted Enterprise gets it with the licence key when that ships (Phase 7).
  - **API and MCP:** `GET /api/v1/overview/all?range=<seconds>&kind=all|kubernetes|server`, org-scoped, public (API tokens read it), in the OpenAPI spec and api-types. `get_all_clusters` on the MCP server, read-only, Cloud and the demo only: the status sentence, the counts, the problems with their places (at most 30), the table rows without sparklines, the clusters still learning and housekeeping.
- Consequences: 50 clusters and fleets (25 of each kind, 200 hosts, 24 hours of series, 17 firing alerts) answer in a median of 29 ms with 5 VictoriaMetrics queries (target 300 ms; `test/all-clusters.test.ts`, generated data and an injected clock). SPEC's editions row and §4.10's row are ✓ for Pro from 0.11; the site's and Cloud's "coming to Pro" now names SLO reports only.

## ADR-227: Update the agents from the panel

- Date: 2026-11-21 · Status: accepted (owner's brief, 2026-11-21; the details marked "default" are the build's own choices, open to the owner)
- Context: a server's page showed "Agent 0.10.1" and All clusters counted agents older than WatchLog (ADR-226), but the commands that update them were only in the docs.
- Decision:
  - **Out of date:** an agent whose version is lower (semver) than the backend's own, or unknown (not a version). Equal or newer: nothing shows. A development build of the backend shows nothing (it has no release to update to).
  - **The install method:** the install script writes `script`, the deb's postinst `deb` and the rpm's scriptlet `rpm` (an rpm scriptlet gets a count, a deb's `configure`) to `/etc/watchlog/install-method`; a server agent running in its own container reports `docker`. The agent sends it as `install_method` in the heartbeat; Kubernetes agents never do (the chart's release says it all). Nothing else is collected. Agents before 0.11.1 send none, and the dialog shows every method's tab, the script's first.
  - **Docker without a new token** (the owner asked for this choice first): the command reads the token from the running container (`docker inspect … WATCHLOG_TOKEN`), removes the container and runs the image of this release with the same environment variable name, endpoint and state volume (`dockerRecreateCommand`, already used by the service map's eBPF fix since ADR-107). The token never passes through the panel or the browser, the state volume keeps the buffer, and a container named otherwise than `watchlog-agent` needs its name changed in the command. So no "new token" flow is needed.
  - **The commands** (`GET /clusters/:id/agents`, the dialog's one new endpoint, public for API tokens): the script's `--upgrade`; the deb and rpm of the backend's version installed over the old one (the postinst writes `agent.env` only when it is missing, so the configuration stays); Docker as above; for a fleet with several out-of-date servers an SSH loop over their host names with the command as one line; for Kubernetes `helm upgrade <release> oci://ghcr.io/watchlog-light/charts/<chart> --version <backend> -n <namespace> --reuse-values` with the chart and `namespace/release` the agents report (`WATCHLOG_HELM_CHART`, `WATCHLOG_HELM_RELEASE`). Without them: Cloud's agents-only chart, and the names our own install commands use (default: `watchlog-agent`, or `watchlog` for the full chart, in `watchlog`; the brief said `watchlog`, but that is the full chart's release, not the agents-only one Cloud and the second cluster run), with a line to change them.
  - **Where it shows:** the server page's chip turns into a warning chip that opens the dialog; one banner over a fleet's Servers and a cluster's Nodes ("4 of 6 servers run an older agent") with "Update agents", and each row's version; an **Agents** section in each cluster's Settings, always; All clusters' Housekeeping, one item per cluster or fleet, opening the dialog. API: `updateAvailable` on nodes, servers and clusters, `installMethod` and `latestAgentVersion` on servers; MCP: `list_clusters` and `get_server` say which need an update.
  - **Amends ADR-226:** the status sentence counts every cluster and fleet that isn't healthy, critical and warning together, and its second line splits them ("3 critical · 2 warning") before naming the worst; Needs attention on `/all` is the union of every cluster's and fleet's own Needs attention, alert and object problems alike, built by the same functions as their Overviews (`overview/cluster-problems.ts`; object problems carry no alert rule, so ADR-226's merge rule leaves them single); the "Pro" label on the sidebar's and the switcher's item shows only to orgs without the page.
- Consequences: an agent from 0.11.1 sends a field an older backend's heartbeat schema refuses (it accepts no unknown capability), so a self-hosted install updates the backend first, as the docs already say; Cloud is updated before its agents. `/overview/all` asks 7 metrics queries for the whole org instead of 5 (volumes' use and host boots), plus one per fleet with a host rebooted in the last 25 hours; 50 clusters and fleets answer in a median of 26 ms.

## ADR-228: A light theme for the dashboard, chosen in the account menu

- Date: 2026-11-22 · Status: accepted (owner's brief, 2026-11-22; the details marked "default" are the build's own choices, open to the owner)
- Context: the dashboard was dark only (SPEC §11, ADR-038). People read it in bright offices and print or share screenshots of it; the tokens (ADR-038, ADR-064) were laid out so that a light theme is a second block of values, not a rewrite.
- Decision:
  - **System, Light or Dark, in the account menu only.** A "Theme" row between Plan and billing and Documentation, with dividers above and below: three icon buttons (monitor, sun, moon), named and with tooltips "System (follows your computer)", "Light", "Dark", in a radio group (reka-ui `DropdownMenuRadioGroup`) so arrow keys and screen readers treat them as one choice; picking one applies it at once and keeps the menu open. 36×32 px on a desk, 44×44 px on a phone and in the drawer. **Not in the sidebar:** the sidebar is navigation and the plan line; a theme toggle there takes a row from every page for a choice made once, and the account menu is where the person's own settings already are. **System is the default** and follows the computer's setting live (a `matchMedia` listener while System is chosen). Dark looks exactly as before.
  - **Tokens.** `:root` stays dark and unchanged, so the marketing site (which sets nothing) stays dark. `:root[data-theme='light']` overrides every colour token with the brief's table (no value had to change: every text pair passes WCAG AA on `--bg` and `--surface-1`); `:root[data-theme='dark']` only names `color-scheme: dark`. A test checks that both themes define the same tokens, that dark's values are unchanged, and the contrast of every text token on both surfaces in both themes.
  - **`*-text` tokens and `--link`.** In dark, `--ok`, `--warning`, `--critical`, `--info` and `--primary` serve as fill and as text. In light, a green, amber or blue bright enough to read as a status dot is too pale for text on white (amber `#d97706` is 3.2:1). So text in a status or the brand colour uses `--ok-text`, `--warning-text`, `--critical-text`, `--info-text` and `--link` (the same values in dark), and dots, bars, borders and chart series keep the base tokens. `--primary-border` is the brand-coloured border; `--shadow` and `--shadow-lg` are the selected segment's and the menus' shadows (Tailwind `shadow-segment`, `shadow-menu`). `--on-critical` is the danger button's text (dark keeps its old `--text`; light uses white, 4.8:1 where dark text on red was 4.0:1). For the rare spot where only light needs a change, the `light:` Tailwind variant (`[data-theme='light']`) keeps dark untouched. Every component moved to them; no literal colour was left.
  - **Saved on the user and in the browser.** `users.theme` (`system` default, `light`, `dark`; migration `1797100000000_user-theme`) comes with `/me`, and `PATCH /me/preferences {theme}` saves it (any role, a session only; an API token can't change it; one `preferences_changed` audit event when it changes). When the session loads, the saved value wins and is written to `localStorage` (`watchlog.theme`, every access in try/catch). A change applies at once and saves in the background; a failed save shows nothing (the theme is already on screen and kept in the browser). The read-only demo keeps the choice in the browser only.
  - **No flash.** A few lines of inline script in `web/index.html`, before the stylesheets, set `data-theme` from `localStorage`, else the computer's setting, before the first paint. Cloud's Content-Security-Policy (`backend/src/lib/csp.ts` and `web/Caddyfile`'s copy) allows exactly that script by its sha256, and nothing else inline; `test/headers.test.ts` recomputes the hash from `index.html`, so editing the script without updating the policy fails the build. Vite keeps a classic inline script's bytes, so the built page has the same hash. The `theme-color` meta has a value per `prefers-color-scheme`, and the app sets it to the chosen theme's `--bg`.
  - **Charts and the service map** read the tokens when they draw (ECharts options, the canvas particles' colours) and draw again when the resolved theme changes; the page isn't reloaded.
- Out of scope: the marketing site (dark), emails, the docs' screenshots, the agent.
- Consequences: a new colour in a component needs both themes' values in `tokens.css` and, for text, a `*-text` token; the design-tokens guard still fails on literals. Changing `index.html`'s inline script means a new hash in two places (the test says which). Playwright runs any spec in light with `WATCHLOG_E2E_THEME=light`; `e2e/theme.spec.ts` covers the choice, the reload, System, the keyboard and the screenshots.

## ADR-229: Fewer, truer alerts: one per source for new destinations, one story per workload

- Date: 2026-11-22 · Status: accepted (owner's brief, 2026-11-22; the details marked "default" are the build's own choices, open to the owner)
- Context: the live demo showed 38 firing alerts, most of them noise: 24 "New external destination" alerts for one workload, rules on application metrics naming their subject "Node" with no name, a restarts rule that never resolved, two alerts for one crash loop, What changed listing one series four times, WatchLog suggesting its own database. Real users hit the same.
- Decision:
  - **One open "New external destination" per source.** The fingerprint is the source (`egress-new:<workload, Compose service, container or server process>`); while it is open, every destination the source first uses joins it (first seen since it started). Title "updater started talking to 24 new destinations", the newest named; the API's alert carries `destinations` (newest first, at most 100, each with its first connection) and `destinationCount`. It resolves after 24 hours without traffic to any of them (the old rule per destination). The labels keep the newest destination, so the Egress page's link, the rule's chart and probable cause (`change_before_egress`) still read it; the Egress page links every listed destination to the alert. Messages: on open; then a repeat only when destinations joined since the last message, at most once per the rule's repeat interval, naming them (an observation's `changedAt`, honoured by the state machine's renotify). A migration folds the open per-destination alerts into one per source, keeping the oldest (its history and message thread) and resolving the rest quietly. "Raw IP egress" and "Large upload to a new destination" are unchanged.
  - **The subject line names the real subject.** A rule on a monitored service's metric names the service and its product ("Traefik service traefik/traefik", opening its Applications page), a pod metric the pod, a server's unit or process group the server and it, a namespace or whole-cluster rule those; never "Node" with no name. The same on the Alerts list, the alert page, messages (`where`) and MCP (a `subject`: kind, product or workload kind, name).
  - **Restarts count within a window.** `pod.restarts` is the count since the pod started and only grows, so a threshold on it fired once and never resolved. Custom rules use `pod.restarts.increase`, the restarts in the last 15 minutes (shown as "Pod restarts (last 15 min)"; Server fleets' container rule already counts 10); a migration moves existing rules, threshold unchanged. The total stays for charts.
  - **One story per workload.** "Has N of M replicas ready" is held back while "is crash-looping" fires for the same workload, and a crash loop while the OOM kills that cause it fire (Kubernetes pods; a server's systemd service or process group; replicas are Kubernetes-only). Held back here means: evaluated and kept current, counted with the held alerts, no message; if it outlasts the other it is announced then, as after a silence (the existing held count and the silence path, not a new state). The API gives `heldBy`; the other alert's page lists them under "Held back under this alert". The cluster-silent hold (ADR-094) is unchanged.
  - **What changed lists a series once**: its strongest current change (one still out first, then the furthest), with "and N more changes" (`more`). On All clusters the cluster is part of the series. The scoring and the chart's counts are unchanged.
  - **WatchLog's own parts are never offered** in Applications: pods labelled `app.kubernetes.io/name` or `part-of` `watchlog` (or from its chart), and on a server the Compose project that runs WatchLog's backend or web image. For everyone.
  - **A seed can retire rules** (`retiredRules`: names). Seeded rules are created once and never overwritten, so a seeded install could only drop one by starting over. Retired names are deleted at every start, custom rules only, with their alerts; a file that seeds and retires one name is invalid.
  - Also: one-colour logos (Kafka's) are drawn in the theme's text colour, so they show in light; the read-only demo's All clusters leaves out "sends alerts nowhere" (a visitor can't add a channel).
- Consequences: an alert's labels may change while it is open (the newest destination), so a silence matching a destination covers only that name; silences match sources as before. The upgrade rewrites open egress alerts' fingerprints and custom restart rules' metric. Held-back alerts no longer count as critical on Overview and All clusters.

## ADR-230: Certificates and scheduled jobs get their own pages, a timeline each, and say they are there

- Date: 2026-11-22 · Status: accepted (owner's brief, 2026-11-22, and the design boards `v0.13-certs-jobs`; details marked "default" are the build's own choices, open to the owner)
- Context: since 0.10 (ADR-221) certificates and scheduled jobs lived as two tabs of Applications. Users who never opened Applications never found them; the Overview's small card said "2 need attention" without saying what. The data was there and good; it was hard to find and gave no sense of time (when do they expire, when did the jobs run).
- Decision:
  - **Their own pages.** `/certificates[/:certId]` and `/scheduled-jobs[/:jobId]`, entries in the sidebar; `/applications/certificates…` and `/applications/scheduled-jobs…` redirect there keeping params, query and hash. Applications is the services list alone. Alert links (`cert.*`, `job.*` rules), emails, MCP and search use the new URLs.
  - **Groups.** The sidebar's top items carry no label; "Running here" (Applications, Certificates, Scheduled jobs) and "Investigate" (Events, What changed, Service map, Egress) in the micro-label style; Alerts and Settings after a divider. The collapsed rail keeps the order with dividers.
  - **Badges.** Count = the items that need a look (an expired certificate, one under 14 days, a certificate problem; a job failing, missed or slow). Red when any is expired, under 3 days, a certificate problem, or a job; amber when all are certificates expiring within 14 days. Each has an accessible name ("4 certificates need a look"); the collapsed rail shows a dot in the same colour. Read from the lists the pages use (30 s cache), loaded when the cluster or the route changes.
  - **The Overview's "Running here" row** (SPEC §4.1) replaces the certificates-and-jobs card on the Overview: Services, Certificates (the strip, the three soonest), Scheduled jobs (12 run bars each). A failing renewal job is said on its certificate's row, red while it expires within 14 days, amber before (as on its page).
  - **One expiry timeline component** for the page and the Overview's strip; pure placement in `lib/expiry-timeline.ts` (days to percent, expired at the left edge, three lanes, flip near the right end, "+N later", clusters past 15). Default: problems and certificates under 14 days pick lanes first, then the soonest; a label with no free lane is left out rather than drawn over another (its dot is still a link), and on a phone a server's label leaves out "· server :port" (the table says it).
  - **One run timeline request**: `GET /clusters/:id/scheduled-jobs/timeline?range=6h|24h|7d` gives every job's 96 slots (6 h: 5 h back, 1 h ahead; 24 h: 21 h + 3 h; 7 d: 6 d + 1 d), each slot's worst run, the next runs (one per slot), runs and failures; a frequent job's slots come from its hourly counts. Pure `jobStrip` on an injected clock. Default: marks are not tab stops (up to 96 a lane); the lane's name is the link and the touch target, the strip has a text equivalent, each mark an accessible name; the drawings are exempt from the 44 px touch rule (the tables under them have full-size rows).
  - **First find, shown once.** `users.notices` (jsonb) records `firstFind.<clusterId>` when a user dismisses it (×, or either button). `GET /clusters/:id/first-find` gives `show`, the counts and the most urgent item; `show` is false in the read-only demo, for an API token, or once dismissed. Per user and per cluster or fleet, so a second fleet gets its own.
  - **All clusters (Pro):** two tiles (certificates expiring within 14 days, expired included; scheduled jobs failing) and two columns; the API's summary carries `certificatesExpiring` and `jobsFailing`, each row `certificates` and `jobs`, and MCP `get_all_clusters` the same.
  - **Search** shows a certificate's or job's status line from the lists already loaded for the selected cluster; a result not in them keeps its kind and server.
  - **Empty pages** say in the platform's words how they are found (ports and stores; Services and Ingresses; timers and crontabs; CronJobs), name agents older than 0.10 with the update dialog, and link the docs.
- Amended 2026-11-22 (0.13.1, the owner's brief): **one list** on the Scheduled jobs page ("Jobs and their runs" replaces the Runs card and the table; the last-14-runs bars go, the row is one link, marks are tooltips inside it); **the hatch** (the part of a strip before the job's `firstSeen`, so blank isn't read as "didn't run"; `watchedSince` for "watched for N hours"); **the not-running group** (disabled, no cron daemon, suspended: one collapsed row with reasons, not in "Need attention"); **one next-run function** (`backend/src/modules/certs-jobs/next-run.ts`) for the list, a job's page, the Overview and the strip, because systemd reports no next elapse while a timer's unit runs and the two consumers disagreed (chaos-release.timer: "no next run" in the strip, a stale time in the table). Defaults: a stepped next run is "about"; periods of 2 minutes or more are rounded to whole minutes (systemd's next minus last trigger is 3598 for hourly); the range's stored key is new (`watchlog.jobRuns.range`), so everyone starts at 24 h once.
- Consequences: two new sidebar entries; old bookmarks keep working. Discovery, rules and alerts are unchanged; no new data is collected. The Overview makes three more reads (applications, certificates, jobs), shared with the sidebar's badges through the store's cache.

## ADR-231: What changed after the learning week: a live map, the episode as a story, how it spread

- Date: 2026-11-22 · Status: accepted (owner's brief, 2026-11-22, and the design boards `v0.14-what-changed`; details marked "default" are the build's own choices, open to the owner)
- Context: after the learning week What changed was a chart, a ranked list and a probable-cause card (ADR-199). It answered "what is unusual" but not "what is fine", "what happened, in one line" or "did one thing lead to another". Readers had to piece the order together from timestamps, and a quiet page was empty.
- Decision:
  - **The map's thresholds.** One live row per cluster (`anomaly_live`, written by the anomaly-worker each minute it scores: every scored series' newest value, its usual range for the hour, its score and whether a period is open). **Inside:** score ≤ 2 (the usual range, unchanged), in three shades: ≤ ⅔, ≤ 1⅓, ≤ 2. **Near the edge:** a score over 2 with no open period. **Outside:** an open period (a score over 4 for 10 minutes, unchanged). Scoring, learning and the alert rules are untouched; the map only shows the worker's existing numbers. `GET /what-changed/live`, polled every 60 s while the page is visible. Groups: workload (Kubernetes), server then each service on it (fleets); groups with an outside series first; more than 14 fold into "N more" (default: 6 on a phone, so the story starts on the first screen).
  - **Episodes.** The window's periods merged while they overlap or are less than 5 minutes apart; the newest is selected, `episode=<unix s>` selects another.
  - **The linked change.** Started at most 15 minutes before the first series moved, on its own object, its node or server, or something related to it through the service map; the latest such. Changes: Kubernetes change markers (rollout, image, scale, node); Server fleets' change markers (image, Compose, re-create), server events on services and process groups (Started, Restarted, Failed, UnitChanged, Release) and runs of scheduled jobs that don't run every few minutes. **Not included:** package updates (the agent doesn't report them) and ConfigMap changes (no marker exists, and the agent never reads ConfigMap data).
  - **Story templates.** Clauses as codes with facts (ADR-147), worded by the dashboard: `after_change` ("<first> went to 14× usual 2 minutes after <change>"), `first` ("<first> moved first, to 3.5× usual"), `then`, `same_time` ("at the same time, …", when no call joins them), `more` ("and N more things moved"). The factor is against the usual band's edge: above it "N× usual", below it "÷N usual", rounded, capped at 999. Cause box: probable cause's own likely cause first, else the linked change ("The rollout of backend at 19:46. The first move came 2 minutes later, on shop/backend."), else "No clear cause" with the checks that found something, by name, or "no check applies".
  - **Chain edges.** The linked change, then the series by first-move time, at most 6 boxes and "and N more". An arrow joins two series only when the service map has calls between them (either way) or they share a node or server; with no arrow at all the page lists them, "moved at the same time; no calls between them". The arrows state order and an existing connection, not that one series caused the next: this is not the Enterprise correlation of SPEC §4.8 (no upstream root-cause hint).
  - **Changed around then:** every change from 30 minutes before the episode to 5 minutes after, with Events and the scheduled jobs, beside every check (the ones that found something first).
  - **WatchLog's own parts are hidden by default** (`own=hide`, the toggle remembered per browser; `own=show` includes them). Own: WatchLog's pods and the agent's chart on Kubernetes; on fleets the `watchlog-agent` and `watchlog-integrations` units and process groups, containers of WatchLog's images, and the Compose project that runs WatchLog. Default: the toggle isn't shown where there are none. Reason: on a small fleet WatchLog's own processes are a visible share of the series and crowd the map.
  - **The quiet page:** "All N series are inside their usual range for this hour.", then the last 7 days' episodes (`GET /what-changed/recent`, at most 5), or "Nothing left its usual range in the last 7 days."
  - **MCP** `get_what_changed` gains only the newest episode's story: clauses, chain, the cause box's state and change, changed around then.
  - Default: a stored subject is hashed in `subjectOf`'s key order on both sides, since jsonb reorders keys and the sparklines otherwise miss their series.
- Amended 2026-11-22 (0.14.1, found on the live demo after the 0.14.0 deploy): **monitored applications by name** on the live map and the quiet page (they showed their ids; the list already named them); **WatchLog's own changes hidden with its parts** (its own updates are rollouts and image changes of its chart's workloads, re-creates of its containers, restarts of the agent's units; the demo's three updates that day put 48 of them on the chart); **chart labels only where they fit** (three lanes, 14 % of the width apart, deployments and server changes before scheduled runs; the rest are unlabelled lines; the demo has 186 changes in 6 hours, a job every 10 minutes and scaling every 15); **one learning count** (the map's footer says the strip's number from the ADR-217 rule; the worker's own count differed, 21 against 26).
- Amended 2026-11-22 (0.14.2, the demo again): the live row's time is **when the worker checked** (its minute), not the settled minute it scored (a minute or two earlier, so the header read "checked 140 s ago" right after a check); a chart label is placed only where **its estimated text** fits (about 1 % of the width a character, hanging left past 75 %), since labels near the flip still ran into each other.
- Consequences: one small table, rewritten each minute (one row per cluster); one more request a minute per open page. The dev VictoriaMetrics doesn't hold a learned week, so the replay checks the story on stored periods and changes, not fresh scores; the live demo is where real numbers are checked. Package updates on servers wait for the agent to report them.

## ADR-232: The Enterprise licence key, and `ee/` for real

- Date: 2026-11-24 · Status: accepted (owner's brief, 2026-11-24; details marked "default" are the build's own choices, open to the owner)
- Context: a self-hosted install could never have a Pro feature: What changed and All clusters were gated on Cloud's entitlements or demo mode, and SPEC §3 promised self-hosted Enterprise "with the licence key (Phase 7)". SPEC §3.4 said Enterprise code lives in `ee/`, loads only with a valid key, and that the core must build and run without `ee/`; `ee/` held a README and nothing checked the rule. The network-devices feature (the next two releases) is the first real `ee/` module and needs this in place.
- Decision:
  - **The key.** One line, `wl1.<payload>.<signature>`: the payload base64url JSON (`v: 1`, `id` a UUID, `customer`, `edition: "enterprise"`, `units`, `features` such as `["pro", "network"]`, `issuedAt`, `expiresAt`; unknown fields ignored), the signature base64url Ed25519 over the payload's exact bytes. Verified offline in `backend/src/lib/license.ts`: never a network call, so it works air-gapped.
  - **The trust list.** The production public keys are built in (`TRUSTED_KEYS`, newest first; rotation adds a key, releases, then issues with it). Tests pass their own through the function's parameters (the app's `licenseTest` hook); no environment variable or setting adds a trusted key. The private key lives only in `~/.watchlog/license-signing-key.pem` on the owner's machine; the private CLI (`license:keygen`, `license:issue`, `license:inspect`) issues keys and records each in `issued.jsonl` without the key.
  - **States.** `valid`; `expiring` (30 days or fewer left); `grace` (ended at most 14 days ago, features still on); `expired`; `invalid` (with the reason). An `issuedAt` more than a day ahead of the clock is invalid (clock skew or a forged key).
  - **Where it is set.** `WATCHLOG_LICENSE` or `WATCHLOG_LICENSE_FILE` (setting both refuses to start; the file is read on each check, so a mounted Secret can be replaced); or Settings → License (Owners), stored encrypted in `server_settings` 'license' and audited (`license_set`, `license_removed`). The environment wins; the page says so and refuses to paste over it (409). Default: a pasted key that is invalid or past its grace is refused (422) and not kept. Cloud: the routes answer 404 (`communityOnly`, ADR-174) and every key is ignored.
  - **One check for every Pro gate: `proFeatures(config, license, orgId)`** (`modules/license/pro.ts`; `proAccess` says how to refuse, `proExists` whether the routes and tools exist). Three ways in: Cloud's `pro_features`; the demo's org; a working licence with `pro`, for **every org** on the installation. The gates moved onto it: What changed's `workerRefusal`, `whatChangedExists`, `hasWhatChanged`, `entitledOrgs` (with `lookBackDays` still 0, so learning starts when the key is added); the What changed and feedback routes; the anomaly alert rule (`ensureAnomalyRule` in the alert-worker, written only when a key is configured, on while it works); the alert email's "What changed around it" line (through the route); All clusters and fleets (`allClustersExists`, `hasAllClusters`, `maxRangeOf`: Pro's 30 days on a licensed install); the MCP tools `get_what_changed` and `get_all_clusters` (registered per request, so a pasted key lists them on the next call); the web's upgrade pages, the sidebar's Pro label and learning day, the cluster switcher (`auth.proOnServer`). A key without `pro` (only `network`) leaves them as Community.
  - **Ended.** After the grace days the routes stay and answer 403 `license-ended` ("Your licence ended on …"), the pages say it with how to renew (Owners: Settings › License; others: ask an Owner), the anomaly-worker scores nothing and the anomaly rule is turned off. Nothing is deleted; a new key turns everything back on with what was learned. Removing the key is the same.
  - **Units.** Kubernetes nodes plus servers, from `usage_hourly` (which the alert-worker now also records on a self-hosted install with a key, as Cloud does for its bill), a day's count being its busiest hour, the licence's count the highest daily count of the last 7 days. One function (`modules/license/units.ts`) counts them, with `registerUnitSource` for modules: network devices join from the next release, Wi-Fi access points free.
  - **Over the limit.** Owners see a banner at once: "58 of 50 units. Your licence covers 50; contact us for a larger one." Core monitoring never stops. After **30 days in a row** over the limit (a day at or under it ends the run; today's still-growing count doesn't), licensed features take on no new places: the anomaly-worker scores only clusters and fleets with a baseline from before then (`closedSince`), and (next release) no new network devices. Everything already covered keeps working.
  - **Expiry notices.** 30 days before the end: a banner for Owners and one email to every Owner (the ADR-220 template, `licenseExpiringEmail`), claimed once per key in `license_notices` so a restart or a second worker never sends it twice; without an email server it waits. During grace: a banner with the day features stop; after: one saying they are off.
  - **What every member sees.** `GET /license/summary`: the edition, whether Pro is on, the features, when it ended; the customer and the banners for Owners only. The account menu's About line: "WatchLog Community" or "WatchLog Enterprise, licensed to Acme" (Owners; default: others see "WatchLog Enterprise"). `GET /health` adds `edition` (community, enterprise, cloud) and `licensed`, never the key or the customer. Default: "Enterprise" once a WatchLog-signed key is set, working or not.
  - **The anomaly-worker on a licensed install.** It starts when a key is configured (environment or a pasted one, read on `DATABASE_URL` alone before the rest of the configuration; a database it can't read counts as none, so Community still exits at once). Docker Compose gets an `anomaly-worker` service in the `enterprise` profile (`COMPOSE_PROFILES=enterprise`, `restart: on-failure`); Helm gets `license.key` / `license.existingSecret` and keeps `anomalyWorker.enabled`. Community's default processes are unchanged.
  - **`ee/`'s layout.** `ee/LICENSE` (our own words: read and change, production use needs a valid key, no redistribution; a lawyer reviews it before the first sale). Files carry `SPDX-License-Identifier: LicenseRef-WatchLog-Enterprise`, and the header check accepts it in `ee/` only.
    - `ee/backend`: TypeScript modules exporting `modules`, typed by `backend/src/ee-contract.d.ts` (types only), compiled by `pnpm ee:build` (and in the backend image, to `/app/ee/backend`), found by `backend/src/ee.ts` (the image's path, the repository's build, or the sources under tsx), registered at start-up. Default: every module found is registered and each route sits behind `host.requireFeature(feature)`, read per request: 404 when the feature isn't licensed (as if absent), 403 `license-ended` after its grace, so a key pasted in Settings works without a restart. (The brief said "registers its modules only when a licence with the module's feature is valid"; the per-request gate gives the same outside view and follows a pasted key.)
    - `ee/web`: `<module>/index.ts` exporting `eeWebModule` (routes, sidebar items, the feature), found by `import.meta.glob` in `web/src/ee/index.ts` (nothing when the folder is missing); each route renders through `EeGate`, the module with the feature, the core's teaser without. Vite dedupes `vue` and its friends for files outside `web/`, Tailwind reads `ee/web` with `@source`, and the web image copies `ee/` when it is in the context.
    - `ee/collector`: its own Go module, registering through the public `agent/ext` package (the collector's `internal/` can't be imported from another module). The integrations collector imports it from a file built only with the `ee` tag; `scripts/ee-go.sh` writes the `go.work` that joins the two (ignored by git). The release builds the collector with the tag: the image through an `ee` stage in `agent/Dockerfile` that `--build-context ee=ee` replaces (an empty stage otherwise), the server tarballs through `deploy/linux/build.sh`. Without the tag, or with `ee/` deleted, nothing changes (`go build ./...`, `go test ./...`). The collector holds no licence logic: it polls what the backend sends.
    - Each part has a placeholder module (feature `network`): a route, a page, a Go package that registers itself. They go when the network module arrives.
  - **CI.** "Core without ee" deletes `ee/` in its checkout, then installs, lints, builds and runs the tests of the backend, web, agent and collector; the Go job also builds and tests the collector with the tag and `ee/collector`'s own tests. `pnpm check:private` covers `ee/` as everything else.
  - **Site.** The Enterprise card and `/enterprise`: self-hosted with an offline key, every Pro feature plus the Enterprise ones as they ship, priced by servers, nodes and network devices with access points free, "Contact us", no prices.
- Consequences: a self-hosted install becomes Enterprise with one line in `.env` or one paste; Cloud is unchanged. One migration (`server_settings` 'license', two audit actions, `license_notices`). The anomaly-worker and the alert-worker read the licence every 10 seconds at most (cached); the unit count is one query over 40 days of hourly rows. The released integrations image and server packages carry `ee/collector`'s code under its licence. BuildKit may reuse the copied `ee/` layer across builds with and without the context on one builder; the core-only image is built there with `--no-cache`.

## ADR-233: Network devices: switches, routers and the map, in `ee/`, Pro and Enterprise

- Date: 2026-11-24 · Status: accepted (owner's brief, 2026-11-24; details marked "default" are the build's own choices, open to the owner)
- Context: a self-hosted Enterprise customer asked for network monitoring: a server dashboard alone doesn't answer "the app is slow because the uplink to rack 2 is dropping packets". Network devices aren't in the roadmap and SPEC §2.5 excludes "uptime checks"; the owner approved this scope on 2026-11-24 (the brief wins where they seem to disagree). The reference models: a MikroTik router on RouterOS 7 (newest stable), a Cisco Nexus core on NX-OS, and Cisco Catalyst access switches on IOS and IOS XE, some of them stacked. This is the second of three releases; the third adds Wi-Fi (CAPsMAN), storage (NAS, iSCSI), recording (NVRs) and UPSes, so device kinds and tabs are registered, not hard-coded.
- Decision:
  - **Scope and §2.5.** Reading the switches and routers the servers sit on, from inside the network, is infrastructure monitoring, not the "uptime" non-goal: no HTTP or ping checks of websites or services from outside, no synthetic checks. SPEC §2.5 says so; §4.17 and the §3.2 row describe it.
  - **Editions.** Cloud Pro and Enterprise (`pro_features`), self-hosted with a licence listing `network` (a `pro`-only key doesn't turn it on), the live demo. Cloud Free and Community: "Network" in the sidebar with the Pro badge (Community too, unlike other Pro items, because the page exists there as a teaser), a teaser with a still picture of the map drawn with the product's tokens, three lines and "Available in Pro and Enterprise" with the edition's link (Cloud: Plan & billing; self-hosted: watchlog.io/enterprise); no data loaded, and every network route answers 404 as What changed does (ADR-202).
  - **Where the code lives.** Everything network-specific is in `ee/`: `ee/collector/network` (Go, `ee` tag), `ee/backend/src/network` with `ee/backend/migrations` (run by the core's migrate after its own, in `pgmigrations_ee`, only when the folder is there; copied into the backend image), `ee/web/network` (pages, messages in `messages*.json`). The core gets only: the sidebar item and teaser; the agents' network cards (`host_interfaces`, from the node and server agents' inventory: physical ports and bonds, MAC, IPv4, speed, link); the unit count's hook (`usage_hourly.devices`); and generic extension points in `EeHost` (`ee-contract.d.ts`, types only, no import of other core files so `ee/` compiles with its own root): `db`/`systemDb`/`sql`, `secrets`, `victoria` (scoped to the org's own clusters), `collector.registerSection`/`notify` (a module's section `modules.<name>` of a collector's configuration, built per collector), `registerIngest` (ingest routes with the token auth), `events.record` (a place's Events list, `k8s_events` kinds `NetworkPort`/`NetworkDevice`), `alerts.register`/`ensure` (module default rules, `heldUnder` for one story per device), `closedSince`, `requireRole`, and `worker()` for the alert-worker. What changed reads the network kinds as six change kinds; probable cause has the core rule `network_port` fed by those events (read only when the module is loaded); `rotate-secret-key` re-encrypts the columns listed in `module_secret_columns`. The 0.15 placeholders are gone. The core builds and passes without `ee/` (CI's "core without ee").
  - **The poller.** The integrations collector (ADR-131): a cluster's Deployment, or the collector on one server of a fleet; chosen per device on Add devices, in the place's words, changeable on the device's page. A server without a collector gets the install script's `--upgrade` line. The collector hosts Enterprise modules through `agent/ext` (`Module.Run`, a `Host` with the module's configuration section, `Send` under the collector's one 20,000-series cap, and `Post` to the module's ingest path); it holds no licence logic: the backend sends a section only to an org with the feature.
  - **Protocols, read-only.** SNMP with gosnmp (BSD-2): v3 authPriv (SHA or SHA-2, AES) by default, v2c allowed with a clear-text note. The client wrapper exposes Get and Walk (GETBULK; GETNEXT on v1) and never its gosnmp session; a test parses the package and fails on any `gosnmp.Set`/`SetRequest` or a call to the session's `Set`. RouterOS: REST over HTTPS, falling back to API-SSL (8729); the plain API (8728) only with "allow unencrypted on this network" (refused otherwise, at the API and in the poller). Only a fixed list of menus is printed (`GET`, or `/print` over the API); the one non-print command is `interface/ethernet/monitor once` for SFP DOM, which RouterOS runs under the `read` policy. The certificate's SHA-256 is pinned on first contact (trust on first use, the chain isn't checked: RouterOS certificates are usually self-signed); a different one makes the device `cert_changed`, an event and an alert, and the device is paused (`paused` in the configuration) until an Owner accepts it (`POST /network/devices/:id/accept-certificate`, Owners only), which pins the certificate it saw. The read-only group: `/user group add name=watchlog-read policy=read,api,rest-api` (MikroTik's documented REST read-only set; `add` grants only what it lists). A MikroTik can also be read over SNMP (the mikrotik profile extends generic), with less.
  - **Timing.** Health and port counters every 60 s, inventory (ports, neighbours, MAC and ARP tables, routes, the update channel) every 5 minutes; GETBULK with 25 repetitions, one SNMP session per device (so at most one request in flight; REST uses at most 2 connections), a 5 s timeout and 2 retries; 16 devices polled at once. Backoff: an unreachable device is tried every round 3 times (the alert's 3 polls), then after 2 minutes, doubling to an hour, as the Kafka probes' wait doubles (0.13).
  - **Budget (measured).** 50 simulated 52-port Catalysts (48 copper at 70% up, 4 SFP+, 30 MAC addresses each) polled for a replayed hour (60 rounds, 12 inventories) over UDP, the simulator in its own process: 0.28% of a core over the hour and 52 MB peak RSS for the test process, 12,490 series a round, the largest report 712 KB — within ADR-131's ≤ 5% of a core and ≤ 128 MB (`WATCHLOG_NET_BUDGET=1 go test ./network -run TestBudget`). The simulator speaks v2c; v3's per-packet HMAC and AES (about 100,000 packets an hour for this load) are estimated at well under 0.1% of a core more. Default: measured in the release slice only.
  - **Profiles are data.** One YAML file per family in `ee/collector/network/profiles/` (embedded, strictly decoded, `extends` merged): a `sysObjectID` prefix match with `sysDescr` rules, then OIDs and how to read them, written from the public MIBs (none vendored or copied). generic: SNMPv2-MIB, IF-MIB with HC counters, EtherLike FCS, HOST-RESOURCES, ENTITY, LLDP, BRIDGE/Q-BRIDGE, IP-MIB ARP, POWER-ETHERNET detection. cisco-ios: CISCO-PROCESS-MIB CPU, CISCO-ENHANCED-MEMPOOL then CISCO-MEMORY-POOL memory, CISCO-ENVMON temperatures/fans/PSUs, CISCO-ENTITY-SENSOR (temperatures, SFP rx/tx dBm with the module's own thresholds), CDP, PoE draw (CISCO-POWER-ETHERNET-EXT), STACKWISE members, per-VLAN BRIDGE-MIB through `community@vlan` (v2c) or the `vlan-<id>` context (v3), at most 64 VLANs per inventory. cisco-nxos extends it: memory as CISCO-SYSTEM-EXT's percentage, fans and power supplies from CISCO-ENTITY-FRU-CONTROL, temperatures from ENTITY-SENSOR, MAC table from Q-BRIDGE; it lacks PoE, stacks (vPC pairs are two devices) and ENVMON. mikrotik lists the RouterOS menus read. Fixture walks are generated from the MIB definitions by `ee/collector/netsim`'s models (also the budget run's and the demo's devices).
  - **Series and cardinality.** `watchlog_net_up`, `_uptime_seconds`, `_cpu_utilization`, `_memory_utilization`, `_temperature_celsius`, and per port `watchlog_net_if_{in,out}_bytes_total`, `_{in,out}_errors_total`, `_{in,out}_discards_total` (counters made monotonic in the poller: 32-bit wraps counted, a reboot or a lower value starts over). Labels: `device` (its id), `ifname`, plus the cluster label the ingest adds; never an IP or a MAC. Port series only for ports that are up, have an alias, have a neighbour or endpoints, or that the backend lists as linked (so a down uplink keeps its series). Speed, state, PoE and optics go to PostgreSQL, not series.
  - **Links and endpoints.** Links from CDP, LLDP and MNDP on either end, resolved to devices by address, MAC, then name (domain and serial stripped), ports by any spelling (`GigabitEthernet1/0/14` = `Gi1/0/14`), one row per pair with the protocols joined; for switches that speak none, a MAC-table link when each sees the other's address on a port with no learnt link, fewest addresses first. Endpoints: every MAC that isn't a device's, on the non-link port that sees the fewest addresses; IP from ARP (or the agent's addresses), vendor from the IEEE MA-L registry (compact table built by `ee/backend/scripts/oui.mjs` from the public CSV; locally administered addresses have none; not Wireshark's GPL `manuf`), the WatchLog node or server whose agent reported that MAC. Merged org-wide whenever an inventory arrives; endpoints unseen for a day are dropped.
  - **Events and causes.** Port down/up, speed change, errors starting (an uplink's: "dropping packets"), device reboot (uptime went back) and certificate changes go on the device's page (`network_events`); the place-facing ones also into the Events list of each node or server behind the port (or behind the device, for a reboot or an uplink), so What changed's "Changed around then" and probable cause see them. Probable cause, fixed templates: "the switch port of db-1 went down" (complete; not when the port came back up), "sw-access-2 rebooted" (complete), "the uplink of sw-access-2 is dropping packets" (partial). Default: only directly attached nodes and servers get the events, not those behind a downstream switch.
  - **Alert thresholds (defaults, editable).** Unreachable: 3 polls in a row fail (or credentials refused), critical. Rebooted: uptime under 10 minutes, warning. Uplink down: a port with a learnt link or a WatchLog node or server behind it, admin up and oper down, critical; desks stay quiet. Port errors: errors plus discards over 1 a minute (5-minute rate), for 10 minutes. Speed dropped: a linked port below the highest speed it was seen at, for 5 minutes. Link busy: a linked port over 90% either way (5-minute rate against its speed), for 10 minutes. CPU and memory: over 90% for 10 minutes. Temperature: a sensor at its own threshold (critical), else the hottest over 70 °C (critical at 80) for 10 minutes. Fan or PSU: failed or critical (critical), warning (warning). SFP optics: rx or tx outside the module's own low/high thresholds for 5 minutes (MikroTik gives none, so none alert). Stack member lost: a member not ready, or fewer than the most seen. Certificate changed: critical. All are held under "unreachable" for the same device (ADR-229); rules are added to an org with its first device.
  - **Units and billing.** A device is one unit, like a node or a server; access points a controller manages (`managed_ap`) are free. The hourly usage job stores each org's devices in `usage_hourly.devices`: Cloud's p95 (the internal usage API's `total`) and the licence's daily count both read it. Cloud: still $3 a unit a month ($30 a year), the $15 minimum; plan text "nodes, servers and network devices"; Cloud Free can't add any (404). Enterprise: 30 days over the limit, no new devices (`closedSince`); existing ones keep working.
  - **Pages.** Network → Overview, Map, Devices, a device, Add devices (ee/web), tabs registered (`registerNetworkTab`), Recording, Wireless and Storage left for the next release. The map's layout dragged by an Owner or Admin is saved per org (`network_layouts`). A server's and a node's page show "sw-access-2 · Gi1/0/14 · 1 Gb/s" (core component, asking only where the feature is on).
  - **Roles.** Reading: every member. Devices, credential profiles, discoveries, the map's layout: Owners and Admins. Accepting a certificate: Owners.
- Alternatives: a separate poller binary (rejected: one more thing to install and update, and the integrations collector already runs inside each network with an ingest path and a budget); SNMP traps (rejected for now: a listener and per-device configuration; polling every 60 s answers the brief); vendoring MIBs or another project's profiles (rejected by the brief: licences); IP or MAC labels on series (rejected: cardinality, SPEC §6).
- Consequences: three tables more per org in `ee/` (devices, interfaces, links, endpoints, credentials, events, layouts, discoveries), one core migration (`usage_hourly.devices`, `module_secret_columns`) and one more (`host_interfaces`) for the agents. Nothing is confirmed against real devices yet: profiles, OIDs and RouterOS fields are from the public MIBs and documentation and the simulators built from them (pending review, model by model).
- Amended 2026-11-26 (1.0.4, the owner's brief after a customer's QNAP couldn't be read): **SNMPv3's protocols.** QTS's SNMP offers HMAC-MD5 or HMAC-SHA and a "Use Privacy" tick without a choice of protocol, and the customer's NAS encrypts with DES; WatchLog offered only AES, and its docs said a QNAP used AES. Supported now: authentication **SHA-256 (default), SHA-1, SHA-224, SHA-384, SHA-512, MD5**; privacy **AES-128 (default), AES-192, AES-256 (Blumenthal's key extension), AES-192 and AES-256 with Cisco's (Reeder) key extension** (IOS's `priv aes 192|256`, labelled "(Cisco)"; plain AES-192/256 gets no answer from such a switch), **DES**; security levels **authPriv (default), authNoPriv, noAuthNoPriv**, chosen in the form and stored as `level` only when not authPriv. Why the weak ones: MD5 and DES are broken by today's standards, but some devices offer nothing else (QTS's privacy, older APC and CyberPower cards); refusing them leaves such a device unread, which is worse than reading it with a weak cipher on a management network. So they are offered under "For older devices" with one calm line, a profile using them (or without privacy) carries a mark ("older encryption", "not encrypted") on its card and its devices' pages, and nothing alerts or nags. The test reads the USM report a device sends (unknownUserNames, wrongDigests, decryptionErrors, unsupportedSecLevels) to say which value is wrong; a device that drops a request it can't decrypt (net-snmp, as QTS does) is silence after engine discovery, said as the privacy not matching. **"Find what works"**: with the passwords as typed, the poller tries the auth and privacy protocols against that one address, the profile's own first, one request each (no retries), never in parallel, stopping at the first that answers, at an unknown user or at silence; never other passwords, users or addresses. A collector older than 1.0.4 refuses these protocols with its own sentence; the backend reads it and says on the device and its profile which server's collector to update, with a link to how. Vendors checked against their docs: QNAP (fields confirmed, cipher not named by QNAP: DES is from the customer's device), APC NMC2/NMC3, Eaton Network-M2/M3 (no MD5 or DES), CyberPower RMCARD, Cisco IOS and NX-OS (a bare `priv` is DES before 10.1 and AES-128 from it), RouterOS 7.

## ADR-234: Network devices, part 2: Wi-Fi (CAPsMAN), storage (a NAS and iSCSI), recording (NVRs) and UPSes

- Date: 2026-11-24 · Status: accepted (owner's brief, 2026-11-24; details marked "default" are the build's own choices, open to the owner)
- Context: the third of ADR-233's three releases. The customer named their needs: links up and down; the LUNs and iSCSI connections between their recorders and their NAS; their mesh Wi-Fi; the recorders themselves. A camera system that silently stopped recording is the worst outage for them, and nothing they have tells them. The reference models: MikroTik access points managed by CAPsMAN on a MikroTik router (RouterOS, newest stable), a QNAP NAS on QTS 5, and Dahua recorders recording to LUNs on it over iSCSI. ADR-233's rules hold: read-only, profiles as data, `watchlog_net_` series with no IP or MAC labels, the core builds without `ee/`.
- Decision:
  - **CAPsMAN, both generations.** Read over the router's existing RouterOS connection (same read-only user, same pinned certificate), from a fixed list added to the RouterOS menus: the `wifi` package's `interface/wifi/capsman/remote-cap`, `interface/wifi/radio`, `interface/wifi` and `interface/wifi/registration-table`; the legacy `caps-man/remote-cap`, `caps-man/radio`, `caps-man/interface` and `caps-man/registration-table`. A generation runs when its remote-cap menu answers with rows; when both do, both are read and the APs are marked with their generation. Per AP: identity, model (board-name), serial, address, RouterOS version, state, uptime, base MAC; per radio: band, channel and frequency (from the interface's `channel` text, e.g. `2412/ax/Ce(20dBm)`), tx power, noise where reported, clients; per client: MAC, AP, interface, SSID, band, signal (`signal`, legacy `rx-signal`), tx/rx rate, uptime, bytes. Clients are rows (`network_wifi_clients`), replaced every round; `watchlog_net_ap_up{device,ap}` and `watchlog_net_wifi_clients{device,ap,ssid}` are the only series (the AP's name, never a MAC). APs are devices with `parent_id` the controller, `protocol` `capsman`, `managed_ap` true: **free, never a unit** (the unit count already excludes `managed_ap`; a test adds a controller with three APs and counts five units for five polled devices). An AP the controller no longer lists is `disconnected`. The switch port an AP hangs off comes from the MAC tables (its base MAC), so it is drawn under its switch. **Mesh/WDS:** MikroTik documents no mesh field in either registration table; WatchLog draws a wireless backhaul when an AP's registration table lists another AP's base MAC as a client (signal and rate from that row), dotted on the map. Default; unconfirmed on real mesh.
  - **The QNAP, over SNMPv3 only.** A profile file (`qnap.yaml`, matched by `sysDescr` and a probe of NAS-MIB's model OID) from QNAP's NAS-MIB (enterprise 24681): model; CPU and system temperature; fans and power supplies; per disk model, temperature, SMART (`-1` error, `0` good, `1` warning, `2` abnormal) and status; volumes, storage pools and RAID groups (capacity, free, status, RAID level), preferring QTS 5's storage-manager tables (`1.3.6.1.4.1.24681.1.4.1.1.1.…`) and falling back to the older `…24681.1.3.…` "EX" tables; LUNs (`…1.4.1.1.2.1.10.2.1`: name, capacity, used %, status, mapped) and iSCSI targets (`…1.4.1.1.2.1.11.2.1`: name, IQN, status `-1` offline, `0` ready, `1` connected); plus HOST-RESOURCES-MIB and IF-MIB as any device. SNMP is read-only by construction (GET/GETNEXT/GETBULK, ADR-233). **Not used:** QTS's web API (the `cgi-bin` endpoints its own pages call: `authLogin.cgi`, then the Storage & Snapshots and iSCSI CGIs) needs a session of a user in the administrators group; QTS has no read-only role for Storage & Snapshots, so a "user that can't change anything" can't read LUNs or sessions there. Nothing else documented gives sessions. **So iSCSI sessions are derived** (`network_iscsi_sessions`) and the page says "seen from the recorder and the network, not from the NAS": from the recorder's own view of its iSCSI disks (below), matched to a LUN or target named after the recorder (else, with one NAS that has iSCSI, that NAS with the LUN unknown), the target's "connected" status as the NAS's side, the throughput from the recorder's switch port, and the path between them from the map's links. QNAP's MIB has no firmware object and no LUN-to-volume column: firmware is not shown for a QNAP, and a LUN's volume isn't named (pending a real QTS 5 walk).
  - **Dahua recorders, HTTP GET only.** A credential protocol `dahua`: a dedicated user, HTTP digest (MD5, `qop=auth`, or none when the device sends none), HTTP or HTTPS with the certificate pinned on first contact as RouterOS's. The client sends only these paths (a whitelist; anything else is refused before it leaves): `magicBox.cgi?action=getDeviceType`, `getSerialNo`, `getSoftwareVersion`, `getMachineName`, `getUpTime`; `storageDevice.cgi?action=getDeviceAllInfo`; `LogicDeviceManager.cgi?action=getCameraState&uniqueChannels[0]=-1`; `configManager.cgi?action=getConfig&name=ChannelTitle` and `name=Network` (the recorder's MAC, for its switch port); and the event stream `eventManager.cgi?action=attach&codes=[StorageFailure,StorageNotExist,StorageLowSpace,RecordFailure,NetAbort,VideoLoss]&heartbeat=5`, falling back to `codes=[All]` filtered locally when a firmware refuses the list. Every one is a read (`get…`, `attach`); none takes a setting. The stream is one goroutine per recorder, reconnecting with backoff (1 s doubling to 60 s, reset after a minute connected; a 15 s read timeout, three heartbeats); a refused user waits 10 minutes (Dahua locks a user out after a few failed logins). **Confirmed** against published sources (python-amcrest, Home Assistant's Dahua integration; facts only, no code copied): the magicBox answers, `getDeviceAllInfo`'s `list.info[N].Name/State/Detail[M].IsError/TotalBytes/UsedBytes`, the multipart stream (`--myboundary`, `Code=…;action=Start|Stop;index=…`, `Heartbeat`), the event codes StorageNotExist, StorageFailure, StorageLowSpace and VideoLoss. **Not confirmed:** `getUpTime` over CGI (asked once; a failure is remembered until the next inventory), the `getCameraState` answer's format, `ChannelTitle`'s keys, the Network config's keys, how an iSCSI disk is marked in `getDeviceAllInfo` (a name or type containing "iscsi"), RecordFailure and NetAbort as event codes, and how a lost iSCSI disk reads (assumed `State` not `Success` or `IsError` true). SNMP isn't used for recorders: the HTTP API gives everything above.
  - **"Recording": three signals**, each on the recorder's card: (1) **the recorder's own state and events:** it reports at least one healthy disk and no StorageFailure, StorageNotExist, RecordFailure (or StorageAbnormal) open on its stream; (2) **its iSCSI disk present and healthy:** every iSCSI disk it has had (remembered, so a disk that vanishes from the list is lost, not "never had"); unknown (not failing) for a recorder that records to its own disks; (3) **write throughput toward the NAS inside its usual band:** the recorder's switch port's traffic in (what it sends), or the NAS's port out when the recorder's port isn't known, against What changed's baseline for this hour of the week (ADR-196: 14 days, median ± 2 spreads, exposed to modules as `EeHost.baseline.bands`); it fails only when under the band **and** under half the usual median (a recorder writes a steady stream; a quiet hour isn't a stop), and is unknown while learning or with no port. **Any one failing for 5 minutes makes the recorder "not recording", naming the signal(s).** A camera going offline is never a signal: that is the camera alert. Signals are computed at each report (every minute) and kept with since-when on the device (`network_devices.recording`), so the page, the Overview's Recording card and the alert say the same thing. **Days of recording left** = free space on its iSCSI disks (or all disks without one) ÷ the current write rate; a disk under 1% free is overwriting its oldest footage (recorders' usual setting), shown as full with no countdown and no alert.
  - **UPSes.** Profiles for RFC 1628 UPS-MIB (`upsOutputSource`, `upsEstimatedChargeRemaining`, `upsEstimatedMinutesRemaining`, `upsOutputPercentLoad`, input and output voltage of line 1, `upsBatteryTemperature`, the alarm table's `upsAlarmBatteryBad`) and APC PowerNet-MIB (`upsBasicOutputStatus`, `upsAdvBatteryCapacity`, `upsAdvBatteryRunTimeRemaining`, `upsAdvOutputLoad`, line and output voltage, `upsAdvBatteryTemperature`, `upsAdvBatteryReplaceIndicator`). A UPS **feeds** WatchLog servers and nodes set on its card by Owners and Admins (`PUT /network/devices/:id/feeds`); its on-battery, back-on-mains and bypass events go to those servers' and nodes' Events, otherwise to its poller's place.
  - **Events in places.** Recording, storage, Wi-Fi and UPS events go on the device's page and into a place's Events list: the servers and nodes a UPS feeds; otherwise the place whose collector polls the device (host empty: the whole cluster or fleet), since recorders, NASes and APs have no servers behind their own ports. Camera on/offline stays on the recorder's page (it happens every few hours on a real site).
  - **Thresholds (defaults, editable, each held under its device's "unreachable", ADR-229):** Wi-Fi: **AP disconnected** from CAPsMAN for 2 minutes (warning); **AP has no clients** when this hour of the week's usual median is at least 3 (What changed's baseline, not a new one), for 15 minutes (warning); **many weak clients**: at least 5 clients below −75 dBm and at least 40% of the AP's clients, for 10 minutes (warning); **2.4 GHz channel overlap**: two APs of one controller on 2.4 GHz channels 1–4 apart (the same channel shares the air, it doesn't overlap), for 10 minutes (warning). Storage: a disk's **SMART** warning (warning) or abnormal/error (critical), at once; a **disk hot** over 55 °C (critical 60 °C) for 10 minutes; **RAID** degraded or failing (critical), rebuilding (warning), at once; a **volume or LUN over 90%** (critical 95%) for 10 minutes; **iSCSI session lost** for 2 minutes, from the recorder's view or the NAS's target (critical; held under the recorder's own "iSCSI disk lost", which says it first); **NAS unreachable** is ADR-233's unreachable, titled with the kind. Recording: **not recording** at once after its 5 minutes (critical); **iSCSI disk lost on the recorder** for 1 minute (critical); **storage full soon**: under 3 days at the current rate (critical under 1 day), for 10 minutes; **camera offline** for 5 minutes, one alert per recorder listing its cameras (warning); **recorder unreachable**: ADR-233's. UPS: **on battery** at once (critical); **runtime under 10 minutes** at once (critical; not held under on-battery, it matters most then); **battery needs replacing** (warning); **overload** over 90% (critical at 100%) for 2 minutes.
  - **Pages.** Network → Wireless (tiles: APs up, clients now, weak clients, busiest AP; the APs with a 24-hour client sparkline and their switch port; mesh; the APs' switch-port traffic with its usual band; the clients, filterable, searchable by MAC or vendor, sortable by signal) and Network → Storage (Recording cards; the NAS's disks, volumes and LUNs; the iSCSI sessions; UPS cards with feeds), each tab shown only where the org has such a device (`GET /network/kinds`). The Overview gets a Recording card, the map the new kinds' icons, dotted mesh links and the iSCSI paths layer.
  - **Kubernetes and Servers.** Pollers are a cluster's collector or a fleet server's, as in ADR-233; every kind works from either, in each one's words, tested from both.
- Alternatives: QTS's web API with an administrator (rejected: the brief asks for a user that can't change anything); polling Dahua's events (rejected by the brief: the stream); judging recording from cameras online (rejected: a camera dropping isn't the recorder failing); a recording baseline of its own (rejected: What changed's exists and is the one the brief names).
- Consequences: three tables more per org in `ee/` (`network_wifi_clients`, `network_mesh_links`, `network_iscsi_sessions`) and columns on devices (`parent_id`, `mac`, `feeds`, `recording`, `status_since`); one core hook (`EeHost.baseline`). Nothing here is confirmed against real devices: the QNAP's OIDs on QTS 5, the Dahua calls listed above, and CAPsMAN's fields on the newest stable RouterOS are from public documentation and the simulators built from it (pending review).

## ADR-235: A network device's page shows what its kind reports; ranges within the demo's limit

- Date: 2026-11-25 · Status: accepted (owner's brief for 0.17.1; refines the device page of ADR-233 and ADR-234)
- Context: on the live demo, an access point read through CAPsMAN showed three charts that "couldn't be loaded" at 7 days (the demo refuses ranges over 24 hours, ADR-122, and the page offered 7d without knowing), and at 24 hours empty CPU, memory and temperature charts and four "–" tiles: CAPsMAN gives none of them. Its status pill read "Up" in amber.
- Decision:
  - **What a device page shows comes from the device's data, not a table of models.** A CPU, memory or temperature tile and chart appear when the device reports that value; a ports tile when it has physical ports polled. An access point read through its controller (protocol `capsman`) shows its clients now, its radios (band, channel) and its weak clients, and a clients chart (its controller's `watchlog_net_wifi_clients` for that AP); a UPS its charge, runtime and load, with their charts; a recorder whether it records, its cameras online and the days of recording left, with a cameras chart. The device detail carries `kind` (these facts) and the series route `kind` (these series). The header names "CAPsMAN on <controller>" for an AP instead of an empty profile.
  - **The demo's limit is one number.** `GET /setup` gives `demoMaxRangeS` (the backend's `DEMO_MAX_RANGE_S`) in the demo, null elsewhere; every range control filters by it (`web/src/lib/ranges.ts`): the top bar's picker, an application's page, a network device's page. A link asking for more gets the longest allowed range.
  - **A refusal speaks for itself.** A chart whose request fails with a 4xx and a `detail` shows the detail with no Retry (asking again gets the same answer); 5xx, network errors, 408 and 429 keep the chart's own message and Retry.
  - **The pill is the state.** The device page's pill shows the device's status in its own colour; open alerts are a separate count beside it. The map's ring and the lists still show amber for a device with open alerts (ADR-233's map).
- Consequences: a new kind or source gets its tiles from what it reports, and `e2e/network-demo.spec.ts` (every network page and device in the demo, every range offered) fails on a broken or empty chart, so a new range or kind can't break the demo silently.

## ADR-236: Your metrics: a user's own metrics in, apart from WatchLog's own, with caps that say what they refused

- Date: 2026-11-26 · Status: accepted (owner's brief for 1.0.0)
- Context: WatchLog shows what clusters and servers do, and nothing of what a user's own software counts: orders, failed payments, queue depth, the last good backup. People who want those keep a second tool for them. The risk in taking them in is known: a careless label (a user id) fills a store, and one tenant's flood must never reach another's monitoring or WatchLog's own.
- Decision:
  - **Three ways in, one pipeline.** (1) _Scrape_: the integrations collector reads an endpoint every 30 s (the text format and OpenMetrics; `http`/`https`, 5 MB, 10 s, no redirect to another host). In Kubernetes the endpoints are the pods annotated `watchlog.io/scrape: "true"` (`watchlog.io/port`: a number or a port's name, by default the first named port; `watchlog.io/path`, by default `/metrics`), `prometheus.io/scrape` too when the cluster's own setting is on (off by default), and workload ports added in the panel; on a fleet, an address added for one server. The cluster-agent keeps only those six annotations; the backend works out the targets from the pods it already knows and sends them in the collector's configuration, so the collector needs no access to the Kubernetes API. A report is taken only for an endpoint the backend handed out to that collector. (2) _Prometheus remote write_ to the existing `/ingest/v1/write` with a new write-only token kind, `wl_mt_…`, made in the panel and shown once. (3) _Push_: `POST /ingest/v1/metrics` with the same token; a counter adds to a running total kept with the series, a gauge keeps the last value. All three end in `OwnMetrics.ingest()`.
  - **No credentials for scraping yet.** The collector sends none; an endpoint behind basic auth or a bearer token is reached by remote write or a push. The docs say so.
  - **Stored apart by a reserved label.** Every own series carries `wl_own=<source id>`, and its owner in `wl_ns`, `wl_wkind`, `wl_workload` or `wl_server`; `cluster_id` is injected as for everything else. A sender's label with one of the server's names is kept as `exported_<name>`. Names starting `watchlog_` are refused. Every expression that reads own metrics is built in one file (`own-metrics/expr.ts`) and carries `wl_own!=""`, so neither kind of series can be taken for the other, and retention follows the tiers that exist (ADR-177).
  - **What a series belongs to.** Scraped: the pod's workload, or the server. Remote write: the workload of the pod its `namespace` and `pod` labels name; on a fleet the server its `instance`, `host`, `hostname`, `server` or `node` label names. Pushed: the push's `workload` ("namespace/name") or `server`. Anything else is "Not tied to anything" and works everywhere but pinning. **On a fleet a metric belongs to its server, not to a service, process group or container on it** (ADR-124 asks for all three): nothing a sender says ties an exporter's port to a unit, so there is nothing to be right about.
  - **Types and units from what the sender says.** A `TYPE` line (or remote write's metadata) decides; otherwise the name: `_total` a counter, `_bucket` with `le` a histogram with its `_sum` and `_count`, `_timestamp` or `_timestamp_seconds` a timestamp (also when declared a gauge), else a gauge. Units from the suffix. Both can be corrected on the metric's page. A counter is shown as a rate, a histogram as p95 (p50 and p99 on its page), a timestamp as the time since, a summary as its average, a gauge as it is: summed over its series when it counts things or bytes, averaged when it is a ratio, a percentage, a temperature or a duration.
  - **Caps, in one place.** `modules/entitlements/own-metrics.ts` holds every number: series per organisation (Cloud Free 200; Cloud Pro 200 for each billed node or server, at least 1,000; self-hosted the installation's `WATCHLOG_OWN_METRIC_SERIES`, 20,000), series from one source (100 on Free, 500 otherwise), sources (3 on Free), 100 values of one label on one metric, 6 pins on a page. A series counts while it reported within the hour. Over a cap, new series are refused and known ones keep flowing; a label with too many values gets its metric refused, and the reason names the label. Each source records what was dropped and why, and the Sources table shows it. A push answers 200 with what was stored and dropped: a refused series never fails a pipeline. Nothing here touches WatchLog's own ingest path or its caps.
  - **Hidden, not dropped.** `go_*`, `process_*`, `promhttp_*` and `scrape_*` are stored within the caps and left off the list behind "Show all".
  - **Alerts are ordinary rules.** A rule on an own metric is a row of `alert_rules` with type `own`, read by the engine every other rule uses, with the labels pages read (`namespace`, `workload`, `workload_kind`, or `node`), so it is held, grouped, silenced and sent like the rest and shows on the workload or server it names. Conditions: above, below, not reported for, older than (timestamps); "outside its usual range" is ADR-238's. Cloud Free has none (the tab says so and the server refuses); Community has the value rules.
  - **Nothing new is billed.** Pro's allowance follows the nodes and servers it already pays for.
- Consequences: one more module in the collector (it is in the core, not `ee/`) with a measured budget (a round of 20 endpoints of 500 series: about 60 ms of CPU every 30 s). The registry is in PostgreSQL (`own_sources`, `own_metrics`, `own_series`, `own_metric_tokens`, `own_pins`) and held in memory per cluster, so the caps are counted per backend process; with more than one, an organisation can pass its cap by a few series for a minute. A timestamp is taken as seconds. Adding credentials for scraping, or tying a fleet's metric to a unit, are later decisions.

## ADR-237: Dashboards exist for the user's own metrics only, built from widgets

- Date: 2026-11-26 · Status: accepted (owner's decision of 2026-11-25; amends SPEC §2.5)
- Context: "Custom dashboard builder" was a non-goal: WatchLog's pages are opinionated, and a builder with a query language is the product WatchLog is the alternative to. But a user's own metrics have no page WatchLog could have an opinion about: only the user knows that orders, payment failures and checkout time belong side by side.
- Decision:
  - **The non-goal is amended, not dropped.** Dashboards exist for the user's own metrics (ADR-236) and nothing else. WatchLog's own pages stay fixed, and none of WatchLog's own metrics can be put on a dashboard: a widget names an own metric by its cluster and name, and a name starting `watchlog_` is refused.
  - **A dashboard is the organisation's.** Owners and Admins build it; everyone reads it. It is a name and widgets in order, on a 12-column grid (two columns on a tablet, one on a phone).
  - **A widget is seven fields**: its metric (cluster and name), a shape (Number, Line, Area, Bars), at most one label to split by (the five highest values now and the rest as one; Bars with a split are the label's values ranked), a width (3, 4, 6, 8 or 12 columns: Small, A third, Medium, Two thirds, Wide), a title that starts as the metric's words, and an id. The server stores exactly these and nothing else.
  - **Editing.** A side panel (a sheet on a phone) makes or changes a widget with a live preview. Widgets move by dragging a handle, by buttons, or by the arrow keys on the handle; they resize by a corner, by buttons, or by the arrow keys on the corner. "Done" saves the whole dashboard in one request; leaving with unsaved changes asks first.
  - **Reading.** One time range for the dashboard (the page's, within the demo's limit, ADR-235), read again every 30 s while visible. A widget whose metric stopped reporting, was refused, or whose cluster is gone says so in its place and comes back by itself.
  - **The plans**: Cloud Free one dashboard of 8 widgets; everyone else 50 of 24. A downgrade keeps what a dashboard has and refuses more.
  - **What there isn't, on purpose:** a query language, variables, formulas, thresholds drawn on charts, WatchLog's own metrics on a dashboard, sharing links and exports. There is no field to write an expression in, on the page or in the API.
- Consequences: SPEC §2.5 now reads "a dashboard builder beyond widgets of the user's own metrics". Someone who needs the rest keeps Grafana for it; their Prometheus can send the same metrics to both. A widget has no free position and no height of its own.

## ADR-238: Watched own metrics join What changed; changes can be told from outside

- Date: 2026-11-26 · Status: accepted (owner's brief for 1.0.0; builds on ADR-196, ADR-200, ADR-204)
- Context: What changed learns the usual week of a fixed list of series WatchLog collects itself. A business metric is often the first thing to move when something breaks ("payment failures are 9× their usual"), and the change that broke it is often one WatchLog can't see: a deploy from CI that changed no image, a config change, a migration.
- Decision:
  - **"Watch with What changed", per metric, Pro.** An Owner or Admin marks an own metric as watched; an organisation watches at most 50. A watched metric uses What changed's own statistics (the median and spread of each hour of the week over 14 days, learning for its first 7): its usual range is shown next to its value on its page, on a dashboard's numbers and on a pinned tile, and as a band under its line; "outside its usual range" becomes a condition its alert rules can use.
  - **It is one more series of the worker.** The worker reads one more query per watched metric of a cluster, a line for each workload or server the metric belongs to, under the labels its other series carry (`namespace`, `workload`, `workload_kind`; `host`), with a key of its own, `own:<unit>:<name>`. From there it is scored, listed and told in the story like every other series, on the object WatchLog already knows. A metric tied to nothing has its range on its own page and no row in What changed; a name longer than 78 characters doesn't fit a key and is left out.
  - **The fixed "Unusual for this hour" rule leaves these keys alone.** A watched own metric alerts by the rule its user made for it, or not at all.
  - **Change events from outside.** `POST /api/v1/events` with an own-metrics token: `{title, kind (deploy, config, migration, flag, other), workload or server, link, time}`. It is stored like a change WatchLog sees itself: a change marker of a new kind, `external` (charts, "Changed around then", and a step probable cause can name, after the changes WatchLog saw with its own eyes), and a row of Events on what it belongs to, with the token's name as who said it. It never raises an alert. A token sends one a second (bursts of 30). The route is the one place under `/api` that takes an own-metrics token, and it stays open in the read-only demo, like ingest.
- Consequences: the worker's key list is no longer only a constant: a cluster with watched metrics has a few more queries a minute (at most 50 per organisation). An own key carries its unit, because nothing else in the worker knows a user's metric. Not yet covered by a test of a whole worker minute with an own key, and not drawn on the service map's overlay.

## ADR-239: One Combobox for every choice among options

- Date: 2026-11-26 · Status: accepted (owner's brief for 1.0.0; extends ADR-092)
- Context: the app had one searchable Combobox (ADR-092) in 13 files and 15 native `<select>` elements in 7 others. A native select can't be searched, looks different on every platform, and on a list of 200 namespaces it is a scroll.
- Decision:
  - **One component, `ComboBox.vue`, for every choice among options**: type to filter, with what was typed highlighted in each option's label and description; arrow keys, Enter and Escape; the ARIA combobox and listbox roles (reka-ui's); groups; an empty state; Clear; multiple values as chips. Lists over 100 options are windowed, each row still with its description, badge, icon and its group named on the row. The list is in a portal, so a dialog never clips it; it opens upward when there is no room below and keeps 8 px from the window's edges; on a phone it is a bottom sheet with its own search field and 44 px rows.
  - **Every native select was replaced** (a user's role, the logs panel, the egress filters, the network module's filters and forms), and new pages use it from the start.
  - **What is not a Combobox, and why:** the service map's and the network map's search boxes (the text is itself the page's filter, with matches as suggestions), the command palette (commands), menus of actions, and segmented controls of a few buttons.
  - **A test holds it** (`web/test/combobox-only.test.ts`): a native select, a second listbox or reka's Select in any component, core or `ee/`, fails with where it is.
- Consequences: measured in a browser with 5,000 options: 18 rows in the page, open in about 120 ms. An "All …" choice is an option like the others, with a value of its own, because an empty value reads as no choice.

## ADR-240: A token's remote write is limited by the organisation's series, not as one source (amends ADR-236)

- Date: 2026-11-26 · Status: accepted (owner's decision after 1.0.0)
- Context: ADR-236 capped every source at 500 series (100 on Cloud Free), and counted a token's remote write as one source. That cap fits what it was written for, one scraped endpoint: an exporter that suddenly serves 5,000 series is a mistake worth stopping. A remote-write token is a whole Prometheus. In 1.0.0's capacity run a 5,000-series stream had to be split over 10 tokens to be stored; sent through one, 500 were kept and 4,500 dropped, in an organisation whose allowance had room for all of them.
- Decision:
  - **A token's remote write has no per-source cap.** The organisation's allowance is its only series limit: 200 on Cloud Free; 200 for each billed node or server on Cloud Pro, at least 1,000; the installation's setting when self-hosted. The one place the numbers live says so (`sourceSeriesCap` in `modules/entitlements/own-metrics.ts`).
  - **A scraped endpoint and a token's pushes keep their cap** (100 on Free, 500 otherwise), unchanged.
  - **The rule of 100 values for one label on one metric stays**, for remote write too: it is what stops a user id or a URL path, and it names the label.
  - **When the allowance is full, nothing changes:** new series are refused and counted as refused for the plan's series (`orgCap`), known ones keep flowing, and the Sources table says how many and why, in the words it already uses.
  - **Cloud Free's 3 sources still count a token's remote write as one source.**
- Consequences: one Prometheus can fill an organisation's allowance by itself, which is what the allowance is for; `write_relabel_configs` in the docs' example stays the advice. Nothing is migrated: a token that was cut at 500 is admitted up to the allowance from its next request. The docs' table has a row for it, and the Add a source page says it under "Kept under control".

## ADR-241: What a user sets on the network pages can be changed and undone

- Date: 2026-11-26 · Status: accepted (owner's brief for 1.0.2, after a customer's report; extends ADR-233 and ADR-234)
- Context: a credential profile made with a mistake could be neither corrected nor removed from the page: the API had the calls, the page never made them. The same gap was on other things a user sets by hand: a device's address, an accepted certificate, the poller of many devices at once.
- Decision:
  - **A profile is edited and deleted from its card.** The form is the one that makes a profile, filled in without its secrets; a secret left empty is kept. The protocol can't change, because the profile's devices are read with it. A profile in use can't be deleted; its devices move to another profile of the same protocol first (`POST /network/credentials/:id/move`), in one step the dialog offers.
  - **"Test against an address" is a discovery of one address.** The values as typed (merged with the saved secrets for the fields left empty) go to the chosen poller as a discovery with one seed and one credential, sealed like a profile's secret, kept for 100 seconds and deleted once read. Nothing new is asked of the poller, so the limits are discovery's, and an older collector can run it. The outcome is read from the poller's own sentence: answered, refused, no answer, a certificate that isn't the pinned one. A recorder profile needs a collector from 1.0.2.
  - **A collector reports what a discovery found at once**, not with its next round: a finished one immediately, progress at most every 5 seconds, a refused post again after 5 seconds. An older collector still answers, with its next round.
  - **A device** can change its address (its pins are cleared: it is contacted like a new device), be paused and resumed (a status of its own, `paused`; ingest ignores a late report), and comes back as the same device, with its history, when its address is added again after a removal.
  - **An accepted certificate can be undone** by an Owner: the pin from before is kept (`cert_prev`) and pinned again.
  - **A poller's devices move together** (`POST /network/pollers/move`), and step 1 says how many devices each poller reads, also for a server that no longer has a collector.
  - **Every one of these is in the audit trail**, without secrets. The core lets a module write its own actions (`network_…`) through `host.audit`.
  - **Viewers read the profile cards** (never a secret) with the controls locked; the demo is read-only as everywhere.
- Consequences: a test answers in a few seconds with a 1.0.2 collector and in up to a minute and a half with an older one; the page says so while it waits. SNMP v2c can't tell a wrong community from a silent address, and the page says that too. Which disk a recorder writes to and what manages an access point are read from the devices, not set by hand, so they have nothing to undo.

## ADR-242: Add a source starts from the user's number, and own-metric calls give way first

- Date: 2026-11-26 · Status: accepted (owner's brief for 1.0.3; extends ADR-236 and ADR-240)
- Context: the owner opened Your metrics → Add a source on Cloud with a one-server fleet and couldn't work out how to send a metric. The page opened on "Expose /metrics" and assumed its reader knew Prometheus; "Find endpoints for me" ended in "None of the ports tried answers with metrics"; Push, the only way that needs nothing installed, was the third card with no ready command. Separately, the only limit on pushes and remote write was one bucket per token: an organisation with many tokens had no ceiling, and nothing kept a flood of own-metric calls from crowding out the agents' data.
- Decision:
  - **A question first.** "Where is your number?" with three answers in a user's words; each leads to a way. The ways are in the order Push, Expose, Prometheus. Push opens unless an endpoint was found here by a quiet search, or the user chose another way last time (remembered in the browser; never a token).
  - **Push is complete on one screen**, and the page says when the first value arrives. The token is made inside the step that needs it; its value lives in that page only. What a token last pushed is kept in memory for that sentence, not stored.
  - **"Send a test value for me" is a real push of the user's token**, made by the server: the same source, caps and owner as their own command would have, under a name that says what it is (`my_first_test_value`). It counts as one series while it exists and adds no source; removing it deletes its metric, and its points age out with the retention.
  - **"Test" is a second question to the collector**, beside the search: one address, read within the scrape's own limits, answered with one word of why (`refused`, `html`, `auth`, `slow`, `big`, …) that the page turns into a sentence. It needs the 1.0.3 collector; an older one doesn't answer, and the page says so after 15 seconds instead of guessing.
  - **Every snippet has one source** (`packages/snippets`): the page fills it, a script writes it into the docs between markers, a test fails when the docs are stale, and another runs each push snippet with its own runtime against a real backend.
  - **Three limits on sending, and a priority.** Per token (as before); per organisation over all its tokens, three times a token's; and the installation: when the process is strained, own-metric pushes and remote write are answered 503 before the token is even looked up, and the agents' ingest is untouched. The signals are ones the process has (event-loop lag, writes to VictoriaMetrics in flight, queries waiting for a connection), each a setting. Refusals cost nothing: a failed token lookup is remembered for 10 seconds, and limits and sizes are checked before a body is parsed.
  - **A push writes nothing to PostgreSQL** (it didn't before either, beyond a token's last use once a minute): totals are in memory and flushed every 30 seconds, now in one statement per 2,000 series.
  - **An organisation has at most 20 own-metrics tokens** (the owner's number). Before, the limit was 20 for each cluster or fleet; tokens over the new limit keep working, and a new one is refused.
  - **A series is said in plain words wherever its number appears**: a line on a chart, not a call.
- Consequences: counters of accepted, limited and shed calls are in the process (`app.ownIngestStats`) and in its log (a line a minute at most while shedding or limiting); the backend still has no `/metrics` endpoint of its own to serve them from. Limits are per process, like every bucket before them. After a crash a pushed counter can lose up to 30 seconds of increments, as before.

## ADR-243: RabbitMQ shows only what its metrics and the agents' flows really give (1.1.0)

- Date: 2026-11-27 · Status: accepted (owner's brief for 1.1.0, with the design in the notes repository: Overview, Queue, Clients, Landing; extends ADR-141 and ADR-145)
- Context: the brief asked for a much stronger RabbitMQ page (a message flow, health checks, every queue with how long it takes to drain, a page per queue with what happened, the clients, the nodes, per-queue alerts) while keeping monitoring credential-free: no management API, no RabbitMQ user. Before building, Step 0 measured what is really exported, on a 3.13.7 and a 4.1.8 broker with a classic, a quorum and a stream queue, a topic exchange, a dead-letter queue, a publisher and a consumer (the table is in the notes repository, `phases/rabbitmq-data.md`).
- Decision:
  - **What is shown comes from Step 0's table.** From `rabbitmq_prometheus`: queue type (4.x's `queue_info`; on 3.13 a queue with Raft series is quorum, one with stream segments a stream), consumer utilisation, per-queue in, acked and redelivered, exchange names and types, per-exchange publish and unroutable counts, Raft term and commit latency, each node's version, connections, channels and their churn, file descriptors and Erlang processes against their limits, sockets (3.13), uptime, and on 4.x which node leads each quorum queue. From the agents' flows: each client's connections and bytes each way.
  - **Left out, because nothing exports them:** network partitions (a node that stops answering stays "down"), whether quorum replicas are in sync (the page counts the nodes holding one), the quorum leader on 3.13, a queue's bindings and dead-letter target (queue arguments and policies), per-source-queue dead-letter counts, sockets on 4.x, and per-client message rates. No "No network partition" check, no "replicas in sync", no "Bound to" or "Dead letters to" facts, on the page, in the docs or on the landing page.
  - **3.13's counters per channel are summed by the agent.** 3.13 leaves `queue_delivery_metrics` and `exchange_metrics` empty and keeps those counts per channel; the agent sums them per queue and per exchange under 4.x's names, carrying a closed channel's last count so a total never drops (rate() would read the drop as a reset). `queue_metrics` is its own request (about 25 series a queue), so a very large broker can't lose the counters with it.
  - **A client's role is a guess, said as one.** "Mostly publishes" or "Mostly consumes" only when one direction carries at least four times the other over 24 hours and at least 64 KiB in all; otherwise nothing. The probable cause stays "the client that left when the consumers did", and the page says RabbitMQ doesn't tell which client consumes which queue.
  - **Drains in** is ready ÷ (out − in) while the queue shrinks; otherwise "growing" or "never" (nothing takes from it). A stream keeps what it holds: no drain, and neither "growing" nor "no consumers" is a finding there. A dead-letter queue (named like one) without a consumer is a warning on its row, not the critical "lost its consumers"; dead letters have their own finding and rule, and the default "no consumers" rule leaves both out.
  - **What is usual** (tiles, a queue's depth band) uses What changed's own statistics (ADR-196) and only where the organisation has What changed.
  - **A queue has a page with a stable address** (`/applications/:id/queues/:queue`, `?vhost=`), served as a hidden tab of the page's API (`tab=queue&queue=…`), and rules can be scoped to one queue (`scope.queue`, `rabbitmq.queue.*`). A new default warns when a growing queue takes a node to its memory watermark within an hour.
  - **The old Message rates and Resources tabs** fold into the Overview (publish against deliver; redelivered, unroutable and dead-lettered) and Nodes (limits, memory over time).
- Alternatives: the management API (rejected again: a user and credentials, ADR-141); faking the missing columns from names or showing them empty (rejected by the brief); inferring a queue's consumer from per-connection plugin series (rejected: they name Erlang processes and client addresses, not workloads, and still not which queue).
- Consequences: a few more series per queue (type, utilisation, Raft, bytes on disk) and per exchange, within the 200-queue cap; the heavy scrape is about 1 ms a node (measured). The Clients tab needs the agents' flows; without them the flow uses RabbitMQ's own counts and the tab says how to get them.

## ADR-244: One page, one instant: how RabbitMQ's numbers agree (1.1.1)

- Date: 2026-11-27 · Status: accepted (owner's brief for 1.1.1; amends ADR-243)
- Context: on the demo, 1.1.0's RabbitMQ page contradicted itself. A consumer was "gone" in the flow while its restarted pod consumed, the Consumers tile said 1 while the queue row said 2 and the checks passed, Deliver was amber while publish equalled deliver, memory read 0.31% in a tile and 0% in a check, the broker was listed as its own client, and a healthy queue sat under "Queues that need a look". The causes were different sources read at different instants, a rule comparing with the hour's peak, two roundings, and RabbitMQ's consumer utilisation shown as "busy".
- Decision:
  - **One instant per page**, `now` floored to 30 seconds, for every instant query of the Overview, the queue page and the findings; consumers come from the per-queue series (the same as the rows and checks), never the node total, which refreshes on another cadence.
  - **Busy is 1 − consumer utilisation.** RabbitMQ's utilisation is the share of time a queue could deliver at once; 1.0 means the consumers keep up.
  - **A client ended only if it is gone now.** A termination counts as "ended" only when no client of the same workload has moved bytes to the broker in the last 2 minutes; otherwise it is "restarted", neutral, and its chart marker isn't red.
  - **Deliver warns** only when deliver < publish and ready messages grow.
  - **Rates use max(2 min, 2 steps)**, so a range's step never skips samples.
  - **A queue with ready messages and no consumer is a finding** even when it isn't growing yet: a warning, critical when it grows (streams and dead-letter queues excepted, as before).
  - **Percentages have one formatter** (the backend's `pctText`), and the web shows counts with thousands separators.
  - **A line panel may carry `zeroKey`**: the sentence said instead of a flat chart when every point is zero.
- Consequences: around a change the page can lag the node total by up to 30 seconds, but never disagrees with itself. The Overview no longer has its own connected list; the Clients tab is the one place for it.
- Amended in 1.1.2 (the live demo, two events within the hour): several labelled markers take turns on two rows above the plot, each cut to one line at its room, time first; a lagging Deliver is said against the publish rate, and the hour's peak is no longer read. A client connected again (bytes in the last 2 minutes) is left out of the lost consumers that findings and probable causes name, for RabbitMQ and Kafka; the charts keep it as a neutral marker.

## ADR-245: PostgreSQL and MySQL, much deeper, and never reading a row (1.2)

- Date: 2026-11-28 · Status: accepted (owner's brief for 1.2, with the designs of the PostgreSQL and MySQL Overviews in the notes repository; extends ADR-134, ADR-145 and ADR-163)
- Context: the database pages showed counters, the slowest statements and lock pairs; they didn't say what the database waits on, which statement is responsible, which service sends it, or what changed. The brief asked for 18 kinds of data, from wait sampling to replication per channel, with hard limits: read-only, never reading a row of a user table, statement text only normalised, least privilege (`pg_monitor`; `PROCESS`, `REPLICATION CLIENT` and `SELECT` on `performance_schema`), bounded cost and cardinality, managed databases working. Before building, Step 0 measured what a least-privilege role really gets on PostgreSQL 13, 16 and 17, MySQL 8.0 and 8.4 and MariaDB 10.11, each with a schema and four clients (the table is in the notes repository, `phases/databases-data.md`).
- Decision:
  - **What is collected** (Step 0's "build" and "build with limits"): the active sessions by wait class (CPU, I/O, lock, client, other) every 15 s, by statement (PostgreSQL 14+, MySQL; MariaDB with its consumer on) and by client; which clients run each top statement (PostgreSQL's `query_id`, MySQL's `events_statements_history`), shown as "sent mostly by" only when one client holds at least 70 % of at least 10 sightings over an hour; the top 50 statements' counters (calls, time, rows, blocks; rows examined and sent, no index, temporary tables on disk, errors and warnings on MySQL), so the mean, the usual mean of the 6 hours before and "far slower than usual" (at least 3× and 5 ms slower, calls not up more than 1.5×) are computed in the backend; the blocking tree by session ids (`pg_blocking_pids()`; `data_lock_waits` or `INNODB_LOCK_WAITS` and `metadata_locks`); the 10 oldest open transactions; PostgreSQL's checkpoints, `pg_stat_io` (16+), archiving, slots with the WAL they keep, xmin holders, prepared transactions, invalid and duplicate indexes, tables without a primary key, sequences where readable, sessions by database and role, risky settings and `pending_restart`; MySQL's history list, redo in use (8.0.30+; MariaDB from the checkpoint age), the latest deadlock, replication per channel and worker with GTIDs, the binary logs, users, handshake errors per address, file I/O for data and redo, unused indexes and tables without a primary key from the index I/O summary. The catalog (tables, indexes, sequences) is read every 10 minutes and re-sent between, capped at the 100 largest tables.
  - **What is never read:** a row of a user table; `EXPLAIN` (it needs privileges on the tables and planning takes locks), `ANALYZE`, `VACUUM`, `KILL` or any write; the text of a running query (`pg_stat_activity.query`, the process list's `INFO`); the deadlock's record dumps. Statement text comes only from `pg_stat_statements` and the digest summary, already normalised; the latest deadlock's two statements are the one place the server writes values, and the agent replaces every literal with `?` before they leave the host.
  - **What Step 0 dropped:** plain `EXPLAIN` on normalised statements (denied to `pg_monitor`, and against the rule above); integer columns near their maximum (reading the values is reading data); MySQL's duplicate indexes and auto-increment headroom (`information_schema` returns nothing without privileges on the tables, and `SELECT` on `sys` adds nothing: its views run as the caller); per-account connection limits (`mysql.user`). Aborted connections per client exist only as handshake errors (`host_cache`); PostgreSQL 13 has no waits by statement (no `query_id`).
  - **Every collector statement** has a 2-second statement timeout and a 1- or 2-second lock timeout. Per-statement series only for the top 50 by total time; everything else folds into "other". Status lists may be 24 per target (8 before).
  - **One number, one query**: a page reads its instant queries at one aligned instant (ADR-244), and a number shown in two places (a tile and a check, a flow column and a tile) comes from the same series.
  - **Tabs**: Overview, Queries, Waits, Connections, Locks, Replication, Tables, Vacuum (PostgreSQL) or InnoDB (MySQL), Alerts; a statement's and a table's own pages at stable addresses (`/applications/:id/statements/:statement`, `/applications/:id/tables/:db/:table`), served as hidden tabs; rules can be scoped to one statement or table (`scope.statement`, `scope.table`). The Waits chart chooses a period (`from`, `to`) that the lists below follow.
  - **Five new defaults** (a session blocked over 1 minute, critical; a transaction open over 30 minutes; a statement far slower than usual; a slot or the binary logs filling the disk within a day, critical; a sequence above 90 %). They are created for services monitored from 1.2 on. A service set up before keeps its rules: its Alerts tab offers the missing defaults in one click (`POST /applications/:id/alert-defaults`), and the seed adds those it lists, once each.
- Alternatives: `EXPLAIN (GENERIC_PLAN)` for the index hint (rejected: privileges and locks); `events_waits_current` for MySQL's waits (rejected: off by default, and turning a consumer on is a write); asking for `SELECT` on `sys` (rejected: adds nothing); backfilling the new defaults to every existing service (rejected: alerts nobody asked for).
- Consequences: measured on the six Step 0 servers, the collector costs about 1.4 statements a second and 0.3–1.4 ms of database time a second per server, and 22 MB of memory. On MariaDB the waits by statement and "sent mostly by" need two `performance_schema` consumers that are off by default; the page names them. The index hint is a hint: it comes from blocks or rows examined per row returned and from full-scan counters, never from a plan.
- Amended in 1.2.1 (the live demo): when the longest running query is one blocked on a lock, it isn't a finding of its own; the lock finding, naming the holder, leads and the probable cause follows it. The long-query alert is unchanged.

## ADR-246: The live demo's guided tour: demo mode only, live data only (1.3.0)

- Date: 2026-11-28 · Status: superseded by ADR-271 (2026-12-07; was accepted: owner's brief for 1.3.0, with the guided demo's five designs in the notes repository; extends ADR-122, ADR-130 and ADR-226)
- Context: of the live demo's visitors in the 14 days before 1.3.0, 92 % left from the first page and 88 % never opened a page past the landing one (4 requests, a median of 3 seconds). The demo had failures with a clear cause on both sides, but nothing showed a newcomer where to look. The brief asked for a 30-second tour of one live incident: the problem, why, the proof, and how to get it on your own systems.
- Decision:
  - **Demo mode only.** The tour is a lazy chunk (`web/src/tour/`), loaded by the app shell only when `/setup` says demo mode; outside it no tour code, request or markup exists, and its two routes answer 404 (`GET /demo/tour`, `GET /demo/tour/event/:name[/:detail]`). Self-hosted and Cloud never see it. No tour library: a spotlight, a card and a bottom sheet on phones, built on the existing pages and tokens.
  - **Live data only.** The tour lights what the real pages show for a real, open alert: the problem's row on All clusters and fleets, the alert page's probable cause, its chart and What changed. Nothing is recorded, seeded or faked for it; the only fixed words are the cards' own (i18n). A step whose page lacks what a design spotlights uses what the page has; no panel exists only for the tour.
  - **How the story is chosen.** The demo's seed lists the stories in order (`demoTour.stories`: a side, rule keys or names, labels, and whether it is a fallback). For the visitor's side, the tour tells the first story whose alert is open with a Likely cause; failing that, the first open fallback, a failure that never heals (the Kubernetes demo's crash-looping importer; on the server, `invoices.service`, which fails after each hourly release). It is chosen once per run and kept even if the alert resolves midway. "Or see another one" offers only the seed's `another` stories that are open, never the one just told. With nothing open on a side, that side isn't offered.
  - **When it opens.** On a visitor's first visit (a `localStorage` flag, read and written in `try`), on `?tour=k8s` or `?tour=servers` (straight to step 1; the demo's entry and the landing rule carry the query on), and from the banner's "Replay the 30-second tour". `?tour=off` never opens it. Esc and Skip close it; nothing advances by itself; reduced motion is respected.
  - **What is measured.** One request per moment, answered 204 and never cached: shown, started (k8s or servers), each step, finished, skipped (at which step), Cloud, Install, another (which story), replayed. The demo's access log already carries every request to its analytics, without the query string, so the moment is in the path. The analytics count visits that reach each moment, per day and per side, beside the baseline above. Nothing about the visitor is added: the same visit record as before.
- Alternatives: a tour library (rejected: a dependency for a spotlight and a card); a recorded or scripted incident (rejected: the demo's point is that it is live); asking the visitor what they run before anything else (kept as the welcome card's question, skipped by a side's link); a client analytics script (rejected: the demo loads none, ADR-130).
- Consequences: the tour depends on the demo's scripted failures: if a side has nothing open the welcome card offers only the other. The server demo gained a failure that never heals for it. The cards' words are in the shared English bundle (about 4 KB), so the main chunk is slightly larger even outside demo mode; the tour's code is not.
- Amended in 1.3.1 (the live demo): on a phone the proof step lights the chart alone, the one its words name; with What changed rows above it, the sheet hid the chart. A desktop still lights both.

## ADR-247: MongoDB and Redis, much deeper: what is collected (1.4)

- Date: 2026-11-28 · Status: accepted (owner's brief for 1.4, with the designs of the MongoDB and Redis Overviews in the notes repository; extends ADR-131, ADR-164 and ADR-245)
- Context: the MongoDB and Redis pages showed counters, slow operations, members and the biggest key prefixes; they didn't say what the server waits on, which operation or command is responsible, which service sends it, or what changed. The brief asked for 22 kinds of data under hard limits (read-only, never reading data, least privilege, bounded cost and cardinality, managed services working). Step 0 measured what MongoDB 6.0, 7.0 and an 8.0 replica set give a `clusterMonitor` user, and what Redis 6.2, 7.2 and 8 (with a replica, a Sentinel and a cluster) and Valkey 8 (with streams) give an ACL user limited to named commands (the table is in the notes repository, `phases/mongo-redis-data.md`).
- Decision:
  - **MongoDB becomes 1.2's third database engine** (`db-deep.ts`), so the waits, statements, "sent mostly by", the missing-index hint, scoped alerts and the capacity panel are the same code. Its unit is the **operation shape**: collection, operation and filter with every value replaced by `?`, named by a hash of the three computed in the agent.
  - **MongoDB:** `$currentOp` sampled every 15 s, by state (running, a lock, a ticket on 8.0, flow control, other), by shape and by client (driver monitors, the oplog's readers and system namespaces left out); shape counters (calls, time, documents and keys examined, returned) from `$queryStats` where the server keeps it, otherwise from the slow log, for the top 50 by time; open transactions, idle cursors that never time out, index builds; each member's heartbeat, priority and votes, elections (from the primary's election date, with its reason), rollbacks (`rbid`), flow control; eviction by application threads and checkpoint time per version; page faults, cursors, rejected connections; the feature compatibility version, the transaction lifetime limit, access control off; per collection size, data, documents, average document, reusable space, and indexes unused on every member, redundant prefixes and their sizes. The catalog (databases, collections, indexes) is read every 10 minutes and re-sent between (it was read every heavy scrape).
  - **Redis and Valkey:** the key sampler (ADR-248's bounds) with each prefix's memory, keys, share with a TTL and dominant type, and the largest keys (by name only with the service's new `key_names` switch); commands' calls, time, failures and latency percentiles (7.0+); the main thread's CPU from Redis's own counter; persistence (save duration, fork, copy-on-write, AOF size, rewrites, delayed fsyncs); the backlog and the write rate; `CLIENT LIST` per address with the fullest output buffer against its class's limit; streams' groups, lag (7.0+), pending, oldest pending, and consumers with when each last read; a Sentinel's masters from its `INFO`; a cluster's state, slots and shards (7.0+); latency events; settings read by name; transparent huge pages and overcommit on servers.
  - **Tabs.** MongoDB: Overview, Operations, Waits, Clients, Replica set, Collections, Cache and storage, Alerts; pages for one shape and one collection. Redis: Overview, Memory, Commands, Clients, Streams (only when the sampler found streams, a tab's new `onlyWhen`), Persistence, Replication, Alerts; pages for one prefix, one command and one stream group (the new `item` link, `/applications/:id/items/:tab/:item`). Each Overview follows its design: the finding with the cause first, the flow, six tiles, two charts, eight health checks beside the table that matters.
  - **Findings with the cause first**: collection scans on a collection, sent by a client, filling the cache; what fills the memory (a prefix mostly without a TTL, while keys are evicted); the main thread saturated, with the costliest command and its sender; a stream group with no consumer reading; the next save that may not fit; and the settings that hurt. Probable cause follows the sender of scans, the sender of the costly command and a stream group's lost consumer to their workload or container.
  - **Seven new defaults**: a MongoDB member down or over 60 s behind (critical), application threads evicting for 5 minutes, collection scans above 100 a minute; Redis evicting where it evicted none the day before, the main thread saturated for 5 minutes (critical), a stream group with lag and no consumer (critical), a client near its output-buffer limit. The MongoDB oplog default becomes 12 hours for new services. Older services are offered them on their Alerts tab (ADR-245).
  - **A command the server lacks** (a managed service: MongoDB's CommandNotFound, Redis's unknown command) is reported as "unsupported" on the panel it fills and said so ("not available on this server"), never as a missing privilege.
- Alternatives: a separate MongoDB statement machinery (rejected: the brief says reuse 1.2's); reading `system.profile` when the profiler is on (rejected: at level 1 the slow log has the same operations, and its records carry literal values); counting shapes only from `$queryStats` (rejected: off on self-hosted servers by default, ADR-249).
- Consequences: measured on the Step 0 instances, the collector sends about 0.6 commands a second to each MongoDB member (at most 1 ms of server time a second, round trips included) and, with the sampler at its cap, about 100 short calls and 0.12–0.21 ms of Redis time a second; 12 MB of memory for eight services. On a self-hosted MongoDB the shapes come from the slow log (over `slowms`) and the sample; the page says which source is in use.

## ADR-248: MongoDB and Redis: what is never read, and the bounds (1.4)

- Date: 2026-11-28 · Status: accepted (owner's brief for 1.4; extends ADR-138 and ADR-245)
- Decision:
  - **MongoDB:** never `find` or `aggregate` on a user's collection (the oplog's first and last timestamps, as before, are the only documents read), never a profiler level change, index build, `compact` or `killOp`. Operations in `$currentOp` and the log carry literal values; the agent reduces each to its shape before anything is stored or sent, and keeps the shape's text only with query text on. Every command has a 2-second limit.
  - **Redis and Valkey:** never `GET` or another read of a value, never `MONITOR`, `KEYS` or `XINFO STREAM` (which returns entries), never `CONFIG SET`, `CLIENT KILL`, `FLUSH` or `DEBUG`. `CONFIG GET` asks only for named settings, never a pattern that could match `requirepass` or `masterauth`. The generated ACL names each command and only the reading subcommands of `SLOWLOG` and `LATENCY` (their `RESET` writes). Only prefixes and sizes leave the agent; a key's full name only with `key_names` on, and a stream's name, as a queue's.
  - **The key sampler's bounds:** `SCAN` with `COUNT 100` and a 10 ms pause between calls; at most 20,000 names per 10 minutes per member, 1,000 per heavy scrape; `MEMORY USAGE` with Redis's default sampling (the old `SAMPLES 0` read every element); `TYPE`, `PTTL` and element counts pipelined; the pass stops when three calls in a row take four times as long as the median of its first three (and over 2 ms). A pass resumes where the last stopped, so every key is seen, a window at a time; until the first pass ends, the one in progress is shown. A new pass starts when the last has finished and the window's budget allows, spaced so its names spread over the window (1.4.1: a small instance is sampled every minute or two instead of once a window).
  - **Cardinality:** per-shape series for the top 50 shapes by time; per-prefix series for the top 30 prefixes, the rest summed as "other"; 50 clients; 20 streams of 10 groups of 20 consumers.
- Consequences: on a large instance streams may take several 10-minute windows to be found, and the prefix shares are a sample's. Names of streams and consumer groups are sent: they label the Streams tab, as queues label RabbitMQ's.

## ADR-249: MongoDB and Redis: what Step 0 dropped (1.4)

- Date: 2026-11-28 · Status: accepted (owner's brief for 1.4; Step 0's table in the notes repository)
- Decision, each because it can't be done honestly within ADR-248:
  - **Documents near MongoDB's 16 MB limit:** finding them means `$bsonSize` over every document.
  - **MongoDB disk latency:** MongoDB doesn't time its reads and the agent has no per-process I/O latency.
  - **MongoDB balancer state and chunk imbalance:** no sharded cluster was measured in Step 0; a `mongos` is detected and the page says what it covers.
  - **Ticket waits before MongoDB 8.0:** `$currentOp` has no queue there; they count as running.
  - **Who owns an idle cursor:** `$currentOp` gives its collection, not its client.
  - **"Written by" for a Redis prefix:** no source without `MONITOR`; `CLIENT LIST` shows each connection's last command, never its key, and keyspace notifications need `CONFIG SET`.
  - **`$queryStats` as the only shape source:** on self-hosted servers it is off unless `internalQueryStatsRateLimit` is set (a write), so it is used when it has rows.
- Consequences: the pages and docs list each under "Not available", with the closest thing WatchLog shows instead.

## ADR-250: A fast release: each architecture on its own runner, CI's verdict instead of a re-run, a dry run

- Date: 2026-11-29 · Status: accepted (owner's brief, 2026-11-29)
- Context: measured over v1.3.0–v1.4.2, the Release workflow took 7–9 minutes from tag to
  release, and CI on the release commit 21–33 minutes before it. The release's critical path
  was the web and backend images' arm64 halves under QEMU (`pnpm install`, `vue-tsc`, `vite`,
  `tsc` emulated; 5–8 minutes); CI's was the backend's test suite, run whole twice (with and
  without ee/), 17–29 minutes each. The Actions cache was at 13.3 GB of its 10 GB: each CI run
  uploaded about 3 GB of agent build layers (Go's module and build caches inside layers) that
  never hit, because `ARG COMMIT` sat above `go mod download`. The release never checked
  that CI had passed on the commit it shipped.
- Decision:
  - **Dockerfiles.** Work that is the same for every platform runs once, on the build machine
    (`--platform=$BUILDPLATFORM`): the web's static files, the backend's TypeScript (and
    ee/backend's), the agents' Go compile (already so). Only the backend's production
    dependencies install per target platform (the native modules, ADR-026), in their own
    stage whose inputs are manifests only. Version, commit and target platform enter after
    the dependency layers. Go's module and build caches and the pnpm store of the build stages
    are BuildKit cache mounts; the backend's `deps` stage keeps its store inside the step, so
    `node_modules` keeps pnpm's hard links and is file-for-file what it was. The backend image
    loses an unused second copy of `dist/` at `dist/dist` (8 MB). Checked by building every
    image with the old and new Dockerfiles at one commit, both platforms: the agents' and
    web's filesystems identical, binaries byte for byte; the backend's identical but for that
    copy and pnpm's timestamps.
  - **Release.** One job per architecture for the agents (`ubuntu-24.04`, `ubuntu-24.04-arm`,
    free for public repositories; the three images share one build) and for the backend;
    one job for the web (its runtime stage only copies files, so both platforms build
    without emulation). Each pushes by digest; a publish job joins the digests into the
    multi-platform image, checks both platforms and their provenance and SBOM, tags it
    `<version>` and `latest`, and signs all five with one cosign call (two at once collide on
    cosign's local cache), then pushes and signs the charts. Charts packaging, release notes
    and the server packages run beside the images. No QEMU anywhere.
  - **CI's verdict.** A `ci` job beside the builds runs `scripts/release/ci-green.sh`: CI
    passed on the tagged commit (or, past docs-only commits, on the last commit CI ran). While
    CI runs it waits (up to 45 minutes); CI failed, cancelled or never run fails it at once,
    saying why. Publishing needs it, so nothing is tagged, signed or released before CI has
    passed, and a tag pushed right after its commit (as 1.4.4 was, 48 s later) builds while
    CI runs. Nothing CI ran is run again in the release.
  - **Caches.** Scopes per image and architecture. CI writes `backend-amd64`,
    `backend-arm64` (now built and smoke-tested on an arm64 runner) and `web`, which are the
    builds the release reads. The release writes its own with `ignore-error`; a cache written
    by a tag is readable only by that tag's runs (a re-run), so the cache that serves a
    release is main's, and the release deletes its tag's caches (about 0.9 GB) once it has
    succeeded.
  - **cosign** through `.github/actions/cosign`: from the Actions cache (filled by runs on
    main, such as verify-release), else downloaded and verified by the installer, retried once.
  - **Dry run.** A tag `v0.0.0-dryrun.N` runs everything at that version: no `latest`, the CI
    check only reports, no GitHub release. verify-release checks it with `run-id` (the server
    assets from the run's artifact); "Release dry-run cleanup" deletes what it pushed, all or
    nothing per package, refusing any version that carries another tag.
  - **CI.** The backend's suite runs in four shards per edition ("Backend tests",
    "Backend tests without ee"), each a job with its own PostgreSQL, VictoriaMetrics and
    Mailpit, so each shard runs exactly as the whole suite did; the isolation suite isn't
    repeated in the ee shards. Every Node job uses `.github/actions/pnpm-install`. All jobs
    and checks remain.
- Measured (details in the notes repository): the release from tag to the release step, 7.0–9.1
  minutes before; 4.5 minutes cold after, 2.6 minutes for a re-run with its cache.
  verify-release passes against the dry run with every check it had plus provenance and
  SBOM; every binary of both platforms reports its version.
- Alternatives: everything on one amd64 runner with the arm64 native modules installed by
  pnpm for a foreign CPU (rejected: the owner asked for native runners, and an emulation-free
  arm64 smoke test is worth having); keeping Go's build cache in a layer so a release only
  relinks the agents (rejected: about 500 MB per platform per commit in a 10 GB cache, and
  the version is in the binary, so a release compiles anyway); failing at once while CI runs
  (rejected: releases are tagged right after their commit; waiting beside the builds costs
  nothing, and no session waits).
- Consequences: the required check "TypeScript (backend, web, packages)" no longer runs the
  backend's tests; they are in the "Backend tests" jobs, which branch protection doesn't list
  yet. The four joined indexes list their manifests per platform (amd64, its attestation,
  arm64, its attestation) instead of platforms first; the set is the same. A release tagged
  before CI finishes publishes when CI passes, so tag → published is CI's time plus about a
  minute.

## ADR-251: Nginx from its logs: metrics made on the machine, never log collection

- Date: 2026-11-29 · Status: accepted (1.5.0)
- Context: open-source Nginx exposes almost nothing about its traffic. stub_status has
  connection and request totals only; status codes, latency, sites, URLs, upstreams and their
  servers are in the access log, and the causes (an upstream refusing, timing out, a rate
  limit, worker_connections reached, a failed reload) in the error log. eBPF sees only plain
  HTTP's method and status line, nothing behind TLS, and no path (ADR-139). The owner asked
  for Nginx monitoring that needs no other tool (brief of 2026-11-29).
- Decision: **the agent reads both logs on the machine and turns them into metrics there.**
  Log lines never leave the machine and are never stored; only counters, sums, histograms and
  bounded top lists do. This is metrics from logs, not log collection: SPEC §2.5 ("no log
  management") stays as it is.
  - **Where the logs are read.** Servers: the files the configuration names, followed by the
    server agent (its `CAP_DAC_READ_SEARCH`, ADR-209, reads `www-data:adm 0640`); a
    container's stdout and stderr through Docker's json-file; a file inside a container
    through `/proc/<master>/root`. Kubernetes: the pod's stdout and stderr in
    `/var/log/pods`, read by the node agent (uid 0 with eBPF on; with eBPF off it runs as 65532
    and says it can't). `access_log off` and `syslog:` are said on the page, with what they hide
    and the line that fixes it.
  - **The configuration, servers only, read-only.** The agent reads `nginx.conf` and what its
    `include`s name to learn the log paths, `log_format`s, server names, upstreams, cache and
    limit zones, worker settings and certificate paths; it reads the public certificate files
    for their expiry. It never opens a file named by `ssl_certificate_key` or any other key or
    password directive, refuses a PEM whose block is a private key, never runs `nginx`,
    never reloads or signals it. **In Kubernetes the configuration isn't read**: inside a pod
    it usually comes from a ConfigMap, and the agent never reads ConfigMap data (SPEC §6.6).
    The format is recognised from the lines instead (combined and the image's `main`, the
    timing format WatchLog offers, JSON with Nginx's variable names, ingress-nginx's
    `upstreaminfo`), and a custom one is said on the page with the line that fixes it. That is
    the only difference between the two sides (ADR-124): sites from the configuration,
    certificates and open files per worker are servers-only; ingress-nginx keeps its own
    certificate metric and Ingress objects.
  - **What leaves the machine.** URLs reduced to patterns inside the agent: the query string
    is cut first; numbers, UUIDs, hashes, tokens, emails and dates become placeholders; a
    position under one prefix with more than 50 values becomes `{name}`; six segments at most.
    No cookie, header, body or user agent: a user agent becomes one of six classes (browser,
    mobile app, crawler with a name from a fixed list, script or library, monitoring, empty).
    The error log keeps a cause from a fixed list, the site, the upstream server's host:port and
    the limit zone; its request line, query and client are dropped where they're read.
  - **Client addresses are personal data.** The 50 busiest per site and hour, labelled with the
    hour; the worker deletes every hour older than 24 hours in both VictoriaMetrics tiers. The
    org chooses in Settings → General → Client addresses (Nginx): on (default), shortened to /24 and /48 in the agent, or
    off (none leaves the agent). The agent gets the choice in the heartbeat's answer, which
    becomes `200 {settings}` (old agents read only the status).
  - **Bounded.** Top 20 sites, 100 URL patterns, 20 upstreams, 50 upstream servers, 50
    clients per site, 300 error series; the rest is summed as `other`. Above 20,000 lines a
    second per instance the agent counts one line in k with weight k and says so
    (`watchlog_nginx_sampled_ratio`, shown on the Connection tab).
  - **Exact counts.** Samples carry their 15-second interval's end in log time (lines read late
    or replayed land at their own time; nothing is stamped ahead of the clock). Offsets and
    counters are saved together, so a restart neither loses nor repeats a line. The tailer
    follows rename, copytruncate (the copy is read from the old offset) and gzip rotation, also
    across a restart (a compressed sibling is found by its first bytes).
  - **Sources, in order.** ingress-nginx's own metrics stay first for what they cover
    (requests, 5xx, latency, upstreams, certificates); the log adds the rest. For other Nginx
    the log comes first and eBPF stays behind it (an Nginx whose logs aren't read keeps its
    eBPF numbers). The VTS module, the NGINX Plus API and Angie's API are detected from the
    configuration and named; their numbers aren't read (the log covers them; Plus can't be
    tested without a licence).
  - **The page.** Overview, Sites, URLs, Upstreams, Errors, Latency, Clients, Cache (only
    when there is one), Connections and workers, TLS, Alerts, Connection; a site, a URL
    pattern, an upstream (its servers side by side) and a client address at their own
    addresses; every tab filters by site. Default alerts: 5xx over 5 % (critical), an upstream
    with no server answering (critical), p95 over twice its usual for 10 minutes, dropped
    connections, a failed reload (critical), a certificate within 14 days, rate-limit
    rejections above the usual; per site, URL pattern and upstream from their pages.
- Alternatives: shipping log lines to the backend and parsing there (rejected: that is log
  collection, SPEC §2.5, and it would move personal data off the machine); asking users for
  the VTS module or NGINX Plus (rejected: a rebuild or a licence most people won't have);
  reading the configuration in Kubernetes through the container's filesystem (rejected:
  ConfigMap data); a syslog listener for `access_log syslog:` (rejected: a listening port on
  every server for one case; a file next to it does the same).
- Consequences: the node and server agents read files they didn't before; `--nginx-logs=false`
  (`WATCHLOG_NGINX_LOGS=false`) turns it off. A server's Nginx needs nothing from the user for
  counts, codes and URLs; latency, upstream timings and cache shares need variables in
  `log_format` (the Connection tab gives the line). Measured cost in the release's notes:
  see docs/site/integrations/nginx.md.

## ADR-252: The application page on one scroll, in its own style; Nginx first

- Date: 2026-12-01 · Status: accepted (1.6.0)
- Context: Nginx's page (1.5, ADR-251) had twelve tabs. What someone opens it for (is it
  answering, what broke, where) was spread over Overview, Sites, Upstreams and Errors; each
  switch reloaded the panels and lost the place, and a finding's cause sat two tabs from the
  numbers that showed it. Small bordered cards in a two-column grid gave every number the same
  weight, so the one that mattered didn't stand out.
- Decision:
  - **One scroll, no tab bar.** Header (site, range, Alerts, Setup) · a status hero (one
    sentence in plain words, the cause, "See what broke" and the workload behind it, four large
    numbers; the same panel, calm, when healthy) · one large chart · section pills that jump
    down and stick under the header, never switching the page · 01 where requests go · 02 URLs
    and 03 why it fails side by side · 04 everything else as summary cards that turn amber or
    red only with a finding (a critical one moves up beside the cause; Cache is left out
    without a cache).
  - **Drawers, not pages.** Every row, ribbon and card opens a drawer from the right (560 px;
    full screen on phones) with what the item page shows; the earlier tabs open as wide
    drawers with their panels, lists searchable and sortable. The drawer is in the address
    (`?open=upstream:checkout-api`, `?open=urls`), so it can be linked and reloaded; an old
    `?tab=` link opens the same drawer and the item pages keep their own addresses. Esc closes,
    ↑ and ↓ move to the next row, focus stays inside and returns where it was.
  - **The chart has views** (Status, Latency, Bandwidth, Connections for Nginx), kept in the
    address (`?view=`); each keeps the change markers as pills, a tooltip with each series and
    the total, and click a legend item to show it alone. **Dragging on it** (or Shift and the
    arrow keys, then Enter) chooses a period that every section and drawer follows: the
    backend reads `?from=&to=` as the window's end and length (at least 5 minutes, never past
    now or before the page's range).
  - **Where requests go needs the pairs.** The agent counts requests per (site, upstream) with
    class ok or 5xx (`watchlog_nginx_site_upstream_requests_total`; `upstream="-"` when Nginx
    answered itself). It stays within the caps it had: 20 sites and 20 upstreams (plus
    "other"), and only the pairs that occur; measured: no change in the parser's cost (2.8 µs a
    line, 21 allocations, before and after). Agents before 1.6 don't send it: the section shows
    both sides as lists and says why.
  - **Its own style, from tokens** (`--page-*` in tokens.css, dark and light): a darker page,
    borderless panels with a 1 px inner highlight, a white primary button (dark in light),
    green only for "open the workload that causes it". Shared components (`components/app-page/`:
    hero, chart with views, section header, pills, flow, state rows, causes, summary cards,
    drawer) and new panel kinds (`hero`, `chart`, `sankey`, `rows`, `causes`, `summaries`) so the
    other applications can move one by one; until then they keep their tabs (ADR-135).
  - **Nothing is lost.** The API, the panels of every tab and item page, the findings, the
    alerts and the MCP tools are unchanged; the page asks one more hidden tab (`page`). An Nginx
    whose logs aren't read (ingress-nginx's metrics or eBPF only) gets the same header and
    drawers with its Overview panels and findings.
- Alternatives: restyling the tabs (rejected: the switching and the lost place were the
  problem, not the colours); one long page with every tab's panels in order (rejected: twelve
  tabs of panels is too long to scan; the drawers keep them one click away); a page per item
  instead of drawers (rejected: leaving the page to look at a row is what the tabs did).
- Consequences: Nginx's page is the pilot; the other applications follow one at a time. The
  page asks one request for its sections and one per drawer. Screens under
  1024 px get 44 px targets; under 900 px the flow becomes two lists.

## ADR-253: Why Nginx's requests fail, from one source

- Date: 2026-12-02 · Status: accepted (1.6.1)
- Context: on the live demo, 1.6.0's "Why it fails" said 98 % of the failures were a backend
  answering too slowly, while the upstream's drawer said catalog.js answered 11 % of its requests
  with 5xx itself. Both read real data, from different places: the section read only the error
  log, which never sees a 502 a backend sends itself, and counted timeouts that Nginx had
  retried on another server (all 432 failed requests in that window were 502s; no 504). The
  hero's p95 (5 minutes, every request) and the chart's p95 line (2 minutes) also differed, and
  the hero's "since" could name an earlier bad release still inside the window.
- Decision:
  - **One source:** the access log's tries per upstream server and their outcome (an answer, a
    5xx the backend sent, a timeout, a failed connection, no live server), with the error log
    naming why a connection failed and adding Nginx's own refusals (limits, worker_connections,
    TLS handshakes, bodies too large, emerg). Shares are of every failure in the window, so the
    hero, "Why it fails" and the upstream's and URL's drawers show the same items with the same
    numbers. A timed-out try is marked as retried when Nginx answered fewer 504s than it timed
    out.
  - **Since when and why:** a failure dates from the start of its current episode (after three
    quiet minutes), and the hero names the change before it only when the change names the
    failing upstream, its backend or its server's port (or came within 5 minutes). Change events
    (`POST /api/v1/events`) about the server or a backend's workload are markers on the charts.
  - **One p95 window:** 5 minutes for the hero, the chart's lines and the upstreams; the hero's
    number is the chart's p95 line at its end. Latency is drawn on a scale that fits its data
    (logarithmic when it spans more than 30×), so the usual level isn't drawn at zero beside a
    spike.
- Consequences: the drawers start with the same causes as the page, with a link to the upstream.
  The 1.6.0 error-log-only causes are gone from the page (the Errors view keeps its table).

## ADR-254: An application page is one definition in a shared shell

- Date: 2026-12-02 · Status: accepted (1.7.0)
- Context: 1.6's one-scroll page (ADR-252) was written for Nginx: its component named Nginx's
  sections, items and words, and the shared English file held every application's words. Moving
  the other eight applications to the style meant either eight copies of that component or one
  shell that every application feeds, and three people (or agents) working on them at the same
  time would collide in the same files.
- Decision:
  - **A shared shell** (`web/src/components/app-page/AppPage.vue`) draws the header, the
    "Right now" hero, the chart and its views, the jump bar, the numbered sections, the drawers,
    the "All …" lists, Setup and "Every view". It knows no application.
  - **A definition per application** in its own folder: `web/src/apps/<type>/page.ts` (the
    sections in order, which may be a flow of two or three columns or two ranked lists, rows
    with up to three numbers each, causes, cards, or a component of the application's own; the
    jump bar; the item drawers' words, titles and bodies) and `en.json` (every word of the
    application, merged into the shared words; a word defined twice fails a test). Definitions
    and words are found by file. The backend keeps one registry line per application
    (`pages/index.ts`); its page sets `onePage: true`, and its data comes from the hidden tab
    `page` as in 1.6.
  - **The guide** `docs/dev/application-page.md` says how to define a page, its rules (one
    source per number, cause first, healthy things stay small, a drawer never shows a failing
    thing without its reason, nothing shown that the data can't support) and how a page is
    accepted; it lists the shared files that only a release's lead changes.
  - Four fixes found on Nginx's page go into the shell: every chart view has a value axis, the
    tooltip is as wide as its words, a card's number and words stay on one line (the words are
    cut, never the number), and Setup's code scrolls sideways.
- Alternatives: a copy of the Nginx component per application (rejected: eight copies of the
  same layout drift apart); one large configuration file for all applications (rejected: every
  change to one application touches a shared file).
- Consequences: Nginx's page is unchanged (its Playwright spec and screenshots before and after
  are the proof). Adding an application adds files under its name and one backend registry line.

## ADR-255: The other eight applications on one scroll, every old tab kept as a drawer (1.7.0)

- Date: 2026-12-02 · Status: accepted (1.7.0)
- Context: after Nginx (ADR-252) and the shared shell (ADR-254), PostgreSQL, MySQL, MongoDB,
  Redis, RabbitMQ, Kafka, Traefik, PHP-FPM and Nginx without its logs still had tabbed pages.
  Their tabs held what people use (a statement's page, a queue's page, a key prefix), so moving
  them could not drop anything, and three groups built them at the same time.
- Decision:
  - **Each application opens with "Right now"**: one sentence, its cause in words and the change
    it began after, four numbers, then a chart with the application's own views, then numbered
    sections (who uses what, the ranked lists worst first, why it is slow or fails, everything
    else). Every earlier tab is a drawer reached from "Every view" or from the row that names it;
    its address keeps working (`?tab=` opens the drawer).
  - **One source per number.** Where the hero, a row and the flow show the same quantity they
    read the same query over the same window (`increase(…[5m]) / 300` for rates), so the page
    never says 10/s in one place and 21/s in another. A cause has one time, the same in the hero,
    the section and the chart's pills.
  - **"Usually"** is shown only when nine tenths of the six hours before are covered: a short
    history made MySQL say "usually 1" beside 116 statements a second.
  - **Landing pictures are replays** of the public demo stories (`deploy/test/demo/<type>`),
    recorded once on kind or on a Server fleet and replayed into a throwaway instance so each
    moment is now; each recorded minute is played once.
  - Both sides (ADR-124, ADR-207): every page is checked on a Kubernetes cluster and on a Server
    fleet; the healthy pictures of the databases come from a Server fleet.
- Dropped (each said in the application's docs): Kafka's producer → topic ribbons (ADR-256),
  Traefik's middlewares by name (neither 2.11 nor 3.6 exports them), PHP-FPM's request URIs from
  the status page (a front controller leaves only `/index.php?query`: URLs come from Nginx's
  log) and its per-worker wait channel and open files (they need ptrace, which the node agent on
  Kubernetes does not have).
- Consequences: nine applications share one look; a page is accepted by its full-page pictures
  in both states, both themes, at 1440 and 390 px, and its Playwright spec.

## ADR-256: Kafka's producers are a ranked list, not ribbons into topics (1.7.0)

- Date: 2026-12-02 · Status: accepted (1.7.0)
- Context: the flow "producers → topics → consumer groups" needs to know which client writes to
  which topic. Kafka's admin API offers DescribeProducers, which sees only idempotent producers
  and gives no host: on Kafka 4.1 (KRaft) and 3.9 (KRaft and ZooKeeper) with `acks=1` it returned
  no rows.
- Decision: the flow draws topic → group ribbons only, in messages a second. Producers are a
  ranked list by the bytes they send to the brokers, from the agents' network flows (named by
  workload or container), as RabbitMQ's publishers are (ADR-243). The page says why.
- Alternatives: JMX per-client metrics (rejected: an agent inside the JVM, against ADR-166's
  "no JMX"); guessing a topic from bytes (rejected: a wrong ribbon is worse than none).
- Consequences: a producer that writes to two topics is one row; the topic's own "in" rate still
  comes from its end offsets.

## ADR-257: PHP-FPM's slow requests are classified on the machine, and need ptrace in a container (1.7.0)

- Date: 2026-12-02 · Status: accepted (1.7.0)
- Context: "why workers are busy" needs to know what a slow request waits on. PHP-FPM writes a
  stack to its slow log only when it can ptrace its workers; Docker and Kubernetes drop
  CAP_SYS_PTRACE, and PHP-FPM then logs `failed to ptrace(ATTACH)` and counts nothing.
- Decision: the collector reads `slowlog` on the machine and keeps only a class per entry
  (`query`, `execute`, `mysqli_*`, `pg_*` → database; `curl_*`, sockets → network; `sleep` →
  sleep; else PHP) and the script, never the stack or the arguments (0.6 µs a line). The Docker
  agent's documented capabilities (`docker run`, the Compose install, the demo) add SYS_PTRACE,
  DAC_READ_SEARCH and SYS_RESOURCE to BPF and PERFMON, so it can read workers that run as another
  user. Without ptrace the page says what to add.
- Consequences: on Kubernetes the slow log works when the pod grants SYS_PTRACE to PHP-FPM
  itself; per-worker wait channels stay out (ADR-255).

## ADR-258: The Applications list says each service's "Right now" (1.7.0)

- Date: 2026-12-02 · Status: accepted (1.7.0)
- Context: the list showed a health pill and the finding's reason ("Lock waits: 8 sessions"),
  while each page now opens with a sentence ("Writes are waiting on a lock."). The two read
  differently, and the hero's sentence needs the page's own data, not only the findings.
- Decision: `GET /applications/right-now` returns, for each connected one-page service, its
  hero's severity and sentence: the page's `page` tab computed as the page does, four services
  at a time, each shared for 15 s. The list loads it beside its rows (as the key numbers), so a
  slow store never holds the list back; a row shows its reason until its sentence is there, and
  a service that isn't connected keeps its reason. The list takes the one-page style (a panel of
  rows, the "Right now" column).
- Alternatives: the sentence from the finding's code alone (rejected: Redis's, RabbitMQ's and
  Kafka's heroes come from causes, not findings, so the list and the page would disagree).
- Consequences: opening the list costs one page computation per connected service every 15 s at
  most; a test checks the list's sentence equals the hero's.

## ADR-259: What the consistency pass changed in the shared shell (1.7.0)

- Date: 2026-12-02 · Status: accepted (1.7.0); amends ADR-254's card rule
- Context: the nine pages side by side, broken and healthy, showed the same thing said in
  different ways.
- Decision:
  - A card's words wrap to two lines and are cut only after that (ADR-254 cut them on one line:
    "dead-lettered in the last …" said nothing). The number still never wraps.
  - One of a thing reads in the singular everywhere ("1 queue", "1 restart"): every count
    passes its number to the plural form.
  - Rates read "a second" in hero labels, hero labels are lower case, every "Everything else"
    says "healthy things stay small", a calm hero says its rate under "Everything is answering."
  - A missing grant is said in the application's own words, never by a tab's name.
  - A setting's warning that the hero leaves out (Redis without a password) is said under a
    calm hero in amber, and on the list under the row's calm sentence: the list's health
    counts it, so the page and the row say why.
  - A flow node is at least as tall as its ribbons (a topic with no known rate drew its bands
    over the page); the right axis is as wide as its longest label.
- Consequences: `web/test/app-page-shell.test.ts` checks each rule.

## ADR-260: One request's metric queries enter the org's share a few at a time (1.7.3)

- Date: 2026-12-03 · Status: accepted (1.7.3); amends SR-9's as-built cap (Cloud slice 9d)
- Context: Cloud's cap on an org's concurrent VictoriaMetrics queries (8 running, 64 waiting,
  5 s each) counted every query of a request at once. 1.7's one-page MongoDB page asks for
  about 55 series in one go (and twice that while a plan change reads both tiers, ADR-181), so
  one load of it filled the org's queue by itself: every load answered 429 within
  milliseconds, the retry two seconds later met the first load's queries still queued, and the
  page said "Busy, retrying…" for good.
- Decision: a request sends at most 6 of its queries into the org's share at once; the rest
  wait in the request's own line, in order, with no limit of their own (the request's own
  time bounds them). The org's numbers don't change. Once one of a request's queries is
  refused, its waiting ones and any later ones are refused at once: the request answers 429
  anyway, and its retry finds the org's share free. The line is keyed by the request's org
  scope (db/org-context.ts); a query outside a request isn't counted, as before. Community
  still has no cap.
- Alternatives: a larger queue (rejected: the next, bigger page would fill it again, and it
  only lets one org hold more of the stores at once); fewer queries per page (worth doing, but
  a page's count would still decide whether it works in Cloud).
- Consequences: a page's queries take a few more round trips (55 at 6 at a time, a few tens of
  milliseconds each); one org's open page, list and overview fit in its share side by side.
  `backend/test/org-limits.test.ts` checks a request's peak in the share, the refusal of its
  waiting queries, and that an overview's fan-out no longer fills a small queue by itself.

## ADR-261: Every release has an entry in docs/releases/index.json, the site's changelog

- Date: 2026-12-04 · Status: accepted (ships with the next release)
- Context: watchlog.io gets a changelog (/changelog/, one page per feature release, an Atom
  feed). It needs, for every version, facts the release notes don't hold in a fixed shape: the
  date, whether it is a feature or a fix release, its area, one plain title and a short summary.
  The GitHub release text (`scripts/release/changelog.sh`: the note, then the commits) must not
  change.
- Decision: one file beside the notes, `docs/releases/index.json`, never read by changelog.sh's
  output. One entry per published release, newest first: `version`, `date` (the tag's, in UTC),
  `kind`, `categories` (one or two of Applications, Servers, Network, Cloud, Enterprise,
  Platform), `title`, `summary` (one or two sentences), `highlights` (up to three, feature
  releases only), and optionally `picture` (a name the site resolves) and `docs` (a
  `docs/site/` page). The first published release of a minor line is its feature release, the
  later ones its fixes: 1.7.0 was tagged but never published, so 1.7.1 is 1.7's feature
  release. Tags whose release never went out are listed under `unpublished` with the reason
  (0.1.0, 1.6.1 to 1.6.4, 1.7.0). Every word is taken from that version's own note.
- Alternatives: a block in each note that changelog.sh strips (rejected: the note is the release
  text, a parser in sed would be one more way to change it, and the site would read 70 files for
  a few fields); the GitHub API at the site's build (rejected: the site builds from a pinned
  commit, offline, and the API has no categories or summaries).
- Consequences: `scripts/release/releases-index.mjs check <version>` runs first in
  changelog.sh, so the release fails at once for a version without its entry (a dry run is
  exempt); `scripts/release/releases-index.test.mjs` in CI checks every field, that each note has
  an entry, the kinds, and each date against its tag. The site reads the file at its pinned
  commit.

## ADR-262: Cloud Free monitors 10 applications; applications and Your metrics are never billed

- Date: 2026-12-05 · Status: accepted
- Context: an application (§4.12: Redis, PostgreSQL, Nginx and the rest) costs the shared
  Cloud service a collector's scrapes, its series and its "Right now" queries, whatever node
  it runs on. Cloud Free capped clusters, nodes and users but not applications, so one free
  organization on five nodes could monitor dozens of databases. The pricing page says Pro
  bills nodes, servers and network devices and nothing else, and it should keep saying so.
- Decision: Cloud Free monitors **10 applications** in the whole organization, on every
  cluster and Server fleet together (Kubernetes workloads and Server services, process
  groups and containers alike). Pro, a Cloud Enterprise contract, Community and a licensed
  self-hosted install have no limit, and neither has the demo (a Community install). The
  number follows the plan (`applicationsLimit(plan)` in `entitlements/plans.ts`): no column, no
  migration. `POST /applications` over it answers `409` `plan-limit` with `limit:
"applications"`, `max: 10` and the path to Plan & billing; a service already monitored still
  answers "already monitored". What an organization already monitors stays, after a downgrade
  from Pro too: only a new one is refused, and stopping one makes room. `GET /plan` gains
  `limits.applications` (10 or null) and `usage.applications`. The Monitor dialog reads the
  plan when it opens and, at the cap, shows one notice and no access step, so no connection
  test starts. Why 10: on Free's five nodes that is two per node, enough for a small stack's
  databases, queues and web servers, and low enough that a free organization's collectors
  stay a small share of the service.
- Applications and Your metrics are never billed on their own. The cap is a cost guard, not a
  price: every text that names it says Pro has no limit and never bills applications. Your
  metrics keeps its series allowance (ADR-236): new series over it are refused, never
  charged. No series add-on is sold until someone asks: on Cloud Pro, with every series in
  use, the page offers "Need more series? Tell us", a mail to support with the numbers filled
  in, which also tells us whether anyone needs more. Cloud Free is told what Pro includes.
- Alternatives: count applications in the bill (rejected: a second unit makes the price
  harder to read, and §3.1 prices per node); a cap per cluster or per node (rejected: Free has
  one cluster anyway, and a per-node number would invite splitting services across nodes);
  stop the applications over the cap after a downgrade (rejected: nothing that works stops,
  as with nodes, ADR-177).
- Consequences: `backend/test/entitlements.test.ts` checks the 11th application on a Server
  fleet and on a Kubernetes cluster, "already monitored", removing one, Pro, the downgrade,
  and that Community and the demo have no plan to cap them. An organization that monitored
  more than 10 before this release keeps them all.

## ADR-263: Reminders by severity: a warning reminds once, then is quiet (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: every rule re-notified every 4 hours (`renotify_seconds = 14400`) whatever its
  severity. Over 14 days of production alerting one organization got 501 messages, 437 of them
  re-notifies of warnings that stayed open, unchanged, for days (the alert audit; numbers below).
  Nobody acted on any of them inside those 14 days.
- Decision: `alert_rules.reminder` is `repeat` (every `renotify_seconds`), `once` (one reminder
  `renotify_seconds` after firing, 86400 by default) or `never`. New warning rules start at
  `once`, critical ones at `repeat` every 4 hours. After its one reminder (or right after its
  first message on `never`) a warning is **quiet** (`alert_states.quiet_since`): listed on the
  Alerts page and in the weekly summary (ADR-264), no message of its own until it resolves (one
  message) or its severity rises (a new firing message of the new severity). An alert whose
  severity is critical never goes quiet: on a `once` rule it repeats every 4 hours while
  critical. A warning's first message waits 5 minutes after firing, and an alert that resolves
  sooner sends nothing (ADR-268). The upgrade migrates rules still at the old default (14400
  seconds: warning → `once`/86400, critical → `repeat`), maps 0 to `never`, and keeps any other
  value as `repeat` with its own interval; firing warnings of `once`/`never` rules that fired
  more than 24 hours before the upgrade are quiet at once, so the upgrade sends nothing. "Info"
  is not a severity WatchLog has; warning and critical are all there is.
- Alternatives: a longer interval for every severity (rejected: a critical alert must keep
  nagging); a daily digest instead of the reminder (rejected: the one reminder is what tells a
  person the thing is still there; the weekly summary is the backstop); per-channel settings
  (rejected: the rule is where people already set where an alert goes).
- Consequences: the release note says how to keep 4-hour reminders (Reminders: Every 4 hours,
  or `PATCH /alert-rules/:id` with `reminder: repeat`). Webhooks get the same payload and fewer
  `renotify` events.
- Replay (the audit's 14 days, 22 Nov to 6 Dec, through the 1.8.1 engine on a controlled clock,
  from the recorded alerts, unusual periods and Raw IP series; the engine started on 17 Nov for
  org A and 21 Nov for org B so alerts open at the window's start were open in the replay too):
  - **Org A: 4 messages where 501 went out.** Two weekly summaries (23 and 30 Nov) for the
    steady Raw IP alert (11 process groups, open all 14 days), which sent its first message and
    its one reminder before the window and was quiet after; one Raw IP alert on another network
    fired and resolved (2 messages, ADR-266). 0 reminders where there were 437. The renewal
    timer's failures send nothing as "Service failed" (ADR-268); with "Scheduled job failed"
    switched on (it is off in that org), still 4: its one alert sent its two messages before the
    window and waited in the summaries.
  - **Org B, as if it had one channel: 258 messages where the old engine would have sent about
    1,800** (408 firing, 416 resolved, 978 reminders, counted from its recorded alerts): 120
    firing, 129 resolved, 7 reminders, 2 summaries. What remains: "Unusual for this hour" 90
    (39 firing, 50 resolved, 1 reminder), container CPU throttling 70 (one container whose
    throttling came and went 35 times for more than 5 minutes), node disk usage 22, pod
    crash-looping 20, node CPU 14, new external destination 13, the rest 29.

## ADR-264: The weekly summary, Mondays 09:00 UTC, per people channel (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: a quiet alert (ADR-263) must not be forgotten.
- Decision: on Mondays at 09:00 UTC the alert worker writes one `summary` message per email,
  Telegram and Slack channel whose `weekly_summary` switch is on (on by default), only when the
  organization has at least one quiet alert open: the alerts still open, oldest first, with
  links (and "It's expected" where an expectation is possible); the alerts resolved that week; how
  many messages were sent. One per channel and ISO week (`summary:<org>:<week>`). Webhooks never
  get one: a machine has the events already. Critical alerts are never held for it.
- Time zone: WatchLog stores no organization time zone (users have a locale, nothing more), so
  the summary goes at 09:00 UTC for everyone and says so. A per-organization time zone is a later
  change.
- Consequences: the worker's task takes its clock as an argument; the tests run a Monday 09:00,
  a Monday with no quiet alert, a second run in the same week, and a channel switched off.

## ADR-265: One alert, one stream of messages (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: the audit found one Raw IP egress alert sending its own reminders while a "4 alerts"
  message covered the same rule and server. Messages were grouped only within one evaluation
  cycle, and each alert's reminder clock ran from its own last message, so alerts that fired in
  different minutes kept separate reminder streams forever.
- Decision: when one alert of a rule and cluster is due a reminder, the other firing, notified,
  non-quiet alerts of that rule and cluster under the same reminder policy that would be due
  within the same interval join that message, and their clocks restart with it. An alert is in a
  grouped message or has its own, never both.
- Consequences: reminders of one rule and place arrive together; tests cover alerts that fired
  in different cycles. In the replay (ADR-263) org A's reminders fell from 437 to 0 and org B's
  from about 978 to 7, so the streams it joins are rare once warnings remind once; it matters
  for critical alerts, which keep reminding.

## ADR-266: Raw IP egress: one alert per server or namespace, 25 minutes to fire, 1 to resolve (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: in the audit's 14 days Raw IP egress sent 403 of 501 messages. Eleven process groups
  on one server, all doing the same thing, each had their own alert per network and port. On one
  network they sat at 5–7 connections per 10 minutes against "more than 4" and fired 23 short
  alerts (7 to 52 minutes); on another they made 8–89 connections steadily for 18 days.
- Decision:
  - **Merge.** Sources that connect to the same public network and port are one alert per
    server on a Server fleet (a Compose project's or host's containers by their host) and per
    namespace on Kubernetes, with its members in the details: "11 process groups on web-01
    connect to 203.0.113.0/24:80 by IP address"; one member keeps the old title. A member joining
    or leaving sends nothing. The upgrade folds open per-source alerts into the merged one (the
    oldest kept, the rest resolved quietly), so it sends nothing.
  - **Fire and resolve levels from the recorded data.** Measured on the alert rows of the 14 days
    (the 30-day metric store keeps coarser samples than the rule reads: up to 10 connections there
    where the live store had 26, so its series could not be used for the 14 days), the 23 short
    alerts were 7 merged episodes of 11, 13, 19, 20, 21, 22 and 61 minutes. The smallest hold that
    leaves at most one is **25 minutes** (0, 5 and 10 minutes leave 7; 15 leaves 5; 20 leaves 3;
    25 leaves 1, the 61-minute episode). On the last 3 days of the live store (4,251 minutes,
    value 0–26), at no hold, resolving at 4 or 3 left 3 firings, at 2 left 2, and at **1** left 1:
    the lowest resolve level that holds an edge episode together; with the 25-minute hold every
    level from 0 to 4 leaves 1. The steady case (17 to 126 connections in every minute of those
    3 days) is above 4 throughout, so it still fires, 25 minutes after it starts. Defaults:
    `for_seconds = 1500`, `condition = {op: '>', value: 4, clear: 1}` (`clear` is a new optional
    resolve level for this rule). Rules still at the old default (for 0, value 4) move to it;
    edited rules keep theirs.
- Replay (ADR-263's 14 days, the 30-day store's series and the recorded alerts as the sources'
  counts): the network with 23 short alerts is **one alert** (36 minutes, 4 Dec: firing and
  resolved, 2 messages); the steady network is one alert open all 14 days that sent its first
  message and one reminder and is in the weekly summary. A hold of 25, 30 or 45 minutes leaves
  that one alert at every resolve level from 0 to 4; 60 minutes leaves none. The replay found the
  resolve level applied while the alert was still pending, so one spike followed by 25 minutes at
  2 fired four times; the resolve level now holds only a firing alert.
- Consequences: "Raw IP egress" judges each source on its own 10-minute count: a source is a
  member while its count is above the threshold, or above the resolve level once the alert is
  open. The merged alert shows the largest member's count and lists every member with its own.
  Members are not added up: a sum would keep open a network that many sources touch now and
  then, and would fire on eleven sources making one connection each.

## ADR-267: Expected covers raw addresses, for these sources, a server or namespace, or everything (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: ADR-186's expectations quiet only "New external destination". A raw network used on
  purpose (a messaging client that connects by address) kept Raw IP egress firing forever.
- Decision: an expectation for a CIDR and port also keeps Raw IP egress quiet. Its scope is one
  source (as before), **these sources** (`sources`, the merged alert's members), **a server or a
  namespace** (`scope`), or the whole fleet or cluster, with an optional reason (`comment`).
  Marked from an alert (`alertId`), it resolves that alert at once with no message, with
  `resolved_reason = 'expected'` and `resolved_by` the person; the alert's page says who and why.
  "Large upload to a new destination" still fires. The Expected tab of the Alerts page and the
  Egress page list the same expectations. A GET never changes anything: the "It's expected" link
  in a message opens the alert with the dialog open, after sign-in.
- Consequences: the tenancy isolation and token-scope walks cover the new fields; ADR-186's
  Recent changes entry is kept.

## ADR-268: A failure that goes on is one alert (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: one renewal job, a systemd timer's service failing twice a day, became 17 alerts: the
  unit leaves `failed` when its next run starts, so every run resolved "Service failed" and the
  failed run fired it again 1–4 minutes later. Another organization's "Unusual for this hour"
  fired 502 times in 14 days on 47 subjects, up to 8 times a day on one, and 61 alerts across
  that organization's rules resolved within 5 minutes of firing (at most 4 minutes, in fact).
- Decision:
  - **Jobs.** A unit started by a timer is a scheduled job. "Service failed" leaves it to
    "Scheduled job failed", which keeps one alert while runs keep failing, until one succeeds,
    titled "<job> keeps failing", with the count of failed runs and the last run. Cron on servers
    and CronJobs on Kubernetes the same. It stays a **warning** however many runs fail: until
    1.8.1 the default turned critical at 3 in a row, and a critical alert reminds every 4 hours
    for as long as it lasts, so a job failing twice a day for weeks would message 6 times a day.
    Replayed on the audited organization with the rule switched on, the old default sent one
    message every 4 hours from the third failed run; as a warning it sends its first message
    and one reminder. Rules still at the old default (`{op: '>', value: 0, critical: 2}`) move
    to `{op: '>', value: 0}`; a rule can still set a critical level.
  - Replay (ADR-263): "Unusual for this hour" in org B sends 90 messages where the old rule would
    have sent about 1,270. Of the alerts that lasted 5 minutes or less, the warnings send
    nothing; two critical "Agent not reporting" alerts still send at once, as critical alerts do.
  - **Unusual for this hour** opens once the value has been out of range for 25 minutes (the
    period's own 10 plus 15), and a subject and metric unusual again within 24 hours of its alert
    resolving reopens that alert with no message; its next resolve sends none either. Measured
    on the 14 days (as if the organization had one channel): 995 messages today; the 24-hour
    rejoin alone 156; with a hold of 10 minutes beyond the period 154, 15 minutes **142**, 20
    minutes 145, 30 minutes 142, 60 minutes 136. 15 minutes is the smallest that reaches the
    floor. For everyone; no organization's rules are touched.
  - **A warning's first message waits 5 minutes** after it fires; one that resolves before sends
    nothing, neither firing nor resolved. The 61 short alerts all resolved within 4 minutes;
    critical alerts send at once.
- Consequences: an alert's page still lists every warning that fired, even when it sent nothing.

## ADR-269: What people did with alerts, recorded and shown only where pages already say who (1.8.1)

- Date: 2026-12-06 · Status: accepted
- Context: the audit could not tell whether anyone read or acted on any alert: nothing recorded
  a message being opened, and a rule's edit kept only `updated_at`.
- Decision: `alert_activity` records, with who and when, a message's link opened by a signed-in
  member (every link carries the message's id; recorded once per person and message), an alert
  marked expected, a silence made, a rule changed or switched off. It is shown only as the Alerts
  page's **Opened from a message** tile and as "by whom" where pages already say it. No
  audit-log page: that stays an Enterprise item in SPEC. Row-Level Security like every tenant
  table (ADR-174).
- Consequences: the isolation walk covers the table; a GET from a message link records nothing
  by itself; the page posts the open once it is signed in.

## ADR-270: Alert defaults from the data: throttling resolves below 12 %, seven application rules are warnings (1.8.2)

- Date: 2026-12-06 · Status: accepted
- Context: replayed through the 1.8.1 engine on a controlled clock, the 14 days of the alert
  audit (ADR-263) still send organization B (a Kubernetes cluster, replayed as if it had one
  channel) 250 messages (258 in ADR-263's replay, which replayed throttling from its recorded
  alerts; here it is replayed from its recorded share minute by minute, so a resolve level can
  change it). By rule, before any change:

  | Rule                       | Messages | Firing | Resolved | Reminders | Other | Alerts | Subjects | Median firing→resolved (min) | Shortest (min) | Under 30 min |
  | -------------------------- | -------: | -----: | -------: | --------: | ----: | -----: | -------: | ---------------------------: | -------------: | -----------: |
  | anomaly.unusual            |       90 |     39 |       50 |         1 |     0 |     74 |       44 |                         1052 |              4 |            6 |
  | k8s.container.throttling   |       62 |     31 |       31 |         0 |     0 |     36 |        1 |                           25 |              4 |           20 |
  | node.disk.usage            |       22 |     10 |        9 |         3 |     0 |     14 |        8 |                          240 |              4 |            5 |
  | k8s.pod.crashloop          |       20 |      9 |       11 |         0 |     0 |     12 |        6 |                            8 |              8 |           11 |
  | node.cpu.high              |       14 |      7 |        7 |         0 |     0 |      7 |        4 |                           14 |             12 |            5 |
  | egress.new_destination     |       13 |      6 |        6 |         1 |     0 |      7 |        5 |                         1443 |           1442 |            0 |
  | agent.not_reporting        |        6 |      4 |        2 |         0 |     0 |      6 |        6 |                            7 |              4 |            6 |
  | k8s.deployment.unavailable |        6 |      3 |        3 |         0 |     0 |      5 |        5 |                           24 |              4 |            4 |
  | k8s.pod.pending            |        5 |      2 |        3 |         0 |     0 |     30 |       30 |                            6 |              4 |           30 |
  | egress.large_upload_new    |        4 |      2 |        1 |         1 |     0 |      2 |        2 |                          442 |            442 |            0 |
  | network.connections.failed |        4 |      2 |        2 |         0 |     0 |      5 |        5 |                            8 |              4 |            4 |
  | k8s.pvc.usage              |        2 |      1 |        0 |         1 |     0 |      2 |        1 |                            4 |              4 |            1 |
  | summary                    |        2 |      0 |        0 |         0 |     2 |      – |        – |                            – |              – |            – |

  The three rules that send the most, from their rows:
  - **Unusual for this hour** (90 messages; one firing and one resolve per alert, 44 subjects):
    not short (6 of 74 alerts under 30 minutes, median 17 hours from firing to resolved, the 24-hour
    rejoin folding a subject's returns) and not bunched: the 39 firing messages fall in 31
    groups more than an hour apart, 27 of them a single alert. The 25-minute hold, the exclusion while another alert fires on the subject
    and the rejoin (ADR-268) already absorb the many subjects that turn unusual together under
    load. A longer hold, measured from the periods, changes little (25 → 55 minutes: about
    10 % fewer). It stays as it is.
  - **Container CPU throttling** (62 messages, 36 alerts, one container):
    the share hovers at the threshold. Over the 14 days the container was throttled 25–35 % of
    the time for 19 % of the minutes and 20–25 % for 8 %; each dip below 25 % resolved the alert
    and the next rise fired it again 15 minutes later. Idle it sits at 5–10 %, almost never at
    10–15 %.
  - **Node disk usage** (22 messages, 8 disks): real trouble. Disks at 88–94 % for one to
    two and a half days; the returns are real (one disk fell to 79 % for five minutes when space
    was freed and filled back up). The warning's 5-minute hold (ADR-268) already drops its 1–4
    minute flips at exactly 85 %. It stays as it is.

- Decision:
  - **CPU throttling resolves below 12 %** (`condition.clear`, about half the 25 % threshold):
    a firing alert stays open while the share is above it; a pending one does not, so 12–25 %
    never opens an alert. Measured on the container's own minutes (fire after 15 minutes above
    25 %): resolve levels of 0.14, 0.13, 0.12 and 0.10 leave 5, 2, 0 and 0 alerts under 30
    minutes, and every alert of the old rule that lasted 30 minutes or more stays covered by one;
    0.12 is the highest that leaves none. Replayed: 62 → 7 messages,
    36 → 3 alerts (shortest 7 hours). The same level for Docker containers and a
    server's services (`docker.container.throttling`, `server.unit.throttling`): the same share
    and threshold; no server data in the audit. Any metric rule now honours a `clear` it is given.
  - **Seven application rules become warnings:** MySQL and PostgreSQL query running over 5
    minutes, MySQL and PostgreSQL session blocked over 1 minute, Kafka consumer group lost its
    members, RabbitMQ queue growing with no consumers, Redis stream group with lag and no
    consumer. No application rule fired in the 14 days, so no data is behind this: it is judged
    from what each rule measures. Each also fires on ordinary work (a backup or a nightly report
    runs a long query, a migration blocks sessions, a consumer on a schedule leaves its group,
    queue or stream without one between runs), and as critical alerts they reminded every 4
    hours for as long as that work went on. Thresholds and durations unchanged; the other
    application rules keep their severity.
  - **The upgrade** (migration `1798200000000_alert-defaults`) moves only rules still at the old
    default: for the seven, the same name, condition, duration, `critical`, `repeat` and 14,400
    seconds; for throttling, `{op: '>', value: 0.25}`, 15 minutes and warning. A rule a person
    edited keeps its own values. Nothing is sent: the open alerts of a moved rule become
    warnings in the same statement, so the engine sees no change of severity; one firing for
    more than 24 hours is quiet at once, a younger one gets its one reminder a day after its last
    message.
  - Organization B after the change: **195** messages in 14 days (250 before).
- Consequences: the rule drawer has no field for the resolve level; it keeps a rule's `clear`
  when the threshold is edited (it dropped it before, Raw IP's included). To make one of the
  seven critical again: its critical threshold in the drawer, or `PATCH` with
  `{"severity": "critical", "reminder": "repeat", "renotifySeconds": 14400}`. What B still gets:
  one firing and one resolve message per unusual value that lasts (most of it), its full disks,
  its crash-looping pods (critical, each episode 8–30 minutes over real restarts), and a few
  node CPU, new destination and deployment alerts; no rule sends short or repeated alerts in
  bulk any more.

## ADR-271: The guided tour goes: the demo's first page explains itself (1.9.0)

- Date: 2026-12-07 · Status: accepted (owner's brief for 1.9.0; supersedes ADR-246)
- Context: ADR-246 added a 30-second spotlight tour over the live demo's real pages because 92 %
  of visitors left from the first page, which said little to a newcomer. 1.9.0 rebuilds that
  first page, All clusters and fleets (ADR-272), around the same questions the tour answered:
  what is broken, why, the proof, and how to get it on your own systems. A tour over a page that
  already says those things in its own order is a second explanation of the first.
- Decision:
  - **Removed:** the tour's lazy chunk (`web/src/tour/`), the banner's "Replay the 30-second
    tour", the first-visit and `?tour=` openers, and both routes (`GET /demo/tour`,
    `GET /demo/tour/event/:name[/:detail]`, now 404). The demo banner keeps "Live demo", one
    sentence on what the visitor is looking at, and "Install yours in 5 minutes".
  - **The seed's `demoTour`** is still accepted and ignored, so an older seed loads (ADR-107); the
    live demo's seed no longer carries it.
  - **The funnel:** the demo's analytics count a tour moment only when its request is answered
    204, so an old tab's calls (404 now) stay out from the deploy on. The tour's history stays
    readable in the admin's demo view.
- What the funnel loses: the per-moment counts (shown, started per side, each step, finished,
  skipped at which step, another story, replayed) and the two clicks the tour's last card
  reported (Cloud, Install). After 1.9.0 the funnel has what it had before 1.3.0: visits, the
  pages each visit opened and in which order, refusals and MCP tool calls. Whether the new first
  page keeps visitors is read from the same measure ADR-246 used as its baseline: the share of
  visits that open a page past the first one.
- Consequences: no tour code or English strings in the bundle; the demo's scripted failures no
  longer need a "fallback" story, though they stay, since the page shows them.

## ADR-272: All clusters and fleets, rebuilt: one problem first, tiles, problems grouped by cause (1.9.0)

- Date: 2026-12-07 · Status: accepted (owner's brief and design for 1.9.0, `design/all-clusters/`
  in the notes; amends ADR-226)
- Context: the page of ADR-226 was a dashboard of counts, a table and lists; as the demo's first
  page it didn't say what to look at first. Its numbers also disagreed: the header counted
  clusters ("2 critical · 0 warning") while the rows counted alerts (4 and 16); "Certificates
  expiring: 0" sat beside an open "Nginx certificate expires within 14 days" alert (the count
  read only the certificate inventory); and two alerts with one cause (the two PostgreSQL alerts
  of one lock) were two rows, because the 30-minute merge joined only the same rule in different
  clusters.
- Decision:
  - **The page, top to bottom:** the demo banner (demo mode only); the title and 1 h / 6 h / 24 h;
    **Fix this first** (the most urgent problem: critical before warning, the newest within each;
    its probable-cause sentence, the chart of its first alert from `GET /alerts/:id/chart`, "Open
    the problem" and "Go to <subject>"; with nothing open, "Everything is running"); **Across
    everything** (nodes and servers reporting, applications with how many are down or degraded,
    problems critical and warning, "N alerts, grouped by cause into M problems"); **Your
    clusters and fleets** (one panel each: problem pills, CPU and memory, rows of tiles: Nodes or
    Servers, Applications, Workloads (Kubernetes) or Services (fleets: systemd services, process
    groups and containers, ADR-207), Jobs, Certificates, Wi-Fi (Pro's access points, only where there are some); each row its problems first, up to 6 healthy, then "N more, healthy" or
    "All workloads →"; an empty row isn't shown; clusters with problems first, and with more than
    4 the healthy ones fold into a line each); **Then these** (the next 5 problems, then "All N
    problems"); **What changed** (the 3 furthest-out changes of 24 hours, each with its usual
    range and now); the problem's **drawer** (its cause, its alerts, where to look, open and
    silence). The kind filter, the clusters table, the alerts-sent tile and housekeeping leave
    the page; their fields stay in the API.
  - **Problems, not alerts.** A problem is one or more firing, unsilenced alerts of the org with
    the same likely cause (rule, code and subject of the cause), the same alert rule, or the
    same application (its page writes one probable-cause sentence, "Right now", for all its
    alerts; its certificate is a thing apart), all inside one cluster or fleet (a cause's subject is local to its cluster; the work-out is
    for the first 20 groups, as the Overview's). The backend groups them once (`modules/all-clusters`), so the page,
    `GET /overview/all` and MCP's `get_all_clusters` count the same problems, and every count on
    the page (Across everything, the panels' pills, the tiles) derives from those groups. This
    replaces ADR-226's merge rule (the same rule on the same workload name in two clusters within
    30 minutes): the same fault in two clusters is two problems, one in each panel. Findings with no
    alert stay on each cluster's Overview, so "N alerts, grouped into M problems" adds up; their
    tiles show healthy on this page. The access points are read by the Enterprise module's table
    name (`network_devices`), only when it exists: the open backend imports nothing from it.
  - **Badges:** a neutral pill (surface, subtle border, normal text) with one stroke icon that
    carries the colour and the shape: octagon critical, triangle warning, circle-check healthy.
    No red, amber or green backgrounds, glows or coloured text on the page; the accent blue is
    kept for metrics and What changed. Applications show the product's own logos in the same
    pill.
  - **Certificates** count the inventory's and the applications' (Nginx's) certificates: an
    application's certificate alert is a certificate tile and counts as expiring.
  - **API:** additive. `problems[]` gain `alerts`, `subject`, `where`; the answer gains `totals`
    and `applications`; each cluster `tiles`; What changed's first three rows `points` when
    their series can be read.
  - **Editions** unchanged (ADR-226): Pro, Enterprise and the demo; Cloud Free and Community keep
    the upgrade card, now over the new page drawn from example data.
- Consequences: a cluster with hundreds of workloads still shows one row of at most its problems
  and 6 healthy tiles. The page reads two more tables (integrations, and the workloads among
  the stored objects it already read) and two VictoriaMetrics instant queries for the fleets'
  services and process groups, for the whole org at once.

## ADR-273: What changed, rebuilt to read: a verdict, what moved on one clock, every thing against usual (1.10.0)

- Date: 2026-12-07 · Status: accepted (the owner's approved design for 1.10.0; amends ADR-231's
  page, not its data)
- Context: the page of ADR-231 couldn't be read: a grid of squares (the live map), a chain of
  boxes (how it spread), a 0-to-N count chart, and the word "series" throughout. The scoring,
  the baselines, the episodes, the probable cause and the anomaly alert were right; the page
  around them wasn't.
- Decision:
  - **With an episode:** a verdict card (a neutral pill "N things are outside their usual
    range", the time, the stepper; one sentence about the first mover from fixed templates by
    metric kind, CPU, memory, p95, requests, errors and anything else, with one phrase for a
    linked change; a second sentence for the others with "X calls Y" only where the service map
    has calls; the cause box, "Likely cause" or "No clear cause" with how many checks ran);
    **What moved, and when** (one card replacing how it spread, what moved and the count chart:
    a shared clock from 30 minutes before the first move to now or 5 minutes after the end, one
    row per metric with its chart and band, the linked change as a line through every row and
    each row's other changes on its own thing only, 6 rows then "and N more"); **Why WatchLog
    thinks so** beside **Changed around then** (from 30 minutes before the first move to 5 after:
    the story brings the whole episode's changes, dozens on a busy cluster; 6 then "Show all");
    **Everything else is as usual** (counts by kind of thing, how many still learn, "Show them
    all").
  - **With none:** "As usual" with the last 7 days as a strip of marks; **Right now, against
    usual** (one row per thing, one gauge per metric: the usual range as a blue stretch, a dot
    for now, things outside first, 5 then all); **The last times something changed**; **On the
    cluster / On the servers** (the window's changes by kind, repeated ones collapsed).
  - **One metric, opened:** a drawer with its own URL parameter (`?metric=`): the sentence, now,
    usual range and how long outside, the chart, the likely cause, the open anomaly alert, how
    usual was learned.
  - **Colours mean one thing each:** blue the usual range (and the line while inside), amber
    anything outside (half strength near the edge), green as usual; pills neutral with a coloured
    icon; new tokens `--wc-*`. The UI says "metrics" and "things", never "series".
  - **The API adds only what the page lacked:** the story's `calls` (caller → callee between its
    rows, from the service map only; a shared node or server is no call), its open `alerts`, its
    sparklines on the shared clock; `marks` on GET /what-changed/recent (every episode of the 7
    days); GET /what-changed/series (one live metric's minutes, for a gauge's drawer). Around an
    alert the page reads the alert's window again as a range, so it tells the episode there too;
    the alert card's answer is unchanged.
  - Kept: the learning week, the upgrade page, the alert mode, the card on an alert's page, the
    minute refresh while visible, reduced motion, every deep link (`window`, `from`/`to`,
    `episode`, `focus`, `alert`). Removed: the live map, the chain, the count chart and the
    helpers only they used.
- Consequences: the page tells one episode in words first and keeps the evidence one card down;
  every number on it has one source in the anomaly module. The band in a row is the usual range
  at the hour the metric left it, drawn flat; once a row came back its value is the furthest it
  went ("at most", or "as low as" below its band). A drop to nothing says "to 0" or "fell to
  zero", never "÷999+"; a row that lasts while its value is back inside says "back in range",
  never "÷0". Kubernetes and Server fleets get every state, each in its own words (ADR-124,
  ADR-207).

## ADR-274: Connect by URL: OAuth 2.1 for the MCP server, so claude.ai and ChatGPT sign in (1.11.1)

- Date: 2026-12-08 · Status: accepted (amends ADR-127's authentication and ADR-130's demo
  endpoint; the token setups of both stay as they are)
- Context: the MCP server took only a personal API token in a header (ADR-127). Claude Code,
  Codex and Cursor can send one; claude.ai's custom connectors, Claude's Connectors Directory
  and ChatGPT's apps can't: they connect to a URL and sign in with OAuth, following the MCP
  authorization spec (2025-11-25: RFC 9728 resource metadata, RFC 8414 server metadata, PKCE,
  RFC 8707 resource indicators, client ID metadata documents or dynamic registration).
- Decision:
  - **WatchLog is its own authorization server.** The issuer is the public URL (else the
    request's own address); the resource is `<public URL>/mcp`. Both editions, every
    installation: no outside identity provider, nothing new to run.
  - **Resource server.** /mcp without a token answers 401 before the MCP SDK runs, with a
    `WWW-Authenticate` challenge naming `resource_metadata` (the URL below) and `scope="read"`
    (and `error="invalid_token"` for a refused one); never on a 200. The metadata is served at `/.well-known/oauth-protected-resource` and at `…/mcp`. An OAuth access token
    is taken from the header only, and only when it was issued for this resource; on the REST
    API it is refused ("for the MCP server only"), except the MCP tools' own in-process reads.
  - **An OAuth grant reads exactly what a read API token reads.** A grant is an `api_tokens` row
    of `kind` `oauth` (`wl_oag_` prefix, no hash of its own): the same allowlist (ADR-125), org
    scoping and Row-Level Security, demo redaction, 60 tool calls a minute and 300 requests a
    minute per grant, the `mcp_calls` log, last use, removal with the user or the membership,
    and deletion 30 days after it ended. It never gets the expiry email. Grants are counted
    apart from the 10-token limit: at most 20 live grants per user.
  - **Authorization server.** RFC 8414 metadata (code flow only, S256 only, `none`,
    `client_secret_post` and `client_secret_basic`, scopes `read` and `offline_access`,
    `client_id_metadata_document_supported`, revocation, `iss` in responses). Clients:
    - a **client ID metadata document**: an https URL with a path, fetched through the egress
      guard (5 s, 64 KB, no redirects, JSON), kept for its `Cache-Control` (1 h by default, at
      most a day, `no-store` refetched each time); `client_id` must equal the URL, 1 to 10
      redirect URIs, no client secret. ChatGPT's document (`private_key_jwt` with `none`) is a
      public client here;
    - **dynamic registration** (RFC 7591, JSON): public clients by default, 20 an hour per
      address; an app never used is deleted 30 days after it registered or was fetched.
  - **The authorization request.** Redirect URIs match exactly, except a loopback address with
    any port (RFC 8252). PKCE S256 is required; `state` comes back unchanged and `iss` (RFC 9207)
    is on every redirect; errors use RFC 6749's codes. Until the client and its redirect are
    known to be right, nothing is sent back to it: the page shows the problem.
  - **Tokens.** Opaque, stored as SHA-256: access tokens (`wl_oat_`) live 1 hour; a refresh
    token (`wl_ort_`, 90 days) only with `offline_access`, rotated on every use; a reused refresh
    token or code revokes the grant (RFC 9700). Codes (`wl_oac_`) live 60 seconds, once. The
    token endpoint takes form posts only and refuses repeated fields; revocation is RFC 7009.
    The per-address limits on registration and the token endpoint leave Anthropic's and
    OpenAI's published egress ranges alone (`WATCHLOG_MCP_OAUTH_EXEMPT_RANGES` adds more).
  - **Consent** (`/oauth/authorize`, the web app): a signed-in session is required (password,
    2FA, GitHub or Google in Cloud), and signing in comes back to the page by the safe `next`
    of SR-7. It shows the app's name as plain text (cleaned, 100 characters), how it is known
    (registered or described at its URL), where it returns, prominently, with a warning when
    an app returns only to this computer, one sentence about read access, the org picker in
    Cloud, and Allow and Deny. No logo: the Cloud CSP allows no remote images, and loading one
    would tell the app's host who opened the page; a monogram stands in.
  - **Connected apps** in Settings → API tokens: app, org, created, last used, MCP calls in 30
    days, Disconnect. "Add to Claude" (claude.ai's custom connector link with the /mcp URL) and
    short ChatGPT steps sit by the token reveal and the empty state.
  - **Configuration.** `WATCHLOG_MCP_OAUTH_ENABLED` (default on when MCP is on; Helm
    `mcp.oauth.enabled`), `WATCHLOG_OPENAI_APPS_CHALLENGE` (ChatGPT's domain check, served as
    text at `/.well-known/openai-apps-challenge`, 404 unset; Helm `mcp.openaiAppsChallenge`).
    The web image's Caddy forwards the well-known paths and `/oauth/token|register|revoke` to
    the backend; `/oauth/authorize` is the web app's page.
  - **The demo keeps ADR-130 exactly:** OAuth is off there (every well-known and `/oauth/*`
    path 404), and its public token is unchanged.
  - **Kubernetes and Servers alike (ADR-124, ADR-207):** sign-in is about the user, not a
    platform. A grant reads every cluster and fleet of its org, with every tool, for services,
    process groups and containers, as the token does; the tests read both with an OAuth token.
  - **Not done:** OpenID Connect (no ID tokens are issued, so no `openid-configuration`), JWT
    access tokens (opaque ones are revoked at once), scopes beyond `read`, DPoP.
- Consequences: claude.ai, the Connectors Directory and ChatGPT connect with the URL alone;
  existing `wl_pat_` tokens, header setups and the demo token work as before. Revoking a grant
  in Connected apps ends its tokens at once. A grant without `offline_access` signs in again
  every hour, which is the app's choice.
- **Amended at the release (2026-12-08).** It shipped in **1.11.1**: 1.11.0 was tagged, but a test
  still expected the egress tool's old wording, so its CI failed and nothing was published.
  Checking the tools against both directories' review rules changed three things:
  - **Server fleet in every tool.** The descriptions, answers and `list_clusters` said "Docker
    fleet" and documented `kind` as `docker`; they say Server fleet and `server`, as the answers
    have since 0.9 (ADR-207). A reviewer reads the descriptions as the product's.
  - **No upgrade pitch over MCP.** On Cloud Free, `get_what_changed` and `get_all_clusters` said
    an Owner or Admin "can upgrade". ChatGPT's app guidelines refuse promotion inside an app's
    answers, so they now say where an Owner or Admin sees the plan, and that the other tools work
    on Free; a test fails on "upgrade", "buy", "pricing" or a link in that answer.
  - **A running container's last exit.** The release e2e found that a container in a crash loop
    whose process runs a while (20 s) was never "keeps restarting": the agent sent `finished_at`
    only for stopped containers, and the restart-loop rule needs it. From 1.11.1 the agent sends
    the last run's end for running containers too (Docker keeps it; the zero time means never),
    and the containers list shows a last exit only once the container has stopped. Servers'
    agents need the update to get it.
  - **Not here:** the reviewers' account and its data are Cloud operations, outside this
    repository.

## ADR-275: What a reviewer saw: a client offered as a database, an alert at "0/s", a certificate in seconds (1.11.2)

- Date: 2026-12-08 · Status: accepted (amends ADR-132's and ADR-172's discovery, ADR-085's
  threshold values and ADR-164's MongoDB defaults)
- Context: the account set up for the MCP directories' reviewers showed three things on its
  first day, all on the demo's data, so any user could see them:
  - **"review-watchlog-agent-integrations cannot reach stock-sync."** The demo's `stock-sync` is
    a psql client on the `postgres:16-alpine` image. Discovery offered it as a PostgreSQL: the
    client check (ADR-172) needs eBPF flows showing it connect out and nothing connect in, and
    its one session had been opened before the agent started and stayed idle in its
    transaction, so there were none. Monitoring it tried the connection every 5 s for 15
    minutes, and the failed connections named WatchLog's own collector.
  - **"MongoDB application threads evicting from the cache" firing at "0/s".** The default was
    "above 0". MongoDB 8.0 counts the time application threads spend evicting, and a healthy
    server spends a few microseconds a second on it (measured on the demo: 12.87 s since its
    start, 15 µs a second at most), so the rule crossed 0 and the value was rounded to 0/s.
  - **"Nginx certificate expires within 14 days" at "509063.02 s".** Every metric in seconds was
    written in seconds, whatever its size: 5 minutes read "300 s", a certificate's expiry 5.9
    days as 509,063 s; the rule drawer typed them in milliseconds (14 days: 1,209,600,000).
- Decision:
  - **A client image must show it serves.** For the types whose images ship their command-line
    client (PostgreSQL, MySQL/MariaDB, MongoDB, Redis, RabbitMQ, Kafka), a pod is offered only
    with one of: a port of the type it declares; a Service in front of it, one that selects it
    (or whose endpoints are its workload's) on one of the type's ports, or a headless one with
    no ports (a StatefulSet's); a connection established to it on that port in the last day. A
    container on a Server fleet the same with a published port, where the cluster has eBPF
    flows; without any flows it is offered as before, because Compose databases rarely publish
    their port. A Service in front of a pod also counts as a port it listens on for the client
    check, so a replica that connects out to its primary stays a server. Nginx, Traefik and
    PHP-FPM are unchanged: nobody runs them as clients, and PHP-FPM often listens only inside
    its pod. Services installed on servers were already found from their listening sockets.
  - **MongoDB's eviction, two rules with real thresholds.** `mongodb.cache.app_eviction` is 8.0's
    share of time (a ratio: 0.05 is 50 ms a second), default above 5% for 5 minutes;
    `mongodb.cache.app_evicted_pages` is the pages a second before 8.0, default above 1 for 5
    minutes. One metric had mixed the two units under one threshold. The upgrade moves rules at
    the old default and gives every MongoDB with the rule the pages rule beside it (on or off
    as the first, same channels): the old rule covered pages too.
  - **Values read in their own unit, in one place** (`alerts/values.ts`, mirrored in the web's
    `formatValueIn`): durations as ms, s, min, h or days; a certificate's expiry (the Nginx and
    Traefik metrics and `cert.expires_in`) as "5.9 days left, expires 14 Dec", its threshold
    "14 days"; any value that isn't zero with two significant digits (0.000015/s), never 0. The
    stored summary, the title and why line, every channel, the API and MCP use it. The rule
    drawer types a duration in its own unit: days for an expiry, hours for an oplog window or a
    time to fill, minutes for long queries, blocked sessions and open transactions, seconds for
    replication lag, milliseconds for latencies.
  - **Kubernetes and Servers alike (ADR-124, ADR-207):** discovery for pods and for containers
    (services installed on servers already needed a listening socket); the MongoDB rules and the
    values on both, tested on each.
  - **Not done:** the failed-connections rule still counts WatchLog's own collector as a source.
    A collector that can't reach what it was told to monitor is a real failure; with clients no
    longer offered, it no longer comes from discovery.
- Consequences: a database with no declared port, no Service and no connection yet is offered
  once something connects to it. Open alerts of the eviction rule below the new threshold
  resolve at the next evaluation. Thresholds typed in the drawer for durations change unit, not
  value.

## ADR-276: WatchLog Cloud in Claude's connector directory

- Date: 2026-12-09 · Status: accepted (amends ADR-274's "Add to Claude" for WatchLog Cloud)
- Context: Anthropic approved and published WatchLog Cloud's MCP server in Claude's connector
  directory, at `https://claude.ai/directory/connectors/watchlog`. Claude's documentation says
  a published listing's slug is permanent, because it determines that address. The listing
  connects to `https://cloud.watchlog.io/mcp`, and a self-hosted WatchLog has its own address.
  ChatGPT's directory has no listing yet.
- Decision:
  - **The panel** (Settings → API tokens, Connected apps and the token just created): on WatchLog
    Cloud at `https://cloud.watchlog.io/mcp`, **Add to Claude** opens the directory listing. On
    any other address, it still opens Claude's custom connector form with that address filled
    in, as ADR-274 has it. That covers a self-hosted WatchLog and a Cloud instance elsewhere,
    such as a test one, because the listing would connect to production. ChatGPT keeps its
    developer-mode steps.
  - **The docs** (`docs/site/mcp.md`): for Claude on the web, desktop and mobile, the page
    leads with the directory listing for WatchLog Cloud. Connecting by address stays, for a
    self-hosted WatchLog. The README's MCP line links the listing.
  - **The site**: `/docs/mcp/` shows "Add to Claude" to the listing. Its "Add to ChatGPT" stays
    hidden until ChatGPT's listing exists (each button shows only once its address is set).
- Consequences: Cloud users connect without copying an address. The panel change ships in the
  next release; until then Cloud's button opens the custom connector form, which works too.

## ADR-277: The ChatGPT and Claude buttons: OpenAI's Blossom, a neutral icon for Claude

- Date: 2026-12-09 · Status: accepted (amends ADR-274's card and ADR-276's buttons)
- Context: People should recognise the "Add to Claude" and "Connect to ChatGPT" buttons at a
  glance, so the owner asked for each app's logo on them, under each owner's brand rules.
  - **OpenAI** ([openai.com/brand](https://openai.com/brand/)) offers its logos for use that
    relates directly to OpenAI's services. They must be used exactly as provided, with no
    recolouring, cropping or effects, never more prominent than your own marks, and with no
    suggestion that OpenAI endorses you.
  - **Anthropic** provides `claude-logo.svg` only on the page for Linked Billing's "Link your
    Claude organization" button. The Linked Billing Beta Terms let a customer use those marks
    "solely to enable Users to establish and manage Links". Anthropic's trademark guidelines
    allow its marks only "as specifically permitted by us and only in materials we approve
    beforehand". A connector button is neither. Claude's own docs suggest a "Connect to Claude"
    button for a directory listing, so the name may name the action.
- Decision:
  - **The panel** (Settings → API tokens): the card is now **Connect an AI app**, both as
    Connected apps' empty state and beside the list. It has two equal secondary buttons and
    the MCP address with Copy below them; on a phone the buttons stack at full width.
    - **Add to Claude**: a neutral chat icon (lucide `MessageSquare`), the words and an
      external-link icon. It keeps ADR-276's links: the directory listing on WatchLog Cloud,
      Claude's custom connector form anywhere else.
    - **Connect to ChatGPT**: OpenAI's Blossom, the words and an external-link icon. It opens
      the docs' ChatGPT steps (`https://watchlog.io/docs/mcp/#chatgpt`) until ChatGPT lists
      WatchLog; then WatchLog Cloud opens the listing (`CHATGPT_DIRECTORY_URL` in
      `web/src/lib/connect.ts`), and any other address keeps the steps, as with Claude.
    - The panel no longer lists ChatGPT's steps itself.
  - **The Blossom**: OpenAI's `OAI_OpenAI-Blossom_Black.svg` and `OAI_OpenAI-Blossom_White.svg`,
    byte for byte. Each file is served as it is (`?no-inline`), black on the light theme and
    white on the dark one, never recoloured. The file is uncropped, so its own clear space
    stays: a 28 px box shows a mark of about 14 px, smaller than WatchLog's 32 px logo. It is
    used only on controls that connect to ChatGPT. Both icons are decorative (`aria-hidden`,
    empty `alt`), and the words name the action.
  - **The site's `/docs/mcp/`**: the "Add to Claude" button gets the same neutral icon and an
    external-link icon. A row of app tabs (Claude, ChatGPT, Claude Code, Codex, Cursor) links
    to each app's section on the page, with the neutral icon on Claude and the Blossom on
    ChatGPT. The ChatGPT directory button is "Connect to ChatGPT" with the Blossom, and stays
    hidden until its listing address is set.
  - **TRADEMARKS.md** names the files' source and says that the marks belong to OpenAI and
    Anthropic, and why the Claude logo isn't shown.
- Consequences: The ChatGPT button is recognisable at once; the Claude button relies on its
  words. If Anthropic gives written permission, or publishes the logo for connectors, the
  Claude button can take Anthropic's file without other changes. The panel part ships in the
  next patch release.

## ADR-278: Probable cause, drawn as a chain of circles; the Problems page

- Date: 2026-12-11 · Status: accepted (amends ADR-148's panel, ADR-156's Needs-attention line
  and ADR-230's navigation)
- Context: The owner's redesign of the probable-cause panel, the Problems page and the
  landing page asks for one visual language: the sentence is the answer, and the evidence is a
  chain you can read at a glance. The panel had a chip, a numbered list and a closed "What we
  checked". There was no page listing every open problem with its cause: the overview shows
  six, and MCP's `get_problems` had no screen of its own.
- Decision:
  - **The panel** (`CausePanel`, `CauseChain`, `CauseCheckStrip`): the sentence is the headline,
    large and bold, with no box. The chain is a row of circles joined by lines, the symptom
    first and where it starts last. Each circle holds one lucide icon for the kind of thing it
    is (a failing connection, a workload or container, a node or host, a change, a memory or
    CPU limit, a release, an application, a DNS lookup, and so on; `lib/cause-chain.ts` maps
    step codes and object kinds), never a bare number or word. Under each: the name in mono,
    the fact, the time and "Open …". The symptom takes the alert's tint, the steps between are
    dashed neutral, and where it starts is solid info with "Where it starts". A failing
    connection's line is dashed critical with a small ✕, and the line into the root ends in
    info. Possible causes are dashed warning circles side by side as equals. No clear cause is
    the symptom and a neutral "N checks" circle. "Was likely" is the same row toned down.
    Beside a likely cause, weaker ones are one quiet "Also possible" line each (the designs
    leave them out; the data stays).
  - **What we checked** is always in view: a strip of small round status icons with short
    labels (explains: info; a lead: warning; fine: ok; couldn't run or doesn't apply: neutral).
    "Show what each found" opens the full list. It is open at first when no cause is clear.
  - **Layout:** container queries, not the viewport, because the panel also sits in narrow
    drawers. Below a 42 rem container the chain runs down the page, each circle with its words
    beside it; nothing scrolls sideways at 320 px. `compact` (the service map's edge panel)
    stays the sentence and a short numbered list. Existing tokens and classes only: no new
    backgrounds, gradients, glows or shadows, dark and light alike.
  - **The alert page:** the alert's chart moves into the panel's card, under the chain, with
    the cause's markers. The separate chart card goes for alerts with a cause panel. The
    header gets "Copy as text" and "Ask your AI", which shows the MCP call (`explain_alert` or
    `explain_problem`). The timeline and the old Ask section stay, quieter: no card, one line
    with the call. Silence stays in the page header, where it already was. With no clear cause
    on a pod or a container, "Open its logs" goes to the page's logs (`#logs` scrolls to them).
  - **Words:** the footer says "Fixed rules over data WatchLog already collects. The same facts
    give the same answer." "No AI" leaves every product string and the docs. The cause phrase
    in the sentence is not highlighted: the headline templates are plain strings shared with
    the notifications (ADR-157), and marking a phrase would mean rewording all of them. The
    two "We checked N things" templates get a singular form.
  - **Server fleets:** a service's or process group's "Why is it restarting?" card takes the
    same form: the sentence, the symptom circle joined to its cause (release, memory, a
    dependency, the CPU limit) or to the checks circle, and the five checks as a strip.
  - **The Problems page** (`/problems`): first under Investigate, with Alerts moved there from
    the end group right under it, as the design shows; Settings stays after the divider. The
    sidebar shows the open count, quiet and neutral, from `GET /problems?causes=0`: database
    reads and the few metric queries the problems need, no cause work, read again after 30 s.
    The page: "N things are broken. WatchLog knows why for M.", a thin three-part bar with a
    legend, then "Knows why", "Leads to check" and "No clear cause", each hidden when empty.
    A problem whose cause wasn't worked out in time goes with no clear cause. Each row: the
    small chain, the sentence (the row's link to the alert or the object), the title with its
    object and cluster, how long. A calm empty state. The overview's Needs attention uses the
    same small chain instead of the chips.
  - **`GET /problems?cluster=`** (not public, as the overview): the list the overview's
    `problems` gives, from the same reads (`overview/problems-input.ts`, shared by both
    routes so they can't drift), with the same causes (`causes.summaries`, the first 20
    within 2 s). Each problem gains `causeChain` (only with a likely cause), `causeHeadline`,
    `causeAbout` and `causeChecked`; a possible cause's `where` gains `kind`. All clusters'
    rows don't carry the four new fields. The overview couldn't serve the page: it is heavy
    (series, events, nodes) and had no chain.
- Consequences: one picture of a cause everywhere: the alert, the Problems page, Needs
  attention, the server card and the site. Tests pin the circles' tones, icons and line kinds
  rather than text. The demo counts `GET /problems` among its metric routes (its rate limit
  and cache).

## ADR-279: "Has this happened before?": 30 days of resolved causes (Pro)

- Date: 2026-12-11 · Status: accepted
- Context: The Problems page shows what is broken now. Whether a cause keeps coming back (the
  same container OOM-killed nine times this month) needs the causes of problems that are
  gone, which WatchLog didn't keep: `alert_states` holds an alert's likely cause only while
  its history lasts, and nothing groups them.
- Decision:
  - **Storage** (`ee/`, migration `cause_history`): one row per alert that resolved with a
    likely cause (`alert_states.cause->'likely'`), written once when it resolves and kept 30
    days whatever the alert retention is. Columns: the rule and code, the cause's facts, the
    headline, the subject and the name it names, when it started and resolved, and
    `cause_key`. A tenant table with Row-Level Security, cascading with its org and cluster.
  - **The writer** runs in the alert-worker (the ee `worker` hook): every 60 s it copies the
    alerts resolved since its last run (minus 10 minutes, so none is missed), in batches, and
    hourly drops rows older than 30 days. The first run fills the last 30 days. It writes in
    Cloud (every org, so a Free org that upgrades sees its month at once), on the demo, and
    self-hosted with a licence listing `pro`.
  - **Same cause:** `cause_key` = `<rule>|<the object the headline names>|<its target>`.
    Only likely causes count: possible ones are leads, not causes. Object problems that never
    became an alert aren't kept: they have no row that resolves.
  - **`GET /cause-history?cluster=`**: the causes that came back (two or more times in 30
    days), the most frequent first, at most 20, each with its count, its last time, every
    occurrence's start (at most 60) and whether one is open. Pro gets the list. Cloud Free
    gets `{access: "locked", days, recurring}`, only the count: no row, name or sentence
    leaves the server. Self-hosted without `pro` gets the licence gate's own answer (404 as if
    absent, 403 when the licence ended), and the page shows one quiet line.
  - **The section**, under the Problems page's groups: one row per recurring cause with its
    rule's icon in a circle, the name and the cause's line, "N times in the last 30 days ·
    last at …", and a 30-day line with a dot per time. Cloud Free: placeholder rows under a
    blur, a lock, "See which causes keep coming back", one line, the count, "Upgrade to Pro"
    (Plan & billing) and "Compare plans" (the pricing page). Community: "Which causes keep
    coming back is part of Pro."
- Consequences: a small table, one row per resolved alert with a cause, bounded by 30 days.
  The plans and the site's pricing list it under Pro. MCP has no tool for it yet.

## ADR-280: The cause of every firing alert is kept, not only of those that send a message

- Date: 2026-12-11 · Status: accepted
- Context: "Has this happened before?" (ADR-279) copies the likely cause kept with each
  resolved alert (`alert_states.cause`). That cause was worked out only just before a firing
  message went out (ADR-157). An alert whose rule has no channel, a quiet one or a silenced
  one never got one, so an org without channels, and the live demo (which sends nothing),
  had an empty history.
- Decision:
  - **The alert-worker keeps the cause of firing alerts that have none** (`keepCauses`, a
    task every 15 s): each one 30 s after it fires (so a message, when there is one, works it
    out first and says it), at most 20 a run across orgs, the newest first, with the same
    2 s budget and the same stored answer as a message's (`StoredCause`). The first answer
    kept stays. Alerts that fired more than 30 minutes ago keep none, so an upgrade doesn't
    work out old alerts. Nothing is sent.
  - **Only where the history is read:** Cloud, the demo, or a self-hosted install with a
    licence key; Community without one does no extra work.
  - The chart and the Compose file give `WATCHLOG_DEMO_MODE` to the alert-worker too (1.12.2),
    so the demo's worker writes its history.
- Consequences: one cause worked out per firing alert where it wasn't before, bounded by the
  run's cap; the resolve message of an alert that had no firing message still says nothing
  (it has no message). The history fills for every org, with or without channels.

## ADR-281: Keeping a cause without a message gets a 10 s budget

- Date: 2026-12-11 · Status: accepted
- Context: ADR-280's `keepCauses` asked with a message's 2 s budget for each org's batch. On
  its first runs, 3 of 6 alerts on Cloud and 3 of 5 on the live demo came back late, kept as
  "late" and never asked again, so their causes never reached the history.
- Decision: `keepCauses` asks with its own work-out, built with `KEEP_BUDGET_MS` (10 s). No
  message waits on it, and each worker task has its own timer, so delivery isn't held up. The
  answer cache (`CausesService`) is shared with the messages' work-out. Everything else in
  ADR-280 stands.
- Consequences: a batch of up to 20 alerts can take up to 10 s every 15 s in the alert-worker,
  in-process; messages keep their 2 s.

## ADR-282: Each release is announced on Telegram, from its note, by the Release workflow

- Date: 2026-12-13 · Status: accepted (owner's brief, 2026-12-13)
- Context: the project has a Telegram channel, and a release was announced there by hand or
  not at all. The text already exists: each release's note, `docs/releases/vX.Y.Z.md`. A
  release created with the workflow's own token starts no other workflow, so a separate
  workflow on `release: published` would never run.
- Decision:
  - **A `telegram` job in the Release workflow**, after the job that creates the GitHub
    release, with `contents: read` only. It never runs for a dry run or a tag with a `-`, and
    where nothing is configured (a fork) it says so and sends nothing. It can't fail the
    release: a post that doesn't go out is a warning annotation on a green run.
  - **`scripts/release/telegram-notify.mjs vX.Y.Z [--dry-run]`**, plain Node with no
    dependencies, writes the post from the note: the title and the first sentence under it as
    the summary; the first sentence of each **What's new** bullet (the fixes only when the
    release has no features), six at most, then "…and N more"; "Upgrade: pull the new images,
    no manual steps." unless the note's upgrade section starts with anything other than
    "Nothing to do" or "No manual steps", in which case the post points at that section.
    HTML with `&`, `<` and `>` escaped, under 900 characters, link previews off, one row of
    buttons: **View release**, and **⭐ Star on GitHub** unless `TELEGRAM_STAR_BUTTON` is
    `false`.
  - **The words stay the note's.** The script cuts; it doesn't rewrite. Only its own lines
    ("is out", "What we fixed", the upgrade line) are in the team's voice.
  - **Configuration is the repository's:** the secret `TELEGRAM_BOT_TOKEN`, the variables
    `TELEGRAM_CHAT_ID` (or a secret of that name) and `TELEGRAM_STAR_BUTTON`. None is in the
    repository; the script
    prints neither the token nor the chat, and an error carries Telegram's description only,
    never the request's address.
  - **429:** it waits the seconds Telegram names and tries again, three times at most; a wait
    over 60 s ends the attempt, since the post can be sent again.
  - **The "Telegram announcement" workflow** (`workflow_dispatch`: `tag`, and `dry_run`, on by
    default) previews or sends the post of any tag whose note is on `main`. The preview step
    gets no token.
- Consequences: a note's shape now decides a public post, so the release checklist
  (`docs/dev/releasing.md`) has the author read the dry run before the tag. Sending again
  posts a second message. `scripts/release/telegram-notify.test.mjs` runs in CI: it builds the
  post of every note in `docs/releases/` and checks escaping, the six-bullet limit, the star
  button, the 429 waits and that no error holds the token.

## ADR-283: Every release note starts with "In short", for users; it is the Telegram post

- Date: 2026-12-13 · Status: accepted (owner's brief, 2026-12-13); the `Not announced` line is
  amended by ADR-285
- Context: ADR-282's post for 1.12.4 said "No alert's cause comes back too late for the
  history." and listed a fix to our own tests. The notes are written for people who run
  WatchLog and want the detail; the channel's readers want what changed for them. A script
  can't tell a user's change from ours reliably, or reword one well.
- Decision:
  - **Every release note gets `## In short`** right under its title: one plain sentence on
    what the release means for a user, then 1 to 4 bullets of changes a user can see. Never
    tests, CI, refactors, internal tooling or dependency updates. The sections below keep the
    detail. Documented in `docs/dev/releasing.md` and the public CLAUDE.md.
  - **The post is the In short, whole:** its sentence as the summary, its bullets as the list,
    nothing else of the note quoted. The heading ("What's new" or "What we fixed") and the
    upgrade line still follow the rest of the note (ADR-282).
  - **`Not announced`,** a line of its own in In short, marks a release with nothing for users:
    the Release workflow's job and the "Telegram announcement" workflow send nothing and leave
    a notice.
  - **Older notes keep ADR-282's reading,** without the bullets about our own work: a test of a
    page, a backend or end-to-end test, CI's runs, a refactor, lint, dependency updates, the
    toolchain a binary builds with. Matched by phrase, so "tests the login before you save",
    the Test button and "events from CI" stay. They aren't backfilled.
  - **CI checks the convention** for every note from 1.12.4 on
    (`scripts/release/telegram-notify.test.mjs`): the section, one sentence, 1 to 4 bullets
    unless Not announced, none about our own work.
- Consequences: the note's In short also shows on the GitHub release and the site's changelog
  page, as the first section; that is where users read it too. A release commit without one
  fails CI, so the release can't go out without it (ADR-250). 1.12.4's note has one.

## ADR-284: The database is set by its parts, so any password works

- Date: 2026-12-13 · Status: accepted (owner's brief, 2026-12-13; 1.12.5)
- Context: the Compose kit spliced `WATCHLOG_DB_PASSWORD` into `DATABASE_URL` and gave
  PostgreSQL the same value as written. A `/`, `#` or `?` in it made the URL unreadable
  (`migration failed: Invalid URL`: the migrate step exits, so the dashboard never starts), and
  a `%25` decoded to another password (`password authentication failed`). The install guide said
  `openssl rand -base64 32`, which has a `/` or a `+` most of the time. The Helm chart built
  the URL the same way from `postgresql.password` (safe only while generated). `@`, `:`, `+`
  and spaces already worked; nothing can tell a `%` that decodes from one meant as written.
- Decision:
  - **The backend takes the database as parts:** `WATCHLOG_DB_HOST` (required), `WATCHLOG_DB_PORT`
    (5432), `WATCHLOG_DB_USER` (`watchlog`), `WATCHLOG_DB_PASSWORD`, `WATCHLOG_DB_NAME`
    (`watchlog`), the names the Compose kit already had for the password. They make a pg
    config object (`backend/src/db/connection.ts`): the password goes to PostgreSQL as written,
    never through a URL. Not `POSTGRES_*`: those are the PostgreSQL image's own names.
  - **With both, each part that is set wins** over that piece of `DATABASE_URL`; the URL's
    other settings (`sslmode`) stay. **`DATABASE_URL` alone** is passed to pg exactly as
    before, so an install that sets only it (its own PostgreSQL, the old `.env`) changes
    nothing (ADR-107).
  - **A `DATABASE_URL` (or `DATABASE_SYSTEM_URL`) that can't be read stops the start** with one
    line that names the variable, says the password must be URL-encoded there or set in
    `WATCHLOG_DB_PASSWORD`, and never prints the password or the URL. A login refused with a
    URL adds the same hint (the `%` case).
  - **Every process that connects uses it:** the API server (and its seed file), the alert and
    anomaly workers, the migrations (node-pg-migrate gets the config object), `watchlog`'s CLI
    and `rotate-secret-key`. `ee/` has no connection of its own. Developer scripts under
    `backend/scripts` keep taking a URL.
  - **Compose and Helm pass the parts,** not a URL: the password from `.env` or the chart's
    Secret goes into `WATCHLOG_DB_PASSWORD` unchanged. Cloud mode keeps its two URLs
    (`DATABASE_URL`, `DATABASE_SYSTEM_URL`, ADR-174); the parts apply to the request role there.
  - **Secrets are generated with `openssl rand -hex 32`** in the install guide, `.env.example`,
    the README and the backend's own hints. `WATCHLOG_SECRET_KEY` already accepted 64 hex
    characters.
  - **The PostgreSQL integration** needed no change: the agent gives the password to pgx as a
    field, never in its DSN. A test now logs in with `Ab/c#d?e%25f@g:h+i = 'q' \\ x`.
- Consequences: an upgrade needs nothing: an old `.env` has `WATCHLOG_DB_PASSWORD` already, and
  the new `compose.yaml` reads the same variable. A `compose.override.yaml` that pointed
  `DATABASE_URL` at another PostgreSQL now has its host replaced by the kit's parts; it must set
  `WATCHLOG_DB_HOST` (and the others) instead. Nothing documented that. CI's backend image job
  starts the Compose kit with `Ab/c#d?e%25f@g:h+i` and waits for `/api/v1/health`
  (`deploy/test/acceptance/compose-password.sh`), and checks the old spliced URL gives the
  one-line error.

## ADR-285: A release is kept off Telegram by a comment, not a visible line

- Date: 2026-12-13 · Status: accepted (owner's brief, 2026-12-13); amends ADR-283's `Not announced`
- Context: ADR-283's `Not announced` line showed on the GitHub release and on the site's
  changelog, where it means nothing to a reader.
- Decision: the marker is the comment `<!-- telegram: skip -->` in `## In short` (spacing and
  case are free). `scripts/release/telegram-notify.mjs` reads it before it drops a note's other
  comments; `changelog.sh` and the site already drop comment lines, so no reader sees it.
  It counts only inside In short: anywhere else, CI's check says where it goes. The visible
  line no longer skips the post, and the check names the comment when a note still has it. No
  note used the old line.
- Consequences: same behaviour, invisible. `docs/dev/releasing.md`, the public CLAUDE.md and
  the release workflow's comment say so.
