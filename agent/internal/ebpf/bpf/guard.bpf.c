/* SPDX-License-Identifier: GPL-2.0-only OR MIT */
/*
 * What could be a break-in, seen as it happens (Security, ADR-355): programs that start from a
 * temporary folder, from memory only or from a file no image brought, shells where none belong,
 * programs that connect where only attackers do, that read password files, wipe logs or step out
 * of their container.
 *
 * Every program start is looked at here and almost all end here: only what a check could use
 * reaches user space, tens a minute on a busy machine. Nothing is changed or stopped. No command
 * line, no environment, no payload and no file's content is read: a program is its file's path,
 * who started it and whom it talks to.
 *
 * on_start, on_socket: BTF tracepoints, on every kernel this agent supports. The others are fentry
 * programs, which arm64 has from 6.4 on; without them their checks say "couldn't look".
 */
#include "types.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>
#include <bpf/bpf_endian.h>

char LICENSE[] SEC("license") = "Dual MIT/GPL";

#define CORE __attribute__((preserve_access_index))

/* There are no loops here: kernels before 6.3 refuse one whose end falls into its beginning, which
 * is how clang likes to lay them out. Steps are written out instead. */
#define X2(step) step step
#define X4(step) X2(step) X2(step)
#define X8(step) X4(step) X4(step)
#define X16(step) X8(step) X8(step)
#define X30(step) X16(step) X8(step) X4(step) X2(step)
#define X64(step) X16(step) X16(step) X16(step) X16(step)

struct dentry;
struct inode;
struct super_block {
	__u32 s_dev;
	unsigned long s_magic;
	struct dentry *s_root;
} CORE;
struct inode {
	unsigned short i_mode;
	unsigned long i_ino;
	struct super_block *i_sb;
	__u32 i_rdev;
	__u32 i_generation;
} CORE;
/* When an inode last changed: deleting a file is a change. It moved in 6.6 and in 6.11. */
struct guard_time {
	__s64 tv_sec;
};
struct inode___old {
	struct guard_time i_ctime;
} CORE;
struct inode___mid {
	struct guard_time __i_ctime;
} CORE;
struct inode___new {
	__s64 i_ctime_sec;
} CORE;
struct qstr {
	const unsigned char *name;
} CORE;
struct hlist_bl_node {
	void **pprev;
} CORE;
struct dentry {
	struct hlist_bl_node d_hash;
	struct dentry *d_parent;
	struct qstr d_name;
	struct inode *d_inode;
} CORE;
struct vfsmount {
	struct dentry *mnt_root;
} CORE;
struct mount {
	struct mount *mnt_parent;
	struct dentry *mnt_mountpoint;
	struct vfsmount mnt;
} CORE;
struct path {
	struct vfsmount *mnt;
	struct dentry *dentry;
} CORE;
struct file {
	struct path f_path;
	struct inode *f_inode;
	unsigned int f_mode;
	void *private_data;
} CORE;
struct fdtable {
	unsigned int max_fds;
	struct file **fd;
} CORE;
struct files_struct {
	struct fdtable *fdt;
} CORE;
struct socket {
	struct sock *sk;
} CORE;
struct ns_common {
	unsigned int inum;
} CORE;
struct mnt_namespace {
	struct ns_common ns;
} CORE;
struct nsproxy {
	struct mnt_namespace *mnt_ns;
} CORE;
struct pid_namespace {
	unsigned int level;
	struct ns_common ns;
} CORE;
struct mm_struct___guard {
	struct file *exe_file;
} CORE;
struct cred {
	struct {
		__u32 val;
	} euid;
} CORE;
struct inet_sock___guard {
	__be16 inet_sport;
} CORE;
struct tcp_sock___guard {
	__u64 bytes_received;
} CORE;
struct list_head {
	struct list_head *next;
} CORE;
struct signal_struct___guard {
	struct pid *pids[4]; /* by enum pid_type */
} CORE;
struct task_struct___guard {
	struct mm_struct___guard *mm;
	struct signal_struct___guard *signal;
	struct files_struct *files;
	struct nsproxy *nsproxy;
	struct task_struct *group_leader;
	struct list_head thread_node;
	const struct cred *cred;
	unsigned int sessionid; /* the audit session: a login's, inherited by all it starts */
	__u64 start_boottime;
} CORE;

/* What a program is. */
#define F_TEMP 0x1     /* its file is in a folder anybody may write to and nothing stays in */
#define F_MEMORY 0x2   /* it has no file: only memory */
#define F_UPPER 0x4    /* its file isn't in the container's image */
#define F_GONE 0x8     /* its file was deleted */
#define F_SHELL 0x10   /* a shell */
#define F_SOCKET 0x20  /* its input and output are one TCP connection */
#define F_INSIDE 0x40  /* put into a container from outside, not its first program */
#define F_TTY 0x80     /* somebody sits at it */
#define F_MINER 0x100  /* a miner's name */
#define F_SCANNER 0x200 /* a scanning tool's name */
#define F_PACKAGES 0x400 /* a package manager */
#define F_BY_SERVER 0x800 /* started by a web server, a database or an application's runtime */
#define F_BY_LOGIN 0x1000 /* started by sshd: a login's first program */
#define F_DEEP 0x2000  /* its path is deeper than any program's: it counts as a temporary one */
#define F_ON_HOST 0x4000 /* the path is that of its disk: the disk is mounted somewhere else here */

/* What an event is about. */
enum {
	E_START = 1,   /* a program started */
	E_CONNECT = 2, /* one of those connects somewhere */
	E_MARK = 3,    /* any program connects to an address on the agent's list (a: which list) */
	E_READ = 4,    /* a file on the agent's list is opened for reading (a: which) */
	E_WROTE = 5,   /* a file in a folder on the list is opened for writing (a: which folder) */
	E_DELETED = 6, /* a system log is deleted (a: 0 when only its name says that it is one) */
	E_EMPTIED = 7, /* or cut */
	E_ENTERED = 8, /* a process enters the machine's mount namespace from another one */
	E_DOOR = 9,    /* a connection to a watched port opens (a: 1) or closes (a: 0, file_ino: the
			* bytes that came through it, and one for its end) */
	E_SCAN = 10,   /* a program tried its 60th public address on one port within a minute */
	E_KINDS
};

#define NAMES 10
#define NAME_LEN 32
#define UP 4

struct guard_up {
	__u32 pid;
	char exe[16];
};

struct guard_event {
	__u64 start_ns; /* the program's start, nanoseconds since boot, as /proc has it */
	__u64 cgroup;
	__u64 ino; /* its file */
	__u64 file_ino; /* the file an event is about; its folder's for E_WROTE */
	__u32 kind, flags;
	__u32 tgid, uid, session, a;
	__u32 dev;
	__u32 gen; /* tells its file from an earlier one with the same number */
	__u32 changed; /* when its file changed last (or was deleted), in Unix seconds */
	__u32 pad2;
	__u8 addr[16]; /* the other side; IPv4 as ::ffff:a.b.c.d */
	__u16 port;    /* its port, host order */
	__u16 lport;   /* this side's */
	__u16 names;
	__u16 pad;
	char comm[16];
	struct guard_up up[UP]; /* who started it, its parent first */
	char file[NAME_LEN];
	char name[NAMES][NAME_LEN]; /* the file's name, its folder's, and so on up */
};
const struct guard_event *unused_guard_event __attribute__((unused));

