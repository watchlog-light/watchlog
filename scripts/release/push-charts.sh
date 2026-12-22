#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Pushes each packaged chart to an OCI registry and signs it by digest. GHCR sometimes drops a
# push (1.24.1 and 1.24.2), so the push and the signature are each tried up to four times, with
# a growing pause, and every attempt's output is printed. The caller has logged in to the
# registry (helm for the push, Docker's credentials for cosign); no token comes in here.
#   scripts/release/push-charts.sh <folder with .tgz files> <oci://registry/path>
# RETRY_PAUSES (seconds, default "5 15 30") sets the pauses, and so the number of attempts.
set -euo pipefail

dir=$1
repo=$2
read -ra pauses <<<"${RETRY_PAUSES:-5 15 30}"

# Runs a command until it succeeds; its output is printed each time and left in $out. After
# the last attempt, returns the command's own exit code.
retry() {
  local what=$1 attempt=0 code
  shift
  while true; do
    attempt=$((attempt + 1))
    code=0
    out=$("$@" 2>&1) || code=$?
    printf '%s\n' "$out"
    [ "$code" = 0 ] && return 0
    if [ "$attempt" -gt "${#pauses[@]}" ]; then
      echo "::error::$what failed $attempt times (exit $code): $(tail -n 1 <<<"$out")"
      return "$code"
    fi
    echo "$what failed (attempt $attempt, exit $code); again in ${pauses[attempt - 1]} s"
    sleep "${pauses[attempt - 1]}"
  done
}

shopt -s nullglob
charts=("$dir"/*.tgz)
[ "${#charts[@]}" -gt 0 ] || { echo "::error::no chart in $dir"; exit 1; }
for tgz in "${charts[@]}"; do
  retry "helm push $(basename "$tgz")" helm push "$tgz" "$repo"
  ref=$(sed -nE 's/^Pushed: ([^ ]+):.*/\1/p' <<<"$out")
  digest=$(sed -nE 's/^Digest: (sha256:[0-9a-f]+).*/\1/p' <<<"$out")
  if [ -z "$ref" ] || [ -z "$digest" ]; then
    echo "::error::helm push $(basename "$tgz") printed no digest"
    exit 1
  fi
  retry "cosign sign $ref" cosign sign --yes "$ref@$digest"
done
