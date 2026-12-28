// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"cmp"
	"fmt"
	"net/netip"
	"path"
	"slices"
	"strings"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"

	"github.com/watchlog-light/watchlog/agent/internal/k8s/wire"
	"github.com/watchlog-light/watchlog/agent/internal/security/known"
)

// SecurityReport is what Security sees in the cluster's own objects (SPEC §4.20, ADR-348): which
// workloads have power over their node, which doors lead into the cluster, who is a cluster
// admin, and which CronJobs download something. The nodes' agents report the rest.
type SecurityReport struct {
	Source string `json:"source"` // always "security-cluster"
	V      int    `json:"v"`
	Off    bool   `json:"off,omitempty"`
	// Looked says for "workloads", "doors", "admins" and "cronjobs" whether the agent could look:
	// "ok" or "denied".
	Looked    map[string]string `json:"looked"`
	Workloads []PowerfulPods    `json:"workloads"`
	Doors     []ClusterDoor     `json:"doors"`
	Admins    []ClusterAdmin    `json:"admins"`
	CronJobs  []FetchingCronJob `json:"cronJobs"`
}

// SecurityVersion is the report's version: 2 since 1.33.0, with the CronJobs.
const SecurityVersion = 2

// Bounds of a report.
const (
	maxPowerful = 1000
	maxDoors    = 300
	maxAdmins   = 200
	maxFetching = 200
)

// FetchingCronJob is a CronJob whose command downloads something.
type FetchingCronJob struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	// How is fetch.Runs, fetch.Temp or fetch.Saves; of the command nothing else is kept.
	How       string    `json:"how"`
	CreatedAt time.Time `json:"createdAt"`
	// Generation counts the changes of what it is told to do.
	Generation int64 `json:"generation"`
}

// PowerfulPods are a workload whose pods can do something to their node.
type PowerfulPods struct {
	Namespace   string   `json:"namespace"`
	Kind        string   `json:"kind"`
	Name        string   `json:"name"`
	HostNetwork bool     `json:"hostNetwork,omitempty"`
	Privileged  []string `json:"privileged,omitempty"` // containers
	// Socket is the container runtime whose socket they hold; Writes are the system folders of the
	// node they can write to (known.SystemFolders).
	Socket string   `json:"socket,omitempty"`
	Writes []string `json:"writes,omitempty"`
}

// ClusterDoor is a way into the cluster from outside it.
type ClusterDoor struct {
	Namespace string `json:"namespace"`
	// Name is the Service's, or the workload's for a port of its node (HostPort).
	Name string `json:"name"`
	// Type is LoadBalancer, NodePort, ExternalIP, HostPort or Ingress.
	Type     string `json:"type"`
	Port     int32  `json:"port"`
	NodePort int32  `json:"nodePort,omitempty"`
	// Inside is the pods' own port behind it: where its visits are counted.
	Inside uint16 `json:"inside,omitempty"`
	// Kind is what answers there, from package known; "" when it isn't one of them. Usual is true
	// when only the port's number says so, not the image.
	Kind  string     `json:"kind,omitempty"`
	Usual bool       `json:"usual,omitempty"`
	To    []Workload `json:"to,omitempty"`
	// Public says whether its address is the internet's: "yes", "no", or "" when that isn't
	// known. The address itself isn't sent.
	Public string `json:"public,omitempty"`
	// Limited is true when only some networks are let in, Guarded when the Ingress asks for a
	// login or limits who comes.
	Limited bool `json:"limited,omitempty"`
	Guarded bool `json:"guarded,omitempty"`
}

// ClusterAdmin is a binding to the role cluster-admin.
type ClusterAdmin struct {
	Binding string `json:"binding"`
	// Namespace is set when it holds in one namespace only.
	Namespace string         `json:"namespace,omitempty"`
	CreatedAt time.Time      `json:"createdAt"`
	Subjects  []AdminSubject `json:"subjects"`
}

// AdminSubject is an account: a user, a group or a service account.
type AdminSubject struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Namespace string `json:"namespace,omitempty"`
}

const clusterAdmin = "cluster-admin"

// adminSubjects keeps the accounts of a binding to cluster-admin only.
func adminSubjects(role rbacv1.RoleRef, subjects []rbacv1.Subject) []rbacv1.Subject {
	if role.Kind != "ClusterRole" || role.Name != clusterAdmin {
		return nil
	}
	return subjects
}

// guardedAnnotation is put on a trimmed Ingress whose controller asks for a login or lets only
// some addresses in; which annotation says so, and what is in it, isn't kept.
const guardedAnnotation = "watchlog.io/guarded"