struct {
	__uint(type, BPF_MAP_TYPE_RINGBUF);
	__uint(max_entries, 256 * 1024);
} events SEC(".maps");

/* Events that found no room, or were over a second's budget, by their kind: the agent says so. */
struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
	__uint(max_entries, E_KINDS);
	__type(key, __u32);
	__type(value, __u64);
} lost SEC(".maps");

/* Scratch space, one slot for each program: another one can come between on the same CPU. */
enum { S_START, S_SOCKET, S_OPEN, S_UNLINK, S_TRUNCATE, S_FTRUNCATE, S_ENTER, S_LOOK, S_TASK, SLOTS };
struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
	__uint(max_entries, SLOTS);
	__type(key, __u32);
	__type(value, struct guard_event);
} scratch SEC(".maps");

#define DEPTH 24
struct walk {
	__u64 d, m, root, disk_root;
	__u32 n;    /* names so far */
	__u32 disk; /* names up to its disk's own root, 0 when the mount shows only a part of it */
	__u32 deep;
	__u32 first;
	__u64 name[32]; /* where each name is */
	__u64 top[2];   /* the folder below the root, and the one below that */
};
struct {
	__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);
	__uint(max_entries, SLOTS);
	__type(key, __u32);
	__type(value, struct walk);
} walks SEC(".maps");

/* What the agent tells: its own thread and pid namespace (for on_look), the machine's mount
 * namespace, and whether anything is told yet: ALL, or only what is below the cgroups in
 * guard_roots (ADR-211). The level of pid namespaces its /proc shows is the kernel's own word. */
enum { NOTHING, ALL, BELOW };
struct guard_conf {
	__u32 tid, pid_ns, host_mnt, level;
	__u64 ns; /* the pid namespace itself, as level */
	__u32 on, pad;
	__u64 settled; /* how long a server runs before a shell it starts counts, nanoseconds */
};
struct {
	__uint(type, BPF_MAP_TYPE_ARRAY);
	__uint(max_entries, 1);
	__type(key, __u32);
	__type(value, struct guard_conf);
} conf SEC(".maps");

/* Programs by their file's name (at most 15 characters). */
enum { N_SHELL = 1, N_MINER, N_SCANNER, N_SERVER, N_PACKAGES, N_LOGIN, N_BOX };
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 512);
	__type(key, char[16]);
	__type(value, __u8);
} programs SEC(".maps");

/* Folders whose changes matter, by name, and the system's logs. */
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 64);
	__type(key, char[16]);
	__type(value, __u8);
} folders SEC(".maps");
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 64);
	__type(key, char[16]);
	__type(value, __u8);
} logs SEC(".maps");

/* Files with passwords and keys: by number and the first 7 letters of their name. Not by device:
 * btrfs and overlayfs show another one to user space than the kernel's own. */
struct file_key {
	__u64 ino, name;
};
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 2048);
	__type(key, struct file_key);
	__type(value, __u8);
	__uint(map_flags, BPF_F_NO_PREALLOC);
} secrets SEC(".maps");
#define TOKEN 100 /* a pod's service account token: known by its place, not by its number */

/* Addresses on the agent's list; port 0 is any. */
struct mark_key {
	__u8 addr[16];
	__u16 port, pad;
	__u32 pad2;
};
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 32768);
	__type(key, struct mark_key);
	__type(value, __u8);
	__uint(map_flags, BPF_F_NO_PREALLOC);
} marks SEC(".maps");

/* Local ports whose visitors' addresses are wanted: a Docker port open to everybody. */
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 16);
	__type(key, __u16);
	__type(value, __u8);
} doors SEC(".maps");

/* Ports attackers try on one machine after the other, and who tried how many in a minute. */
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 64);
	__type(key, __u16);
	__type(value, __u8);
} scan_ports SEC(".maps");
struct scan_key {
	__u64 cgroup;
	__u32 minute;
	__u16 port, pad;
};
struct scan_val {
	__u64 seen[8]; /* a bit for each address, by its hash */
	__u32 tried, answered, tgid;
	char comm[16];
	__u32 pad;
};
const struct scan_val *unused_scan_val __attribute__((unused));
struct {
	__uint(type, BPF_MAP_TYPE_LRU_HASH);
	__uint(max_entries, 256);
	__type(key, struct scan_key);
	__type(value, struct scan_val);
} scans SEC(".maps");
struct {
	__uint(type, BPF_MAP_TYPE_LRU_HASH);
	__uint(max_entries, 1024);
	__type(key, __u64); /* the socket */
	__type(value, struct scan_key);
} trying SEC(".maps");

/* The same program doing the same is told once in ten minutes; a package manager once a minute,
 * for what it brings is known by the time. */
struct seen_key {
	__u64 cgroup, ino, about;
	__u32 dev, kind;
};
struct {
	__uint(type, BPF_MAP_TYPE_LRU_HASH);
	__uint(max_entries, 8192);
	__type(key, struct seen_key);
	__type(value, __u64);
} seen SEC(".maps");
#define MINUTE_NS (60ULL * 1000000000ULL)
#define AGAIN_NS (10 * MINUTE_NS)

/* Processes whose connections are told: from their start on, or since the agent looked at them
 * (a copy of one that was forked, one from before the agent began). */
struct {
	__uint(type, BPF_MAP_TYPE_LRU_HASH);
	__uint(max_entries, 2048);
	__type(key, __u32);
	__type(value, __u32);
} watched SEC(".maps");

/* A second's budget of events, for each kind and each cgroup its own: a flood of one can't hide the
 * others. All cgroups together (0) have more, so that the agent isn't flooded either. */
struct bucket {
	__u64 second, n;
};
struct budget_key {
	__u64 cgroup;
	__u32 kind, pad;
};
struct {
	__uint(type, BPF_MAP_TYPE_LRU_HASH);
	__uint(max_entries, 4096);
	__type(key, struct budget_key);
	__type(value, struct bucket);
} budget SEC(".maps");
#define PER_SECOND 50
#define ALL_PER_SECOND 300

/* The cgroup filter (ADR-211), as in procs.bpf.c. */
struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, 16);
	__type(key, __u64);
	__type(value, __u8);
} guard_roots SEC(".maps");

static __always_inline int below(struct task_struct *p)
{
	struct cgroup *cg = BPF_CORE_READ(p, cgroups, dfl_cgrp);
	__u64 id;
	X16({
		if (!cg)
			return 0;
		id = BPF_CORE_READ(cg, kn, id);
		if (bpf_map_lookup_elem(&guard_roots, &id))
			return 1;
		cg = (struct cgroup *)BPF_CORE_READ(cg, self.parent);
	})
	return 0;
}

