#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# The self-host compose.yaml, as released, with a database password that has every character
# a URL gives a meaning (ADR-284): migrate applies, the backend answers /api/v1/health and
# asks for first-run setup, and the alert-worker is healthy. Then the old way, the password
# inside DATABASE_URL: as written it stops with one line that never shows the password, and
# URL-encoded it still works (an install that never changes, ADR-107).
#
# Usage: deploy/test/acceptance/compose-password.sh [<backend image tag>]
#   The tag of ghcr.io/watchlog-light/backend to run (default: ci, as CI loads it). Only the
#   backend's services start (postgres, victoriametrics, migrate, backend, alert-worker); the
#   web image only proxies to them. Uses its own project name and publishes no port.
set -euo pipefail
cd "$(dirname "$0")/../../docker"
tag=${1:-ci}
image=ghcr.io/watchlog-light/backend:$tag
password='Ab/c#d?e%25f@g:h+i'
project=wl-compose-password
env_file=$(mktemp)
log() { echo "[$(date -u +%H:%M:%S)] $*"; }
compose() { docker compose -p "$project" --env-file "$env_file" -f compose.yaml "$@"; }
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    compose ps -a 2>/dev/null || true
    compose logs --no-color --tail 40 migrate backend alert-worker 2>/dev/null || true
  fi
  compose down -v >/dev/null 2>&1 || true
  rm -f "$env_file"
  exit "$status"
}
trap cleanup EXIT

# As a user writes .env: single quotes keep the # and the rest as they are.
{
  echo "WATCHLOG_DB_PASSWORD='$password'"
  echo "WATCHLOG_SECRET_KEY=$(openssl rand -hex 32)"
  echo "WATCHLOG_VERSION=$tag"
} >"$env_file"

log "compose up with the password $password ($image)"
compose up -d --wait --wait-timeout 180 backend alert-worker
migrate=$(docker inspect -f '{{.State.ExitCode}}' "$(compose ps -a -q migrate)")
[ "$migrate" = 0 ] || { echo "FAIL: migrate exited $migrate"; exit 1; }
log "migrate applied; backend and alert-worker healthy"

in_backend() { compose exec -T backend node -e "fetch('http://127.0.0.1:4080/api/v1/$1').then(async (r) => { console.log(r.status, await r.text()); process.exit(r.ok ? 0 : 1); }, (e) => { console.error(e.message); process.exit(1); })"; }
health=$(in_backend health)
echo "  /api/v1/health: $health"
grep -q '^200 .*"status":"ok"' <<<"$health" || { echo "FAIL: /api/v1/health is not ok"; exit 1; }
# The backend listens only once it has read the database: setup comes from it.
setup=$(in_backend setup)
echo "  /api/v1/setup: $setup"
grep -q '^200 .*"required":true' <<<"$setup" || { echo "FAIL: /api/v1/setup"; exit 1; }
backend_logs=$(compose logs --no-color backend 2>&1)
grep -q 'setup code' <<<"$backend_logs" || { echo "FAIL: no setup code in the backend log"; exit 1; }
if grep -qF "$password" <<<"$backend_logs$(compose logs --no-color migrate alert-worker 2>&1)"; then
  echo "FAIL: the password is in a log"
  exit 1
fi
echo "PASS: compose with the password $password"

# The old way: the password inside DATABASE_URL, as 1.12.4's compose.yaml wrote it.
network="${project}_default"
old() { docker run --rm --network "$network" -e "DATABASE_URL=$1" "$image" dist/migrate.js 2>&1; }
out=$(old "postgres://watchlog:${password}@postgres:5432/watchlog" || true)
echo "  password inside DATABASE_URL: $out"
grep -qx "migration failed: DATABASE_URL can't be read as a URL: .*WATCHLOG_DB_PASSWORD.*" <<<"$out" ||
  { echo "FAIL: not the one-line error"; exit 1; }
if grep -qF "$password" <<<"$out"; then echo "FAIL: the error shows the password"; exit 1; fi
encoded=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$password")
out=$(old "postgres://watchlog:${encoded}@postgres:5432/watchlog")
echo "  URL-encoded in DATABASE_URL: $out"
grep -qx 'database is up to date' <<<"$out" || { echo "FAIL: an encoded DATABASE_URL"; exit 1; }
echo "PASS: DATABASE_URL as before (one-line error as written, works URL-encoded)"
