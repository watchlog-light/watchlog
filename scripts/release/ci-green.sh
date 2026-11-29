#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The release's gate (ADR-250): passes when the CI workflow passed on <sha>. A commit CI
# skips (only docs/ or Markdown changed, ADR-044) passes when CI passed on the nearest commit
# before it, on the first-parent line, with nothing but such changes in between. Answers at
# once and never waits: CI still running, failed, cancelled or never run is a failure that
# says which, and re-running the release once CI is green is the way on.
# Usage: scripts/release/ci-green.sh <sha> [--report-only]
#   --report-only: say what it found and exit 0 (the release's dry run of a branch commit).
# Needs gh (GH_TOKEN with actions: read) and the history (actions/checkout fetch-depth: 0).
set -euo pipefail
sha=$(git rev-parse "${1:?commit}^{commit}")
report_only=${2:-}
repo=${GITHUB_REPOSITORY:-watchlog-light/watchlog}

verdict() { # ok|fail, message
  if [ "$1" = ok ]; then
    echo "::notice::$2"
    exit 0
  fi
  if [ "$report_only" = --report-only ]; then
    echo "::warning::(dry run, not enforced) $2"
    exit 0
  fi
  echo "::error::$2"
  exit 1
}

# CI's paths-ignore: docs/** and **/*.md.
docs_only() { ! git diff --name-only "$1" "$2" | grep -vE '^docs/|\.md$' | grep -q .; }

c=$sha
for _ in $(seq 1 50); do
  runs=$(gh run list -R "$repo" --workflow ci.yml --commit "$c" -L 20 --json status,conclusion,url)
  if [ "$(jq length <<<"$runs")" -gt 0 ]; then
    where=$([ "$c" = "$sha" ] && echo "$c" || echo "$c (the commits up to $sha change only docs)")
    ok=$(jq -r '[.[] | select(.conclusion == "success")][0].url // empty' <<<"$runs")
    [ -n "$ok" ] && verdict ok "CI passed on $where: $ok"
    running=$(jq -r '[.[] | select(.status != "completed")][0].url // empty' <<<"$runs")
    [ -n "$running" ] && verdict fail "CI is still running on $where: $running. Re-run this workflow once it is green."
    verdict fail "CI did not pass on $where: $(jq -r '[.[] | "\(.conclusion) \(.url)"] | join(", ")' <<<"$runs")"
  fi
  parent=$(git rev-parse -q --verify "$c^1") || verdict fail "CI never ran on $sha or any commit before it."
  docs_only "$parent" "$c" || verdict fail "CI never ran on $c, which changes more than docs. Run CI on it (workflow_dispatch) first."
  c=$parent
done
verdict fail "no CI run within 50 docs-only commits before $sha"
