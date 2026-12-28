// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/known"
)

// answers is a server that reads one message and gives a fixed answer; it returns what it was
// told.
func answers(t *testing.T, reply []byte) (addr string, heard func() string) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	got := make(chan string, 8)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			b := make([]byte, 4096)
			_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
			n, _ := c.Read(b)
			got <- string(b[:n])
			_, _ = c.Write(reply)
			_, _ = c.Read(b) // the client's goodbye
			_ = c.Close()
		}
	}()
	return l.Addr().String(), func() string { return <-got }
}

func mongoReply(fields ...[]byte) []byte {
	doc := bson(fields...)
	msg := binary.LittleEndian.AppendUint32(nil, uint32(21+len(doc)))
	msg = append(msg, 9, 0, 0, 0, 1, 0, 0, 0, 0xdd, 7, 0, 0, 0, 0, 0, 0, 0)
	return append(msg, doc...)
}

func bDouble(k string, one bool) []byte {
	b := append(append([]byte{1}, k...), 0)
	if one {
		return append(b, 0, 0, 0, 0, 0, 0, 0xf0, 0x3f)
	}
	return append(b, 0, 0, 0, 0, 0, 0, 0, 0)
}

func kafkaReply(code uint16) []byte {
	b := binary.BigEndian.AppendUint32(nil, 10)
	b = binary.BigEndian.AppendUint32(b, 0x574c5345)
	return append(binary.BigEndian.AppendUint16(b, code), 0, 0, 0, 0)
}

func TestAsk(t *testing.T) {
	for _, c := range []struct {
		name, kind string
		reply      []byte
		want       string
	}{
		{"redis open", known.KindRedis, []byte("+PONG\r\n"), LoginNone},
		{"redis with a password", known.KindRedis, []byte("-NOAUTH Authentication required.\r\n"), LoginAsks},
		{"redis in protected mode", known.KindRedis, []byte("-DENIED Redis is running in protected mode\r\n"), LoginAsks},
		{"not redis", known.KindRedis, []byte("HTTP/1.1 400 Bad Request\r\n"), ""},
		{"postgres trusts", known.KindPostgres, []byte{'R', 0, 0, 0, 8, 0, 0, 0, 0}, LoginNone},
		{"postgres wants SCRAM", known.KindPostgres, []byte{'R', 0, 0, 0, 23, 0, 0, 0, 10}, LoginAsks},
		{"postgres refuses the address", known.KindPostgres, []byte("E\x00\x00\x00\x40SFATAL\x00"), LoginOther},
		{"an E of another program", known.KindPostgres, []byte("ERR unknown"), ""},
		{"mongodb open", known.KindMongoDB, mongoReply(bDouble("totalSize", false), bDouble("ok", true)), LoginNone},
		{"mongodb with a login", known.KindMongoDB, mongoReply(bDouble("ok", false), bInt32("code", 13)), LoginAsks},
		{"mongodb with another error", known.KindMongoDB, mongoReply(bDouble("ok", false), bInt32("code", 59)), ""},
		{"kafka without logins", known.KindKafka, kafkaReply(34), LoginNone},
		{"kafka with logins", known.KindKafka, kafkaReply(33), LoginAsks},
		{"mysql is never asked", known.KindMySQL, nil, ""},
	} {
		addr, heard := answers(t, c.reply)
		got, err := Ask(context.Background(), c.kind, addr)
		if err != nil || got != c.want {
			t.Errorf("%s: %q, %v; want %q", c.name, got, err, c.want)
		}
		if c.kind != known.KindMySQL {
			if h := heard(); strings.Contains(strings.ToLower(h), "password") {
				t.Errorf("%s: sent %q", c.name, h)
			}
		}
	}
}

func TestAskHTTP(t *testing.T) {
	var auth []string
	serve := func(status int, head, body string) string {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			auth = append(auth, r.Header.Get("Authorization")+r.URL.RawQuery)
			if head != "" {
				w.Header().Set("Api-Version", head)
			}
			w.WriteHeader(status)
			_, _ = io.WriteString(w, body)
		}))
		t.Cleanup(s.Close)
		return strings.TrimPrefix(s.URL, "http://")
	}
	for _, c := range []struct{ name, kind, addr, want string }{
		{"docker", known.KindDocker, serve(200, "1.52", "OK"), LoginNone},
		{"another program on docker's port", known.KindDocker, serve(200, "", "OK"), ""},
		{"elasticsearch open", known.KindElasticsearch, serve(200, "", `{"name":"a","cluster_name":"b"}`), LoginNone},
		{"elasticsearch with a login", known.KindElasticsearch, serve(401, "", `{}`), LoginAsks},
		{"another program on its port", known.KindElasticsearch, serve(200, "", "hello"), ""},
	} {
		got, err := Ask(context.Background(), c.kind, c.addr)
		if err != nil || got != c.want {
			t.Errorf("%s: %q, %v; want %q", c.name, got, err, c.want)
		}
	}
	for _, a := range auth {
		if a != "" {
			t.Errorf("sent %q", a)
		}
	}
}

// TestAskRealPrograms asks programs that run: WATCHLOG_TEST_ASK is "kind=address=want" by commas.
// deploy/test/security/ask.sh starts one of each with and without a login.
func TestAskRealPrograms(t *testing.T) {
	list := os.Getenv("WATCHLOG_TEST_ASK")
	if list == "" {
		t.Skip("WATCHLOG_TEST_ASK names no programs")
	}
	for _, one := range strings.Split(list, ",") {
		f := strings.Split(one, "=")
		start := time.Now()
		got, err := Ask(context.Background(), f[0], f[1])
		t.Logf("%s at %s: %q %v in %s", f[0], f[1], got, err, time.Since(start).Round(time.Millisecond))
		if got != f[2] {
			t.Errorf("%s at %s: %q, want %q", f[0], f[1], got, f[2])
		}
	}
}
