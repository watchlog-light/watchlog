// SPDX-License-Identifier: AGPL-3.0-only

package inventory

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/sender"
)

func TestSendsOnChangeResendsAndWaitsWhenRefused(t *testing.T) {
	now := time.Date(2026, 11, 19, 12, 0, 0, 0, time.UTC)
	certs := []string{"a"}
	var sent [][]byte
	out := sender.Delivered
	s := &Shipper{
		Build: func(context.Context) any { return Snapshot{Source: Source, Node: "web-1", Certificates: certs} },
		Send:  func(_ context.Context, b []byte) (sender.Outcome, int) { sent = append(sent, b); return out, 204 },
		Now:   func() time.Time { return now },
	}
	ctx := context.Background()
	if !s.Tick(ctx) || len(sent) != 1 {
		t.Fatal("the first snapshot goes out")
	}
	var got map[string]any
	_ = json.Unmarshal(sent[0], &got)
	if got["source"] != "inventory" || got["node"] != "web-1" {
		t.Fatalf("payload: %s", sent[0])
	}
	now = now.Add(time.Minute)
	if s.Tick(ctx) {
		t.Fatal("unchanged within 10 minutes: nothing sent")
	}
	certs = []string{"a", "b"}
	if !s.Tick(ctx) {
		t.Fatal("a change goes out at once")
	}
	now = now.Add(11 * time.Minute)
	if !s.Tick(ctx) {
		t.Fatal("unchanged, but 10 minutes passed: sent again")
	}
	// A backend that is updated a moment after the agent refuses it once: tried again a minute later.
	out = sender.Rejected
	certs = []string{"c"}
	s.Tick(ctx)
	n := len(sent)
	now = now.Add(50 * time.Second)
	if s.Tick(ctx); len(sent) != n {
		t.Fatal("refused: no retry within the minute")
	}
	now = now.Add(10 * time.Second)
	out = sender.Delivered
	if !s.Tick(ctx) {
		t.Fatal("a minute later it tries again")
	}
	// One that stays older is asked less and less, once an hour in the end.
	out = sender.Rejected
	certs = []string{"d"}
	var waits []time.Duration
	last, before := now, len(sent)
	for range 5 * 60 {
		now = now.Add(time.Minute)
		s.Tick(ctx)
		if len(sent) > before {
			waits = append(waits, now.Sub(last))
			last, before = now, len(sent)
		}
	}
	if want := "[1m0s 1m0s 2m0s 5m0s 10m0s 20m0s 40m0s 1h0m0s 1h0m0s 1h0m0s]"; fmt.Sprint(waits) != want {
		t.Errorf("asked again after %v, want %s", waits, want)
	}
}

// Served by's routes (ADR-290): absent until the agent has looked, [] when nothing is routed,
// and a change in them alone sends the snapshot again.
func TestRoutesInTheSnapshot(t *testing.T) {
	type route struct{ Host, Kind, Name, Source string }
	var routes []route
	looked := false
	var sent [][]byte
	s := &Shipper{
		Build: func(context.Context) any {
			snap := Snapshot{Source: Source, Node: "web-1"}
			if looked {
				snap.Routes = routes
			}
			return snap
		},
		Send: func(_ context.Context, b []byte) (sender.Outcome, int) {
			sent = append(sent, b)
			return sender.Delivered, 204
		},
	}
	ctx := context.Background()
	s.Tick(ctx)
	if string(sent[0]) != `{"source":"inventory","node":"web-1"}` {
		t.Errorf("before the first look: %s", sent[0])
	}
	looked, routes = true, []route{}
	if !s.Tick(ctx) || string(sent[1]) != `{"source":"inventory","node":"web-1","routes":[]}` {
		t.Errorf("nothing routed: %s", sent[len(sent)-1])
	}
	if s.Tick(ctx) {
		t.Error("unchanged: nothing sent")
	}
	routes = []route{{"shop.example.com", "unit", "shop.service", "nginx"}}
	if !s.Tick(ctx) {
		t.Error("a new route goes out at once")
	}
}

func TestWaitsWhileThereIsNothingToSay(t *testing.T) {
	var snap any
	sent := 0
	s := &Shipper{Build: func(context.Context) any { return snap }, Check: time.Hour,
		Send: func(context.Context, []byte) (sender.Outcome, int) { sent++; return sender.Delivered, 204 }}
	if s.Tick(context.Background()) || !s.early {
		t.Fatal("nothing to say: nothing sent, asked again soon")
	}
	snap = Snapshot{Source: Source}
	if !s.Tick(context.Background()) || s.early || sent != 1 {
		t.Fatal("the first snapshot goes out")
	}
}