static __always_inline void one_lost(__u32 kind)
{
	__u64 *n = bpf_map_lookup_elem(&lost, &kind);
	if (n)
		*n += 1;
}

static __always_inline struct task_struct *leader_of(struct task_struct *t)
{
	return BPF_CORE_READ((struct task_struct___guard *)t, group_leader);
}

/* A task's process number as the agent's /proc shows it, 0 for one that it doesn't show. */
static __always_inline __u32 pid_of(struct task_struct *t)
{
	__u32 zero = 0;
	struct guard_conf *c = bpf_map_lookup_elem(&conf, &zero);
	__u32 level = c ? c->level : 0;
	if (!level)
		return BPF_CORE_READ(t, tgid);
	struct pid *pp = BPF_CORE_READ(leader_of(t), thread_pid);
	if (BPF_CORE_READ(pp, level) < level)
		return 0; /* outside: the agent can't see it */
	struct upid up = {};
	bpf_probe_read_kernel(&up, sizeof(up), &pp->numbers[level & 31]);
	return !c->ns || (__u64)up.ns == c->ns ? up.nr : 0; /* 0: beside it, another container's */
}

/* Is a task the agent's business: one its /proc shows (in a node that is a container, those of
 * the machine around it aren't), below its cgroups when it has only a part of the machine? */
static __always_inline int in_scope(struct task_struct *p)
{
	__u32 zero = 0;
	struct guard_conf *c = bpf_map_lookup_elem(&conf, &zero);
	if (!c || c->on == NOTHING || !pid_of(p))
		return 0;
	return c->on == ALL || below(p);
}

static __always_inline struct file *exe_of(struct task_struct *t)
{
	return BPF_CORE_READ((struct task_struct___guard *)t, mm, exe_file);
}

static __always_inline const unsigned char *file_name(struct file *f)
{
	return BPF_CORE_READ(f, f_path.dentry, d_name.name);
}

/* A name's first 8 bytes as a number, so that a comparison is one instruction. */
static __always_inline __u64 word(const unsigned char *name)
{
	union {
		char c[8];
		__u64 w;
	} u = {};
	bpf_probe_read_kernel_str(u.c, sizeof(u.c), name);
	return u.w;
}
#define W2(a, b) ((__u64)(a) | (__u64)(b) << 8)
#define W3(a, b, c) (W2(a, b) | (__u64)(c) << 16)
#define W4(a, b, c, d) (W3(a, b, c) | (__u64)(d) << 24)
#define W5(a, b, c, d, e) (W4(a, b, c, d) | (__u64)(e) << 32)
#define W7(a, b, c, d, e, f, g) (W5(a, b, c, d, e) | (__u64)(f) << 40 | (__u64)(g) << 48)

/* A task the verifier knows as one, as a plain number: only that goes to a function of its own. */
static __always_inline __u64 plain(__u32 slot, const void *task)
{
	struct walk *w = bpf_map_lookup_elem(&walks, &slot);
	if (!w)
		return 0;
	*(volatile __u64 *)&w->d = (__u64)task;
	return *(volatile __u64 *)&w->d;
}

/* One step up a file's path; 1 at its end. The state is in the slot. */
static __always_inline int step_up(struct walk *w)
{
	__u64 at = w->d;
	if (at == w->root) {
		struct mount *m = (void *)w->m;
		struct mount *up = BPF_CORE_READ(m, mnt_parent);
		if (up == m || !up) {
			w->deep = 0;
			return 1;
		}
		if (w->first && at == w->disk_root)
			w->disk = w->n;
		w->first = 0;
		w->d = (__u64)BPF_CORE_READ(m, mnt_mountpoint);
		w->m = (__u64)up;
		w->root = (__u64)BPF_CORE_READ(up, mnt.mnt_root);
		return 0;
	}
	struct dentry *d = (void *)at;
	__u64 p = (__u64)BPF_CORE_READ(d, d_parent);
	if (p == at || !p) {
		w->deep = 0;
		return 1;
	}
	__u32 n = w->n;
	__u64 name = (__u64)BPF_CORE_READ(d, d_name.name);
	if (n < DEPTH)
		w->name[n & 31] = name;
	w->top[1] = w->top[0];
	w->top[0] = name;
	w->n = n + 1;
	w->d = p;
	return 0;
}

/* Goes on where walk_path stopped; 1 when that isn't the end either. */
__attribute__((noinline)) int walk_on(__u32 slot)
{
	struct walk *w = bpf_map_lookup_elem(&walks, &slot);
	if (!w || !w->deep)
		return 0;
	X30(if (step_up(w)) return 0;)
	return 1;
}

/*
 * The names of a file's path into the scratch slot, the file's own first. A function of its own,
 * so that the verifier looks at it once.
 */
__attribute__((noinline)) int walk_path(__u32 slot, __u64 file)
{
	struct walk *w = bpf_map_lookup_elem(&walks, &slot);
	if (!w)
		return 0;
	struct file *f = (void *)file;
	struct vfsmount *vm = BPF_CORE_READ(f, f_path.mnt);
	struct dentry *own = BPF_CORE_READ(f, f_path.dentry);
	w->disk_root = (__u64)BPF_CORE_READ(own, d_inode, i_sb, s_root);
	w->d = (__u64)own;
	w->m = (__u64)vm - bpf_core_field_offset(struct mount, mnt);
	w->root = (__u64)BPF_CORE_READ(vm, mnt_root);
	w->n = 0;
	w->disk = 0;
	w->first = 1;
	w->deep = 1;
	X30(if (step_up(w)) return 0;)
	return 1;
}

/* Is a path of n names, walked into the slot, in a temporary folder? With n 0 the whole of it,
 * however deep, else that of its disk. */
__attribute__((noinline)) int in_temp(__u32 slot, __u32 n)
{
	struct walk *w = bpf_map_lookup_elem(&walks, &slot);
	if (!w || n > DEPTH || (n ? n : w->n) < 2)
		return 0;
	__u64 a = word((void *)(n ? w->name[(n - 1) & 31] : w->top[0]));
	if (a == W3('t', 'm', 'p'))
		return 1;
	if (a != W3('v', 'a', 'r') && a != W3('d', 'e', 'v') && a != W3('r', 'u', 'n'))
		return 0;
	__u64 b = word((void *)(n ? w->name[(n - 2) & 31] : w->top[1]));
	if (b == W3('t', 'm', 'p'))
		return a == W3('v', 'a', 'r');
	if (b == W3('s', 'h', 'm'))
		return a != W3('v', 'a', 'r');
	return b == W4('u', 's', 'e', 'r') && a == W3('r', 'u', 'n');
}

#define OVERLAY 0x794c7630
/* overlayfs keeps the writable copy's dentry right behind the inode it shows. */
static __always_inline int in_upper(struct inode *i)
{
	if (BPF_CORE_READ(i, i_sb, s_magic) != OVERLAY)
		return 0;
	struct dentry *upper = 0;
	bpf_probe_read_kernel(&upper, sizeof(upper), (void *)i + bpf_core_type_size(struct inode));
	return upper != 0;
}