func guarded(annotations map[string]string) bool {
	for k := range annotations {
		for _, end := range []string{"/auth-url", "/auth-signin", "/auth-type", "/auth-tls-secret", "/whitelist-source-range", "/allowlist-source-range",
			"/router.middlewares", "/auth-realm", "/oauth2-signin", "/inbound-cidrs", "/security-groups"} {
			if strings.HasSuffix(k, end) {
				return true
			}
		}
	}
	return false
}

// keepPower keeps in a trimmed pod what gives its containers power over the node: that one is
// privileged, and of the node's folders only the entry of the fixed list it is (as MountPath), with
// the container runtime of a socket as Name. The path itself is dropped.
func keepPower(to, from *corev1.Pod) {
	host := map[string]string{}
	for _, v := range from.Spec.Volumes {
		if v.HostPath != nil {
			host[v.Name] = v.HostPath.Path
		}
	}
	keep := func(to, from []corev1.Container) {
		for i, c := range from {
			if sc := c.SecurityContext; sc != nil && sc.Privileged != nil && *sc.Privileged {
				yes := true
				to[i].SecurityContext = &corev1.SecurityContext{Privileged: &yes}
			}
			for _, m := range c.VolumeMounts {
				at, ok := host[m.Name]
				if !ok {
					continue
				}
				at = path.Join(at, m.SubPath)
				if rt := known.RuntimeSocket(at); rt != "" {
					to[i].VolumeMounts = append(to[i].VolumeMounts, corev1.VolumeMount{Name: rt})
				} else if f := known.SystemFolder(at); f != "" && !m.ReadOnly {
					to[i].VolumeMounts = append(to[i].VolumeMounts, corev1.VolumeMount{MountPath: f})
				}
			}
		}
	}
	keep(to.Spec.Containers, from.Spec.Containers)
	keep(to.Spec.InitContainers, from.Spec.InitContainers)
	for i, c := range from.Spec.Containers {
		for j, p := range c.Ports {
			to.Spec.Containers[i].Ports[j].HostPort, to.Spec.Containers[i].Ports[j].HostIP = p.HostPort, p.HostIP
		}
	}
}

// SecurityOff is the report of a cluster where Security is turned off.
func SecurityOff() SecurityReport {
	return SecurityReport{Source: "security-cluster", V: SecurityVersion, Off: true, Looked: map[string]string{},
		Workloads: []PowerfulPods{}, Doors: []ClusterDoor{}, Admins: []ClusterAdmin{}, CronJobs: []FetchingCronJob{}}
}

// Security makes the cluster's report from the informers' caches.
func (c *Cluster) Security() SecurityReport {
	r := SecurityOff()
	r.Off = false
	r.Looked["workloads"], r.Looked["doors"], r.Looked["cronjobs"] = "ok", "ok", "ok"
	r.Workloads = c.powerful()
	r.Doors = c.doors()
	r.CronJobs = c.fetching()
	r.Looked["admins"] = "denied"
	if _, ok := c.informers["ClusterRoleBinding"]; ok {
		r.Looked["admins"], r.Admins = "ok", c.admins()
	}
	return r
}

// powerful are the workloads whose pods have power over their node. Pods say what runs now; one
// that ended still counts while the cluster keeps it (a CronJob's), so it doesn't come and go.
func (c *Cluster) powerful() []PowerfulPods {
	type key struct{ ns, kind, name string }
	by := map[key]*PowerfulPods{}
	for _, obj := range c.Store("Pod").List() {
		p := obj.(*corev1.Pod)
		one := PowerfulPods{HostNetwork: p.Spec.HostNetwork}
		for _, ct := range slices.Concat(p.Spec.Containers, p.Spec.InitContainers) {
			if ct.SecurityContext != nil && ct.SecurityContext.Privileged != nil {
				one.Privileged = append(one.Privileged, ct.Name)
			}
			for _, m := range ct.VolumeMounts {
				if m.MountPath == "" {
					one.Socket = m.Name
				} else {
					one.Writes = append(one.Writes, m.MountPath)
				}
			}
		}
		if !one.HostNetwork && one.Privileged == nil && one.Socket == "" && one.Writes == nil {
			continue
		}
		w := PodWorkload(p, c)
		k := key{p.Namespace, w.Kind, w.Name}
		all := by[k]
		if all == nil {
			all = &PowerfulPods{Namespace: k.ns, Kind: k.kind, Name: k.name}
			by[k] = all
		}
		all.HostNetwork = all.HostNetwork || one.HostNetwork
		all.Privileged = append(all.Privileged, one.Privileged...)
		all.Socket = cmp.Or(all.Socket, one.Socket)
		all.Writes = append(all.Writes, one.Writes...)
	}
	out := make([]PowerfulPods, 0, len(by))
	for _, w := range by {
		slices.Sort(w.Privileged)
		slices.Sort(w.Writes)
		w.Privileged, w.Writes = slices.Compact(w.Privileged), slices.Compact(w.Writes)
		out = append(out, *w)
	}
	slices.SortFunc(out, func(a, b PowerfulPods) int {
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.Name, b.Name))
	})
	return out[:min(len(out), maxPowerful)]
}

