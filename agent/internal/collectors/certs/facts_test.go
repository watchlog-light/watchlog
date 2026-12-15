// SPDX-License-Identifier: AGPL-3.0-only

package certs

import (
	"crypto/x509"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestDescribeReadsTheFactsARoundKeeps(t *testing.T) {
	root := newRoot(t)
	inter := newInter(t, root)
	roots := x509.NewCertPool()
	roots.AddCert(root.cert)
	l := leaf(t, inter, 30, true, "shop.example", "www.shop.example")
	now := time.Now()

	f := Describe([]*x509.Certificate{l.Leaf, inter.cert}, roots, "shop.example", now)
	if f.Chain != ChainComplete || !reflect.DeepEqual(f.Names, []string{"shop.example", "www.shop.example"}) || len(f.NameMismatch) != 0 {
		t.Fatalf("%+v", f)
	}
	if f.Fingerprint != fingerprint(l.Leaf) || f.NotAfter != l.Leaf.NotAfter.Unix() || f.Issuer != "WatchLog Test Intermediate" || f.KeyType != "ECDSA" || f.KeyBits != 256 {
		t.Errorf("%+v", f)
	}
	// Without its intermediate: a public CA's leaf (it names where its issuer is) is incomplete.
	if f := Describe([]*x509.Certificate{l.Leaf}, roots, "shop.example", now); f.Chain != ChainIncomplete {
		t.Errorf("chain %q", f.Chain)
	}
	// Another name is a mismatch; an expired leaf keeps its chain state (expiry is judged apart).
	if f := Describe([]*x509.Certificate{l.Leaf, inter.cert}, roots, "other.example", now); !reflect.DeepEqual(f.NameMismatch, []string{"other.example"}) {
		t.Errorf("mismatch %v", f.NameMismatch)
	}
	old := leaf(t, inter, -3, false, "shop.example")
	if f := Describe([]*x509.Certificate{old.Leaf, inter.cert}, roots, "shop.example", now); f.Chain != ChainComplete || f.NotAfter >= now.Unix() {
		t.Errorf("expired: %+v", f)
	}
	if f := Describe(nil, roots, "shop.example", now); f.Fingerprint != "" {
		t.Errorf("no chain: %+v", f)
	}
}

// Facts and Cert share their JSON names, so the backend reads both with one schema.
func TestFactsUseCertsJSONNames(t *testing.T) {
	names := func(v any) []string {
		var out []string
		rt := reflect.TypeOf(v)
		for i := 0; i < rt.NumField(); i++ {
			out = append(out, strings.Split(rt.Field(i).Tag.Get("json"), ",")[0])
		}
		return out
	}
	cert := map[string]bool{}
	for _, n := range names(Cert{}) {
		cert[n] = true
	}
	for _, n := range names(Facts{}) {
		if !cert[n] {
			t.Errorf("Facts has %q, Cert doesn't", n)
		}
	}
	b, _ := json.Marshal(Facts{Names: []string{"a"}})
	if !strings.Contains(string(b), `"notAfter":0`) || strings.Contains(string(b), "nameMismatch") {
		t.Errorf("%s", b)
	}
}
