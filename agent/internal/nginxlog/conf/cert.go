// SPDX-License-Identifier: AGPL-3.0-only

package conf

import (
	"bufio"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"
)

// CertInfo is what Cert keeps from a certificate's leaf.
type CertInfo struct {
	Subject  string // subject CN
	DNSNames []string
	NotAfter time.Time
}

// ErrPrivateKey is returned when a file holds a private key before any certificate.
var ErrPrivateKey = errors.New("refused: private key")

// maxCertBytes caps how much of a certificate file Cert reads.
const maxCertBytes = 1 << 20

// Cert reads one certificate file's leaf (the first CERTIFICATE block). It opens
// nothing when the name ends in .key, and it stops at the BEGIN line of any
// "PRIVATE KEY" block: key material is never decoded or kept.
func Cert(root, path string) (CertInfo, error) {
	if secretName(path) {
		return CertInfo{}, fmt.Errorf("%s: %w (key file name)", path, ErrPrivateKey)
	}
	f, err := openFile(filepath.Join(root, path))
	if err != nil {
		return CertInfo{}, err
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(io.LimitReader(f, maxCertBytes))
	var block strings.Builder
	in := false
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "-----BEGIN ") {
			typ := strings.TrimSuffix(strings.TrimPrefix(line, "-----BEGIN "), "-----")
			if strings.Contains(typ, "PRIVATE KEY") {
				return CertInfo{}, fmt.Errorf("%s: %w", path, ErrPrivateKey)
			}
			in = typ == "CERTIFICATE"
			block.Reset()
		}
		if !in {
			continue
		}
		block.WriteString(line)
		block.WriteByte('\n')
		if strings.HasPrefix(line, "-----END ") {
			return parseLeaf(path, block.String())
		}
	}
	if err := sc.Err(); err != nil {
		return CertInfo{}, err
	}
	return CertInfo{}, fmt.Errorf("%s: no certificate", path)
}

func parseLeaf(path, text string) (CertInfo, error) {
	p, _ := pem.Decode([]byte(text))
	if p == nil {
		return CertInfo{}, fmt.Errorf("%s: bad PEM", path)
	}
	c, err := x509.ParseCertificate(p.Bytes)
	if err != nil {
		return CertInfo{}, fmt.Errorf("%s: %w", path, err)
	}
	return CertInfo{Subject: c.Subject.CommonName, DNSNames: c.DNSNames, NotAfter: c.NotAfter}, nil
}
