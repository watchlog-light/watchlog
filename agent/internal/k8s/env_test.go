// SPDX-License-Identifier: AGPL-3.0-only

package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	eventsv1 "k8s.io/api/events/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/serializer/streaming"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
	"k8s.io/klog/v2"

	"github.com/watchlog-light/watchlog/agent/internal/canary"
	"github.com/watchlog-light/watchlog/agent/internal/k8s/wire"
	"github.com/watchlog-light/watchlog/agent/internal/sender"
)

// No value of a container's environment is ever in an object the agent decodes, in its cache, in
// its log or in anything it sends (ADR-343). The API server sends whole objects, so the values
// are in its answer; there they stay. This test fails the build if that stops being so.
//
// Every kind that carries a pod's spec is asked for in both encodings, as a list, as the changes
// after it, and as a watch that begins with the list; and as an answer that is cut off.

// plantedMeta puts the value where kubectl puts it: its copy of the manifest, and the command that
// `kubectl patch … --record` writes down.
func plantedMeta(name string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Name: name, Namespace: "shop", ResourceVersion: "5", UID: types.UID("u-" + name), Labels: map[string]string{"app": name},
		Annotations: map[string]string{
			corev1.LastAppliedConfigAnnotation: `{"env":[{"name":"PASSWORD","value":"` + canary.Value + `"}]}`,
			"kubernetes.io/change-cause":       `kubectl patch deployment web --record=true --patch={"env":[{"name":"PASSWORD","value":"` + canary.Value + `"}]}`,
			PromScrapeAnnotation:               "true"}}
}

func podSpec() corev1.PodSpec {
	env := []corev1.EnvVar{{Name: "PASSWORD", Value: canary.Value}}
	command := []string{"sh", "-c", "PASSWORD=" + canary.Value + " run"}
	c := corev1.Container{Name: "web", Image: "web:1", Env: env, Command: command, Args: command,
		LivenessProbe: &corev1.Probe{ProbeHandler: corev1.ProbeHandler{Exec: &corev1.ExecAction{Command: command}}}}
	return corev1.PodSpec{NodeName: "n1", Containers: []corev1.Container{c}, InitContainers: []corev1.Container{c},
		EphemeralContainers: []corev1.EphemeralContainer{{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: "debug", Env: env}}}}
}

func planted(kind, name string) runtime.Object {
	m := plantedMeta(name)
	tpl := corev1.PodTemplateSpec{ObjectMeta: m, Spec: podSpec()}
	switch kind {
	case "Pod":
		return &corev1.Pod{ObjectMeta: m, Spec: tpl.Spec}
	case "Deployment":
		return &appsv1.Deployment{ObjectMeta: m, Spec: appsv1.DeploymentSpec{Template: tpl}}
	case "ReplicaSet":
		return &appsv1.ReplicaSet{ObjectMeta: m, Spec: appsv1.ReplicaSetSpec{Template: tpl}}
	case "StatefulSet":
		return &appsv1.StatefulSet{ObjectMeta: m, Spec: appsv1.StatefulSetSpec{Template: tpl}}
	case "DaemonSet":
		return &appsv1.DaemonSet{ObjectMeta: m, Spec: appsv1.DaemonSetSpec{Template: tpl}}
	case "Job":
		return &batchv1.Job{ObjectMeta: m, Spec: batchv1.JobSpec{Template: tpl}}
	case "CronJob":
		return &batchv1.CronJob{ObjectMeta: m, Spec: batchv1.CronJobSpec{Schedule: "* * * * *",
			JobTemplate: batchv1.JobTemplateSpec{ObjectMeta: m, Spec: batchv1.JobSpec{Template: tpl}}}}
	}
	panic(kind)
}

