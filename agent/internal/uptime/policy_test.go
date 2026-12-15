// SPDX-License-Identifier: AGPL-3.0-only

package uptime

import (
	"encoding/json"
	"net/netip"
	"os"
	"reflect"
	"strings"
	"testing"
)

// The refused ports are the backend's (modules/uptime/target.ts), from one shared file.
func TestRefusedPortsFixture(t *testing.T) {
	b, err := os.ReadFile("testdata/blocked-ports.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Ports []int `json:"ports"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(RefusedPorts, f.Ports) {
		t.Fatalf("RefusedPorts = %v, the shared file has %v", RefusedPorts, f.Ports)
	}
}

// The shared file of cases runs in the backend's suite too (lib/egress.ts), so the two tables
// can't drift (ADR-290).
func TestAddressClassesFixture(t *testing.T) {
	b, err := os.ReadFile("testdata/address-classes.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Address string  `json:"address"`
			Class   *string `json:"class"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Cases) < 90 {
		t.Fatalf("only %d cases in the fixture", len(f.Cases))
	}
	for _, c := range f.Cases {
		want := ""
		if c.Class != nil {
			want = *c.Class
		}
		if got := ClassifyString(c.Address); got != want {
			t.Errorf("ClassifyString(%q) = %q, want %q", c.Address, got, want)
		}
	}
}

func TestClassifyIPv6FormsCarryTheirIPv4(t *testing.T) {
	cases := map[string]string{
		"::ffff:127.0.0.1":         ClassLoopback,      // mapped
		"::ffff:0:10.1.2.3":        ClassPrivate,       // translated
		"::127.0.0.1":              ClassReserved,      // compatible
		"64:ff9b::169.254.169.254": ClassMetadata,      // NAT64
		"64:ff9b::1.1.1.1":         "",                 // NAT64 to a public address
		"64:ff9b:1::8.8.8.8":       ClassReserved,      // local-use NAT64
		"2002:a9fe:a9fe::1":        ClassMetadata,      // 6to4 of 169.254.169.254
		"2002:6440:1::1":           ClassShared,        // 6to4 of 100.64.0.1
		"fd00:ec2::254":            ClassMetadata,      // AWS
		"fd12:3456::1":             ClassPrivate,       // ULA
		"fe80::1%en0":              ClassLinkLocal,     // with a zone
		"fec0::1":                  ClassPrivate,       // site-local
		"ff02::fb":                 ClassMulticast,     // mDNS
		"2001:db8:1::1":            ClassDocumentation, // documentation
		"3fff:fff::1":              ClassDocumentation, // 3fff::/20
		"100::1":                   ClassReserved,      // discard
		"2001:2::1":                ClassReserved,      // benchmarking, in 2001::/23
		"2001:0:1::1":              ClassReserved,      // Teredo
		"6000::1":                  ClassReserved,      // outside 2000::/3
		"2a00:1450:4001::200e":     "",
	}
	for s, want := range cases {
		if got := Classify(netip.MustParseAddr(s)); got != want {
			t.Errorf("Classify(%s) = %q, want %q", s, got, want)
		}
	}
	if got := Classify(netip.Addr{}); got != ClassReserved {
		t.Errorf("the zero address is %q", got)
	}
	for _, s := range []string{"[::1]", "not-an-ip", "10.0.0.1%eth0", "1.2.3", ""} {
		if want := map[string]string{"[::1]": ClassLoopback}[s]; want != "" {
			if got := ClassifyString(s); got != want {
				t.Errorf("ClassifyString(%q) = %q", s, got)
			}
			continue
		}
		if got := ClassifyString(s); got != ClassReserved {
			t.Errorf("ClassifyString(%q) = %q, want reserved", s, got)
		}
	}
}

func TestRefusedPortsAreADR290s(t *testing.T) {
	want := []int{0, 7, 9, 13, 17, 19, 23, 25, 111, 135, 137, 138, 139, 445, 2323}
	if !reflect.DeepEqual(RefusedPorts, want) {
		t.Fatalf("RefusedPorts = %v", RefusedPorts)
	}
}

func TestValidateTarget(t *testing.T) {
	long := "https://shop.example/" + strings.Repeat("a", MaxURLLength)
	cases := []struct {
		name  string
		m     Monitor
		cloud string // "" passes in Cloud; else a part of the error
		agent string // the same in agent mode
	}{
		{"https", Monitor{Kind: KindHTTP, Target: "https://shop.example/health"}, "", ""},
		{"idn", Monitor{Kind: KindHTTP, Target: "https://bücher.example/"}, "", ""},
		{"port in url", Monitor{Kind: KindHTTP, Target: "http://shop.example:25/"}, "port 25", ""},
		{"telnet in url", Monitor{Kind: KindHTTP, Target: "http://shop.example:2323/"}, "port 2323", ""},
		{"port out of range", Monitor{Kind: KindHTTP, Target: "http://shop.example:70000/"}, "out of range", "out of range"},
		{"ftp", Monitor{Kind: KindHTTP, Target: "ftp://shop.example/"}, "only http and https", "only http and https"},
		{"file", Monitor{Kind: KindHTTP, Target: "file:///etc/passwd"}, "only http and https", "only http and https"},
		{"user info", Monitor{Kind: KindHTTP, Target: "https://u:p@shop.example/"}, "user name", "user name"},
		{"user only", Monitor{Kind: KindHTTP, Target: "https://u@shop.example/"}, "user name", "user name"},
		{"too long", Monitor{Kind: KindHTTP, Target: long}, "longer than 2048", "longer than 2048"},
		{"no host", Monitor{Kind: KindHTTP, Target: "http:///path"}, "no host", "no host"},
		{"localhost", Monitor{Kind: KindHTTP, Target: "http://localhost:8080/"}, "localhost", ""},
		{"x.localhost", Monitor{Kind: KindHTTP, Target: "http://app.localhost/"}, ".localhost", ""},
		{".local", Monitor{Kind: KindHTTP, Target: "http://printer.local/"}, ".local", ""},
		{".internal", Monitor{Kind: KindHTTP, Target: "http://db.internal/"}, ".internal", ""},
		{".home.arpa", Monitor{Kind: KindHTTP, Target: "http://nas.home.arpa/"}, ".home.arpa", ""},
		{"trailing dot", Monitor{Kind: KindHTTP, Target: "http://printer.local./"}, ".local", ""},
		{"single label", Monitor{Kind: KindHTTP, Target: "http://intranet/"}, "not a public host name", ""},
		{"numeric tld", Monitor{Kind: KindHTTP, Target: "http://127.1/"}, "not a public host name", ""},
		{"private literal", Monitor{Kind: KindHTTP, Target: "http://10.0.0.1/"}, "10.0.0.1 is a private address", ""},
		{"mapped literal", Monitor{Kind: KindHTTP, Target: "http://[::ffff:169.254.169.254]/"}, "a metadata address", ""},
		{"public literal", Monitor{Kind: KindHTTP, Target: "http://1.1.1.1/"}, "", ""},
		{"keyword", Monitor{Kind: KindKeyword, Target: "https://shop.example/", Keyword: "Welcome"}, "", ""},
		{"keyword missing", Monitor{Kind: KindKeyword, Target: "https://shop.example/"}, "needs a keyword", "needs a keyword"},
		{"status range", Monitor{Kind: KindHTTP, Target: "https://shop.example/", ExpectMin: 200, ExpectMax: 204}, "", ""},
		{"bad range", Monitor{Kind: KindHTTP, Target: "https://shop.example/", ExpectMin: 300, ExpectMax: 200}, "status range", "status range"},
		{"timeout", Monitor{Kind: KindHTTP, Target: "https://shop.example/", TimeoutS: 31}, "timeout", "timeout"},
		{"tcp", Monitor{Kind: KindTCP, Target: "shop.example:5432"}, "", ""},
		{"tcp smtp", Monitor{Kind: KindTCP, Target: "mail.example:25"}, "port 25", ""},
		{"tcp smb", Monitor{Kind: KindTCP, Target: "files.example:445"}, "port 445", ""},
		{"tcp port 0", Monitor{Kind: KindTCP, Target: "shop.example:0"}, "port 0", "port 0"},
		{"tcp no port", Monitor{Kind: KindTCP, Target: "shop.example"}, "host:port", "host:port"},
		{"tcp v6", Monitor{Kind: KindTCP, Target: "[2a00:1450::1]:443"}, "", ""},
		{"tcp v6 ula", Monitor{Kind: KindTCP, Target: "[fd00::1]:443"}, "private", ""},
		{"tcp single label", Monitor{Kind: KindTCP, Target: "redis:6379"}, "not a public host name", ""},
		{"ping", Monitor{Kind: KindPing, Target: "shop.example"}, "", ""},
		{"ping literal", Monitor{Kind: KindPing, Target: "192.168.1.1"}, "private", ""},
		{"ping v6", Monitor{Kind: KindPing, Target: "[::1]"}, "loopback", ""},
		{"kind", Monitor{Kind: "dns", Target: "shop.example"}, "unknown monitor kind", "unknown monitor kind"},
	}
	for _, c := range cases {
		check := func(cloud bool, want string) {
			err := ValidateTarget(c.m, cloud)
			switch {
			case want == "" && err != nil:
				t.Errorf("%s (cloud %v): %v", c.name, cloud, err)
			case want != "" && err == nil:
				t.Errorf("%s (cloud %v): passed, want %q", c.name, cloud, want)
			case want != "" && !strings.Contains(err.Error(), want):
				t.Errorf("%s (cloud %v): %q, want %q", c.name, cloud, err, want)
			}
		}
		check(true, c.cloud)
		check(false, c.agent)
	}
}

func TestPolicyRefusesWatchLogsOwnAddresses(t *testing.T) {
	p := &Policy{Refused: []netip.Prefix{netip.MustParsePrefix("198.51.99.0/24"), netip.MustParsePrefix("2a01:4f8:1::/48")}}
	for _, target := range []string{"http://198.51.99.7/", "http://[::ffff:198.51.99.7]/", "http://[2a01:4f8:1::5]/",
		"http://[::ffff:0:198.51.99.7]/", "http://[64:ff9b::198.51.99.7]/", "http://[2002:c633:6307::1]/"} {
		err := p.ValidateTarget(Monitor{Kind: KindHTTP, Target: target})
		if err == nil || !strings.Contains(err.Error(), "WatchLog's own") {
			t.Errorf("%s: %v", target, err)
		}
	}
	if err := p.ValidateTarget(Monitor{Kind: KindHTTP, Target: "http://198.51.98.7/"}); err != nil {
		t.Errorf("a neighbour address: %v", err)
	}
}

func TestNormalizeName(t *testing.T) {
	cases := map[string]string{
		"Shop.Example":    "shop.example",
		"bücher.example":  "xn--bcher-kva.example",
		"BÜCHER.example.": "xn--bcher-kva.example.",
		"my_service":      "my_service",
	}
	for in, want := range cases {
		got, err := normalizeName(in)
		if err != nil || got != want {
			t.Errorf("normalizeName(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "a..b", "a b.example", "x/y.example", strings.Repeat("a", 64) + ".example", "%00.example"} {
		if got, err := normalizeName(bad); err == nil {
			t.Errorf("normalizeName(%q) = %q, want an error", bad, got)
		}
	}
}

func TestShortenKeepsOneLineUnder200(t *testing.T) {
	s := shorten("line one\nline two " + strings.Repeat("é", 300))
	if len(s) > MaxError || strings.Contains(s, "\n") || !strings.HasSuffix(s, "…") {
		t.Fatalf("%d bytes: %q", len(s), s)
	}
}
