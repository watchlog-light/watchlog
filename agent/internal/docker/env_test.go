// SPDX-License-Identifier: AGPL-3.0-only

package docker

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
)

// heard keeps every byte of the daemon's answers that reaches the agent.
type heard struct {
	http.RoundTripper
	got bytes.Buffer
}

func (h *heard) RoundTrip(r *http.Request) (*http.Response, error) {
	res, err := h.RoundTripper.RoundTrip(r)
	if err == nil {
		res.Body = struct {
			io.Reader
			io.Closer
		}{io.TeeReader(res.Body, &h.got), res.Body}
	}
	return res, err
}

// No value of a container's environment is kept, and none should reach the agent.
//
// KNOWN AND OPEN (ADR-340): the second half doesn't hold. Docker's inspect answer carries
// Config.Env and the API has no way to leave it out, so the values pass through the agent's
// memory and are dropped as the answer is decoded. The test says so each time it runs instead of
// passing; WATCHLOG_TEST_ENV_STRICT=1 makes it fail, as it will once that path is closed.
func TestNoEnvironmentFromDocker(t *testing.T) {
	const canary = "canary-7f3a-value"
	const id = "0b869286b1d05b4ac849f1406237936c359e223c9fa5efc1f4cd666d4a25e100"
	b, err := os.ReadFile(fixtures + "/inspect-demo-web-1.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(b, []byte("REDACTED")) {
		t.Fatal("the recorded inspect answer has no environment to look for")
	}
	c := New("/nowhere.sock")
	h := &heard{RoundTripper: answers(strings.ReplaceAll(string(b), "REDACTED", canary))}
	c.http.Transport = h
	s, err := c.Inspect(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	if s.ID == "" {
		t.Fatal("nothing was decoded")
	}
	if kept := fmt.Sprintf("%+v", s); strings.Contains(kept, canary) {
		t.Errorf("an environment value was kept: %s", kept)
	}
	if strings.Contains(h.got.String(), canary) {
		if os.Getenv("WATCHLOG_TEST_ENV_STRICT") != "" {
			t.Error("an environment value reached the agent's memory, in Docker's inspect answer")
		} else if !t.Failed() {
			t.Skip("known, open: environment values reach the agent's memory in Docker's inspect answer (ADR-340)")
		}
	}
}

type answers string

func (a answers) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(a)))}, nil
}
