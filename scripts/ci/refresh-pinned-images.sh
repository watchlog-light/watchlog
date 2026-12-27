#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Moves the pins in .github/pinned-images.txt to the images their tags name today (ADR-309).
# For each <name>:<tag>, it asks Docker's copy on ECR Public and Docker Hub which digest the
# tag names. When both name the same digest and it isn't the pinned one, the pin moves to it.
# When they differ, the pin stays: ECR Public copies Docker Hub's official images some time
# after they are pushed, and CI fetches from ECR Public first; the next run tries again.
# Each lookup is an anonymous HEAD request on the tag's manifest, which Docker Hub doesn't count
# as a pull. ECR Public allows one request a second: lookups are spaced, and each is tried again
# after each pause. For a moved pin it also asks mirror.gcr.io, CI's second source (ADR-308),
# whether it serves the new digest yet; that is only reported.
#
#   refresh-pinned-images.sh [<report.md>]
#     Rewrites .github/pinned-images.txt in place and writes what it found, in Markdown, to
#     <report.md> (default: standard output). Exits 1 when a tag couldn't be looked up; the
#     pins it could check are still moved.
#
# PINNED_IMAGES_LIST and PINNED_IMAGE_PAUSES (seconds) change the list and the pauses, for tests.
set -euo pipefail

list=${PINNED_IMAGES_LIST:-$(cd "$(dirname "$0")/../.." && pwd)/.github/pinned-images.txt}
report=${1:-/dev/stdout}
read -r -a pauses <<<"${PINNED_IMAGE_PAUSES:-10 30}"
ecr=public.ecr.aws/docker/library
hub=registry-1.docker.io/library
mirror=mirror.gcr.io/library
accept=application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json

[ $# -le 1 ] && [ "${1:-}" != -h ] && [ "${1:-}" != --help ] || {
  sed -n '13,18p' "$0" >&2
  exit 2
}

# probe <url> [token]: the status code, the digest header and the token challenge of a HEAD
# request, on one line.
probe() {
  local auth=()
  [ -n "${2:-}" ] && auth=(-H "Authorization: Bearer $2")
  curl -sS -I --max-time 30 -H "Accept: $accept" ${auth[@]+"${auth[@]}"} "$1" | tr -d '\r' |
    awk 'NR == 1 { code = $2 } tolower($1) == "docker-content-digest:" { digest = $2 }
      tolower($1) == "www-authenticate:" { sub(/^[^ ]+ /, ""); challenge = $0 }
      END { print code, (digest == "" ? "-" : digest), challenge }'
}

# lookup1 <registry>/<path> <name> <tag or digest>: the digest the registry serves for it, with an
# anonymous token when it asks for one.
lookup1() {
  local url=https://${1%%/*}/v2/${1#*/}/$2/manifests/$3 code digest challenge realm service scope token
  read -r code digest challenge < <(probe "$url") || return 1
  if [ "$code" = 401 ]; then
    realm=$(sed -n 's/.*realm="\([^"]*\)".*/\1/p' <<<"$challenge")
    service=$(sed -n 's/.*service="\([^"]*\)".*/\1/p' <<<"$challenge")
    scope=$(sed -n 's/.*scope="\([^"]*\)".*/\1/p' <<<"$challenge")
    [ -n "$realm" ] || { echo "$url: 401 without a token realm" >&2; return 1; }
    token=$(curl -sS --max-time 30 -G "$realm" --data-urlencode "service=$service" \
      --data-urlencode "scope=${scope:-repository:${1#*/}/$2:pull}" | jq -r '.token // .access_token // empty') || return 1
    [ -n "$token" ] || { echo "$url: no anonymous token from $realm" >&2; return 1; }
    read -r code digest challenge < <(probe "$url" "$token") || return 1
  fi
  if [ "$code" != 200 ] || [ "$digest" = - ]; then
    echo "$url: HTTP ${code:-no answer}$([ "$digest" = - ] && echo ', no digest')" >&2
    return 1
  fi
  echo "$digest"
}

