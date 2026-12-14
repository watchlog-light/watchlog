// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/ext"
	engine "github.com/watchlog-light/watchlog/agent/internal/uptime"
)

type fakeHost struct {
	mu    sync.Mutex
	cfg   json.RawMessage
	posts []Report
	fail  bool
	ch    chan struct{}
}

func (f *fakeHost) Config() json.RawMessage {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.cfg
}
func (f *fakeHost) Changed() <-chan struct{}         { return f.ch }
func (f *fakeHost) Send([]ext.Sample, time.Time) int { return 0 }
func (f *fakeHost) Mode() string                     { return "docker" }
func (f *fakeHost) HostName() string                 { return "web-1" }
func (f *fakeHost) Log() *slog.Logger                { return slog.Default() }
func (f *fakeHost) Post(_ context.Context, path string, body any) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if path != "uptime/results" {
		panic("unexpected path " + path)
	}
	if f.fail {
		return context.DeadlineExceeded
	}
	b, _ := json.Marshal(body)
	var r Report
	_ = json.Unmarshal(b, &r)
	f.posts = append(f.posts, r)
	return nil
}
func (f *fakeHost) PostGzip(ctx context.Context, path string, body any) error {
	return f.Post(ctx, path, body)
}

func (f *fakeHost) set(c Config) {
	b, _ := json.Marshal(c)
	f.mu.Lock()
	f.cfg = b
	f.mu.Unlock()
	f.ch <- struct{}{}
}

func (f *fakeHost) results() []engine.Result {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []engine.Result
	for _, p := range f.posts {
		out = append(out, p.Results...)
	}
	return out
}

func TestRegistered(t *testing.T) {
	for _, n := range ext.Names() {
		if n == Name {
			return
		}
	}
	t.Fatalf("the uptime module isn't registered: %v", ext.Names())
}

// A trial from the configuration is checked at once, on the user's own network (a loopback
// address: agent mode has no address rules), and posted with the server's name.
func TestTrialFromConfig(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") == "" {
			t.Error("no User-Agent")
		}
		_, _ = w.Write([]byte("all systems healthy"))
	}))
	defer srv.Close()
	h := &fakeHost{ch: make(chan struct{}, 1)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := newRunner(h, &engine.Checker{})
	go r.run(ctx)
	h.set(Config{Trials: []engine.Work{{
		Monitor: engine.Monitor{ID: "trial_1", Kind: engine.KindKeyword, Target: srv.URL + "/health", Keyword: "healthy"},
	}}})
	deadline := time.Now().Add(5 * time.Second)
	for len(h.results()) == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	got := h.results()
	if len(got) != 1 || !got[0].OK || got[0].ID != "trial_1" || got[0].Keyword == nil || !*got[0].Keyword {
		t.Fatalf("results %+v", got)
	}
	h.mu.Lock()
	host := h.posts[0].Host
	h.mu.Unlock()
	if host != "web-1" {
		t.Fatalf("posted as %q", host)
	}
}

// While the backend can't be reached, results wait, and go once it answers.
func TestKeptWhileTheBackendIsAway(t *testing.T) {
	h := &fakeHost{ch: make(chan struct{}, 1), fail: true}
	r := newRunner(h, &engine.Checker{})
	r.out.Add(engine.Item{Result: engine.Result{ID: "a", OK: true}}, engine.Item{Result: engine.Result{ID: "b"}})
	if err := r.out.Flush(context.Background(), r.post); err == nil {
		t.Fatal("a failed post was taken as sent")
	}
	if r.out.Len() != 2 {
		t.Fatalf("%d waiting, want 2", r.out.Len())
	}
	h.mu.Lock()
	h.fail = false
	h.mu.Unlock()
	if err := r.out.Flush(context.Background(), r.post); err != nil {
		t.Fatal(err)
	}
	if got := h.results(); len(got) != 2 || got[0].ID != "a" || got[1].ID != "b" {
		t.Fatalf("posted %+v", got)
	}
}