func listOf(kind string, items ...runtime.Object) runtime.Object {
	m := metav1.ListMeta{ResourceVersion: "5"}
	switch kind {
	case "Pod":
		l := &corev1.PodList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*corev1.Pod))
		}
		return l
	case "Deployment":
		l := &appsv1.DeploymentList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*appsv1.Deployment))
		}
		return l
	case "ReplicaSet":
		l := &appsv1.ReplicaSetList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*appsv1.ReplicaSet))
		}
		return l
	case "StatefulSet":
		l := &appsv1.StatefulSetList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*appsv1.StatefulSet))
		}
		return l
	case "DaemonSet":
		l := &appsv1.DaemonSetList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*appsv1.DaemonSet))
		}
		return l
	case "Job":
		l := &batchv1.JobList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*batchv1.Job))
		}
		return l
	case "CronJob":
		l := &batchv1.CronJobList{ListMeta: m}
		for _, o := range items {
			l.Items = append(l.Items, *o.(*batchv1.CronJob))
		}
		return l
	}
	panic(kind)
}

// apiServer answers as the API server does: whole objects, in the encoding that is asked for.
type apiServer struct {
	streams bool   // a watch may begin with the list
	bad     string // cut: every answer ends in the middle. proxy: a list comes as a proxy's error page

	mu    sync.Mutex
	plain int                 // answers that held the value
	asked map[string][]string // who asked for which path
}

func (a *apiServer) wrote(b []byte) []byte {
	if bytes.Contains(b, []byte(canary.Value)) {
		a.mu.Lock()
		a.plain++
		a.mu.Unlock()
	}
	return b
}

// damaged ends right after the last value.
func (a *apiServer) damaged(b []byte) []byte {
	if a.bad == "" {
		return b
	}
	return b[:bytes.LastIndex(b, []byte(canary.Value))+len(canary.Value)+1]
}

func (a *apiServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	a.asked[r.UserAgent()] = append(a.asked[r.UserAgent()], r.URL.Path)
	a.mu.Unlock()
	media := runtime.ContentTypeJSON
	if strings.HasPrefix(r.Header.Get("Accept"), runtime.ContentTypeProtobuf) {
		media = runtime.ContentTypeProtobuf
	}
	info, _ := runtime.SerializerInfoForMediaType(scheme.Codecs.SupportedMediaTypes(), media)
	i := slices.IndexFunc(wire.Kinds, func(k wire.Kind) bool { return k.Resource == path.Base(r.URL.Path) })
	q := r.URL.Query()
	if q.Get("watch") == "" {
		w.Header().Set("Content-Type", media)
		if i < 0 {
			a.others(w, r, info)
			return
		}
		k := wire.Kinds[i]
		b, err := runtime.Encode(scheme.Codecs.EncoderForVersion(info.Serializer, k.Version), listOf(k.Name, planted(k.Name, "web-0")))
		if err != nil {
			panic(err)
		}
		if a.bad == "proxy" {
			w.Header().Set("Content-Type", "text/plain")
			w.WriteHeader(http.StatusInternalServerError)
		} else {
			b = a.damaged(b)
		}
		_, _ = w.Write(a.wrote(b))
		return
	}
	first := q.Get("sendInitialEvents") != ""
	if first && (!a.streams || i < 0) {
		http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Invalid","code":422}`, http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", media+";stream=watch")
	w.WriteHeader(http.StatusOK)
	if i >= 0 {
		k := wire.Kinds[i]
		encoder := scheme.Codecs.EncoderForVersion(info.Serializer, k.Version)
		out := streaming.NewEncoder(info.StreamSerializer.NewFrameWriter(w), scheme.Codecs.WithoutConversion().EncoderForVersion(info.StreamSerializer.Serializer, k.Version))
		send := func(kind watch.EventType, o runtime.Object) {
			b, err := runtime.Encode(encoder, o)
			if err != nil {
				panic(err)
			}
			if a.bad != "" && media == runtime.ContentTypeJSON {
				// The event's own JSON has to hold: a list where text belongs, next to the value.
				b = bytes.Replace(b, []byte(`"name":"web`), []byte(`"name":["`+canary.Value+`"],"x":"web`), 1)
			} else {
				b = a.damaged(b)
			}
			if err := out.Encode(&metav1.WatchEvent{Type: string(kind), Object: runtime.RawExtension{Raw: a.wrote(b)}}); err != nil {
				panic(err)
			}
		}
		if first {
			send(watch.Added, planted(k.Name, "web-0"))
			end := planted(k.Name, "")
			m := end.(metav1.ObjectMetaAccessor).GetObjectMeta()
			m.SetNamespace("")
			m.SetAnnotations(map[string]string{metav1.InitialEventsAnnotationKey: "true"})
			send(watch.Bookmark, end)
		}
		send(watch.Added, planted(k.Name, "web-1"))
		send(watch.Modified, planted(k.Name, "web-1"))
		send(watch.Added, planted(k.Name, "web-2"))
		send(watch.Deleted, planted(k.Name, "web-2"))
	}
	w.(http.Flusher).Flush()
	<-r.Context().Done()
}