static __always_inline struct file *fd_file(struct task_struct *t, int fd)
{
	struct fdtable *ft = BPF_CORE_READ((struct task_struct___guard *)t, files, fdt);
	struct file **fds = BPF_CORE_READ(ft, fd);
	struct file *f = 0;
	if (fds)
		bpf_probe_read_kernel(&f, sizeof(f), fds + fd);
	return f;
}

#define S_IFMT 0170000
#define S_IFSOCK 0140000
#define S_IFCHR 0020000

/* The TCP connection behind an open file; 0 when it is something else. */
static __always_inline struct sock *tcp_of(struct file *f)
{
	if (!f || (BPF_CORE_READ(f, f_inode, i_mode) & S_IFMT) != S_IFSOCK)
		return 0;
	struct socket *so = BPF_CORE_READ(f, private_data);
	struct sock *sk = BPF_CORE_READ(so, sk);
	if (!sk)
		return 0;
	__u16 family = BPF_CORE_READ(sk, __sk_common.skc_family);
	if (family != AF_INET && family != AF_INET6)
		return 0;
	return BPF_CORE_READ(sk, sk_protocol) == IPPROTO_TCP ? sk : 0;
}

static __always_inline void other_side(const struct sock *sk, __u8 addr[16])
{
	__builtin_memset(addr, 0, 16);
	if (BPF_CORE_READ(sk, __sk_common.skc_family) == AF_INET6) {
		bpf_core_read(addr, 16, &sk->__sk_common.skc_v6_daddr);
		return;
	}
	__be32 a = BPF_CORE_READ(sk, __sk_common.skc_daddr);
	addr[10] = addr[11] = 0xff;
	__builtin_memcpy(addr + 12, &a, 4);
}

static __always_inline __u8 named(const unsigned char *exe, const char *comm)
{
	char k[16] = {};
	bpf_probe_read_kernel_str(k, sizeof(k), exe);
	__u8 *v = bpf_map_lookup_elem(&programs, k);
	__u8 kind = v ? *v : 0;
	/* busybox is called what it was called as; dnf and pip are scripts of an interpreter. */
	if (kind && kind != N_BOX && kind != N_SERVER)
		return kind;
	v = bpf_map_lookup_elem(&programs, comm);
	if (!v || (kind != N_BOX && *v != N_PACKAGES && *v != N_SCANNER))
		return kind == N_BOX ? 0 : kind;
	return *v;
}

static __always_inline __u32 changed(struct inode *i)
{
	if (bpf_core_field_exists(((struct inode___new *)0)->i_ctime_sec))
		return BPF_CORE_READ((struct inode___new *)i, i_ctime_sec);
	if (bpf_core_field_exists(((struct inode___mid *)0)->__i_ctime))
		return BPF_CORE_READ((struct inode___mid *)i, __i_ctime.tv_sec);
	return BPF_CORE_READ((struct inode___old *)i, i_ctime.tv_sec);
}

/*
 * What a task's program is: its flags, and its file into the slot's event. Its own walk; the
 * names are copied only when somebody wants them (names_into).
 */
__attribute__((noinline)) int program(__u32 slot, __u64 task)
{
	struct guard_event *e = bpf_map_lookup_elem(&scratch, &slot);
	struct walk *w = bpf_map_lookup_elem(&walks, &slot);
	struct task_struct *p = (void *)task;
	if (!e || !w)
		return 0;
	struct file *f = exe_of(p);
	w->n = 0;
	e->ino = 0;
	e->dev = 0;
	e->gen = 0;
	e->changed = 0;
	/* Clean to its end: it is looked up by all of its 16 bytes. The process's, not the thread's. */
	__builtin_memset(e->comm, 0, sizeof(e->comm));
	BPF_CORE_READ_STR_INTO(&e->comm, leader_of(p), comm);
	if (!f)
		return 0; /* a kernel thread, or on its way out */
	__u32 flags = 0;
	struct inode *ino = BPF_CORE_READ(f, f_inode);
	const unsigned char *own = file_name(f);
	e->ino = BPF_CORE_READ(ino, i_ino);
	e->dev = BPF_CORE_READ(ino, i_sb, s_dev);
	e->gen = BPF_CORE_READ(ino, i_generation);
	if ((word(own) & 0xffffffffffffULL) == (W5('m', 'e', 'm', 'f', 'd') | (__u64)':' << 40))
		flags |= F_MEMORY;
	int more = walk_path(slot, (__u64)f);
	X8(if (more) more = walk_on(slot);) /* down to 270 folders */
	if (w->deep)
		flags |= F_DEEP | F_TEMP;
	else if (in_temp(slot, 0))
		flags |= F_TEMP;
	else if (w->disk && in_temp(slot, w->disk))
		flags |= F_TEMP | F_ON_HOST;
	if (in_upper(ino))
		flags |= F_UPPER;
	if (!(flags & F_MEMORY) && !BPF_CORE_READ(f, f_path.dentry, d_hash.pprev))
		flags |= F_GONE;
	if (flags & (F_UPPER | F_GONE))
		e->changed = changed(ino);
	switch (named(own, e->comm)) {
	case N_SHELL:
		flags |= F_SHELL;
		break;
	case N_MINER:
		flags |= F_MINER;
		break;
	case N_SCANNER:
		flags |= F_SCANNER;
		break;
	case N_PACKAGES:
		flags |= F_PACKAGES;
		break;
	}
	if (!w->n) { /* no folder at all: a memfd */
		w->name[0] = (__u64)own;
		w->n = 1;
	}
	return flags;
}

/* A program whose parent ended before it is given to the first process of its container, or to one
 * above it that asked for such: that one didn't start it. It is still in the session of whoever did.
 * One that leads a session of its own can't be told apart: its parent counts. */
#define SESSION 3
static __always_inline int left_behind(struct task_struct *p)
{
	struct task_struct *up = BPF_CORE_READ(p, real_parent);
	struct pid *its = BPF_CORE_READ((struct task_struct___guard *)p, signal, pids[SESSION]);
	return up && its != BPF_CORE_READ((struct task_struct___guard *)up, signal, pids[SESSION]) &&
	       its != BPF_CORE_READ(leader_of(p), thread_pid);
}

static __always_inline struct task_struct *one_up(struct guard_up *u, struct task_struct *t)
{
	u->pid = 0;
	__builtin_memset(u->exe, 0, sizeof(u->exe));
	struct task_struct *up = t ? BPF_CORE_READ(t, real_parent) : 0;
	if (!up)
		return 0;
	u->pid = pid_of(up);
	struct file *f = exe_of(up);
	if (f)
		bpf_probe_read_kernel_str(u->exe, sizeof(u->exe), file_name(f));
	return up;
}