// doors are the ways into the cluster: Services with an address or a port outside it, containers
// with a port of their node, and Ingresses that lead to an admin page.
func (c *Cluster) doors() []ClusterDoor {
	out := []ClusterDoor{}
	for _, obj := range c.Store("Service").List() {
		s := obj.(*corev1.Service)
		kind := ""
		switch {
		case s.Spec.Type == corev1.ServiceTypeLoadBalancer:
			kind = "LoadBalancer"
		case s.Spec.Type == corev1.ServiceTypeNodePort:
			kind = "NodePort"
		case len(s.Spec.ExternalIPs) > 0:
			kind = "ExternalIP"
		}
		hosts, guard := c.ingressTo(s.Namespace, s.Name)
		if kind == "" && hosts == 0 {
			continue
		}
		to := c.serviceWorkloads(s)
		for _, p := range s.Spec.Ports {
			if p.Protocol != "" && p.Protocol != corev1.ProtocolTCP {
				continue
			}
			d := ClusterDoor{Namespace: s.Namespace, Name: s.Name, Type: kind, Port: p.Port, NodePort: p.NodePort, To: to,
				Public: publicService(s), Limited: limited(s.Spec.LoadBalancerSourceRanges)}
			d.Kind, d.Usual, d.Inside = c.answers(s, p)
			if kind != "" {
				out = append(out, d)
			}
			// An Ingress is made for visitors; only an admin page behind one is worth a word.
			if hosts > 0 && strings.HasPrefix(d.Kind, "admin:") {
				d.Type, d.NodePort, d.Public, d.Limited, d.Guarded = "Ingress", 0, "", false, guard
				out = append(out, d)
			}
		}
	}
	seen := map[string]bool{}
	for _, obj := range c.Store("Pod").List() {
		p := obj.(*corev1.Pod)
		for _, ct := range p.Spec.Containers {
			for _, port := range ct.Ports {
				if port.HostPort == 0 || p.Spec.HostNetwork || port.Protocol != "" && port.Protocol != corev1.ProtocolTCP {
					continue
				}
				if a, err := netip.ParseAddr(port.HostIP); err == nil && a.IsLoopback() {
					continue
				}
				w := PodWorkload(p, c)
				inside := uint16(port.ContainerPort) //nolint:gosec // a port
				d := ClusterDoor{Namespace: p.Namespace, Name: w.Name, Type: "HostPort", Port: port.HostPort, Inside: inside}
				d.Kind, d.Usual = known.KindOf("", "", ct.Image, uint16(port.HostPort), inside) //nolint:gosec // a port
				if key := fmt.Sprint(p.Namespace, "/", w.Kind, "/", w.Name, ":", port.HostPort); !seen[key] {
					seen[key] = true
					d.To = []Workload{w}
					out = append(out, d)
				}
			}
		}
	}
	slices.SortFunc(out, func(a, b ClusterDoor) int {
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Name, b.Name), cmp.Compare(a.Port, b.Port), cmp.Compare(a.Type, b.Type))
	})
	return out[:min(len(out), maxDoors)]
}

// ingressTo counts the hosts that Ingresses route to a Service, and says whether each of these
// Ingresses is guarded.
func (c *Cluster) ingressTo(namespace, name string) (hosts int, guard bool) {
	inf, ok := c.informers["Ingress"]
	if !ok {
		return 0, false
	}
	ingresses, _ := inf.GetIndexer().ByIndex(byService, namespace+"/"+name)
	guard = true
	for _, obj := range ingresses {
		in := obj.(*networkingv1.Ingress)
		hosts += max(1, len(in.Spec.Rules))
		guard = guard && in.Annotations[guardedAnnotation] != ""
	}
	return hosts, guard && hosts > 0
}

