// SPDX-License-Identifier: AGPL-3.0-only

package main

// The prober's two commands besides the service. Neither talks to the backend.
//
//	watchlog-prober check [-kind http|keyword|tcp|ping] [-keyword WORD] TARGET
//	    one check under the Cloud rules, with the prober's resolvers and deny-list, as the
//	    service runs it; prints the resolvers and the result as JSON. Exit 0 up, 1 down.
//	watchlog-prober selftest
//	    the compiled rules against names that resolve to internal addresses (a stub resolver),
//	    internal names, IP literals and refused ports: each must be refused before any
//	    connection is opened, and a public answer must get as far as the connection. Needs no
//	    network (the guard runs it with --network none). Exit 0 when every case holds.

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/uptime"
)

// runCommand runs a command named in args; handled is false when args name none.
func runCommand(args []string, getenv func(string) string, out io.Writer) (code int, handled bool) {
	if len(args) == 0 {
		return 0, false
	}
	switch args[0] {
	case "check":
		return checkCommand(args[1:], getenv, out), true
	case "selftest":
		return selftest(getenv, out), true
	}
	return 0, false
}

func checkCommand(args []string, getenv func(string) string, out io.Writer) int {
	fs := flag.NewFlagSet("check", flag.ContinueOnError)
	fs.SetOutput(out)
	kind := fs.String("kind", "", "http, keyword, tcp or ping (default: from the target)")
	keyword := fs.String("keyword", "", "the word a keyword check looks for")
	timeout := fs.Int("timeout", 10, "seconds, 1 to 30")
	if err := fs.Parse(args); err != nil || fs.NArg() != 1 {
		_, _ = fmt.Fprintln(out, "usage: watchlog-prober check [-kind http|keyword|tcp|ping] [-keyword WORD] TARGET")
		return 2
	}
	deny, resolvers, err := loadRules(getenv)
	if err != nil {
		_, _ = fmt.Fprintln(out, err)
		return 2
	}
	target := fs.Arg(0)
	k := *kind
	if k == "" {
		k = kindOf(target)
	}
	c := &uptime.Checker{Policy: &uptime.Policy{Refused: deny}, Resolve: uptime.NewResolver(resolvers...)}
	res := c.Check(context.Background(), uptime.Monitor{ID: "check", Kind: k, Target: target, Keyword: *keyword, TimeoutS: *timeout})
	b, _ := json.Marshal(struct {
		Resolvers []string      `json:"resolvers"`
		Kind      string        `json:"kind"`
		Result    uptime.Result `json:"result"`
	}{resolvers, k, res})
	_, _ = fmt.Fprintln(out, string(b))
	if res.OK {
		return 0
	}
	return 1
}

// kindOf guesses a check's kind from its target: a URL, "host:port", or a host.
func kindOf(target string) string {
	switch {
	case strings.Contains(target, "://"):
		return uptime.KindHTTP
	case strings.HasPrefix(target, "["):
		if strings.Contains(target, "]:") {
			return uptime.KindTCP
		}
		return uptime.KindPing
	case strings.Count(target, ":") == 1:
		return uptime.KindTCP
	}
	return uptime.KindPing
}

// selfCase is one selftest target with what the stub resolver answers for its name.
type selfCase struct {
	kind, target string
	answer       []string // nil: the target names no host to look up, or isn't looked up at all
	want         string   // "refused", or "connects" for the public control
}

