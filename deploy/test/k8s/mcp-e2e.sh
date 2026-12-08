#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The MCP server end to end with real clients (v0.2 slice 6, ADR-127): the SDK client in
# both protocol generations, Claude Desktop's path (`npx mcp-remote` over stdio), Claude
# Code (`claude -p`) and Cursor when its CLI is installed, with an API token; then, where
# the server offers it, the SDK's OAuth client connecting by address as Claude and ChatGPT
# do (ADR-274), registered (DCR) and by a client metadata document (CIMD). Against a kind
# cluster and a Server fleet (a Docker host). The checks are in backend/scripts/mcp-e2e.ts.
#
# Needs WatchLog running with both reporting: `pnpm dev` and deploy/test/demo-up.sh.
#   WATCHLOG_URL           the address MCP clients use (default http://localhost:4080): with
#                          WATCHLOG_PUBLIC_URL set, that one, as tokens are bound to it
#   WATCHLOG_E2E_EMAIL and WATCHLOG_E2E_PASSWORD, or WATCHLOG_E2E_COOKIE: an account
#   WATCHLOG_E2E_KUBE / WATCHLOG_E2E_SERVER   cluster names (default: the reporting ones)
#   WATCHLOG_E2E_CIMD_URL  the client metadata document the CIMD sign-in names (default
#                          Claude Code's, https://claude.ai/oauth/claude-code-client-metadata);
#                          the backend fetches it, so it must be public
#   VM                     the demo's Lima VM (default watchlog-demo): its fx-oom and
#                          fx-exited containers are run again first, so their OOM kill
#                          and exit are recent (problems fade after a while)
#   CLAUDE=0               skip Claude Code (it runs on your Claude account)
#   WATCHLOG_E2E_OUT       where the Claude Code transcripts go (default: a temp folder)
set -euo pipefail
cd "$(dirname "$0")/../../.."
vm=${VM:-watchlog-demo}

if command -v limactl >/dev/null && [ "$(limactl list --format '{{.Status}}' "$vm" 2>/dev/null)" = Running ]; then
  echo "== fresh OOM kill and exit on the Docker host ($vm)"
  limactl shell "$vm" bash -c 'docker start fx-oom fx-exited >/dev/null 2>&1 || docker restart fx-oom fx-exited >/dev/null'
  # The containers die within seconds; the agent's next inventory reports them.
  sleep 45
fi

echo "== MCP clients"
exec pnpm -C backend -s exec tsx scripts/mcp-e2e.ts
