# SPDX-License-Identifier: AGPL-3.0-only
# Build context: agent/
# Runtime images are `scratch` (ADR-020): static binary, CA certificates and a
# nonroot passwd entry only, so no base image needs to be pulled at runtime.
# Four images from one build (ADR-048, ADR-131, ADR-290): `--target cluster-agent` for the
# cluster-agent, `--target integrations` for the integrations collector, `--target prober` for
# WatchLog Cloud's uptime prober; the default (last) target is the node/Docker agent.

# Enterprise packages (ee/collector, ADR-232): the release passes `--build-context ee=ee`, and
# the integrations collector is built with them and the `ee` tag. Without it this empty stage
# stands in, and every binary is the core's alone (as with ee/ deleted). BuildKit may reuse the
# copied ee/ layer of a build with the context for one without it on the same builder: build
# the core-only image there with --no-cache.
FROM scratch AS ee

FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
# Module proxy; unset keeps Go's default. Where proxy.golang.org is blocked:
#   --build-arg GOPROXY=https://goproxy.io,direct
ARG GOPROXY
# Go's module and build caches are BuildKit cache mounts: kept by the builder between builds,
# never part of a layer (the layers stay small enough for CI's cache). Nothing above this
# line depends on the version, the commit or the target platform, so a version bump alone
# leaves the module download cached.
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
COPY --from=ee / /ee/
# With ee/collector, a go.work joins it to this module for the collector's build only.
RUN if [ -f /ee/collector/go.mod ]; then printf 'go 1.27\n\nuse (\n\t./src\n\t./ee/collector\n)\n' > /go.work; fi
ARG TARGETOS TARGETARCH
ARG VERSION=dev
ARG COMMIT=unknown
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    for cmd in watchlog-agent watchlog-cluster-agent watchlog-integrations watchlog-prober; do \
      tags=; work=off; \
      if [ "$cmd" = watchlog-integrations ] && [ -f /go.work ]; then tags=ee; work=/go.work; fi; \
      GOWORK=$work CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -tags "$tags" \
      -ldflags "-s -w -X github.com/watchlog-light/watchlog/agent/internal/version.Version=${VERSION} -X github.com/watchlog-light/watchlog/agent/internal/version.Commit=${COMMIT}" \
      -o /out/$cmd ./cmd/$cmd || exit 1; \
    done \
 && echo 'nonroot:x:65532:65532:nonroot:/nonexistent:/sbin/nologin' > /out/passwd \
 && echo 'nonroot:x:65532:' > /out/group \
 && mkdir -p /out/data/buffer && chmod -R 0770 /out/data \
 && mkdir -p /out/integrations/buffer && chmod -R 0770 /out/integrations

FROM scratch AS cluster-agent
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/passwd /etc/passwd
COPY --from=build /out/group /etc/group
COPY --from=build /out/watchlog-cluster-agent /usr/local/bin/watchlog-cluster-agent
COPY --from=build --chown=65532:65532 /out/data /var/lib/watchlog-agent
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/watchlog-cluster-agent"]

# The integrations collector (ADR-131). Kubernetes runs it as 65532 with an emptyDir at
# /var/lib/watchlog-integrations; on Docker it runs with --user 0:0, every capability
# dropped and a tmpfs there, so it can read root-owned 0600 files in
# /etc/watchlog/secrets (ADR-134).
FROM scratch AS integrations
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/passwd /etc/passwd
COPY --from=build /out/group /etc/group
COPY --from=build /out/watchlog-integrations /usr/local/bin/watchlog-integrations
COPY --from=build --chown=65532:65532 /out/integrations /var/lib/watchlog-integrations
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/watchlog-integrations"]

# WatchLog Cloud's uptime prober (ADR-290): no state, no listener, no writable path. The Cloud
# kit runs it read-only on its own network with every capability dropped (ping uses an
# unprivileged ICMP socket, which needs net.ipv4.ping_group_range, not a capability).
FROM scratch AS prober
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/passwd /etc/passwd
COPY --from=build /out/group /etc/group
COPY --from=build /out/watchlog-prober /usr/local/bin/watchlog-prober
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/watchlog-prober"]

FROM scratch AS agent
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/passwd /etc/passwd
COPY --from=build /out/group /etc/group
COPY --from=build /out/watchlog-agent /usr/local/bin/watchlog-agent
# Owned by the agent user so a fresh named volume mounted here is writable (ADR-022).
COPY --from=build --chown=65532:65532 /out/data /var/lib/watchlog-agent
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/watchlog-agent"]
