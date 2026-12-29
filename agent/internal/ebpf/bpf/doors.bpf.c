/* SPDX-License-Identifier: GPL-2.0-only OR MIT */
/*
 * Connections that a listening TCP port accepted (Security, ADR-350): how many, per workload
 * and port, from the internet and from private networks. Which address it was is looked at here
 * for that one question and never leaves the kernel. No payload is read, nothing is changed.
 *
 * A server's side of a connection becomes ESTABLISHED from SYN_RECV, in softirq: the current
 * task is anybody. The new socket has the listener's cgroup and network namespace, which name
 * the workload.
 */
#include "types.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>
#include <bpf/bpf_endian.h>

char LICENSE[] SEC("license") = "Dual MIT/GPL";

#define TCP_SYN_RECV 3

struct ns_common {
	unsigned int inum;
} __attribute__((preserve_access_index));

struct net {
	struct ns_common ns;
} __attribute__((preserve_access_index));

/* The fields of struct sock that types.h doesn't name. `sk_cgrp_data` holds the cgroup itself
 * since 5.15; before, a word whose two low bits say that it isn't one. */
struct sock___net {
	struct {
		struct {
			struct net *net;
		} skc_net;
	} __sk_common;
} __attribute__((preserve_access_index));

struct sock___cg {
	struct {
		struct cgroup *cgroup;
	} sk_cgrp_data;
} __attribute__((preserve_access_index));

struct sock___cgval {
	struct {
		__u64 val;
	} sk_cgrp_data;
} __attribute__((preserve_access_index));

struct door_key {
	__u64 cgroup; /* 0: unknown */
	__u32 netns;  /* the network namespace's inode, as /proc/<pid>/ns/net shows it */
	__u16 port;   /* the local port, host order */
	__u8 public;  /* 1: the other side is an address of the internet */
	__u8 pad;
};

/* Counts since the agent started; user space keeps the last value it saw. */
struct {
	__uint(type, BPF_MAP_TYPE_LRU_HASH);
	__uint(max_entries, 4096);
	__type(key, struct door_key);
	__type(value, __u64);
} doors SEC(".maps");

/* The machine's own addresses, IPv4 as ::ffff:a.b.c.d. A program that calls its own machine by the
 * public address sends from that same address, and nobody from outside was there. */
struct own_key {
	__u8 addr[16];
};

struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 1024);
	__type(key, struct own_key);
	__type(value, __u8);
} own SEC(".maps");

/* An IPv4 address, host order, that isn't a private network's, the machine itself, a link's, a
 * provider's shared one (RFC 6598) or a group's. */
static __always_inline int public4(__u32 a)
{
	__u8 first = a >> 24;
	if (first == 0 || first == 10 || first == 127 || first >= 224)
		return 0;
	if ((a >> 20) == 0xac1) /* 172.16.0.0/12 */
		return 0;
	if ((a >> 16) == 0xc0a8 || (a >> 16) == 0xa9fe) /* 192.168.0.0/16, 169.254.0.0/16 */
		return 0;
	if ((a >> 22) == (0x64400000 >> 22)) /* 100.64.0.0/10 */
		return 0;
	return 1;
}

static __always_inline int public16(const __u32 w[4])
{
	if (!w[0] && !w[1]) {
		if (w[2] == bpf_htonl(0xffff)) /* ::ffff:a.b.c.d */
			return public4(bpf_ntohl(w[3]));
		if (!w[2]) /* ::, ::1 */
			return 0;
	}
	/* Global unicast is 2000::/3; fc00::/7, fe80::/10 and ff00::/8 are outside it. */
	return (((const __u8 *)w)[0] & 0xe0) == 0x20;
}

static __always_inline int from_public(const struct sock *sk)
{
	__u16 family = BPF_CORE_READ(sk, __sk_common.skc_family);
	__u32 w[4] = {};
	if (family == AF_INET) {
		w[2] = bpf_htonl(0xffff);
		w[3] = BPF_CORE_READ(sk, __sk_common.skc_daddr);
	} else if (family == AF_INET6) {
		BPF_CORE_READ_INTO(&w, sk, __sk_common.skc_v6_daddr.in6_u.u6_addr8);
	} else {
		return 0;
	}
	return public16(w) && !bpf_map_lookup_elem(&own, w);
}

static __always_inline __u64 cgroup_of(const struct sock *sk)
{
	struct cgroup *cg = 0;
	if (bpf_core_field_exists(((struct sock___cg *)0)->sk_cgrp_data.cgroup)) {
		cg = BPF_CORE_READ((struct sock___cg *)sk, sk_cgrp_data.cgroup);
	} else if (bpf_core_field_exists(((struct sock___cgval *)0)->sk_cgrp_data.val)) {
		__u64 v = BPF_CORE_READ((struct sock___cgval *)sk, sk_cgrp_data.val);
		if (!(v & 3))
			cg = (struct cgroup *)v;
	}
	return cg ? BPF_CORE_READ(cg, kn, id) : 0;
}

SEC("tp_btf/inet_sock_set_state")
int BPF_PROG(on_accept, const struct sock *sk, const int oldstate, const int newstate)
{
	if (oldstate != TCP_SYN_RECV || newstate != TCP_ESTABLISHED)
		return 0;
	if (BPF_CORE_READ(sk, sk_protocol) != IPPROTO_TCP)
		return 0;
	struct door_key k = {};
	k.port = BPF_CORE_READ(sk, __sk_common.skc_num);
	k.public = from_public(sk);
	k.netns = BPF_CORE_READ((struct sock___net *)sk, __sk_common.skc_net.net, ns.inum);
	k.cgroup = cgroup_of(sk);
	__u64 *n = bpf_map_lookup_elem(&doors, &k);
	if (n) {
		__sync_fetch_and_add(n, 1);
		return 0;
	}
	__u64 one = 1;
	bpf_map_update_elem(&doors, &k, &one, BPF_ANY);
	return 0;
}