func (a *apiServer) others(w http.ResponseWriter, r *http.Request, _ runtime.SerializerInfo) {
	kinds := map[string]string{"namespaces": "Namespace", "nodes": "Node", "persistentvolumeclaims": "PersistentVolumeClaim",
		"services": "Service", "horizontalpodautoscalers": "HorizontalPodAutoscaler", "endpointslices": "EndpointSlice", "events": "Event"}
	group := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/apis/"), "/api/")
	group = group[:strings.LastIndexByte(group, '/')]
	items := []any{}
	if path.Base(r.URL.Path) == "events" {
		items = append(items, eventsv1.Event{ObjectMeta: metav1.ObjectMeta{Name: "e1", Namespace: "shop", UID: "e1"}, Reason: "BackOff",
			Regarding: corev1.ObjectReference{Kind: "Pod", Namespace: "shop", Name: "web-0"}, Note: "Back-off restarting failed container"})
	}
	b, _ := json.Marshal(map[string]any{"kind": kinds[path.Base(r.URL.Path)] + "List", "apiVersion": group,
		"metadata": map[string]any{"resourceVersion": "1"}, "items": items})
	w.Header().Set("Content-Type", runtime.ContentTypeJSON)
	_, _ = w.Write(b)
}

// logBook is every line the agent and client-go log, whatever their level.
type logBook struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logBook) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *logBook) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// client-go's logger is one for the whole process: it is set once, before anything runs, and
// writes to the book of the test that has one.
var book atomic.Pointer[logBook]

type toBook struct{}

func (toBook) Write(p []byte) (int, error) {
	if b := book.Load(); b != nil {
		return b.Write(p)
	}
	return len(p), nil
}

func everything(w io.Writer) *slog.Logger {
	return slog.New(slog.NewTextHandler(w, &slog.HandlerOptions{Level: slog.Level(-10)}))
}

func init() { klog.SetSlogLogger(everything(toBook{})) }

func newLogBook(t *testing.T) (*logBook, *slog.Logger) {
	b := &logBook{}
	book.Store(b)
	t.Cleanup(func() { book.Store(nil) })
	return b, everything(b)
}

// decoded wraps each source and looks at every object it gives, before the cache's transform
// gets it: how many there were, and where one held the value.
type decoded struct {
	mu    sync.Mutex
	n     int
	found []string
}

func (d *decoded) look(o runtime.Object) {
	p := canary.In(o)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.n++
	if p != "" {
		d.found = append(d.found, p)
	}
}

func (d *decoded) seen() (int, []string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.n, slices.Clone(d.found)
}

func (d *decoded) wrap(sources map[string]cache.ListerWatcher) map[string]cache.ListerWatcher {
	out := map[string]cache.ListerWatcher{}
	for name, s := range sources {
		from := cache.ToListerWatcherWithContext(s)
		out[name] = &cache.ListWatch{
			ListWithContextFunc: func(ctx context.Context, o metav1.ListOptions) (runtime.Object, error) {
				list, err := from.ListWithContext(ctx, o)
				if list != nil {
					d.look(list)
				}
				return list, err
			},
			WatchFuncWithContext: func(ctx context.Context, o metav1.ListOptions) (watch.Interface, error) {
				w, err := from.WatchWithContext(ctx, o)
				if err != nil {
					return nil, err
				}
				return watch.Filter(w, func(e watch.Event) (watch.Event, bool) {
					d.look(e.Object)
					return e, true
				}), nil
			},
		}
	}
	return out
}

