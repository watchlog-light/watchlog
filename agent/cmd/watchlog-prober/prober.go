// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/uptime"
	"github.com/watchlog-light/watchlog/agent/internal/version"
)

// Defaults (ADR-290).
const (
	defaultResolvers  = "1.1.1.1:53,8.8.8.8:53,9.9.9.9:53"
	defaultReferences = "1.1.1.1:443,8.8.8.8:443,9.9.9.9:443"
	defaultParallel   = 64
	// Per destination host, across every org: 60 checks a minute in bursts of 10.
	defaultHostPerMinute = 60
	defaultHostBurst     = 10
	// ReferenceEvery is how often the prober checks its own network.
	ReferenceEvery = 15 * time.Second
	referenceWait  = 3 * time.Second
	// PostEvery is how often results are posted (a trial's at once).
	PostEvery = 5 * time.Second
	// Kept results while the backend can't be reached.
	kept = 50_000
	// The work is long-polled this long.
	workWaitS = 50
)

// referenceNames are looked up through the prober's resolvers to see that DNS works.
var referenceNames = []string{"one.one.one.one", "dns.google"}

type config struct {
	url        string
	token      string
	deny       []netip.Prefix
	resolvers  []string
	references []string
	parallel   int
	perMinute  int
	burst      int
}

func splitList(s string) []string {
	var out []string
	for _, f := range strings.Split(s, ",") {
		if f = strings.TrimSpace(f); f != "" {
			out = append(out, f)
		}
	}
	return out
}

func intEnv(getenv func(string) string, name string, def, lo, hi int) (int, error) {
	raw := strings.TrimSpace(getenv(name))
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < lo || n > hi {
		return 0, fmt.Errorf("%s must be a whole number from %d to %d", name, lo, hi)
	}
	return n, nil
}

// loadRules reads what the checks themselves need: WatchLog's own addresses
// (WATCHLOG_PROBER_DENY) and the public resolvers (WATCHLOG_PROBER_RESOLVERS).
func loadRules(getenv func(string) string) (deny []netip.Prefix, resolvers []string, err error) {
	for _, raw := range splitList(getenv("WATCHLOG_PROBER_DENY")) {
		p, perr := netip.ParsePrefix(raw)
		if perr != nil {
			a, aerr := netip.ParseAddr(raw)
			if aerr != nil {
				return nil, nil, fmt.Errorf("WATCHLOG_PROBER_DENY: %q is not an address or a CIDR", raw)
			}
			p = netip.PrefixFrom(a, a.BitLen())
		}
		deny = append(deny, p.Masked())
	}
	resolvers = splitList(defaultResolvers)
	if v := getenv("WATCHLOG_PROBER_RESOLVERS"); strings.TrimSpace(v) != "" {
		resolvers = splitList(v)
	}
	for _, r := range resolvers {
		ap, perr := netip.ParseAddrPort(r)
		if perr != nil || uptime.Classify(ap.Addr()) != "" {
			return nil, nil, fmt.Errorf("WATCHLOG_PROBER_RESOLVERS: %q is not a public ip:port", r)
		}
	}
	return deny, resolvers, nil
}

// loadConfig reads the prober's environment (os.LookupEnv). Nothing here is a secret but the
// token, which may come from a file (WATCHLOG_PROBER_TOKEN_FILE) and is never logged.
func loadConfig(lookup func(string) (string, bool), readFile func(string) ([]byte, error)) (config, error) {
	getenv := func(name string) string {
		v, _ := lookup(name)
		return v
	}
	var c config
	c.url = strings.TrimRight(strings.TrimSpace(getenv("WATCHLOG_PROBER_URL")), "/")
	if c.url == "" {
		return c, errors.New("WATCHLOG_PROBER_URL is required: the WatchLog ingest address, like https://ingest.watchlog.io")
	}
	if !strings.HasPrefix(c.url, "https://") && !strings.HasPrefix(c.url, "http://") {
		return c, errors.New("WATCHLOG_PROBER_URL must start with https:// or http://")
	}
	c.token = strings.TrimSpace(getenv("WATCHLOG_PROBER_TOKEN"))
	if f := strings.TrimSpace(getenv("WATCHLOG_PROBER_TOKEN_FILE")); f != "" {
		b, err := readFile(f)
		if err != nil {
			return c, fmt.Errorf("WATCHLOG_PROBER_TOKEN_FILE: %w", err)
		}
		c.token = strings.TrimSpace(string(b))
	}
	if len(c.token) < 32 || strings.ContainsAny(c.token, " \t\n") {
		return c, errors.New("WATCHLOG_PROBER_TOKEN (or _FILE) is required: at least 32 characters, no spaces")
	}
	var err error
	if c.deny, c.resolvers, err = loadRules(getenv); err != nil {
		return c, err
	}
	c.references = splitList(defaultReferences)
	// Set and empty: no reference checks (tests); the network is then taken as working.
	if v, ok := lookup("WATCHLOG_PROBER_REFERENCES"); ok {
		c.references = splitList(v)
	}
	if c.parallel, err = intEnv(getenv, "WATCHLOG_PROBER_PARALLEL", defaultParallel, 1, 1024); err != nil {
		return c, err
	}
	if c.perMinute, err = intEnv(getenv, "WATCHLOG_PROBER_HOST_PER_MINUTE", defaultHostPerMinute, 1, 600); err != nil {
		return c, err
	}
	if c.burst, err = intEnv(getenv, "WATCHLOG_PROBER_HOST_BURST", defaultHostBurst, 1, 100); err != nil {
		return c, err
	}
	return c, nil
}

