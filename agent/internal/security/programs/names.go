// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
)

// Names are what a program's file name says, for the kernel's filter. A name proves nothing by
// itself: it only says what to look at.
func Names() map[string]ebpf.NameKind {
	out := map[string]ebpf.NameKind{}
	add := func(kind ebpf.NameKind, names string) {
		for _, n := range strings.Fields(names) {
			if len(n) > 15 { // as the kernel cuts them
				n = n[:15]
			}
			out[n] = kind
		}
	}
	add(ebpf.NameShell, "sh bash dash ash zsh ksh ksh93 mksh lksh csh tcsh fish rbash pwsh")
	add(ebpf.NameBox, "busybox toybox")
	add(ebpf.NameMiner, `xmrig xmrig-notls xmrig-cuda xmrig-mo xmr-stak xmr-stak-cpu xmr-stak-rx minerd cpuminer cpuminer-multi cpuminer-opt
		ccminer cgminer bfgminer ethminer nbminer t-rex lolMiner PhoenixMiner teamredminer SRBMiner-MULTI SRBMiner nanominer
		gminer wildrig-multi bzminer rigel onezerominer minergate-cli kdevtmpfsi kinsing`)
	add(ebpf.NameScanner, `nmap masscan zmap zgrab zgrab2 rustscan naabu hydra medusa ncrack patator nikto sqlmap gobuster ffuf dirb
		feroxbuster wfuzz nuclei pnscan fscan crackmapexec netexec nxc arp-scan unicornscan hping3 kube-hunter`)
	add(ebpf.NameServer, `nginx openresty httpd apache2 lighttpd caddy haproxy traefik php-fpm mysqld mariadbd postgres postmaster mongod
		redis-server valkey-server memcached java node nodejs ruby python python2 python3 uwsgi dotnet beam.smp bun deno`)
	for _, v := range []string{"5.6", "7.0", "7.1", "7.2", "7.3", "7.4", "8.0", "8.1", "8.2", "8.3", "8.4", "8.5"} {
		add(ebpf.NameServer, "php-fpm"+v)
	}
	add(ebpf.NameServer, "python2.7")
	for v := 5; v <= 16; v++ {
		add(ebpf.NameServer, "python3."+strconv.Itoa(v))
	}
	for _, v := range []string{"2.7", "3.0", "3.1", "3.2", "3.3", "3.4"} {
		add(ebpf.NameServer, "ruby"+v)
	}
	add(ebpf.NamePackages, `apt apt-get aptitude dpkg rpm yum dnf dnf5 dnf-3 microdnf apk zypper pacman emerge snap pip pip3 pipx uv poetry conda
		mamba npm npx yarn pnpm gem bundle composer cargo go nix nix-env opkg`)
	add(ebpf.NameLogin, "sshd sshd-session dropbear")
	return out
}

// runtimes run an application of somebody's: only one that people reach is a server.
var runtimes = regexp.MustCompile(`^(java|node|nodejs|ruby[0-9.]*|python[0-9.]*|dotnet|bun|deno)$`)

// helpers start a program with a visitor's connection as its input because that is their work:
// inetd and its kind, and small web servers for their scripts.
var helpers = map[string]bool{"xinetd": true, "inetd": true, "openbsd-inetd": true, "tcpserver": true,
	"thttpd": true, "mini_httpd": true, "boa": true, "uhttpd": true}

// folders are the folders in which a file lets somebody stay, by name; the number is only told
// back.
var folders = map[string]uint8{".ssh": 1, "cron.d": 2, "crontabs": 3, "cron": 3, "cron.hourly": 4, "cron.daily": 4, "cron.weekly": 4,
	"cron.monthly": 4, "system": 5, "sudoers.d": 6, "etc": 7}

// systemLogs are the system's own logs by name; the journal's files are known by their folder.
var systemLogs = []string{"auth.log", "secure", "syslog", "messages", "wtmp", "btmp", "lastlog", "faillog", "audit.log", "cron", "kern.log"}

// keepers of logs cut and delete them as their work.
var keepers = map[string]bool{"logrotate": true, "systemd-journald": true, "journalctl": true, "rsyslogd": true, "syslog-ng": true, "auditd": true, "systemd-tmpfiles": true,
	"syslogd": true, "metalog": true, "newsyslog": true, "savelog": true, "wtmpdb": true}

// scanPorts are those attackers try on one machine after the other. Not 25, 80 or 443: a mail
// server or a crawler does that all day.
var scanPorts = []uint16{21, 22, 23, 111, 135, 139, 445, 1433, 2222, 2323, 2375, 2376, 3306, 3389, 4243, 5432, 5555, 5900, 6379, 6443, 7001, 8088, 9200, 10250, 11211, 27017}

// secret is a kind of file with passwords or keys.
type secret struct {
	what string
	// readers are the programs whose work it is to read it, by file name.
	readers *regexp.Regexp
}