func envCluster(t *testing.T, api *apiServer, media string) (*Cluster, *decoded) {
	t.Helper()
	api.asked = map[string][]string{}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, UserAgent: "client-go"})
	if err != nil {
		t.Fatal(err)
	}
	cfg := &rest.Config{Host: srv.URL, UserAgent: "wire"}
	if media == runtime.ContentTypeJSON {
		cfg.ContentType = media
	}
	sources, err := wire.ListerWatchers(cfg)
	if err != nil {
		t.Fatal(err)
	}
	d := &decoded{}
	c, err := newCluster(cs, d.wrap(sources), 0, true)
	if err != nil {
		t.Fatal(err)
	}
	return c, d
}

var encodings = map[string]string{"protobuf": runtime.ContentTypeProtobuf, "json": runtime.ContentTypeJSON}

func TestNoEnvironmentFromKubernetes(t *testing.T) {
	for name, media := range encodings {
		for _, streams := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, streamed list %v", name, streams), func(t *testing.T) {
				book, log := newLogBook(t)
				api := &apiServer{streams: streams}
				c, d := envCluster(t, api, media)
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer c.factory.Shutdown()
				defer cancel()
				if !c.Start(ctx) {
					t.Fatalf("the caches didn't fill: %s", book)
				}
				for _, k := range wire.Kinds {
					waitFor(t, k.Name+" web-0 and web-1", func() bool {
						names := c.Store(k.Name).ListKeys()
						slices.Sort(names)
						return slices.Equal(names, []string{"shop/web-0", "shop/web-1"})
					})
				}

				var sent [][]byte
				post := func(_ context.Context, b []byte) (sender.Outcome, int) {
					sent = append(sent, bytes.Clone(b))
					return sender.Delivered, 204
				}
				shipper, err := NewShipper(c, post, log)
				if err != nil {
					t.Fatal(err)
				}
				events, err := NewEventShipper(c, post, log)
				if err != nil {
					t.Fatal(err)
				}
				waitFor(t, "the event", func() bool { return len(c.Store("Event").ListKeys()) == 1 })
				if err := shipper.Snapshot(ctx); err != nil {
					t.Fatal(err)
				}
				if err := shipper.Flush(ctx); err != nil {
					t.Fatal(err)
				}
				waitFor(t, "the event to go", func() bool { return events.Flush(ctx) == nil && len(sent) >= 2 })
				var series []any
				for _, s := range c.StateSources() {
					got, err := s.Collect()
					if err != nil {
						t.Fatal(err)
					}
					series = append(series, got)
				}

				api.mu.Lock()
				plain, asked := api.plain, map[string][]string{}
				for who, paths := range api.asked {
					asked[who] = slices.Clone(paths)
				}
				api.mu.Unlock()
				if plain < len(wire.Kinds)*2 {
					t.Fatalf("only %d answers held the value: this test looks for nothing", plain)
				}
				n, found := d.seen()
				if n < len(wire.Kinds)*3 || !strings.Contains(string(bytes.Join(sent, nil)), "web:1") {
					t.Fatalf("%d objects decoded, sent: %s", n, bytes.Join(sent, nil))
				}
				for _, p := range found {
					t.Errorf("an environment value was decoded, in %s", p)
				}
				for kind := range c.informers {
					if p := canary.In(c.Store(kind).List()); p != "" {
						t.Errorf("an environment value is cached, in %s", p)
					}
				}
				for what, v := range map[string]any{"sent": sent, "the series": series, "the pod map": c.PodMap("n1"),
					"the IP map": c.IPMap(), "the scheduled jobs": c.CronJobs(time.Now()), "the log": book.String()} {
					if p := canary.In(v); p != "" {
						t.Errorf("an environment value is in %s: %s", what, p)
					}
				}
				// Client-go's own types have a place for it: nothing with a pod's spec is read into them.
				for _, p := range asked["client-go"] {
					if slices.ContainsFunc(wire.Kinds, func(k wire.Kind) bool { return k.Resource == path.Base(p) }) {
						t.Errorf("%s was read into client-go's types", p)
					}
				}
				for _, ps := range asked {
					for _, p := range ps {
						if strings.Contains(p, "configmaps") || strings.Contains(p, "secrets") {
							t.Errorf("a ConfigMap or Secret was asked for: %s", p)
						}
					}
				}
			})
		}
	}
}

