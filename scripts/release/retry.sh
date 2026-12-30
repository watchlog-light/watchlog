# SPDX-License-Identifier: AGPL-3.0-only
# shellcheck shell=bash
# Sourced by push-charts.sh and publish-images.sh: GHCR sometimes drops a push, or doesn't find
# for a moment what it has just taken.
# RETRY_PAUSES (seconds, default "5 15 30") sets the pauses, and so the number of attempts.
read -ra pauses <<<"${RETRY_PAUSES:-5 15 30}"

# retry <what> <command…>: runs the command until it succeeds; its output is printed each time
# and left in $out. After the last attempt, returns the command's own exit code.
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
