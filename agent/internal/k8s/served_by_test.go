// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"reflect"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
)

// Uptime's "Served by" (ADR-290): a Service's record carries the Ingress hosts that route to
// it, so the backend can suggest what serves a monitored address.

func shopService(name string) *corev1.Service {
	return &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop", UID: types.UID("uid-" + name)},
		Spec: corev1.ServiceSpec{ClusterIP: "10.96.0.9", Ports: []corev1.ServicePort{{Name: "http", Port: 8080}}}}
}

func backend(name string, port int32) networkingv1.IngressBackend {
	return networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: name,
		Port: networkingv1.ServiceBackendPort{Number: port}}}
}

func paths(backends ...networkingv1.IngressBackend) *networkingv1.HTTPIngressRuleValue {
	v := &networkingv1.HTTPIngressRuleValue{}
	for i, b := range backends {
		v.Paths = append(v.Paths, networkingv1.HTTPIngressPath{Path: "/route-" + itoa(i), Backend: b})
	}
	return v
}

// web routes shop.example.test to checkout and static, www to checkout, a wildcard to
// checkout, and api (no paths) to its default backend.
func webIngress() *networkingv1.Ingress {
	rule := func(host string, http *networkingv1.HTTPIngressRuleValue) networkingv1.IngressRule {
		return networkingv1.IngressRule{Host: host, IngressRuleValue: networkingv1.IngressRuleValue{HTTP: http}}
	}
	def := backend("api", 9000)
	return &networkingv1.Ingress{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "shop", ResourceVersion: "1"},
		Spec: networkingv1.IngressSpec{
			DefaultBackend: &def,
			TLS:            []networkingv1.IngressTLS{{Hosts: []string{"shop.example.test"}, SecretName: "wl-test-secret-tls"}},
			Rules: []networkingv1.IngressRule{
				rule("Shop.Example.test", paths(backend("checkout", 8080), backend("static", 8081), backend("checkout", 8080))),
				rule("www.example.test", paths(backend("checkout", 8080))),
				rule("*.wild.example.test", paths(backend("checkout", 8080))),
				rule("api.example.test", nil),
			},
		}}
}

func clusterAndClient(t *testing.T, ingresses bool, objs ...runtime.Object) (*Cluster, *fake.Clientset) {
	t.Helper()
	cs := fake.NewClientset(objs...)
	c, err := newCluster(cs, fakeSources(cs), 0, false)
	if err != nil {
		t.Fatal(err)
	}
	if ingresses {
		if err := c.WatchIngresses(); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if !c.Start(ctx) {
		t.Fatal("caches did not sync")
	}
	return c, cs
}

func hostsOf(t *testing.T, c *Cluster, name string) any {
	t.Helper()
	obj, ok, _ := c.Store("Service").GetByKey("shop/" + name)
	if !ok {
		t.Fatalf("no Service %s", name)
	}
	r, _ := ToRecord(obj, c)
	return r.Status.(map[string]any)["hosts"]
}

func TestServiceRecordsCarryTheirIngressHosts(t *testing.T) {
	c, _ := clusterAndClient(t, true, shopService("checkout"), shopService("static"), shopService("api"), shopService("admin"), webIngress())
	for name, want := range map[string]any{
		// Lower case, sorted; never a wildcard.
		"checkout": []string{"shop.example.test", "www.example.test"},
		"static":   []string{"shop.example.test"},
		// A rule with no paths goes to the default backend.
		"api":   []string{"api.example.test"},
		"admin": nil,
	} {
		if got := hostsOf(t, c, name); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: hosts %v, want %v", name, got, want)
		}
	}
	// The cached Ingress keeps the Services' names only: no paths, ports or Secret.
	for _, obj := range c.Store("Ingress").List() {
		b, _ := json.Marshal(obj)
		for _, leak := range []string{"wl-test-secret", "/route-", "8080", "9000"} {
			if strings.Contains(string(b), leak) {
				t.Fatalf("the trimmed Ingress kept %q: %s", leak, b)
			}
		}
	}
}

func TestServicesHaveNoHostsWithoutTheIngressRBAC(t *testing.T) {
	c, _ := clusterAndClient(t, false, shopService("checkout"), webIngress())
	if got := hostsOf(t, c, "checkout"); got != nil {
		t.Fatalf("hosts %v without the Ingress informer", got)
	}
}

func TestAnIngressChangeResendsItsServices(t *testing.T) {
	c, cs := clusterAndClient(t, true, shopService("checkout"), shopService("static"), shopService("api"), webIngress())
	out := &captured{}
	s, err := NewShipper(c, out.post, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := s.Snapshot(ctx); err != nil {
		t.Fatal(err)
	}
	out.take()

	// www moves from checkout to static; api's rule is removed.
	in := webIngress()
	in.ResourceVersion = "2"
	in.Spec.Rules = []networkingv1.IngressRule{in.Spec.Rules[0],
		{Host: "www.example.test", IngressRuleValue: networkingv1.IngressRuleValue{HTTP: paths(backend("static", 8081))}}}
	if _, err := cs.NetworkingV1().Ingresses("shop").Update(ctx, in, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the Services to be marked", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.pending[pendingKey{"Service", "shop/api"}] && s.pending[pendingKey{"Service", "shop/static"}]
	})
	if err := s.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	got := map[string]any{}
	for _, b := range out.take() {
		for _, r := range b.Objects {
			got[r.Name] = asJSON(t, r)["status"].(map[string]any)["hosts"]
		}
	}
	want := map[string]any{
		"checkout": []any{"shop.example.test"},
		"static":   []any{"shop.example.test", "www.example.test"},
		"api":      nil,
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("delta hosts %v, want %v", got, want)
	}
}

// A Service's record with its Ingress hosts, in a cluster of 2,000 Services and 500
// Ingresses of 4 hosts each: one index lookup per Service.
func BenchmarkServiceRecordWithIngressHosts(b *testing.B) {
	objs := []runtime.Object{}
	for i := range 2000 {
		objs = append(objs, shopService("svc-"+itoa(i)))
	}
	for i := range 500 {
		in := &networkingv1.Ingress{ObjectMeta: metav1.ObjectMeta{Name: "in-" + itoa(i), Namespace: "shop"}}
		for h := range 4 {
			in.Spec.Rules = append(in.Spec.Rules, networkingv1.IngressRule{Host: "h" + itoa(h) + ".app-" + itoa(i) + ".example.test",
				IngressRuleValue: networkingv1.IngressRuleValue{HTTP: paths(backend("svc-"+itoa(i*4+h), 80))}})
		}
		objs = append(objs, in)
	}
	cs := fake.NewClientset(objs...)
	c, err := newCluster(cs, fakeSources(cs), 0, false)
	if err != nil {
		b.Fatal(err)
	}
	if err := c.WatchIngresses(); err != nil {
		b.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if !c.Start(ctx) {
		b.Fatal("caches did not sync")
	}
	services := c.Store("Service").List()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; b.Loop(); i++ {
		if _, ok := ToRecord(services[i%len(services)], c); !ok {
			b.Fatal("no record")
		}
	}
}
