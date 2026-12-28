# SPDX-License-Identifier: AGPL-3.0-only
# Build context: repository root.
# The static files are the same for every platform: they are built once, on the machine that
# builds (ADR-250), and the runtime image of each platform only copies them. The pnpm store
# is a BuildKit cache mount, never part of a layer.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY web/package.json web/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/api-types/package.json packages/api-types/
COPY packages/cause-words/package.json packages/cause-words/
COPY packages/security-words/package.json packages/security-words/
COPY packages/snippets/package.json packages/snippets/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --filter @watchlog/web...
COPY packages/design-tokens packages/design-tokens
COPY packages/api-types packages/api-types
COPY packages/cause-words packages/cause-words
COPY packages/security-words packages/security-words
COPY packages/snippets packages/snippets
COPY web web
# Enterprise pages (ee/web, ADR-232) when ee/ is in the build context; without it the pattern
# matches nothing and the dashboard is the core's alone.
COPY tsconfig.base.json ee* ee/
RUN pnpm --filter @watchlog/web build

FROM caddy:2-alpine
COPY web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/web/dist /srv
ENV XDG_CONFIG_HOME=/tmp/caddy/config XDG_DATA_HOME=/tmp/caddy/data
USER 65532:65532
EXPOSE 8080