/* The rest of an event: the program's names, who it is and who started it. */
__attribute__((noinline)) int identity(__u32 slot, __u64 task, __u32 flags)
{
	struct guard_event *e = bpf_map_lookup_elem(&scratch, &slot);
	struct walk *w = bpf_map_lookup_elem(&walks, &slot);
	struct task_struct *p = (void *)task;
	if (!e || !w)
		return 0;
	__u32 n = w->n;
	if (flags & F_ON_HOST)
		n = w->disk;
	e->names = n;
#define ONE_NAME(i)                                                                                \
	if (i < n)                                                                                 \
		bpf_probe_read_kernel_str(e->name[i], NAME_LEN, (void *)w->name[i]);               \
	else                                                                                       \
		e->name[i][0] = 0;
	ONE_NAME(0) ONE_NAME(1) ONE_NAME(2) ONE_NAME(3) ONE_NAME(4)
	ONE_NAME(5) ONE_NAME(6) ONE_NAME(7) ONE_NAME(8) ONE_NAME(9)
	e->flags = flags;
	e->tgid = pid_of(p);
	e->start_ns = BPF_CORE_READ((struct task_struct___guard *)leader_of(p), start_boottime);
	e->cgroup = BPF_CORE_READ(p, cgroups, dfl_cgrp, kn, id);
	e->uid = BPF_CORE_READ((struct task_struct___guard *)p, cred, euid.val);
	e->session = 0;
	if (bpf_core_field_exists(((struct task_struct___guard *)0)->sessionid))
		e->session = BPF_CORE_READ((struct task_struct___guard *)p, sessionid);
	e->pad = 0;
	e->pad2 = 0;
	p = one_up(&e->up[0], left_behind(p) ? 0 : p);
	p = one_up(&e->up[1], p);
	p = one_up(&e->up[2], p);
	one_up(&e->up[3], p);
	return 0;
}

static __always_inline struct guard_event *blank(__u32 slot, __u32 kind)
{
	struct guard_event *e = bpf_map_lookup_elem(&scratch, &slot);
	if (!e)
		return 0;
	e->kind = kind;
	e->file_ino = 0;
	e->a = 0;
	e->port = 0;
	e->lport = 0;
	e->file[0] = 0;
	__builtin_memset(e->addr, 0, 16);
	return e;
}

/* Is this news? `about` tells two events of one program apart. */
static __always_inline int news(struct guard_event *e, __u64 cgroup, __u64 about, __u64 again)
{
	struct seen_key k = {.cgroup = cgroup, .ino = e->ino, .about = about, .dev = e->dev ^ e->gen, .kind = e->kind};
	__u64 now = bpf_ktime_get_ns();
	__u64 *last = bpf_map_lookup_elem(&seen, &k);
	if (last && now - *last < again)
		return 0;
	bpf_map_update_elem(&seen, &k, &now, BPF_ANY);
	return 1;
}

/* Has a cgroup, or all together, room for one more this second? */
static __always_inline int room(__u64 cgroup, __u32 kind, __u64 most)
{
	struct budget_key k = {.cgroup = cgroup, .kind = kind};
	__u64 s = bpf_ktime_get_ns() / 1000000000ULL;
	struct bucket *b = bpf_map_lookup_elem(&budget, &k);
	if (!b) {
		struct bucket first = {.second = s, .n = 1};
		bpf_map_update_elem(&budget, &k, &first, BPF_ANY);
		return 1;
	}
	if (b->second != s) {
		b->second = s;
		b->n = 0;
	}
	/* Two at a time may read the same number. An atomic that answers it needs 5.12. */
	__u64 n = b->n;
	__sync_fetch_and_add(&b->n, 1);
	return n < most;
}

static __always_inline void send(struct guard_event *e)
{
	__u32 kind = e->kind;
	if (kind >= E_KINDS)
		return;
	if (!room(e->cgroup ? e->cgroup : 1, kind, PER_SECOND) || !room(0, kind, ALL_PER_SECOND) ||
	    bpf_ringbuf_output(&events, e, sizeof(*e), 0))
		one_lost(kind);
}

/* What an event other than a start says about the process that is running now. */
static __always_inline struct guard_event *current_did(__u32 slot, __u32 kind, __u64 about, struct guard_event *e)
{
	struct task_struct *t = (void *)bpf_get_current_task();
	__u32 flags = program(slot, (__u64)t);
	if (!news(e, bpf_get_current_cgroup_id(), about, AGAIN_NS))
		return 0;
	identity(slot, (__u64)t, flags);
	return e;
}

/* Has a server run for a while? One that starts runs its start script's shells. Many have a thread or
 * a worker for each visitor, so what counts is the process that all of them come from. */
static __always_inline int at_work(struct task_struct *server, __u64 ino)
{
	__u32 zero = 0;
	struct guard_conf *c = bpf_map_lookup_elem(&conf, &zero);
	server = leader_of(server);
	X2({
		struct task_struct *up = BPF_CORE_READ(server, real_parent);
		struct file *f = up ? exe_of(up) : 0;
		if (f && BPF_CORE_READ(f, f_inode, i_ino) == ino)
			server = up;
	})
	return c && bpf_ktime_get_ns() - BPF_CORE_READ(server, start_time) >= c->settled;
}

SEC("tp_btf/sched_process_exec")
int BPF_PROG(on_start, struct task_struct *p, int old_pid, struct linux_binprm *bprm)
{
	if (!in_scope(p))
		return 0;
	struct guard_event *e = blank(S_START, E_START);
	if (!e)
		return 0;
	__u64 task = plain(S_START, p);
	__u32 flags = program(S_START, task);
	struct task_struct *parent = BPF_CORE_READ(p, real_parent);
	struct file *pf = parent ? exe_of(parent) : 0;
	__u64 pino = pf ? BPF_CORE_READ(pf, f_inode, i_ino) : 0;
	__u64 about = pino;
	__u8 by = 0;
	if (pf && !left_behind(p)) {
		char comm[16] = {};
		BPF_CORE_READ_STR_INTO(&comm, parent, comm);
		by = named(file_name(pf), comm);
	}
	if (by == N_LOGIN) {
		flags |= F_BY_LOGIN;
		about = BPF_CORE_READ(p, start_time); /* every login is news */
	}
	if (flags & F_SHELL) {
		struct file *in = fd_file(p, 0);
		struct sock *sk = tcp_of(in);
		if (sk && sk == tcp_of(fd_file(p, 1))) {
			flags |= F_SOCKET;
			other_side(sk, e->addr);
			e->port = bpf_ntohs(BPF_CORE_READ(sk, __sk_common.skc_dport));
			e->lport = BPF_CORE_READ(sk, __sk_common.skc_num);
			about = BPF_CORE_READ(p, start_time);
		} else if (in && (BPF_CORE_READ(in, f_inode, i_mode) & S_IFMT) == S_IFCHR &&
			   (BPF_CORE_READ(in, f_inode, i_rdev) >> 20) == 136) {
			flags |= F_TTY;
		}
		struct pid *pp = BPF_CORE_READ(p, thread_pid);
		unsigned int level = BPF_CORE_READ(pp, level);
		if (parent && level > BPF_CORE_READ(parent, thread_pid, level) && level < 32) {
			struct upid u = {};
			bpf_probe_read_kernel(&u, sizeof(u), &pp->numbers[level & 31]);
			if (u.nr != 1)
				flags |= F_INSIDE;
		}
		if (by == N_SERVER && at_work(parent, pino))
			flags |= F_BY_SERVER;
	}
	__u32 wanted = F_TEMP | F_MEMORY | F_GONE | F_SOCKET | F_MINER | F_SCANNER;
	if (flags & wanted) {
		__u32 tgid = bpf_get_current_pid_tgid() >> 32;
		bpf_map_update_elem(&watched, &tgid, &flags, BPF_ANY);
	}
	wanted |= F_UPPER | F_PACKAGES | F_BY_SERVER | F_BY_LOGIN;
	if (!(flags & wanted) && (flags & (F_INSIDE | F_TTY)) != (F_INSIDE | F_TTY))
		return 0;
	if (!news(e, bpf_get_current_cgroup_id(), about ^ ((__u64)flags << 48), flags & F_PACKAGES ? MINUTE_NS : AGAIN_NS))
		return 0;
	identity(S_START, task, flags);
	send(e);
	return 0;
}

