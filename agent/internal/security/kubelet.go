// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"context"
	"crypto/tls"
	"net"
	"net/http"
	"strconv"
	"strings"
)

// The kubelet's ports: the one for everything, and the old one that only tells.
const (
	kubeletPort     = 10250
	kubeletReadOnly = 10255
)

// AskKubelet asks the node's own kubelet, without a credential, for its counters of pods'
// resources, and looks only at the status: 200 on its secure port means that anyone who reaches
// it may use it; an answer on the old read-only port means that this port is open. The answer's
// body is never read. host is the node's address.
func AskKubelet(ctx context.Context, host string) (*Kubelet, error) {
	if host == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, askTimeout)
	defer cancel()
	secure, err := statusOf(ctx, "https://"+net.JoinHostPort(host, strconv.Itoa(kubeletPort))+"/metrics/resource")
	if err != nil && !strings.Contains(err.Error(), "certificate required") {
		return nil, err
	}
	readOnly, _ := statusOf(ctx, "http://"+net.JoinHostPort(host, strconv.Itoa(kubeletReadOnly))+"/metrics/resource")
	return &Kubelet{Anonymous: secure == http.StatusOK, ReadOnlyPort: readOnly != 0}, nil
}

// statusOf is an answer's status; its body is thrown away unread.
func statusOf(ctx context.Context, url string) (int, error) {
	tr := &http.Transport{DisableKeepAlives: true, Proxy: nil,
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}} //nolint:gosec // the node's own kubelet; no credential is sent
	defer tr.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	res, err := (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		return 0, err
	}
	_ = res.Body.Close()
	return res.StatusCode, nil
}