// answers is the kind of program behind a Service's port, and its pods' port: the one of the
// container that has the port, else the one that usually has its number (usual).
func (c *Cluster) answers(s *corev1.Service, p corev1.ServicePort) (kind string, usual bool, inside uint16) {
	inside = uint16(p.TargetPort.IntValue()) //nolint:gosec // a port; 0 for a name
	if len(s.Spec.Selector) > 0 {
		for _, obj := range c.inNamespace("Pod", s.Namespace) {
			pod := obj.(*corev1.Pod)
			if !selects(s.Spec.Selector, pod.Labels) {
				continue
			}
			for _, ct := range pod.Spec.Containers {
				for _, cp := range ct.Ports {
					if p.TargetPort.Type == intstr.String && cp.Name == p.TargetPort.StrVal || p.TargetPort.Type == intstr.Int && cp.ContainerPort == p.TargetPort.IntVal {
						inside = uint16(cp.ContainerPort)                                    //nolint:gosec // a port
						kind, usual = known.KindOf("", "", ct.Image, uint16(p.Port), inside) //nolint:gosec // a port
						return kind, usual, inside
					}
				}
			}
			if len(pod.Spec.Containers) == 1 { // a container needn't say which ports it has
				inside = cmp.Or(inside, uint16(p.Port))                                                  //nolint:gosec // a port
				kind, usual = known.KindOf("", "", pod.Spec.Containers[0].Image, uint16(p.Port), inside) //nolint:gosec // a port
				return kind, usual, inside
			}
			break
		}
	}
	inside = cmp.Or(inside, uint16(p.Port)) //nolint:gosec // a port
	kind, usual = known.KindOf("", "", "", inside, 0)
	return kind, usual, inside
}

func selects(selector, labels map[string]string) bool {
	for k, v := range selector {
		if labels[k] != v {
			return false
		}
	}
	return true
}

// publicService says whether a Service's outside address is the internet's. A name says so too,
// except where the provider's internal ones say what they are (AWS).
func publicService(s *corev1.Service) string {
	out := ""
	grade := func(ip string) {
		if a, err := netip.ParseAddr(ip); err == nil {
			if known.IsPublic(a) {
				out = "yes"
			} else if out == "" {
				out = "no"
			}
		}
	}
	for _, l := range s.Status.LoadBalancer.Ingress {
		grade(l.IP)
		if l.IP == "" && l.Hostname != "" {
			if strings.HasPrefix(l.Hostname, "internal-") {
				out = cmp.Or(out, "no")
			} else {
				out = "yes"
			}
		}
	}
	for _, ip := range s.Spec.ExternalIPs {
		grade(ip)
	}
	return out
}

// limited says whether a load balancer lets in some networks only.
func limited(ranges []string) bool {
	for _, r := range ranges {
		if p, err := netip.ParsePrefix(strings.TrimSpace(r)); err == nil && p.Bits() == 0 {
			return false
		}
	}
	return len(ranges) > 0
}

// fetching are the CronJobs that download something, without those that are switched off.
func (c *Cluster) fetching() []FetchingCronJob {
	out := []FetchingCronJob{}
	for _, obj := range c.Store("CronJob").List() {
		j := obj.(*batchv1.CronJob)
		if how := j.Annotations[wire.FetchesAnnotation]; how != "" && (j.Spec.Suspend == nil || !*j.Spec.Suspend) {
			out = append(out, FetchingCronJob{Namespace: j.Namespace, Name: j.Name, How: how, CreatedAt: j.CreationTimestamp.UTC(), Generation: j.Generation})
		}
	}
	slices.SortFunc(out, func(a, b FetchingCronJob) int {
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Name, b.Name))
	})
	return out[:min(len(out), maxFetching)]
}

// admins are the bindings to cluster-admin.
func (c *Cluster) admins() []ClusterAdmin {
	out := []ClusterAdmin{}
	add := func(m metav1.ObjectMeta, subjects []rbacv1.Subject) {
		if len(subjects) == 0 {
			return
		}
		a := ClusterAdmin{Binding: m.Name, Namespace: m.Namespace, CreatedAt: m.CreationTimestamp.UTC()}
		for _, s := range subjects {
			a.Subjects = append(a.Subjects, AdminSubject{Kind: s.Kind, Name: truncate(s.Name, maxLabelValue), Namespace: s.Namespace})
		}
		out = append(out, a)
	}
	for _, obj := range c.Store("ClusterRoleBinding").List() {
		b := obj.(*rbacv1.ClusterRoleBinding)
		add(b.ObjectMeta, b.Subjects)
	}
	for _, obj := range c.Store("RoleBinding").List() {
		b := obj.(*rbacv1.RoleBinding)
		add(b.ObjectMeta, b.Subjects)
	}
	slices.SortFunc(out, func(a, b ClusterAdmin) int {
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Binding, b.Binding))
	})
	return out[:min(len(out), maxAdmins)]
}