// held is a result waiting for the next reference check to say whether it can be trusted.
type held struct {
	item uptime.Item
	at   time.Time
}

type prober struct {
	cfg    config
	log    *slog.Logger
	client *http.Client
	sched  *uptime.Scheduler
	out    *uptime.Outbox
	// reference says whether the prober's own network works now.
	reference func(ctx context.Context) bool

	mu        sync.Mutex
	held      []held
	networkOK atomic.Bool
	lastPost  atomic.Int64
}

func newProber(cfg config, policy *uptime.Policy, log *slog.Logger) *prober {
	resolve := uptime.NewResolver(cfg.resolvers...)
	p := &prober{
		cfg: cfg,
		log: log,
		client: &http.Client{
			// The prober's own calls go straight to WatchLog: no proxy from the environment.
			Transport: &http.Transport{
				Proxy:               nil,
				MaxIdleConns:        4,
				IdleConnTimeout:     90 * time.Second,
				TLSHandshakeTimeout: 10 * time.Second,
			},
			Timeout: (workWaitS + 20) * time.Second,
		},
		out: &uptime.Outbox{Max: kept},
	}
	p.networkOK.Store(true)
	checker := &uptime.Checker{Policy: policy, Resolve: resolve}
	p.sched = &uptime.Scheduler{
		Checker:  checker,
		Parallel: cfg.parallel,
		Hosts:    &uptime.HostLimit{PerMinute: cfg.perMinute, Burst: cfg.burst},
		Emit:     p.emit,
	}
	p.reference = func(ctx context.Context) bool { return referenceCheck(ctx, resolve, cfg.references) }
	return p
}

// emit keeps a monitor's result until the next reference check; a trial's goes at once.
func (p *prober) emit(r uptime.Result, trial bool) {
	if trial {
		p.out.Add(uptime.Item{Result: r, Trial: true, Unreliable: !p.networkOK.Load()})
		return
	}
	p.mu.Lock()
	p.held = append(p.held, held{item: uptime.Item{Result: r}, at: time.Now()})
	p.mu.Unlock()
}

// settle releases the results made before a reference check that started at `start`: all
// of them trusted when the check found the network working, none when it didn't.
func (p *prober) settle(start time.Time, ok bool) {
	p.mu.Lock()
	var release []uptime.Item
	keep := p.held[:0]
	for _, h := range p.held {
		if h.at.After(start) {
			keep = append(keep, h)
			continue
		}
		h.item.Unreliable = !ok
		release = append(release, h.item)
	}
	p.held = keep
	p.mu.Unlock()
	if was := p.networkOK.Swap(ok); was != ok {
		if ok {
			p.log.Info("uptime prober: its own network works again; checks count again")
		} else {
			p.log.Warn("uptime prober: its own network is down; checks don't count until it is back")
		}
	}
	if len(release) > 0 {
		p.out.Add(release...)
	}
}

// referenceCheck says whether the prober's own network works: a public name resolves
// through its resolvers, and one of the reference addresses accepts a connection.
func referenceCheck(ctx context.Context, resolve uptime.Resolver, refs []string) bool {
	if len(refs) == 0 {
		return true
	}
	ctx, cancel := context.WithTimeout(ctx, referenceWait)
	defer cancel()
	results := make(chan bool, len(refs)+1)
	go func() {
		for _, n := range referenceNames {
			if a, err := resolve(ctx, n); err == nil && len(a) > 0 {
				results <- true
				return
			}
		}
		results <- false
	}()
	connected := make(chan bool, len(refs))
	for _, r := range refs {
		go func(addr string) {
			var d net.Dialer
			c, err := d.DialContext(ctx, "tcp", addr)
			if err == nil {
				_ = c.Close()
			}
			connected <- err == nil
		}(r)
	}
	dnsOK := <-results
	anyOK := false
	for range refs {
		anyOK = <-connected || anyOK
	}
	return dnsOK && anyOK
}

