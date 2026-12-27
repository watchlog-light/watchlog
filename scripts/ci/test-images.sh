#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The images CI's tests run against, from our own registry (ADR-342): each line below the
# "mirrored" marker of .github/pinned-images.txt has a copy, with the same digest, in the public
# package ghcr.io/watchlog-light/ci-images.
#
#   test-images.sh refs
#     Prints <key>=<mirror>@<digest> for each, for $GITHUB_OUTPUT: postgres:16-alpine is
#     postgres_16_alpine. CI's service containers name these.
#   test-images.sh mirror
#     Copies those the mirror lacks from where they are published, every platform, and checks that
#     the copy has the pinned digest. Needs skopeo, logged in to ghcr.io with the right to push.
#     Each copy gets a tag of its own (<name>-<tag>-<digest's first 12>), so an older one stays
#     for a branch that still names it.
set -euo pipefail

list=${PINNED_IMAGES_LIST:-$(cd "$(dirname "$0")/../.." && pwd)/.github/pinned-images.txt}
mirror=ghcr.io/watchlog-light/ci-images
read -r -a pauses <<<"${PINNED_IMAGE_PAUSES:-10 30}"

# mirrored: the lines of the list that have a copy.
mirrored() { sed '1,/^# --- Tests: mirrored/d' "$list" | grep -v '^#' | grep .; }

# key <name>:<tag>: the image's own name (no registry) and its tag, as a workflow output may be named.
key() { local n=${1##*/}; echo "${n//[^a-z0-9]/_}"; }

refs() {
  local line
  mirrored | while read -r line; do echo "$(key "${line%@*}")=$mirror@${line#*@}"; done
}

has() { skopeo inspect --raw "docker://$mirror@$1" >/dev/null 2>&1; }

copy() {
  local ref=$1 digest=${1#*@} tag src i
  tag=${ref%@*} && tag=${tag##*/} && tag=${tag/:/-}-${digest:7:12}
  local sources=("${ref%:*@*}")
  [[ $ref == */* ]] || sources=("public.ecr.aws/docker/library/${ref%:*@*}" "mirror.gcr.io/library/${ref%:*@*}" "docker.io/library/${ref%:*@*}")
  for ((i = 0; i <= ${#pauses[@]}; i++)); do
    ((i == 0)) || sleep "${pauses[i - 1]}"
    for src in "${sources[@]}"; do
      if skopeo copy -q --all --preserve-digests "docker://$src@$digest" "docker://$mirror:$tag" && has "$digest"; then
        echo "copied ${ref%@*} from $src as $tag"
        return 0
      fi
    done
  done
  echo "::error::${ref%@*}: no source gave $digest (tried ${sources[*]})" >&2
  return 1
}

mirror_all() {
  local line failed=0
  while read -r line <&3; do
    if has "${line#*@}"; then echo "has ${line%@*}"; else copy "$line" || failed=1; fi
  done 3< <(mirrored)
  return "$failed"
}

case "${1:-}" in
  refs) refs ;;
  mirror) mirror_all ;;
  *) sed -n '7,16p' "$0" >&2; exit 2 ;;
esac
