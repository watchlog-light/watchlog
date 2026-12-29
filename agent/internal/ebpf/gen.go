// SPDX-License-Identifier: AGPL-3.0-only

package ebpf

// The objects and bindings are committed (ADR-100); regenerate with generate.sh.
//go:generate go run github.com/cilium/ebpf/cmd/bpf2go -cc clang -cflags "-O2 -g -Wall -Werror" -target bpfel -type flow_key -type flow_val -type dns_val -type http_key -type http_val flows bpf/flows.bpf.c -- -I./bpf
//go:generate go run github.com/cilium/ebpf/cmd/bpf2go -cc clang -cflags "-O2 -g -Wall -Werror" -target bpfel -type exit_event -type exec_event procs bpf/procs.bpf.c -- -I./bpf
//go:generate go run github.com/cilium/ebpf/cmd/bpf2go -cc clang -cflags "-O2 -g -Wall -Werror" -target bpfel -type door_key -type own_key doors bpf/doors.bpf.c -- -I./bpf
//go:generate go run github.com/cilium/ebpf/cmd/bpf2go -cc clang -cflags "-O2 -g -Wall -Werror" -target bpfel -type guard_event -type guard_looked -type guard_conf -type mark_key -type file_key -type scan_key -type scan_val guard bpf/guard.bpf.c -- -I./bpf