func (p *prober) request(ctx context.Context, method, path string, body any) (*http.Request, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.cfg.url+"/ingest/v1"+path, r)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+p.cfg.token)
	req.Header.Set("User-Agent", "watchlog-prober/"+version.Version)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}

type resultsBody struct {
	NetworkOK bool            `json:"network_ok"`
	Results   []uptime.Result `json:"results"`
}

// post sends one run of results; an empty run still says the prober is there.
func (p *prober) post(ctx context.Context, unreliable bool, results []uptime.Result) error {
	if results == nil {
		results = []uptime.Result{}
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := p.request(ctx, http.MethodPost, "/uptime/results", resultsBody{NetworkOK: !unreliable, Results: results})
	if err != nil {
		return err
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("POST /ingest/v1/uptime/results: %s", resp.Status)
	}
	p.lastPost.Store(time.Now().UnixMilli())
	return nil
}

type workBody struct {
	Version  string        `json:"version"`
	Monitors []uptime.Work `json:"monitors"`
	Trials   []uptime.Work `json:"trials"`
}

// fetchWork long-polls the work; it returns false when nothing changed.
func (p *prober) fetchWork(ctx context.Context, etag string, wait int) (workBody, string, bool, error) {
	req, err := p.request(ctx, http.MethodGet, "/uptime/work?wait="+strconv.Itoa(wait), nil)
	if err != nil {
		return workBody{}, etag, false, err
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return workBody{}, etag, false, err
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case http.StatusNotModified:
		return workBody{}, etag, false, nil
	case http.StatusOK:
		var w workBody
		if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<20)).Decode(&w); err != nil {
			return workBody{}, etag, false, fmt.Errorf("the work didn't parse: %w", err)
		}
		return w, resp.Header.Get("ETag"), true, nil
	default:
		return workBody{}, etag, false, fmt.Errorf("GET /ingest/v1/uptime/work: %s", resp.Status)
	}
}

func (p *prober) workLoop(ctx context.Context) {
	etag := ""
	backoff := time.Second
	for ctx.Err() == nil {
		w, tag, changed, err := p.fetchWork(ctx, etag, workWaitS)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			p.log.Warn("uptime prober: fetching the work failed; checking the last work meanwhile", "err", err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			backoff = min(backoff*2, time.Minute)
			continue
		}
		backoff = time.Second
		if changed {
			etag = tag
			p.sched.Set(w.Monitors, w.Trials)
			p.log.Info("uptime prober: work", "monitors", len(w.Monitors), "trials", len(w.Trials))
		}
	}
}

func (p *prober) referenceLoop(ctx context.Context) {
	t := time.NewTicker(ReferenceEvery)
	defer t.Stop()
	for {
		start := time.Now()
		ok := p.reference(ctx)
		if ctx.Err() != nil {
			return
		}
		p.settle(start, ok)
		// Nothing to post for a while: an empty run says the prober is there, and how its
		// network is (ADR-290: two minutes of silence is a gap).
		if p.out.Len() == 0 && time.Since(time.UnixMilli(p.lastPost.Load())) > 30*time.Second {
			if err := p.post(ctx, !ok, nil); err != nil && ctx.Err() == nil {
				p.log.Warn("uptime prober: the backend can't be reached", "err", err)
			}
		}
		if n := p.out.Dropped(); n > 0 {
			p.log.Warn("uptime prober: results dropped while the backend was away", "dropped", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// run works until ctx is cancelled.
func (p *prober) run(ctx context.Context) {
	var wg sync.WaitGroup
	for _, f := range []func(context.Context){
		p.workLoop,
		p.referenceLoop,
		p.sched.Run,
		func(ctx context.Context) {
			p.out.Run(ctx, PostEvery, p.post, func(err error) {
				p.log.Warn("uptime prober: posting checks failed; kept for the next try", "err", err, "waiting", p.out.Len())
			})
		},
	} {
		wg.Add(1)
		go func(f func(context.Context)) {
			defer wg.Done()
			f(ctx)
		}(f)
	}
	wg.Wait()
}
