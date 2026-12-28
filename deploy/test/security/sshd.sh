#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# sshd.sh: compares how the agent reads SSH's settings (agent/internal/security/sshd.go) with what
# `sshd -T` itself says, for many configurations, in a throwaway Lima VM with an SSH server. The
# VM's own server isn't touched: each configuration lies in a folder of its own.
#   VM=name deploy/test/security/sshd.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
vm=${VM:?the name of a Lima VM with an SSH server}
arch=$(limactl shell --workdir / "$vm" uname -m | sed 's/aarch64/arm64/; s/x86_64/amd64/')
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
(cd agent && GOOS=linux GOARCH=$arch CGO_ENABLED=0 go test -c -o "$out/sshd.test" ./internal/security)
limactl shell --workdir /tmp "$vm" bash -c 'cat > /tmp/sshd.test && chmod +x /tmp/sshd.test' < "$out/sshd.test"
limactl shell --workdir /tmp "$vm" sudo WATCHLOG_TEST_SSHD=1 /tmp/sshd.test -test.run TestReadSSHAgainstSSHD -test.v | tail -15
