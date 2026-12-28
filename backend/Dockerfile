# SPDX-License-Identifier: AGPL-3.0-only
# Build context: repository root.
# RUNTIME_IMAGE is overridable for networks that cannot reach gcr.io (see Makefile).
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian12:nonroot

# Three stages (ADR-250): `build` compiles the TypeScript once, on the machine that builds
# (its output is the same JavaScript for every platform); `deps` installs the production
# dependencies for the target platform, the only per-architecture work (the native modules,
# ADR-026); the runtime image copies from both. In `build`, the pnpm store is a BuildKit
# cache mount, never part of a layer.

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY backend/package.json backend/
COPY packages/cause-words/package.json packages/cause-words/
COPY packages/email/package.json packages/email/
COPY packages/security-words/package.json packages/security-words/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter @watchlog/backend...
# The words the notifications share with the dashboard (ADR-157): plain JavaScript.
COPY packages/cause-words packages/cause-words
# The one email template (ADR-220): plain JavaScript.
COPY packages/email packages/email
# The Security checks and their words (SPEC §4.20): plain JavaScript.
COPY packages/security-words packages/security-words
COPY backend backend
# Enterprise modules (ee/backend, ADR-232) when ee/ is in the build context; the pattern
# matches nothing without it (tsconfig.base.json is there so the COPY has a source), and the
# image is the core's alone.
COPY tsconfig.base.json ee* ee/
# The server install script (ADR-209), served at /install.sh.
COPY deploy/linux/install.sh backend/assets/install.sh
# The design tokens the public status pages' stylesheet starts with (ADR-290).
COPY packages/design-tokens/tokens.css backend/assets/status/tokens.css
RUN pnpm --filter @watchlog/backend build \
 && mkdir -p /out/ee \
 && cp -r backend/dist /out/dist \
 && if [ -f ee/backend/tsconfig.json ]; then \
      backend/node_modules/.bin/tsc -p ee/backend/tsconfig.json \
      && cp -r ee/backend/dist /out/ee/backend && cp ee/LICENSE /out/ee/LICENSE \
      && if [ -d ee/backend/migrations ]; then cp -r ee/backend/migrations /out/ee/backend/migrations; fi; \
    fi
# `watchlog`, the command for operators (ADR-140: `watchlog admin reset-password`). The
# runtime has no shell, so it is a node script; its first line names node's path in the
# runtime image (distroless keeps it in /nodejs/bin).
ARG RUNTIME_IMAGE
RUN case "$RUNTIME_IMAGE" in *distroless*) node=/nodejs/bin/node ;; *) node=/usr/local/bin/node ;; esac \
 && printf '#!%s\nprocess.env.WATCHLOG_CLI = "1";\nimport("/app/dist/cli.js");\n' "$node" > /out/watchlog \
 && chmod 0755 /out/watchlog

# The production dependencies for the target platform: only manifests and the two plain
# JavaScript workspace packages, so a source change leaves this stage cached. The store stays
# inside this one RUN (deleted at its end), not on a cache mount: on one filesystem pnpm
# hard-links files that are the same in several packages, as the image always had.
FROM node:24-bookworm-slim AS deps
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY backend/package.json backend/
COPY packages/cause-words packages/cause-words
COPY packages/email packages/email
COPY packages/security-words packages/security-words
RUN pnpm --filter @watchlog/backend deploy --prod --frozen-lockfile /out \
 && rm -rf /root/.local/share/pnpm/store

FROM ${RUNTIME_IMAGE}
ARG VERSION=dev
WORKDIR /app
COPY --from=deps /out/package.json ./
COPY --from=deps /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
# ee/backend's modules beside dist/ (empty without ee/), found by dist/ee.js; their
# migrations in ee/backend/migrations, run by dist/migrate.js after the core's (ADR-233).
COPY --from=build /out/ee ./ee
COPY --from=build /repo/backend/migrations ./migrations
# The kubectl manifest Cloud serves at /install.yaml (scripts/render-install-manifest.sh).
COPY --from=build /repo/backend/assets ./assets
COPY --from=build /out/watchlog /usr/local/bin/watchlog
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4080 WATCHLOG_VERSION=${VERSION}
# `node` on PATH in both runtime images (distroless keeps it in /nodejs/bin), so the
# Compose healthcheck of the alert-worker can call it without a shell.
ENV PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin
# Default command serves the API; run `dist/migrate.js` as a one-shot container to migrate.
USER 65532:65532
EXPOSE 4080
CMD ["dist/server.js"]
