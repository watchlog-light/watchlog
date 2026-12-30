#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Pushes each packaged chart to an OCI registry and signs it by digest. GHCR sometimes drops a
# push (1.24.1 and 1.24.2), so the push and the signature are each tried up to four times, with
# a growing pause, and every attempt's output is printed. The caller has logged in to the
# registry (helm for the push, Docker's credentials for cosign); no token comes in here.
#   scripts/release/push-charts.sh <folder with .tgz files> <oci://registry/path>
set -euo pipefail

dir=$1
repo=$2
# shellcheck source=scripts/release/retry.sh
. "$(dirname "$0")/retry.sh"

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