// An answer that can't be read is logged without what was in it.
func TestNoEnvironmentInErrors(t *testing.T) {
	for name, media := range encodings {
		for what, api := range map[string]*apiServer{
			"a list cut off": {bad: "cut"}, "a streamed list cut off": {bad: "cut", streams: true}, "a proxy's error": {bad: "proxy"},
		} {
			t.Run(name+", "+what, func(t *testing.T) {
				book, _ := newLogBook(t)
				api := &apiServer{bad: api.bad, streams: api.streams}
				c, d := envCluster(t, api, media)
				ctx, cancel := context.WithCancel(context.Background())
				started := make(chan bool)
				go func() { started <- c.Start(ctx) }()
				defer c.factory.Shutdown()
				defer func() { cancel(); <-started }()
				waitFor(t, "every kind to fail", func() bool {
					for _, k := range wire.Kinds {
						if !strings.Contains(book.String(), "failed to list "+k.Name+":") {
							return false
						}
					}
					return true
				})
				api.mu.Lock()
				plain := api.plain
				api.mu.Unlock()
				if plain < len(wire.Kinds) {
					t.Fatalf("only %d answers held the value", plain)
				}
				for _, line := range strings.Split(book.String(), "\n") {
					if canary.In(line) != "" {
						t.Errorf("an environment value was logged: %.400s", line)
					}
				}
				if _, found := d.seen(); len(found) > 0 {
					t.Errorf("an environment value was decoded, in %s", found)
				}
			})
		}
	}
}

// The types themselves have no place for an environment, a command or a whole container: a field
// added to them later fails here before any value reaches it.
func TestWireTypesHaveNoPlaceForAnEnvironment(t *testing.T) {
	banned := []reflect.Type{reflect.TypeFor[corev1.EnvVar](), reflect.TypeFor[corev1.EnvFromSource](), reflect.TypeFor[corev1.Container](),
		reflect.TypeFor[corev1.EphemeralContainer](), reflect.TypeFor[corev1.PodSpec](), reflect.TypeFor[corev1.PodTemplateSpec](),
		reflect.TypeFor[corev1.ExecAction](), reflect.TypeFor[runtime.RawExtension](), reflect.TypeFor[runtime.Unknown]()}
	seen := map[reflect.Type]bool{}
	var walk func(reflect.Type, string)
	walk = func(x reflect.Type, path string) {
		if seen[x] {
			return
		}
		seen[x] = true
		if slices.Contains(banned, x) {
			t.Errorf("%s is a %s", path, x)
		}
		switch x.Kind() {
		case reflect.Pointer, reflect.Slice, reflect.Array:
			walk(x.Elem(), path)
		case reflect.Map:
			walk(x.Elem(), path+"[]")
		case reflect.Struct:
			for i := range x.NumField() {
				f := x.Field(i)
				if n := strings.ToLower(f.Name); strings.HasPrefix(n, "env") || n == "command" || n == "args" {
					t.Errorf("%s.%s", path, f.Name)
				}
				walk(f.Type, path+"."+f.Name)
			}
		}
	}
	for _, k := range wire.Kinds {
		walk(reflect.TypeOf(k.New()), k.Name)
		walk(reflect.TypeOf(k.NewList()), k.Name+"List")
	}
	if len(seen) < 40 {
		t.Fatalf("only %d types were looked at", len(seen))
	}
}