// The kinds of files with passwords and keys, by the number the kernel gives back.
var secrets = map[uint32]secret{
	1: {"shadow", regexp.MustCompile(`^(login|su|sudo|sudo-rs|su-rs|doas|runuser|pkexec|sshd|sshd-session|sshd-auth|passwd|chage|chpasswd|chgpasswd|chsh|chfn|gpasswd|newusers|user(add|del|mod)|` +
		`group(add|del|mod|mems)|vipw|vigr|pwck|grpck|pwconv|pwunconv|grpconv|grpunconv|unix_chkpwd|unix_update|cron|crond|atd|systemd|systemd-.*|\(.*\)|` +
		`polkit-agent-helper-1|accounts-daemon|nscd|sssd.*|vsftpd|proftpd|dovecot.*|auth|saslauthd|cockpit-.*|lightdm|gdm.*|sddm.*|xrdp.*|cupsd|smbd|logwatch|dpkg|rpm)$`)},
	2: {"ssh-key", regexp.MustCompile(`^(ssh|ssh-add|ssh-agent|ssh-keygen|ssh-keysign|ssh-copy-id|sshd|sshd-session|sshd-auth|scp|sftp|git|dropbear.*)$`)},
	3: {"cloud", regexp.MustCompile(`^(aws|aws_completer|gcloud|gsutil|az|docker|dockerd|docker-.*|containerd|buildkitd|terraform|tofu|terragrunt|pulumi|packer|eksctl|rclone|restic|s3cmd|kubectl|helm|amazon-.*|google_.*|ssm-.*)$`)},
	4: {"kube", regexp.MustCompile(`^(docker|docker-.*|kubectl|helm|k9s|kustomize|flux|argocd|k3s.*|kubelet|kubeadm|kube-.*|kubectx|kubens|stern|terraform|tofu|skaffold|tilt|velero|cilium|istioctl|linkerd|containerd.*|minikube|kind|eksctl)$`)},
}

// tokenReaders are tools a person reads a pod's token with; the program a container is made for
// reads it all day.
var tokenReaders = regexp.MustCompile(`^(cat|head|tail|less|more|base64|xxd|od|hexdump|strings|cp|dd|tar|curl|wget|nc|ncat|sh|bash|dash|ash|busybox|toybox|kubectl|awk|gawk|sed|grep|python[0-9.]*|perl)$`)

// kernelThreads are names of the kernel's own threads that nothing else is called.
var kernelThreads = regexp.MustCompile(`^(kworker/|ksoftirqd/\d|kthreadd$|migration/\d|rcu_(sched|preempt|bh|gp|par_gp|tasks)|watchdogd$|watchdog/\d|kswapd\d|jbd2/|cpuhp/\d|idle_inject/|kdevtmpfs$|khugepaged$|` +
	`kcompactd\d|scsi_eh_\d|ksmd$|kauditd$|khungtaskd$|oom_reaper$|kblockd$|kintegrityd|ata_sff$|xfsaild/|ext4-rsv-con|kdmflush|netns$|irq/\d|psimon$|mm_percpu_wq|acpi_thermal_pm|charger_manager|devfreq_wq|edac-poller)`)

// pretends answers which of the kernel's threads a process calls itself, "" when none: by its
// name, or by a first word in brackets, as ps shows the kernel's own.
func pretends(comm, first string) string {
	name := ""
	if s, ok := strings.CutPrefix(first, "["); ok {
		if s, _, ok := strings.Cut(s, "]"); ok && kernelThreads.MatchString(s) {
			name = s
		}
	}
	if name == "" && kernelThreads.MatchString(comm) {
		name = comm
	}
	name, _, _ = strings.Cut(name, "/")
	return name
}

// ownMemory are names container runtimes give the copies of themselves they run from memory.
var ownMemory = regexp.MustCompile(`^memfd:(runc|crun|youki|lxc|runsc|libcrun|conmon)`)

var home = regexp.MustCompile(`(/(?:home|homes|Users)/)[^/]+/`)

// maxPath bounds a path that is told: its end says more than its beginning.
const maxPath = 500

// ends is how many names of a path are told whose first folders the kernel left out: one of the
// next could be a person's home. /data/home/jane is as deep as one lies.
const ends = 6

// shown is a program's path as it may leave the machine.
func (w *Watch) shown(p ebpf.Program) string {
	if p.Cut() && len(p.Names) > ends {
		p.Names = p.Names[:ends]
	}
	file := p.Path()
	for _, h := range w.people {
		if rest, ok := strings.CutPrefix(file, h+"/"); ok {
			file = strings.TrimSuffix(path.Dir(h), "/") + "/***/" + rest
			break
		}
	}
	return tell(file)
}

// tell is a path as it may leave the machine: without a person's name (ADR-345), and nothing a
// screen or a message would take for more than text.
func tell(p string) string {
	p = strings.Map(func(r rune) rune {
		if r < ' ' || r == 0x7f || r >= 0x80 && r < 0xa0 || r >= 0x2028 && r <= 0x202e || r >= 0x2066 && r <= 0x2069 || r == 0xfffd {
			return '?'
		}
		return r
	}, strings.ToValidUTF8(p, "?"))
	p = home.ReplaceAllString(p, "${1}***/")
	if r := []rune(p); len(r) > maxPath {
		p = "/…" + string(r[len(r)-maxPath:])
	}
	return p
}
