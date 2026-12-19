#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Refreshes backend/assets/disposable-domains.txt (ADR-311) from the disposable-email-domains
# project's blocklist (CC0 1.0). The list only flags new Cloud accounts for the admin's
# Paths; it never refuses a sign-up. Review the diff before committing it.
set -euo pipefail
cd "$(dirname "$0")/.."
src=https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
curl -fsSL --retry 3 "$src" -o "$tmp"
{
  printf '%s\n' \
    "# Disposable-email domains: a flag on new Cloud accounts for the admin's Paths (ADR-311)." \
    "# Flag only: a sign-up from one of these is not refused (checks.ts holds the short list" \
    "# that refuses). From the disposable-email-domains project's blocklist (CC0 1.0," \
    "# https://github.com/disposable-email-domains/disposable-email-domains), one domain per" \
    "# line; refresh with scripts/refresh-disposable-domains.sh."
  grep -E '^[a-z0-9.-]+\.[a-z0-9-]{2,}$' "$tmp" | sort -u
} >backend/assets/disposable-domains.txt
echo "backend/assets/disposable-domains.txt: $(grep -vc '^#' backend/assets/disposable-domains.txt) domains"
