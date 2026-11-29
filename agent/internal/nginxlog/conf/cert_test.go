// SPDX-License-Identifier: AGPL-3.0-only

package conf

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var notAfter = time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)

// certPEM makes a self-signed certificate now; the key stays in memory.
func certPEM(t *testing.T, cn string, names []string) []byte {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: cn},
		DNSNames:     names,
		NotBefore:    notAfter.AddDate(-1, 0, 0),
		NotAfter:     notAfter,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func writeSelfSigned(t *testing.T, path, cn string, names []string) {
	t.Helper()
	if err := os.WriteFile(path, certPEM(t, cn, names), 0o644); err != nil {
		t.Fatal(err)
	}
}

// keyBlock is a PEM block with a key type and a dummy body (no real key material).
func keyBlock(typ string) string {
	return "-----BEGIN " + typ + "-----\nTUlJQm9nVXNCb2R5Tm90QUtleQ==\n-----END " + typ + "-----\n"
}

func TestCert(t *testing.T) {
	dir := t.TempDir()
	leaf := certPEM(t, "shop.lab", []string{"shop.lab", "www.shop.lab"})
	other := certPEM(t, "Lab CA", nil)
	// A chain: the leaf comes first, the rest is not read.
	if err := os.WriteFile(filepath.Join(dir, "chain.pem"), append(append([]byte{}, leaf...), other...), 0o644); err != nil {
		t.Fatal(err)
	}
	info, err := Cert(dir, "chain.pem")
	if err != nil {
		t.Fatal(err)
	}
	eq(t, "info", info, CertInfo{Subject: "shop.lab", DNSNames: []string{"shop.lab", "www.shop.lab"}, NotAfter: notAfter})

	// A certificate followed by its key (a combined file): the leaf is read, the key is not reached.
	combined := string(leaf) + keyBlock("PRIVATE KEY")
	if err := os.WriteFile(filepath.Join(dir, "combined.pem"), []byte(combined), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Cert(dir, "combined.pem"); err != nil {
		t.Fatalf("combined: %v", err)
	}
}

func TestCertRefusesKeys(t *testing.T) {
	dir := t.TempDir()
	leaf := certPEM(t, "x", nil)
	for _, typ := range []string{"RSA PRIVATE KEY", "PRIVATE KEY", "EC PRIVATE KEY", "ENCRYPTED PRIVATE KEY"} {
		name := strings.ReplaceAll(strings.ToLower(typ), " ", "-") + ".pem"
		// The key comes first; a certificate after it changes nothing.
		body := keyBlock(typ) + string(leaf)
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := Cert(dir, name); !errors.Is(err, ErrPrivateKey) {
			t.Errorf("%s: err %v, want ErrPrivateKey", typ, err)
		}
	}

	// A .key name is refused before anything is opened.
	opened := recordOpens(t)
	if err := os.WriteFile(filepath.Join(dir, "shop.key"), leaf, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Cert(dir, "shop.key"); !errors.Is(err, ErrPrivateKey) {
		t.Errorf(".key: err %v", err)
	}
	if _, err := Cert(dir, "/SHOP.KEY"); !errors.Is(err, ErrPrivateKey) {
		t.Errorf(".KEY: err %v", err)
	}
	eq(t, "opened", opened(), []string(nil))

	// Not a certificate at all.
	if err := os.WriteFile(filepath.Join(dir, "empty.pem"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Cert(dir, "empty.pem"); err == nil {
		t.Error("empty.pem: want an error")
	}
}