/* One of the internet's own addresses: not this machine's, a private network's or a provider's. */
static __always_inline int is_public(const __u8 a[16])
{
	__u64 half[2];
	__builtin_memcpy(half, a, 16);
	if (half[0] || (half[1] & 0xffffffffULL) != 0xffff0000ULL)
		return (a[0] & 0xe0) == 0x20; /* 2000::/3 */
	if (a[12] == 0 || a[12] == 10 || a[12] == 127 || a[12] >= 224)
		return 0;
	if (a[12] == 172 && (a[13] & 0xf0) == 16)
		return 0;
	if (a[12] == 192 && a[13] == 168)
		return 0;
	if (a[12] == 169 && a[13] == 254)
		return 0;
	return a[12] != 100 || (a[13] & 0xc0) != 64;
}

#define MANY 60
/* The same address in the same minute sets the same bit: 512 of them, enough to count to 60.
 * Answers 1 at the 60th. */
static __always_inline int tried(const struct sock *sk, const __u8 addr[16], __u16 port)
{
	if (!bpf_map_lookup_elem(&scan_ports, &port) || !is_public(addr))
		return 0;
	struct scan_key k = {};
	k.cgroup = bpf_get_current_cgroup_id();
	k.minute = bpf_ktime_get_ns() / 60000000000ULL;
	k.port = port;
	struct scan_val *v = bpf_map_lookup_elem(&scans, &k);
	if (!v) {
		struct scan_val first = {};
		bpf_map_update_elem(&scans, &k, &first, BPF_NOEXIST);
		v = bpf_map_lookup_elem(&scans, &k);
		if (!v)
			return 0;
	}
	__u64 half[2];
	__builtin_memcpy(half, addr, 16);
	__u32 h = ((half[0] * 31 + half[1]) * 0x9e3779b97f4a7c15ULL) >> 55; /* 9 bits */
	__u64 bit = 1ULL << (h & 63);
	__u64 *bits = &v->seen[(h >> 6) & 7];
	if (*bits & bit)
		return 0;
	*bits |= bit;
	if (!v->tried) {
		v->tgid = pid_of((struct task_struct *)bpf_get_current_task());
		bpf_get_current_comm(v->comm, sizeof(v->comm));
	}
	/* Two at a time may both read 59: `news` tells it once. */
	__u32 n = v->tried + 1;
	__sync_fetch_and_add(&v->tried, 1);
	__u64 id = (__u64)sk;
	bpf_map_update_elem(&trying, &id, &k, BPF_ANY);
	return n == MANY || n == MANY + 1;
}

#define TCP_SYN_RECV 3

/* A connection to a watched port: who, and when it opened and closed. */
static __always_inline void at_door(const struct sock *sk, __u32 open)
{
	/* Its other copy (skc_num) is taken back before a connection is closed. */
	__u16 port = bpf_ntohs(BPF_CORE_READ((struct inet_sock___guard *)sk, inet_sport));
	if (!bpf_map_lookup_elem(&doors, &port))
		return;
	struct guard_event *e = blank(S_SOCKET, E_DOOR);
	if (!e)
		return;
	/* In softirq: the current task is anybody, so nothing is said about it. */
	e->a = open;
	e->lport = port;
	e->port = bpf_ntohs(BPF_CORE_READ(sk, __sk_common.skc_dport));
	other_side(sk, e->addr);
	e->start_ns = bpf_ktime_get_ns();
	if (!open)
		e->file_ino = BPF_CORE_READ((struct tcp_sock___guard *)sk, bytes_received);
	e->cgroup = e->ino = 0;
	e->dev = e->gen = e->changed = e->flags = e->tgid = e->uid = e->session = 0;
	e->names = 0;
	e->comm[0] = 0;
	e->up[0].pid = 0;
	e->up[0].exe[0] = 0;
	send(e);
}

/* A shell connects by itself only when it is told to (bash's /dev/tcp). */
static __always_inline int a_shell(void)
{
	char comm[16] = {};
	bpf_get_current_comm(comm, sizeof(comm));
	__u8 *v = bpf_map_lookup_elem(&programs, comm);
	return v && *v == N_SHELL;
}

SEC("tp_btf/inet_sock_set_state")
int BPF_PROG(on_socket, const struct sock *sk, const int oldstate, const int newstate)
{
	if (newstate == TCP_ESTABLISHED && oldstate == TCP_SYN_SENT) {
		__u64 id = (__u64)sk;
		struct scan_key *k = bpf_map_lookup_elem(&trying, &id);
		if (k) {
			struct scan_val *v = bpf_map_lookup_elem(&scans, k);
			if (v)
				__sync_fetch_and_add(&v->answered, 1);
			bpf_map_delete_elem(&trying, &id);
		}
		return 0;
	}
	if (newstate == TCP_ESTABLISHED && oldstate == TCP_SYN_RECV) {
		at_door(sk, 1);
		return 0;
	}
	if (newstate == TCP_CLOSE) {
		if (oldstate == TCP_SYN_SENT) { /* nobody answered; its memory is another's soon */
			__u64 id = (__u64)sk;
			bpf_map_delete_elem(&trying, &id);
		} else {
			at_door(sk, 0);
		}
		return 0;
	}
	if (oldstate != TCP_CLOSE || newstate != TCP_SYN_SENT)
		return 0;
	if (BPF_CORE_READ(sk, sk_protocol) != IPPROTO_TCP)
		return 0;
	/* connect(): the current task is the one that connects. */
	if (!in_scope((struct task_struct *)bpf_get_current_task()))
		return 0;
	struct mark_key k = {};
	other_side(sk, k.addr);
	__u16 port = bpf_ntohs(BPF_CORE_READ(sk, __sk_common.skc_dport));
	int many = tried(sk, k.addr, port);
	__u32 tgid = bpf_get_current_pid_tgid() >> 32;
	__u32 kind = 0, which = 0;
	k.port = port;
	__u8 *mark = bpf_map_lookup_elem(&marks, &k);
	if (!mark) {
		k.port = 0;
		mark = bpf_map_lookup_elem(&marks, &k);
	}
	if (mark) {
		kind = E_MARK;
		which = *mark;
	} else if (many) {
		kind = E_SCAN;
	} else if (bpf_map_lookup_elem(&watched, &tgid) || a_shell()) {
		kind = E_CONNECT;
	} else {
		return 0;
	}
	struct guard_event *e = blank(S_SOCKET, kind);
	if (!e)
		return 0;
	e->a = which;
	e->port = port;
	e->lport = BPF_CORE_READ(sk, __sk_common.skc_num);
	other_side(sk, e->addr);
	__u64 about;
	__builtin_memcpy(&about, e->addr + 8, 8);
	if (current_did(S_SOCKET, kind, about ^ port, e))
		send(e);
	return 0;
}

