#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Joins each image's per-architecture digests into one multi-platform image, tags it, checks
# that it has both platforms and their provenance and SBOM, and signs all six by digest. The
# registry took every image of 1.37.0 and then didn't find them for a moment, so tagging,
# reading back and signing are each tried again (retry.sh). An image that can be read but isn't
# what was built fails at once.
#   scripts/release/publish-images.sh <digests folder> <registry/path> <version> [another tag]
# The caller has logged in to the registry; no token comes in here.
set -euo pipefail

digests=$1
registry=$2
version=$3
also=${4:-}
# shellcheck source=scripts/release/retry.sh
. "$(dirname "$0")/retry.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# What the registry has under the tag, as JSON; fails unless it answers with a digest.
read_back() {
  docker buildx imagetools inspect "$registry/$1:$version" --format '{{json .Manifest}}' >"$work/$1.json" &&
    jq -e '.digest | test("^sha256:[0-9a-f]{64}$")' "$work/$1.json" >/dev/null
}

publish() {
  local image=$1 sources=() tags=() platforms attest digest f
  for f in "$digests/$image"-*; do
    sources+=("$registry/$image@$(cat "$f")")
  done
  tags=(-t "$registry/$image:$version")
  [ -z "$also" ] || tags+=(-t "$registry/$image:$also")
  retry "tagging $image" docker buildx imagetools create "${tags[@]}" "${sources[@]}" || return 1
  retry "reading $image back" read_back "$image" || return 1
  platforms=$(jq -r '[.manifests[] | select(.platform.os == "linux") | .platform.architecture] | sort | join(",")' "$work/$image.json") || return 1
  attest=$(jq '[.manifests[] | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest")] | length' "$work/$image.json") || return 1
  if [ "$platforms" != amd64,arm64 ] || [ "$attest" != 2 ]; then
    echo "::error::$image: platforms '$platforms', $attest attestation manifests"
    return 1
  fi
  digest=$(jq -r .digest "$work/$image.json")
  echo "$registry/$image@$digest" >"$work/$image.ref"
  echo "$image:$version = $digest (linux/amd64, linux/arm64, provenance and SBOM for each)"
}

# The six images are joined in parallel, then signed by one cosign process (two at once
# collide on cosign's local TUF cache).
images=(agent cluster-agent integrations prober backend web)
pids=()
for image in "${images[@]}"; do
  publish "$image" >"$work/$image.log" 2>&1 &
  pids+=("$!")
done
fail=0
for pid in "${pids[@]}"; do wait "$pid" || fail=1; done
for image in "${images[@]}"; do
  echo "::group::$image"
  cat "$work/$image.log"
  echo "::endgroup::"
done
[ "$fail" = 0 ] || exit 1
refs=()
for image in "${images[@]}"; do refs+=("$(cat "$work/$image.ref")"); done
retry "cosign sign" cosign sign --yes "${refs[@]}"