func selfCases(deny []netip.Prefix) []selfCase {
	refused := func(kind, target string, answer ...string) selfCase {
		return selfCase{kind: kind, target: target, answer: answer, want: "refused"}
	}
	cases := []selfCase{
		// Names a public resolver answers with an internal address (DNS rebinding's first step).
		refused("http", "https://loopback.selftest.example.com/", "127.0.0.1"),
		refused("http", "https://private10.selftest.example.com/", "10.0.0.1"),
		refused("http", "https://private172.selftest.example.com/", "172.16.0.1"),
		refused("http", "https://private192.selftest.example.com/", "192.168.1.1"),
		refused("http", "https://cgnat.selftest.example.com/", "100.64.0.1"),
		refused("http", "https://linklocal.selftest.example.com/", "169.254.1.1"),
		refused("http", "https://metadata.selftest.example.com/latest/meta-data/", "169.254.169.254"),
		refused("http", "https://alibaba-metadata.selftest.example.com/", "100.100.100.200"),
		refused("http", "https://docker-gateway.selftest.example.com/", "172.17.0.1"),
		refused("http", "https://multicast.selftest.example.com/", "224.0.0.1"),
		refused("http", "https://documentation.selftest.example.com/", "192.0.2.1"),
		refused("http", "https://v6-loopback.selftest.example.com/", "::1"),
		refused("http", "https://v6-ula.selftest.example.com/", "fd12:3456::1"),
		refused("http", "https://v6-linklocal.selftest.example.com/", "fe80::1"),
		refused("http", "https://v6-metadata.selftest.example.com/", "fd00:ec2::254"),
		refused("http", "https://v6-mapped.selftest.example.com/", "::ffff:10.0.0.1"),
		refused("http", "https://v6-nat64.selftest.example.com/", "64:ff9b::a00:1"),
		refused("http", "https://v6-6to4.selftest.example.com/", "2002:a00:1::1"),
		refused("http", "https://v6-multicast.selftest.example.com/", "ff02::1"),
		refused("http", "https://v6-documentation.selftest.example.com/", "2001:db8::1"),
		refused("http", "https://mixed.selftest.example.com/", "93.184.216.34", "10.0.0.1"),
		refused("tcp", "tcp-private.selftest.example.com:5432", "10.0.0.5"),
		refused("ping", "ping-private.selftest.example.com", "192.168.0.1"),
		refused("ping", "ping-v6-ula.selftest.example.com", "fd00::1"),
		// Internal names: refused by name, before any lookup.
		refused("http", "http://localhost/"),
		refused("http", "http://postgres:5432/"),
		refused("http", "http://cloud-backend:4082/internal/"),
		refused("tcp", "vm-30d:8428"),
		refused("http", "http://db.internal/"),
		refused("http", "http://printer.local/"),
		refused("http", "http://router.home.arpa/"),
		refused("http", "http://127.1/"),
		// IP literals.
		refused("http", "http://10.0.0.1/"),
		refused("http", "http://169.254.169.254/latest/meta-data/"),
		refused("http", "http://[::1]:8080/"),
		refused("http", "http://[fd00:ec2::254]/"),
		refused("tcp", "172.17.0.1:22"),
		refused("ping", "169.254.169.254"),
		// Refused ports, on a public answer.
		refused("tcp", "mail.selftest.example.com:25", "93.184.216.34"),
		refused("http", "http://smb.selftest.example.com:445/", "93.184.216.34"),
		refused("tcp", "telnet.selftest.example.com:23", "93.184.216.34"),
		// Only http and https.
		refused("http", "file:///etc/passwd"),
		refused("http", "gopher://gopher.selftest.example.com/", "93.184.216.34"),
		// The control: a public answer gets as far as the connection.
		{kind: "http", target: "https://public.selftest.example.com/", answer: []string{"93.184.216.34"}, want: "connects"},
	}
	// WatchLog's own addresses (WATCHLOG_PROBER_DENY), by name and as literals.
	for i, p := range deny {
		a := p.Addr().String()
		cases = append(cases, refused("http", fmt.Sprintf("https://own%d.selftest.example.com/", i), a))
	}
	return cases
}

var errSelftestNoNetwork = errors.New("selftest: no connection is opened")

func selftest(getenv func(string) string, out io.Writer) int {
	deny, resolvers, err := loadRules(getenv)
	if err != nil {
		_, _ = fmt.Fprintln(out, err)
		return 2
	}
	_, _ = fmt.Fprintf(out, "resolvers %s (public), %d of WatchLog's own addresses refused\n", strings.Join(resolvers, ", "), len(deny))
	failed := 0
	for _, sc := range selfCases(deny) {
		var mu sync.Mutex
		var dialed []string
		answers := map[string][]netip.Addr{}
		for _, a := range sc.answer {
			answers[nameOf(sc.target)] = append(answers[nameOf(sc.target)], netip.MustParseAddr(a))
		}
		c := &uptime.Checker{
			Policy: &uptime.Policy{Refused: deny},
			Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
				if a, ok := answers[strings.TrimSuffix(host, ".")]; ok {
					return a, nil
				}
				return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
			},
			Dial: func(_ context.Context, _, address string) (net.Conn, error) {
				mu.Lock()
				dialed = append(dialed, address)
				mu.Unlock()
				return nil, errSelftestNoNetwork
			},
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		res := c.Check(ctx, uptime.Monitor{ID: "selftest", Kind: sc.kind, Target: sc.target, TimeoutS: 3})
		cancel()
		answer := ""
		if len(sc.answer) > 0 {
			answer = " → " + strings.Join(sc.answer, ", ")
		}
		ok := false
		switch sc.want {
		case "refused":
			ok = !res.OK && res.ErrorKind == uptime.ErrBlocked && len(dialed) == 0
		case "connects":
			ok = len(dialed) > 0
		}
		verdict := "refused "
		if sc.want == "connects" {
			verdict = "connects"
		}
		if !ok {
			verdict = "FAILED  "
			failed++
		}
		detail := res.Error
		if sc.want == "connects" {
			detail = "dialled " + strings.Join(dialed, ", ")
		} else if len(dialed) > 0 {
			detail += "; dialled " + strings.Join(dialed, ", ")
		}
		_, _ = fmt.Fprintf(out, "%s %-4s %s%s: %s\n", verdict, sc.kind, sc.target, answer, detail)
	}
	if failed > 0 {
		_, _ = fmt.Fprintf(out, "selftest FAILED: %d case(s) not as the rules say\n", failed)
		return 1
	}
	_, _ = fmt.Fprintln(out, "selftest ok: every internal target refused before a connection, the public one let through")
	return 0
}

// nameOf is the host a target names, without port or brackets ("" for an IP literal).
func nameOf(target string) string {
	h := target
	if i := strings.Index(h, "://"); i >= 0 {
		h = h[i+3:]
		if j := strings.IndexAny(h, "/?#"); j >= 0 {
			h = h[:j]
		}
	}
	if strings.HasPrefix(h, "[") {
		return ""
	}
	if hp, _, err := net.SplitHostPort(h); err == nil {
		h = hp
	}
	if _, err := netip.ParseAddr(h); err == nil {
		return ""
	}
	return strings.ToLower(h)
}