#define FMODE_READ 1
#define FMODE_WRITE 2
#define TMPFS 0x01021994

static __always_inline __u8 *listed(void *map, const unsigned char *name)
{
	char k[16] = {};
	if (bpf_probe_read_kernel_str(k, sizeof(k), name) >= (long)sizeof(k))
		return 0; /* longer than any on the list */
	return bpf_map_lookup_elem(map, k);
}

SEC("fentry/security_file_open")
int BPF_PROG(on_open, struct file *f)
{
	unsigned int mode = BPF_CORE_READ(f, f_mode);
	struct inode *i = BPF_CORE_READ(f, f_inode);
	struct dentry *d = BPF_CORE_READ(f, f_path.dentry);
	struct file_key k = {};
	__u32 kind = 0, which = 0;
	const unsigned char *name = BPF_CORE_READ(d, d_name.name);
	k.ino = BPF_CORE_READ(i, i_ino);
	k.name = word(name);
	/* One that is opened for both is read, too. */
	__u8 *v = mode & FMODE_READ ? bpf_map_lookup_elem(&secrets, &k) : 0;
	if (v) {
		kind = E_READ;
		which = *v;
	} else if (mode & FMODE_WRITE) {
		struct dentry *dir = BPF_CORE_READ(d, d_parent);
		v = listed(&folders, BPF_CORE_READ(dir, d_name.name));
		if (!v)
			return 0;
		kind = E_WROTE;
		which = *v;
		k.ino = BPF_CORE_READ(dir, d_inode, i_ino);
	} else {
		if (k.name != W5('t', 'o', 'k', 'e', 'n') || BPF_CORE_READ(i, i_sb, s_magic) != TMPFS ||
		    (word(BPF_CORE_READ(d, d_parent, d_name.name)) & 0xffff) != W2('.', '.'))
			return 0;
		kind = E_READ;
		which = TOKEN;
	}
	if (!in_scope((struct task_struct *)bpf_get_current_task()))
		return 0;
	struct guard_event *e = blank(S_OPEN, kind);
	if (!e)
		return 0;
	e->a = which;
	e->file_ino = k.ino;
	if (kind == E_WROTE)
		bpf_probe_read_kernel_str(e->file, sizeof(e->file), name);
	/* A token by its pod alone; another file by its number; one that is written also by its name. */
	__u64 about = kind == E_WROTE ? k.ino ^ (k.name << 1) : which == TOKEN ? TOKEN : k.ino;
	if (current_did(S_OPEN, kind, about, e))
		send(e);
	return 0;
}

enum { NO_LOG, NAMED, SYSTEM };
/* A system's log: its name is on the list and its folder /var/log or one below; or a journal. One
 * that is only NAMED like it may be, on a disk or a part of one of its own: the agent knows it by its
 * number. */
static __always_inline int system_log(struct dentry *d)
{
	struct dentry *p = BPF_CORE_READ(d, d_parent);
	if (word(BPF_CORE_READ(p, d_parent, d_name.name)) != W7('j', 'o', 'u', 'r', 'n', 'a', 'l') &&
	    !listed(&logs, BPF_CORE_READ(d, d_name.name)))
		return NO_LOG;
	/* /var/log, /var/log/audit, /var/log/journal/<machine>. The files of a container that a runtime
	 * takes away lie in a folder of their own, and so does what else has a "var" further down. */
	X4({
		if (word(BPF_CORE_READ(p, d_name.name)) == W3('l', 'o', 'g') &&
		    word(BPF_CORE_READ(p, d_parent, d_name.name)) == W3('v', 'a', 'r')) {
			p = BPF_CORE_READ(p, d_parent, d_parent);
			return p == BPF_CORE_READ(p, d_parent) ? SYSTEM : NAMED;
		}
		p = BPF_CORE_READ(p, d_parent);
	})
	return NAMED;
}

static __always_inline int log_event(__u32 slot, __u32 kind, struct dentry *d)
{
	int is = system_log(d);
	if (is == NO_LOG || !in_scope((struct task_struct *)bpf_get_current_task()))
		return 0;
	struct guard_event *e = blank(slot, kind);
	if (!e)
		return 0;
	e->a = is == SYSTEM;
	struct inode *i = BPF_CORE_READ(d, d_inode);
	e->file_ino = BPF_CORE_READ(i, i_ino);
	bpf_probe_read_kernel_str(e->file, sizeof(e->file), BPF_CORE_READ(d, d_name.name));
	if (current_did(slot, kind, e->file_ino, e))
		send(e);
	return 0;
}

SEC("fentry/security_inode_unlink")
int BPF_PROG(on_unlink, struct inode *dir, struct dentry *d)
{
	return log_event(S_UNLINK, E_DELETED, d);
}

SEC("fentry/security_path_truncate")
int BPF_PROG(on_truncate, const struct path *path)
{
	return log_event(S_TRUNCATE, E_EMPTIED, BPF_CORE_READ(path, dentry));
}

/* 6.2 split this off the one above. */
SEC("fentry/security_file_truncate")
int BPF_PROG(on_ftruncate, struct file *f)
{
	return log_event(S_FTRUNCATE, E_EMPTIED, BPF_CORE_READ(f, f_path.dentry));
}

/* A process moves into the machine's own mount namespace. A runtime goes the other way. */
SEC("fentry/switch_task_namespaces")
int BPF_PROG(on_enter, struct task_struct *t, struct nsproxy *to)
{
	__u32 zero = 0;
	struct guard_conf *c = bpf_map_lookup_elem(&conf, &zero);
	if (!c || !c->host_mnt || !to || BPF_CORE_READ(to, mnt_ns, ns.inum) != c->host_mnt)
		return 0;
	__u32 from = BPF_CORE_READ((struct task_struct___guard *)t, nsproxy, mnt_ns, ns.inum);
	if (!from || from == c->host_mnt || !in_scope(t))
		return 0;
	struct guard_event *e = blank(S_ENTER, E_ENTERED);
	if (!e)
		return 0;
	if (current_did(S_ENTER, E_ENTERED, 0, e))
		send(e);
	return 0;
}

