// SPDX-License-Identifier: AGPL-3.0-only

// Package security looks at what is open on a server or a node (SPEC §4.20, ADR-348): the ports
// that listen and whether they ask for a login, SSH's settings, containers with power over the
// machine, holes attackers use and a restart that is waiting; who logged in over SSH and who was
// turned away (package logins), what changed in how the machine is set up (package changes), and
// programs that are out of place (package programs). It only reads. What leaves the machine is the
// Report below, the tries (logins.Tries) and nothing else (ADR-349, ADR-353, ADR-354, ADR-355): of
// people, the account and the address of a login that worked and the names of what is new; of a
// program, its path and the outside addresses it is connected to; never a password, a key, a
// command line or a file's content.
package security

import (
	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
	"github.com/watchlog-light/watchlog/agent/internal/security/logins"
	"github.com/watchlog-light/watchlog/agent/internal/security/programs"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

// Report is one machine's, sent when it changed and every 10 minutes.
type Report struct {
	Source string `json:"source"` // always "security"
	Node   string `json:"node"`
	// V is the report's version: what this agent looks at.
	V int `json:"v"`
	// Off is true when Security is turned off on this machine; everything else is empty then.
	Off bool `json:"off,omitempty"`
	// Looked says for each part whether the agent could look: "ok", or why not (Why*).
	Looked map[string]string `json:"looked"`
	// Public says how the machine is known to be on a public network: "card" (a card has a public
	// IPv4 address), "card6" (only an IPv6 one), "reached" (public addresses connect to it) or ""
	// (none is known).
	Public     string      `json:"public"`
	Ports      []Port      `json:"ports"`
	SSH        *SSH        `json:"ssh,omitempty"`
	Firewall   *Firewall   `json:"firewall,omitempty"`
	Containers []Container `json:"containers,omitempty"`
	// Roots are a node's containers whose main process is root.
	Roots   []PodContainer `json:"roots,omitempty"`
	OS      *OS            `json:"os,omitempty"`
	Holes   []Hole         `json:"holes,omitempty"`
	Kubelet *Kubelet       `json:"kubelet,omitempty"`
	// List is the date of the list of holes this machine was compared with.
	List string `json:"list,omitempty"`
	// Logins are those that worked in the last 24 hours, and Changes how the machine is set up
	// (from version 2 on).
	Logins  []logins.Login `json:"logins,omitempty"`
	Changes *changes.State `json:"changes,omitempty"`
	// Programs are those that are out of place, or did what only some may do (from version 3 on),
	// and Watch is since when they have been watched.
	Programs []programs.Program `json:"programs,omitempty"`
	Watch    *programs.Watched  `json:"watch,omitempty"`
}

// Version is the report's version of this agent: 1 is open ports, containers and updates, 2 adds
// logins and what changed, 3 programs, whom they talk to, and who wrote what is new.
const Version = 3

// The parts of a report (Report.Looked).
const (
	PartPorts      = "ports"
	PartVisits     = "visits"
	PartSSH        = "ssh"
	PartFirewall   = "firewall"
	PartContainers = "containers"
	PartOS         = "os"
	PartKernel     = "kernel"
	PartPackages   = "packages"
	PartKubelet    = "kubelet"
	PartRoots      = "roots"
	// PartLogins is sshd's log; the parts of Changes are in package changes.
	PartLogins = "logins"
)

// Why a part couldn't be looked at; the backend turns each into a sentence and a fix.
const (
	OK = "ok"
	// WhyAbsent: there is no such thing here (no SSH server, no Docker): nothing to look at.
	WhyAbsent = "absent"
	// WhyDenied: the agent isn't allowed to read it.
	WhyDenied = "denied"
	// WhySampled: connections are looked at every 15 seconds, not counted by the kernel.
	WhySampled = "sampled"
	// WhyNoSystemd: systemd can't be asked, so a firewall's unit isn't known.
	WhyNoSystemd = "no-systemd"
	// WhyFormat: the package database is in a format this agent doesn't read (RHEL 8's).
	WhyFormat = "format"
	// WhyNoList: there is no list of fixed versions for this distribution.
	WhyNoList = "no-list"
	// WhyListMissing: the list wasn't fetched yet.
	WhyListMissing = "list-missing"
	// WhyLivePatch: a live-patch client may have fixed the running kernel in memory.
	WhyLivePatch = "live-patch"
	// WhyForeign: the running kernel isn't one of this machine's packages (a container sold as a
	// server runs its host's).
	WhyForeign = "foreign"
	// WhyWaiting: the first look hasn't happened yet.
	WhyWaiting = "waiting"
	// WhyNoLog: the machine keeps no log of logins this agent can find.
	WhyNoLog = "no-log"
	// WhyPartly: some of it couldn't be read (other people's files on a node), the rest was.
	WhyPartly = "partly"
)

// Port is a TCP port something listens on.
type Port struct {
	Port uint16 `json:"port"`
	// Bound is what it listens on: "all", "public", "private" or "local" (the machine only).
	Bound string `json:"bound"`
	// V6 is true when it listens on every IPv6 address.
	V6 bool `json:"v6,omitempty"`
	// Kind is what answers there, from a fixed list (package known); "" when it isn't one of them.
	Kind string `json:"kind,omitempty"`
	// Usual is true when only the port's number says which kind: the program can't be seen, and
	// wasn't asked or didn't answer as one.
	Usual bool `json:"usual,omitempty"`
	// By is the service, process group or container behind it; nil when it isn't known.
	By *Owner `json:"by,omitempty"`
	// Inside is a published container's own port.
	Inside uint16 `json:"inside,omitempty"`
	// Login is "none" when it answered without one, "asks" when it wants one, "other" when it
	// answered as that program without saying which, "" when it wasn't asked or said nothing.
	Login string `json:"login,omitempty"`
	// Shut is true when the machine's own firewall (ufw, firewalld) lets no stranger use it, as its
	// files say. A port that Docker publishes goes around them and is never called shut.
	Shut bool `json:"shut,omitempty"`
	// PublicAt is when a public address last connected (Unix seconds, to the hour); never which.
	PublicAt int64 `json:"publicAt,omitempty"`
}

// Owner names a workload as the rest of WatchLog does.
type Owner struct {
	Kind string `json:"kind"` // "service", "process" or "container"
	Name string `json:"name"`
	// As is its other name there, where a service's program has one: until 1.33 it was told by that.
	As string `json:"as,omitempty"`
}

// SSH is what the SSH server's settings allow.
type SSH struct {
	Port uint16 `json:"port"`
	// Password and Root are "yes", "no" or "some" (only for some users or addresses: a Match
	// block). Root is "keys" when root may log in with a key only.
	Password string `json:"password"`
	Root     string `json:"root"`
	// Include says whether the main file reads sshd_config.d, where the fix goes.
	Include bool `json:"include"`
}

// Firewall is whether a known firewall is on.
type Firewall struct {
	On bool `json:"on"`
	// Tool is the one that is on, or that is there and off: ufw, firewalld, nftables, iptables.
	Tool string `json:"tool,omitempty"`
}

// Container is what a server's container is allowed to do to the machine.
type Container struct {
	Name    string `json:"name"`
	Project string `json:"project,omitempty"`
	// Image is its image without tag and digest: where it comes from.
	Image       string `json:"image,omitempty"`
	Privileged  bool   `json:"privileged,omitempty"`
	HostNetwork bool   `json:"hostNetwork,omitempty"`
	Root        bool   `json:"root,omitempty"`
	// Socket is the container runtime whose socket it holds: "docker", "containerd", "podman".
	Socket string `json:"socket,omitempty"`
	// Writes are the entries of known.SystemFolders it can write to.
	Writes []string `json:"writes,omitempty"`
	// From is the outside address that was connected to an open port of the machine that takes
	// orders from anyone when the container was made: the agent forgets it when it starts again.
	// Since is when it was made.
	From  *who.From `json:"from,omitempty"`
	Since int64     `json:"since,omitempty"`
	// Paused says that somebody froze it: what runs in it is there and does nothing.
	Paused bool `json:"paused,omitempty"`
}

// PodContainer names a container of a workload.
type PodContainer struct {
	Namespace string `json:"namespace"`
	Kind      string `json:"kind"`
	Workload  string `json:"workload"`
	Container string `json:"container"`
}

// OS is the distribution, its kernel and whether a restart is waiting.
type OS struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Name    string `json:"name,omitempty"`
	// Extended is true while paid or extended updates are on (Ubuntu Pro).
	Extended bool   `json:"extended,omitempty"`
	Kernel   string `json:"kernel"`
	// Restart is "" (none is waiting), "kernel" (a newer kernel is installed than the one that
	// runs) or "asked" (the distribution says so).
	Restart string `json:"restart,omitempty"`
	// NewKernel is the installed one that waits.
	NewKernel string `json:"newKernel,omitempty"`
}

// Hole is an installed package, or the running kernel, with a hole attackers are known to use.
type Hole struct {
	// Package is the source package, as the distribution's notices name it.
	Package string `json:"package"`
	// Installed ones of that source, by the names the package manager upgrades them under; none
	// for a kernel.
	Names     []string `json:"names,omitempty"`
	Installed string   `json:"installed"`
	Fixed     string   `json:"fixed"`
	CVEs      []string `json:"cves"`
	Kernel    bool     `json:"kernel,omitempty"`
}

// Kubelet is whether the node's kubelet answers without a credential.
type Kubelet struct {
	ReadOnlyPort bool `json:"readOnlyPort"`
	Anonymous    bool `json:"anonymous"`
}
