#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The release's gate (ADR-250): passes when the CI workflow passed on <sha>. A commit CI
# skips (only docs/ or Markdown changed, ADR-044) passes when CI passed on the nearest commit
# before it, on the first-parent line, with nothing but such changes in between. CI failed,
# cancelled or never run is a failure that says which. While CI is still running it waits,
# up to --wait minutes (default 0: fail at once), checking every 30 seconds: the release
# builds its images meanwhile and publishes nothing until this passes.
# Usage: scripts/release/ci-green.sh <sha> [--wait <minutes>] [--report-only]
#   --report-only: say what it found and exit 0 (the release's dry run of a branch commit).
# Needs gh (GH_TOKEN with actions: read) and the history (actions/checkout fetch-depth: 0).
set -euo pipefail
sha=$(git rev-parse "${1:?commit}^{commit}")
shift
wait_minutes=0
report_only=
while [ $# -gt 0 ]; do
  case "$1" in
    --wait) wait_minutes=${2:?minutes}; shift 2 ;;
    --report-only) report_only=1; shift ;;
    *) echo "unknown argument: $1"; exit 2 ;;
  esac
done
repo=${GITHUB_REPOSITORY:-watchlog-light/watchlog}

verdict() { # ok|fail, message
  if [ "$1" = ok ]; then
    echo "::notice::$2"
    exit 0
  fi
  if [ -n "$report_only" ]; then
    echo "::warning::(dry run, not enforced) $2"
    exit 0
  fi
  echo "::error::$2"
  exit 1
}

# CI's paths-ignore: docs/** and **/*.md.
docs_only() { ! git diff --name-only "$1" "$2" | grep -vE '^docs/|\.md$' | grep -q .; }

# CI's runs on a commit. GitHub's head_sha filter can return nothing for several minutes
# after a push (v1.7.0's gate failed so while CI was green on the commit), so the latest runs
# are read too and matched here.
runs_on() { # sha, limit
  {
    gh run list -R "$repo" --workflow ci.yml --commit "$1" -L "$2" --json headSha,status,conclusion,url
    gh run list -R "$repo" --workflow ci.yml -L 100 --json headSha,status,conclusion,url
  } | jq -s --arg sha "$1" --argjson n "$2" 'add | unique_by(.url) | map(select(.headSha == $sha)) | .[:$n]'
}

# The commit whose CI decides: <sha>, or the nearest earlier one past docs-only commits.
c=$sha
for _ in $(seq 1 50); do
  [ "$(runs_on "$c" 1 | jq length)" -gt 0 ] && break
  parent=$(git rev-parse -q --verify "$c^1") || verdict fail "CI never ran on $sha or any commit before it."
  docs_only "$parent" "$c" || verdict fail "CI never ran on $c, which changes more than docs. Run CI on it (workflow_dispatch) first."
  c=$parent
done
where=$([ "$c" = "$sha" ] && echo "$c" || echo "$c (the commits up to $sha change only docs)")

deadline=$(($(date +%s) + wait_minutes * 60))
while :; do
  runs=$(runs_on "$c" 20)
  [ "$(jq length <<<"$runs")" -gt 0 ] || verdict fail "CI never ran on $where."
  ok=$(jq -r '[.[] | select(.conclusion == "success")][0].url // empty' <<<"$runs")
  [ -n "$ok" ] && verdict ok "CI passed on $where: $ok"
  running=$(jq -r '[.[] | select(.status != "completed")][0].url // empty' <<<"$runs")
  [ -n "$running" ] || verdict fail "CI did not pass on $where: $(jq -r '[.[] | "\(.conclusion) \(.url)"] | join(", ")' <<<"$runs")"
  if [ -n "$report_only" ] || [ "$(date +%s)" -ge "$deadline" ]; then
    verdict fail "CI is still running on $where: $running. Re-run this workflow once it is green."
  fi
  echo "CI is still running on $where ($running); checking again in 30 s"
  sleep 30
done
