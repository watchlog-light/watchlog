// SPDX-License-Identifier: AGPL-3.0-only

package nginxlog

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// AggState is what an aggregator keeps across restarts, saved with the files' offsets
// in one write: counters continue where they were, so a restart neither counts a line
// twice nor resets a series (ADR-251).
type AggState struct {
	Cur      int64                    `json:"cur"`
	Hour     int64                    `json:"hour"`
	Counters []SavedCounter           `json:"counters"`
	Tops     map[string][]string      `json:"tops"`
	Hists    []SavedHist              `json:"hists,omitempty"`
	Clients  map[string][]SavedClient `json:"clients,omitempty"`
}

// SavedCounter is one series.
type SavedCounter struct {
	Name   string   `json:"n"`
	Labels []string `json:"l"`
	Value  float64  `json:"v"`
}

// SavedHist is one histogram.
type SavedHist struct {
	Name    string    `json:"n"`
	Labels  []string  `json:"l"`
	Buckets []float64 `json:"b"`
	Sum     float64   `json:"s"`
}

// SavedClient is one tracked address of this hour.
type SavedClient struct {
	Addr  string             `json:"a"`
	Req   float64            `json:"r"`
	Kinds [7]float64         `json:"k"`
	Class [6]float64         `json:"c"`
	Crawl string             `json:"w,omitempty"`
	Pats  map[string]float64 `json:"p,omitempty"`
}

// State returns the aggregator's state (call after Flush, at a point where the files'
// offsets match what has been counted).
func (a *Agg) State() AggState {
	s := AggState{Cur: a.cur, Hour: a.hour, Tops: map[string][]string{}}
	for _, c := range a.ctrs {
		s.Counters = append(s.Counters, SavedCounter{c.name, c.labels, c.v})
	}
	for _, h := range a.hists {
		s.Hists = append(s.Hists, SavedHist{h.name, h.labels, append([]float64{}, h.b[:]...), h.sum})
	}
	for name, t := range a.tops() {
		for k := range t.in {
			s.Tops[name] = append(s.Tops[name], k)
		}
	}
	if a.Clients != ClientsOff {
		s.Clients = map[string][]SavedClient{}
		for site, sc := range a.clients {
			for addr, c := range sc.m {
				s.Clients[site] = append(s.Clients[site], SavedClient{addr, c.req, c.kinds, c.class, c.crawl, c.pats})
			}
		}
	}
	return s
}

func (a *Agg) tops() map[string]*topSet {
	return map[string]*topSet{"sites": a.sites, "patterns": a.pats, "upstreams": a.ups,
		"servers": a.servers, "cache": a.cachePat, "ciphers": a.ciphers, "routers": a.routers, "slow": a.slow}
}

// Restore loads a saved state into a new aggregator.
func (a *Agg) Restore(s AggState) {
	a.cur, a.hour = s.Cur, s.Hour
	for _, c := range s.Counters {
		a.add(c.Name, c.Value, c.Labels...)
		if c.Name == "watchlog_nginx_errors_total" {
			a.errN++
		}
	}
	for _, h := range s.Hists {
		x := &histo{name: h.Name, labels: h.Labels, sum: h.Sum}
		copy(x.b[:], h.Buckets)
		a.key = append(a.key[:0], h.Name...)
		for _, l := range h.Labels {
			a.key = append(a.key, 0)
			a.key = append(a.key, l...)
		}
		a.hists[string(a.key)] = x
	}
	for name, t := range a.tops() {
		for _, k := range s.Tops[name] {
			t.in[k] = 0
		}
	}
	for site, cs := range s.Clients {
		sc := &siteClients{m: map[string]*client{}}
		for _, c := range cs {
			sc.m[c.Addr] = &client{req: c.Req, kinds: c.Kinds, class: c.Class, crawl: c.Crawl, pats: c.Pats}
			sc.hll.add(c.Addr)
		}
		a.clients[site] = sc
	}
}

// WriteJSON writes v to path atomically (a temporary file, then a rename).
func WriteJSON(path string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// ReadJSON reads what WriteJSON wrote; a missing file is not an error.
func ReadJSON(path string, v any) error {
	b, err := os.ReadFile(path) //nolint:gosec // the agent's own state file
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}