/*
 * The agent asks about one process by reading its /proc/<pid>/stat, as it does anyway: this runs
 * inside that read, with the process at hand, and answers the one thread that asks. No right to
 * trace is used, so it works where AppArmor or a missing capability hides /proc/<pid>/exe.
 */
#define CONNS 8 /* a power of two: one_file masks its index */
struct guard_conn {
	__u8 addr[16];
	__u16 port, lport;
	__u32 state;
};
struct guard_looked {
	struct guard_event e;
	struct guard_conn conn[CONNS];
	__u32 conns, mnt_ns;
};
const struct guard_looked *unused_guard_looked __attribute__((unused));
struct {
	__uint(type, BPF_MAP_TYPE_ARRAY);
	__uint(max_entries, 1);
	__type(key, __u32);
	__type(value, struct guard_looked);
} looked SEC(".maps");
struct seq_file;

static __always_inline void one_file(struct guard_looked *l, struct file **fds, __u32 i)
{
	struct file *f = 0;
	bpf_probe_read_kernel(&f, sizeof(f), fds + i);
	struct sock *sk = tcp_of(f);
	if (!sk)
		return;
	__u32 state = BPF_CORE_READ(sk, __sk_common.skc_state);
	__u16 port = BPF_CORE_READ(sk, __sk_common.skc_dport);
	__u32 n = l->conns;
	if (!port || state == TCP_CLOSE || n >= CONNS)
		return; /* it listens */
	/* Bounded again where the verifier sees it: clang drops a mask it finds needless. */
	__u64 at = n;
	asm volatile("%[at] &= 7" : [at] "+r"(at));
	struct guard_conn *c = &l->conn[at];
	other_side(sk, c->addr);
	c->port = bpf_ntohs(port);
	c->lport = BPF_CORE_READ(sk, __sk_common.skc_num);
	c->state = state;
	l->conns = n + 1;
}

/* The open TCP connections of a task, from its first files. */
__attribute__((noinline)) int connections(__u64 task)
{
	__u32 zero = 0;
	struct guard_looked *l = bpf_map_lookup_elem(&looked, &zero);
	struct task_struct *t = (void *)task;
	if (!l)
		return 0;
	l->conns = 0;
	struct fdtable *ft = BPF_CORE_READ((struct task_struct___guard *)t, files, fdt);
	struct file **fds = BPF_CORE_READ(ft, fd);
	__u32 max = BPF_CORE_READ(ft, max_fds), i = 0;
	if (!fds)
		return 0;
	X64({
		if (i >= max)
			return 0;
		one_file(l, fds, i);
		i++;
	})
	return 0;
}

/* The thread after a process's first one, which lives on when that has ended: 0 when there is none.
 * The first one stays in the list until the whole process is over. */
static __always_inline struct task_struct *second_of(struct task_struct *leader)
{
	__u64 at = (__u64)BPF_CORE_READ((struct task_struct___guard *)leader, thread_node.next);
	if (!at)
		return 0;
	struct task_struct *t = (void *)(at - bpf_core_field_offset(struct task_struct___guard, thread_node));
	return t != leader && leader_of(t) == leader ? t : 0;
}

/* All that is told about one process, into the map: `t` is one of its threads that has a program. */
static __always_inline struct guard_looked *look_at(__u32 slot, struct task_struct *t)
{
	__u32 zero = 0;
	struct guard_event *e = blank(slot, 0);
	struct guard_looked *l = bpf_map_lookup_elem(&looked, &zero);
	if (!e || !l)
		return 0;
	__u64 task = plain(slot, t);
	__u32 flags = program(slot, task);
	struct sock *sk = tcp_of(fd_file(t, 0));
	if (sk && sk == tcp_of(fd_file(t, 1)))
		flags |= F_SOCKET;
	/* From now on its connections are told. Not those of one whose file an upgrade deleted. */
	if (flags & (F_TEMP | F_MEMORY | F_MINER | F_SCANNER) || (flags & (F_SOCKET | F_SHELL)) == (F_SOCKET | F_SHELL)) {
		__u32 tgid = BPF_CORE_READ(t, tgid);
		bpf_map_update_elem(&watched, &tgid, &flags, BPF_ANY);
	}
	identity(slot, task, flags);
	connections(task);
	l->mnt_ns = BPF_CORE_READ((struct task_struct___guard *)t, nsproxy, mnt_ns, ns.inum);
	bpf_probe_read_kernel(&l->e, sizeof(l->e), e);
	return l;
}

SEC("fentry/proc_tgid_stat")
int BPF_PROG(on_look, struct seq_file *m, struct pid_namespace *ns, struct pid *pid, struct task_struct *t)
{
	__u32 zero = 0;
	struct guard_conf *c = bpf_map_lookup_elem(&conf, &zero);
	if (!c || !c->tid)
		return 0;
	struct task_struct *cur = (void *)bpf_get_current_task();
	struct pid *cp = BPF_CORE_READ(cur, thread_pid);
	struct upid cu = {};
	bpf_probe_read_kernel(&cu, sizeof(cu), &cp->numbers[BPF_CORE_READ(cp, level) & 31]);
	if (cu.nr != c->tid || BPF_CORE_READ((struct pid_namespace *)cu.ns, ns.inum) != c->pid_ns)
		return 0;
	c->level = BPF_CORE_READ(ns, level);
	c->ns = (__u64)ns;
	if (!exe_of(t)) {
		struct task_struct *next = second_of(t);
		if (next)
			t = next;
	}
	look_at(S_LOOK, t);
	return 0;
}

/*
 * All about every process, from the kernel's own list: nobody can hide one from it by changing
 * what /proc shows. It runs only when the agent reads it, and shows the processes of the agent's
 * own pid namespace: the machine's on a server, not on a node.
 */
struct bpf_iter_meta {
	struct seq_file *seq;
} CORE;
struct bpf_iter__task {
	struct bpf_iter_meta *meta;
	struct task_struct *task;
} CORE;

SEC("iter/task")
int each_task(struct bpf_iter__task *ctx)
{
	__u32 zero = 0;
	struct task_struct *t = ctx->task;
	struct guard_conf *c = bpf_map_lookup_elem(&conf, &zero);
	if (!t || !c)
		return 0;
	/* A process is its first thread, or the next one when that has ended before the others. One
	 * without a program is the kernel's own, or over. */
	struct task_struct *leader = leader_of(t);
	if (!exe_of(t) || (t != leader && (exe_of(leader) || second_of(leader) != t)))
		return 0;
	struct pid *own = BPF_CORE_READ((struct task_struct *)bpf_get_current_task(), thread_pid);
	struct upid nr = {};
	__u32 level = BPF_CORE_READ(own, level);
	bpf_probe_read_kernel(&nr, sizeof(nr), &own->numbers[level & 31]);
	c->level = level;
	c->ns = (__u64)nr.ns;
	struct guard_looked *l = look_at(S_TASK, t);
	if (l)
		bpf_seq_write(ctx->meta->seq, l, sizeof(*l));
	return 0;
}
