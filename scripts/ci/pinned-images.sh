#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Fetches the Docker official images pinned by digest in .github/pinned-images.txt (ADR-308).
# Each comes from Docker's copy on ECR Public and, when that keeps failing, from mirror.gcr.io:
# the digest makes both serve the same bytes. ECR Public allows anonymous clients one image
# pull a second per Region, and GitHub's runners share their addresses, so it answers
# "429 Too Many Requests" at times. Each source is tried again after each pause before the
# next one; using the second source shows as a warning on the run.
#
#   pinned-images.sh contexts <Dockerfile> <platforms>
#     Fetches the pinned images the Dockerfile's FROM lines name into the current buildx
#     builder, for the platforms their stages need (the builder's own for a
#     --platform=$BUILDPLATFORM stage, every target platform otherwise), and prints a named
#     context for each: <name>:<tag>=docker-image://<source>/<name>:<tag>@<digest>. A build
#     that names exactly these finds them in the builder and asks no registry for them.
#   pinned-images.sh pull <name>:<tag>...
#     Pulls each into Docker and tags it <name>:<tag>, for `docker run --pull never`. The tests'
#     images come from our own copy first (ADR-342), else from the sources above.
#
# PINNED_IMAGE_SOURCES and PINNED_IMAGE_PAUSES (seconds) change the sources and the pauses,
# for tests.
set -euo pipefail

list=$(cd "$(dirname "$0")/../.." && pwd)/.github/pinned-images.txt
read -r -a sources <<<"${PINNED_IMAGE_SOURCES:-public.ecr.aws/docker/library mirror.gcr.io/library}"
read -r -a pauses <<<"${PINNED_IMAGE_PAUSES:-10 30}"

mirror=${PINNED_IMAGE_MIRROR:-ghcr.io/watchlog-light/ci-images}

usage() {
  sed -n '10,18p' "$0" >&2
  exit 2
}

# pinned <name>:<tag>: the line of the list for it, <name>:<tag>@<digest>.
pinned() {
  awk -v want="$1" '$1 !~ /^#/ && NF { split($1, a, "@"); if (a[1] == want) { print $1; found = 1; exit } }
    END { exit !found }' "$list"
}

# A source that stops answering in the middle fails the attempt, not the job.
limit() { if command -v timeout >/dev/null; then timeout 600 "$@"; else "$@"; fi; }

# first_source <name>:<tag>@<digest> <fn> [args...]: runs <fn> <source>/<ref> [args...] for
# each source in turn, each again after each pause, and prints the reference that worked.
first_source() {
  local ref=$1 fn=$2 src i
  shift 2
  for src in "${sources[@]}"; do
    for ((i = 0; i <= ${#pauses[@]}; i++)); do
      if ((i > 0)); then
        echo "${ref%@*}: $src failed; trying it again in ${pauses[i - 1]} s" >&2
        sleep "${pauses[i - 1]}"
      fi
      if "$fn" "$src/$ref" "$@" >&2; then
        if [ "$src" != "${sources[0]}" ]; then
          echo "::warning::${ref%@*} came from $src (the same digest): ${sources[0]} kept failing" >&2
        fi
        echo "$src/$ref"
        return 0
      fi
    done
  done
  echo "::error::no source served $ref (tried ${sources[*]})" >&2
  return 1
}

# warm <ref> <platforms>: fetches and unpacks the image for those platforms into the builder.
warm() {
  printf 'FROM base\nCOPY --from=base /etc/os-release /fetched\n' |
    limit docker buildx build --progress quiet --output type=cacheonly --platform "$2" \
      --build-context "base=docker-image://$1" -f - "$empty"
}

contexts() {
  local dockerfile=$1 targets=$2 native image platforms ref got
  native=linux/$(uname -m | sed 's/^x86_64$/amd64/; s/^aarch64$/arm64/')
  empty=$(mktemp -d)
  trap 'rm -rf "$empty"' EXIT
  # Each image the FROM lines name, in order, with the union of the platforms its stages need;
  # not the earlier stages, scratch, or an image named by an ARG.
  awk -v native="$native" -v targets="$targets" '
    toupper($1) == "FROM" {
      plat = targets; img = ""
      for (i = 2; i <= NF; i++) {
        if ($i ~ /^--platform=/) plat = ($i ~ /BUILDPLATFORM/) ? native : substr($i, 12)
        else if ($i !~ /^--/) { img = $i; break }
      }
      for (j = i + 1; j < NF; j++) if (toupper($j) == "AS") stage[$(j + 1)] = 1
      if (img == "" || img == "scratch" || img ~ /\$/ || (img in stage)) next
      if (!(img in need)) { order[++n] = img; need[img] = "" }
      k = split(plat, ps, ",")
      for (j = 1; j <= k; j++)
        if (index("," need[img] ",", "," ps[j] ",") == 0) need[img] = need[img] (need[img] == "" ? "" : ",") ps[j]
    }
    END { for (m = 1; m <= n; m++) print order[m], need[order[m]] }' "$dockerfile" |
    while read -r image platforms; do
      ref=$(pinned "$image") || {
        echo "::warning::$dockerfile names $image, which .github/pinned-images.txt doesn't pin: the build pulls it by that name" >&2
        continue
      }
      echo "$image for $platforms" >&2
      got=$(first_source "$ref" warm "$platforms")
      echo "$image=docker-image://$got"
    done
}

# fetch <ref>: pulls the image unless Docker already has that digest from that source.
fetch() {
  local repo=${1%@*} digest=${1#*@}
  repo=${repo%:*}
  docker image inspect "$repo@$digest" >/dev/null 2>&1 || limit docker pull -q "$repo@$digest" >/dev/null
}

pull() {
  local image ref got
  for image in "$@"; do
    ref=$(pinned "$image") || {
      echo "::error::$image is not pinned in .github/pinned-images.txt" >&2
      return 1
    }
    if grep -q "@${ref#*@}\$" <<<"$("$(dirname "$0")/test-images.sh" refs)" && fetch "$mirror:any@${ref#*@}"; then
      docker tag "$(docker image inspect --format '{{.Id}}' "$mirror@${ref#*@}")" "$image"
      echo "$image: $mirror@${ref#*@}"
      continue
    fi
    got=$(first_source "$ref" fetch)
    got=${got%@*}
    docker tag "$(docker image inspect --format '{{.Id}}' "${got%:*}@${ref#*@}")" "$image"
    echo "$image: ${got%:*}@${ref#*@}"
  done
}

case "${1:-}" in
  contexts) [ $# = 3 ] || usage; contexts "$2" "$3" ;;
  pull) [ $# -ge 2 ] || usage; shift; pull "$@" ;;
  *) usage ;;
esac
