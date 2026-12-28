#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# ask.sh: asks real programs the questions Security asks (ADR-350), one of each kind with a login
# and one without, in a throwaway Lima VM that has Docker. Needs Go on this machine.
#   VM=name deploy/test/security/ask.sh          (KEEP=1 leaves the containers)
set -euo pipefail
cd "$(dirname "$0")/../../.."
vm=${VM:?the name of a Lima VM with Docker}
arch=$(limactl shell --workdir / "$vm" uname -m | sed 's/aarch64/arm64/; s/x86_64/amd64/')
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
(cd agent && GOOS=linux GOARCH=$arch CGO_ENABLED=0 go test -c -o "$out/ask.test" ./internal/security)
limactl shell --workdir /tmp "$vm" bash -c 'cat > /tmp/ask.test && chmod +x /tmp/ask.test' < "$out/ask.test"
limactl shell --workdir /tmp "$vm" sudo KEEP="${KEEP:-}" bash -s <<'VM'
set -euo pipefail
lib=public.ecr.aws/docker/library
names=()
run() { # name, then docker run's arguments
  local n=ask-$1; shift; names+=("$n")
  docker rm -f -v "$n" >/dev/null 2>&1 || true
  docker run -d --name "$n" "$@" >/dev/null
}
done_() { [ -n "$KEEP" ] || docker rm -f -v "${names[@]}" >/dev/null 2>&1 || true; }
trap done_ EXIT
run redis-open -p 127.0.0.1:17001:6379 $lib/redis:7-alpine
run redis-asks -p 127.0.0.1:17002:6379 $lib/redis:7-alpine redis-server --requirepass lab-only
run postgres-open -p 127.0.0.1:17003:5432 -e POSTGRES_HOST_AUTH_METHOD=trust $lib/postgres:17-alpine
run postgres-asks -p 127.0.0.1:17004:5432 -e POSTGRES_PASSWORD=lab-only $lib/postgres:17-alpine
run mongo-open -p 127.0.0.1:17005:27017 $lib/mongo:8
run mongo-asks -p 127.0.0.1:17006:27017 -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=lab-only $lib/mongo:8
kafka() { # name, port, the client listener's protocol
  run "$1" -p "127.0.0.1:$2:9092" -e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller \
    -e KAFKA_LISTENERS=CLIENT://:9092,CONTROLLER://:9093 -e KAFKA_ADVERTISED_LISTENERS=CLIENT://127.0.0.1:9092 \
    -e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER -e KAFKA_INTER_BROKER_LISTENER_NAME=CLIENT \
    -e "KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,CLIENT:$3" -e KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093 \
    -e KAFKA_SASL_ENABLED_MECHANISMS=PLAIN -e KAFKA_SASL_MECHANISM_INTER_BROKER_PROTOCOL=PLAIN \
    -e 'KAFKA_LISTENER_NAME_CLIENT_PLAIN_SASL_JAAS_CONFIG=org.apache.kafka.common.security.plain.PlainLoginModule required username="lab" password="lab-only" user_lab="lab-only";' \
    apache/kafka-native:4.1.0
}
kafka kafka-open 17007 PLAINTEXT
kafka kafka-asks 17008 SASL_PLAINTEXT
list=redis=127.0.0.1:17001=none,redis=127.0.0.1:17002=asks,postgres=127.0.0.1:17003=none,postgres=127.0.0.1:17004=asks
list=$list,mongodb=127.0.0.1:17005=none,mongodb=127.0.0.1:17006=asks,kafka=127.0.0.1:17007=none,kafka=127.0.0.1:17008=asks
if docker image inspect $lib/elasticsearch:9.2.3 >/dev/null 2>&1; then
  es=(-e discovery.type=single-node -e 'ES_JAVA_OPTS=-Xms400m -Xmx400m' -m 1200m)
  run elastic-open -p 127.0.0.1:17009:9200 "${es[@]}" -e xpack.security.enabled=false $lib/elasticsearch:9.2.3
  run elastic-asks -p 127.0.0.1:17010:9200 "${es[@]}" -e ELASTIC_PASSWORD=lab-only $lib/elasticsearch:9.2.3
  list=$list,elasticsearch=127.0.0.1:17009=none,elasticsearch=127.0.0.1:17010=asks
fi
for _ in $(seq 1 40); do
  WATCHLOG_TEST_ASK=$list /tmp/ask.test -test.run TestAskRealPrograms -test.v > /tmp/ask.out 2>&1 && break
  sleep 3
done
grep -E 'at 127|PASS|FAIL' /tmp/ask.out
echo "what the programs wrote down about it:"
for n in "${names[@]}"; do docker logs --tail 400 "$n" 2>&1 | grep -iE 'watchlog|SASL|unauthor|authoriz|FATAL' | tail -1 | cut -c1-220 | sed "s/^/  $n: /" || true; done
grep -q '^PASS' /tmp/ask.out
VM