# lookup <registry>/<path> <name> <tag or digest>: lookup1, tried again after each pause.
lookup() {
  local i
  for ((i = 0; i <= ${#pauses[@]}; i++)); do
    if ((i > 0)); then
      echo "$2:$3 on ${1%%/*}: trying again in ${pauses[i - 1]} s" >&2
      sleep "${pauses[i - 1]}"
    fi
    sleep 1 # ECR Public: one request a second
    lookup1 "$@" && return 0
  done
  return 1
}

short() { echo "\`${1:0:19}\`"; }

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
moved=() kept=() failed=() same=()
while IFS= read -r line <&3; do
  if [[ ! $line =~ ^([a-z0-9._-]+):([A-Za-z0-9._-]+)@(sha256:[0-9a-f]{64})$ ]]; then
    # Comments, blank lines, and the images named with their registry, which are moved by hand.
    printf '%s\n' "$line" >>"$tmp"
    continue
  fi
  name=${BASH_REMATCH[1]} tag=${BASH_REMATCH[2]} old=${BASH_REMATCH[3]}
  echo "$name:$tag" >&2
  if ! now_ecr=$(lookup "$ecr" "$name" "$tag") || ! now_hub=$(lookup "$hub" "$name" "$tag"); then
    echo "::error::$name:$tag: couldn't look up its current digest on both ECR Public and Docker Hub; the pin stays" >&2
    failed+=("| \`$name:$tag\` | $(short "$old") |")
    printf '%s\n' "$line" >>"$tmp"
  elif [ "$now_ecr" != "$now_hub" ]; then
    echo "::warning::$name:$tag: ECR Public names $now_ecr, Docker Hub $now_hub; the pin stays until they agree" >&2
    kept+=("| \`$name:$tag\` | $(short "$old") | $(short "$now_ecr") | $(short "$now_hub") |")
    printf '%s\n' "$line" >>"$tmp"
  elif [ "$now_ecr" = "$old" ]; then
    same+=("\`$name:$tag\`")
    printf '%s\n' "$line" >>"$tmp"
  else
    if lookup1 "$mirror" "$name" "$now_ecr" >/dev/null 2>&1; then served='serves it'; else served='not yet'; fi
    moved+=("| \`$name:$tag\` | $(short "$old") | $(short "$now_ecr") | $served |")
    printf '%s:%s@%s\n' "$name" "$tag" "$now_ecr" >>"$tmp"
  fi
done 3<"$list"
cat "$tmp" >"$list"

{
  if ((${#moved[@]})); then
    echo 'Moved: ECR Public and Docker Hub both name the new digest for the tag.'
    echo
    echo '| Image | Was | Now | mirror.gcr.io |'
    echo '| --- | --- | --- | --- |'
    printf '%s\n' "${moved[@]}"
    echo
    if printf '%s\n' "${moved[@]}" | grep -q 'not yet'; then
      echo "mirror.gcr.io doesn't serve every new digest yet. It is only CI's second source, used when"
      echo 'ECR Public keeps refusing; it caches popular images on demand.'
      echo
    fi
  fi
  if ((${#kept[@]})); then
    echo 'Kept: the two registries name different digests (ECR Public copies Docker Hub some time'
    echo 'later). The next run tries again.'
    echo
    echo '| Image | Pinned | ECR Public | Docker Hub |'
    echo '| --- | --- | --- | --- |'
    printf '%s\n' "${kept[@]}"
    echo
  fi
  if ((${#failed[@]})); then
    echo "Not checked: a registry didn't answer the lookup (the run's log says which)."
    echo
    echo '| Image | Pinned |'
    echo '| --- | --- |'
    printf '%s\n' "${failed[@]}"
    echo
  fi
  if ((${#same[@]})); then
    echo "Unchanged: $(
      IFS=,
      echo "${same[*]}" | sed 's/,/, /g'
    )."
  fi
} >"$report"

((${#failed[@]} == 0))
