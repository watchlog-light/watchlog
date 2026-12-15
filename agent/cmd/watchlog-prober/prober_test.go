// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/uptime"
)

const token = "prober-token-for-tests-0123456789abcdef"

func env(m map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) {
		v, ok := m[k]
		return v, ok
	}
}

func noFile(string) ([]byte, error) { return nil, io.EOF }

func TestConfig(t *testing.T) {
	c, err := loadConfig(env(map[string]string{
		"WATCHLOG_PROBER_URL":   "https://ingest.watchlog.example/",
		"WATCHLOG_PROBER_TOKEN": token,
		"WATCHLOG_PROBER_DENY":  "203.0.113.0/24, 2001:db8::1",
	}), noFile)
	if err != nil {
		t.Fatal(err)
	}
	if c.url != "https://ingest.watchlog.example" || c.parallel != 64 || c.perMinute != 60 || c.burst != 10 {
		t.Fatalf("config %+v", c)
	}
	if len(c.deny) != 2 || c.deny[1] != netip.MustParsePrefix("2001:db8::1/128") {
		t.Fatalf("deny %v", c.deny)
	}
	if strings.Join(c.resolvers, ",") != defaultResolvers || len(c.references) != 3 {
		t.Fatalf("resolvers %v references %v", c.resolvers, c.references)
	}
	file, err := loadConfig(env(map[string]string{
		"WATCHLOG_PROBER_URL":        "https://ingest.watchlog.example",
		"WATCHLOG_PROBER_TOKEN_FILE": "/run/secrets/prober",
	}), func(string) ([]byte, error) { return []byte(token + "\n"), nil })
	if err != nil || file.token != token {
		t.Fatalf("token from a file: %v %q", err, file.token)
	}
	for name, e := range map[string]map[string]string{
		"no url":             {"WATCHLOG_PROBER_TOKEN": token},
		"no token":           {"WATCHLOG_PROBER_URL": "https://x.example"},
		"short token":        {"WATCHLOG_PROBER_URL": "https://x.example", "WATCHLOG_PROBER_TOKEN": "short"},
		"bad deny":           {"WATCHLOG_PROBER_URL": "https://x.example", "WATCHLOG_PROBER_TOKEN": token, "WATCHLOG_PROBER_DENY": "nope"},
		"a private resolver": {"WATCHLOG_PROBER_URL": "https://x.example", "WATCHLOG_PROBER_TOKEN": token, "WATCHLOG_PROBER_RESOLVERS": "10.0.0.2:53"},
		"bad parallel":       {"WATCHLOG_PROBER_URL": "https://x.example", "WATCHLOG_PROBER_TOKEN": token, "WATCHLOG_PROBER_PARALLEL": "0"},
	} {
		if _, err := loadConfig(env(e), noFile); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// fakeBackend answers the prober's two routes and records what it was sent.
type fakeBackend struct {
	mu      sync.Mutex
	work    workBody
	bodies  []resultsBody
	auth    []string
	refused bool
}

func (f *fakeBackend) handler(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.auth = append(f.auth, r.Header.Get("Authorization"))
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/ingest/v1/uptime/work":
			if r.Header.Get("If-None-Match") == `"v1"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", `"v1"`)
			_ = json.NewEncoder(w).Encode(f.work)
		case r.Method == http.MethodPost && r.URL.Path == "/ingest/v1/uptime/results":
			if f.refused {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			var b resultsBody
			if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
				t.Errorf("results body: %v", err)
			}
			f.bodies = append(f.bodies, b)
			_, _ = w.Write([]byte(`{"taken":0,"dropped":0}`))
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
}

func (f *fakeBackend) results() []resultsBody {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]resultsBody(nil), f.bodies...)
}

// loopbackOK is the Cloud policy, but test servers on loopback may answer (like the engine's
// own tests); everything else of the policy holds.
func loopbackOK(deny ...netip.Prefix) *uptime.Policy {
	return &uptime.Policy{
		Classify: func(a netip.Addr) string {
			if a.IsLoopback() {
				return ""
			}
			return uptime.Classify(a)
		},
		Refused: deny,
	}
}

func testProber(t *testing.T, backend string, policy *uptime.Policy) *prober {
	t.Helper()
	cfg, err := loadConfig(env(map[string]string{
		"WATCHLOG_PROBER_URL":        backend,
		"WATCHLOG_PROBER_TOKEN":      token,
		"WATCHLOG_PROBER_REFERENCES": "",
	}), noFile)
	if err != nil {
		t.Fatal(err)
	}
	return newProber(cfg, policy, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestTrialEndToEnd(t *testing.T) {
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.UserAgent(), "WatchLog-Uptime/") {
			t.Errorf("User-Agent %q", r.UserAgent())
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer site.Close()
	fb := &fakeBackend{work: workBody{Version: "v1", Trials: []uptime.Work{{
		Monitor: uptime.Monitor{ID: "trial_1", Kind: uptime.KindHTTP, Target: site.URL + "/"},
	}}}}
	backend := httptest.NewServer(fb.handler(t))
	defer backend.Close()
	p := testProber(t, backend.URL, loopbackOK())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { p.run(ctx); close(done) }()
	deadline := time.Now().Add(10 * time.Second)
	var got []uptime.Result
	for time.Now().Before(deadline) {
		for _, b := range fb.results() {
			got = append(got[:0], b.Results...)
			if len(got) > 0 {
				break
			}
		}
		if len(got) > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	<-done
	if len(got) != 1 || got[0].ID != "trial_1" || !got[0].OK || got[0].Status != 200 {
		t.Fatalf("results %+v", got)
	}
	fb.mu.Lock()
	defer fb.mu.Unlock()
	for _, a := range fb.auth {
		if a != "Bearer "+token {
			t.Fatalf("authorization %q", a)
		}
	}
}

// Results wait for the next reference check: a working network releases them as they are,
// a broken one marks them unreliable, and the backend counts them as neither.
func TestResultsWaitForTheReferenceCheck(t *testing.T) {
	fb := &fakeBackend{}
	backend := httptest.NewServer(fb.handler(t))
	defer backend.Close()
	p := testProber(t, backend.URL, loopbackOK())
	p.emit(uptime.Result{ID: "a", ErrorKind: uptime.ErrTimeout}, false)
	if p.out.Len() != 0 {
		t.Fatal("a result went out before the reference check")
	}
	start := time.Now()
	p.emit(uptime.Result{ID: "late"}, false)
	// A result made after the check started waits for the next one.
	p.mu.Lock()
	p.held[1].at = start.Add(time.Millisecond)
	p.mu.Unlock()
	p.settle(start, false)
	if p.networkOK.Load() {
		t.Fatal("the network is taken as working")
	}
	p.settle(start.Add(time.Second), true)
	if err := p.out.Flush(context.Background(), p.post); err != nil {
		t.Fatal(err)
	}
	got := fb.results()
	if len(got) != 2 || got[0].NetworkOK || got[0].Results[0].ID != "a" || !got[1].NetworkOK || got[1].Results[0].ID != "late" {
		t.Fatalf("posted %+v", got)
	}
	// A trial isn't held: a person waits for it.
	p.emit(uptime.Result{ID: "trial_9", OK: true}, true)
	if p.out.Len() != 1 {
		t.Fatal("a trial's result was held")
	}
}

// While the backend is away results are kept, in order, and go once it is back.
func TestKeptWhileTheBackendIsAway(t *testing.T) {
	fb := &fakeBackend{refused: true}
	backend := httptest.NewServer(fb.handler(t))
	defer backend.Close()
	p := testProber(t, backend.URL, loopbackOK())
	for _, id := range []string{"1", "2", "3"} {
		p.emit(uptime.Result{ID: id, OK: true}, false)
	}
	p.settle(time.Now(), true)
	if err := p.out.Flush(context.Background(), p.post); err == nil {
		t.Fatal("a refused post was taken as sent")
	}
	fb.mu.Lock()
	fb.refused = false
	fb.mu.Unlock()
	if err := p.out.Flush(context.Background(), p.post); err != nil {
		t.Fatal(err)
	}
	got := fb.results()
	if len(got) != 1 || len(got[0].Results) != 3 || got[0].Results[2].ID != "3" {
		t.Fatalf("posted %+v", got)
	}
}

// WATCHLOG_PROBER_DENY reaches the checks: WatchLog's own addresses are never connected to,
// and an internal address never is, whatever a monitor says.
func TestDenyAndInternalAreNeverDialled(t *testing.T) {
	var dialled []string
	var mu sync.Mutex
	p := testProber(t, "http://127.0.0.1:1", loopbackOK(netip.MustParsePrefix("127.0.0.2/32")))
	p.sched.Checker.Dial = func(ctx context.Context, network, addr string) (net.Conn, error) {
		mu.Lock()
		dialled = append(dialled, addr)
		mu.Unlock()
		var d net.Dialer
		return d.DialContext(ctx, network, addr)
	}
	for _, target := range []string{
		"http://127.0.0.2:8080/",
		"http://10.0.0.1/",
		"http://169.254.169.254/latest/meta-data/",
		"http://[fd00::1]/",
		"http://[::ffff:10.0.0.1]/",
	} {
		r := p.sched.Checker.Check(context.Background(), uptime.Monitor{ID: "m", Kind: uptime.KindHTTP, Target: target})
		if r.OK || r.ErrorKind != uptime.ErrBlocked {
			t.Errorf("%s: %+v", target, r)
		}
	}
	tcp := p.sched.Checker.Check(context.Background(), uptime.Monitor{ID: "m", Kind: uptime.KindTCP, Target: "mail.example.org:25"})
	if tcp.ErrorKind != uptime.ErrBlocked {
		t.Errorf("port 25: %+v", tcp)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(dialled) != 0 {
		t.Fatalf("dialled %v", dialled)
	}
}
