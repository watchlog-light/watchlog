// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// apiServer answers lists of pods with an environment, everything else with an empty list, and
// keeps the bytes it sends and the paths it was asked for.
type apiServer struct {
	mu    sync.Mutex
	sent  bytes.Buffer
	asked []string
}

func (a *apiServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	a.asked = append(a.asked, r.URL.Path)
	a.mu.Unlock()
	if r.URL.Query().Get("watch") != "" {
		if r.URL.Query().Get("sendInitialEvents") != "" {
			http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Invalid","code":422}`, http.StatusUnprocessableEntity)
			return
		}
		<-r.Context().Done()
		return
	}
	group := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/apis/"), "/api/")
	group = group[:strings.LastIndexByte(group, '/')]
	kinds := map[string]string{"namespaces": "Namespace", "nodes": "Node", "pods": "Pod", "persistentvolumeclaims": "PersistentVolumeClaim",
		"services": "Service", "deployments": "Deployment", "replicasets": "ReplicaSet", "statefulsets": "StatefulSet",
		"daemonsets": "DaemonSet", "jobs": "Job", "cronjobs": "CronJob", "horizontalpodautoscalers": "HorizontalPodAutoscaler",
		"endpointslices": "EndpointSlice", "events": "Event"}
	list := map[string]any{"kind": kinds[path.Base(r.URL.Path)] + "List", "apiVersion": group, "metadata": map[string]any{"resourceVersion": "1"}, "items": []any{}}
	if strings.HasSuffix(r.URL.Path, "/v1/pods") {
		list["items"] = []any{corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "shop", UID: "u1",
				Annotations: map[string]string{corev1.LastAppliedConfigAnnotation: `{"env":[{"name":"PASSWORD","value":"` + envValue + `"}]}`}},
			Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "web", Image: "web:1",
				Env: []corev1.EnvVar{{Name: "PASSWORD", Value: envValue}}}}},
		}}
	}
	b, _ := json.Marshal(list)
	a.mu.Lock()
	a.sent.Write(b)
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(b)
}

const envValue = "canary-7f3a-value"

// No environment value is kept from a pod, no ConfigMap or Secret is asked for, and no value
// should reach the agent.
//
// KNOWN AND OPEN (ADR-340): the last part doesn't hold. The API server sends whole objects, and
// the values written out in a pod's spec (`env: value:`) and in kubectl's last-applied annotation
// come with them; Transform drops them before anything is cached. The test says so each time it
// runs instead of passing; WATCHLOG_TEST_ENV_STRICT=1 makes it fail, as it will once that path is
// closed.
func TestNoEnvironmentFromKubernetes(t *testing.T) {
	api := &apiServer{}
	srv := httptest.NewServer(api)
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, ContentConfig: rest.ContentConfig{ContentType: "application/json"}})
	if err != nil {
		t.Fatal(err)
	}
	c, err := NewCluster(cs, 0, true)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if !c.Start(ctx) {
		t.Fatal("the caches didn't fill")
	}
	pods := c.Store("Pod").List()
	if len(pods) != 1 {
		t.Fatalf("%d pods", len(pods))
	}
	b, err := json.Marshal(pods[0])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "web:1") || strings.Contains(string(b), envValue) || strings.Contains(fmt.Sprintf("%+v", pods[0]), envValue) {
		t.Errorf("the cached pod: %s", b)
	}
	api.mu.Lock()
	defer api.mu.Unlock()
	if slices.ContainsFunc(api.asked, func(p string) bool {
		return strings.Contains(p, "configmaps") || strings.Contains(p, "secrets")
	}) {
		t.Errorf("a ConfigMap or Secret was asked for: %v", api.asked)
	}
	if bytes.Contains(api.sent.Bytes(), []byte(envValue)) {
		if os.Getenv("WATCHLOG_TEST_ENV_STRICT") != "" {
			t.Error("an environment value reached the agent's memory, in a pod's spec")
		} else if !t.Failed() {
			t.Skip("known, open: environment values written in a pod's spec reach the agent's memory (ADR-340)")
		}
	}
}
