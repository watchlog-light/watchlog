// SPDX-License-Identifier: AGPL-3.0-only

package certs

import (
	"crypto/x509"
	"time"
)

// Facts are what is kept of one presented certificate outside a server's own round: an
// uptime check's handshake (ADR-290) reads the same facts a Cert holds, under the same JSON
// names, so the backend reads both with one schema.
type Facts struct {
	Names        []string `json:"names"`
	Subject      string   `json:"subject"`
	Issuer       string   `json:"issuer"`
	IssuerOrg    string   `json:"issuerOrg,omitempty"`
	Serial       string   `json:"serial"`
	NotBefore    int64    `json:"notBefore"`
	NotAfter     int64    `json:"notAfter"`
	Fingerprint  string   `json:"fingerprint"`
	KeyType      string   `json:"keyType"`
	KeyBits      int      `json:"keyBits"`
	Chain        string   `json:"chain"`
	NameMismatch []string `json:"nameMismatch,omitempty"`
}

// Describe reads the facts of a presented chain (leaf first) as the agent's rounds do: the
// chain state is judged against roots (nil: the system's) apart from expiry, and host, when
// given, is listed in NameMismatch if the leaf doesn't cover it. Nothing is fetched.
func Describe(chain []*x509.Certificate, roots *x509.CertPool, host string, now time.Time) Facts {
	if len(chain) == 0 {
		return Facts{}
	}
	if roots == nil {
		if sys, err := x509.SystemCertPool(); err == nil {
			roots = sys
		} else {
			roots = x509.NewCertPool()
		}
	}
	leaf := chain[0]
	keyType, bits := keyOf(leaf)
	f := Facts{
		Names: namesOf(leaf), Subject: leaf.Subject.CommonName, Issuer: leaf.Issuer.CommonName,
		Serial: leaf.SerialNumber.Text(16), NotBefore: leaf.NotBefore.Unix(), NotAfter: leaf.NotAfter.Unix(),
		Fingerprint: fingerprint(leaf), KeyType: keyType, KeyBits: bits, Chain: chainState(chain, roots, now),
	}
	if len(leaf.Issuer.Organization) > 0 {
		f.IssuerOrg = leaf.Issuer.Organization[0]
	}
	if host != "" && !covers(leaf, host) {
		f.NameMismatch = []string{host}
	}
	return f
}
