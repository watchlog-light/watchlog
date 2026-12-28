// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/security/known"
)

// What a program answers when it is asked whether it wants a login (Port.Login).
const (
	LoginNone  = "none"
	LoginAsks  = "asks"
	LoginOther = "other"
)

// askTimeout bounds one question, connecting included.
const askTimeout = 3 * time.Second

// questions are the only things ever said to a program (ADR-350): each to the machine's own
// address, without a password, about nothing but whether a login is wanted.
var questions = map[string]func(ctx context.Context, addr string) (string, error){
	known.KindRedis:         askRedis,
	known.KindPostgres:      askPostgres,
	known.KindMongoDB:       askMongo,
	known.KindElasticsearch: askElastic,
	known.KindKafka:         askKafka,
	known.KindDocker:        askDocker,
}

// Ask asks the program of that kind at addr; "" when it can't be asked or said something else.
func Ask(ctx context.Context, kind, addr string) (string, error) {
	q := questions[kind]
	if q == nil {
		return "", nil
	}
	ctx, cancel := context.WithTimeout(ctx, askTimeout)
	defer cancel()
	return q(ctx, addr)
}

// Asked says whether there is a question for a kind of program.
func Asked(kind string) bool { return questions[kind] != nil }

func dial(ctx context.Context, addr string) (net.Conn, error) {
	c, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if t, ok := ctx.Deadline(); ok {
		_ = c.SetDeadline(t)
	}
	return c, nil
}

// askRedis sends PING. A server in protected mode answers strangers with DENIED: they can't get
// in, with or without a password.
func askRedis(ctx context.Context, addr string) (string, error) {
	c, err := dial(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = c.Close() }()
	if _, err := io.WriteString(c, "PING\r\n"); err != nil {
		return "", err
	}
	line, err := bufio.NewReaderSize(io.LimitReader(c, 512), 512).ReadString('\n')
	if err != nil && line == "" {
		return "", err
	}
	switch {
	case strings.HasPrefix(line, "+PONG"):
		return LoginNone, nil
	case strings.HasPrefix(line, "-NOAUTH"), strings.HasPrefix(line, "-DENIED"), strings.HasPrefix(line, "-WRONGPASS"), strings.HasPrefix(line, "-NOPERM"):
		return LoginAsks, nil
	}
	return "", nil
}

// askPostgres sends the start message a client begins with, for the user and database
// "postgres", and reads the kind of the answer: which login it wants, an error, or that it wants
// none. It ends the connection there; no query is sent.
func askPostgres(ctx context.Context, addr string) (string, error) {
	c, err := dial(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = c.Close() }()
	body := []byte{0, 3, 0, 0}
	for _, s := range []string{"user", "postgres", "database", "postgres", "application_name", "watchlog-security"} {
		body = append(append(body, s...), 0)
	}
	body = append(body, 0)
	if _, err := c.Write(append(binary.BigEndian.AppendUint32(nil, uint32(len(body)+4)), body...)); err != nil { //nolint:gosec // a few dozen bytes
		return "", err
	}
	var head [9]byte
	if _, err := io.ReadFull(c, head[:]); err != nil {
		return "", err
	}
	switch head[0] {
	case 'R':
		if binary.BigEndian.Uint32(head[5:]) == 0 {
			_, _ = c.Write([]byte{'X', 0, 0, 0, 4}) // Terminate
			return LoginNone, nil
		}
		return LoginAsks, nil
	case 'E':
		// "no pg_hba.conf entry": this address isn't let in at all. What another is asked for
		// isn't known. ('S' begins the first field, the severity.)
		if head[5] == 'S' {
			return LoginOther, nil
		}
	}
	return "", nil
}

// askMongo asks for the databases with a filter no name matches: without a login the command is
// refused, and with none wanted the answer names nothing.
func askMongo(ctx context.Context, addr string) (string, error) {
	c, err := dial(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = c.Close() }()
	doc := bson(
		bInt32("listDatabases", 1), bBool("nameOnly", true),
		bDoc("filter", bString("name", "")), bString("$db", "admin"),
	)
	// OP_MSG: header (length, request id, response to, opcode 2013), flags, one section of kind 0.
	msg := make([]byte, 0, 21+len(doc))
	msg = binary.LittleEndian.AppendUint32(msg, uint32(21+len(doc))) //nolint:gosec // about 100 bytes
	msg = binary.LittleEndian.AppendUint32(msg, 1)
	msg = binary.LittleEndian.AppendUint32(msg, 0)
	msg = binary.LittleEndian.AppendUint32(msg, 2013)
	msg = binary.LittleEndian.AppendUint32(msg, 0)
	msg = append(append(msg, 0), doc...)
	if _, err := c.Write(msg); err != nil {
		return "", err
	}
	var size [4]byte
	if _, err := io.ReadFull(c, size[:]); err != nil {
		return "", err
	}
	n := int(binary.LittleEndian.Uint32(size[:])) - 4
	if n < 17 || n > 64<<10 {
		return "", errors.New("not MongoDB's answer")
	}
	rest := make([]byte, n)
	if _, err := io.ReadFull(c, rest); err != nil {
		return "", err
	}
	// "ok" is a double: 1 when the command ran. A refusal is ok 0 with code 13 (Unauthorized).
	ok := bytes.Index(rest, []byte("\x01ok\x00"))
	if ok < 0 || ok+12 > len(rest) {
		return "", nil
	}
	if bytes.Equal(rest[ok+4:ok+12], []byte{0, 0, 0, 0, 0, 0, 0xf0, 0x3f}) {
		return LoginNone, nil
	}
	if bytes.Contains(rest, []byte("\x10code\x00\x0d\x00\x00\x00")) {
		return LoginAsks, nil
	}
	return "", nil
}

func bson(fields ...[]byte) []byte {
	var body []byte
	for _, f := range fields {
		body = append(body, f...)
	}
	return append(append(binary.LittleEndian.AppendUint32(nil, uint32(len(body)+5)), body...), 0) //nolint:gosec // about 80 bytes
}

func bInt32(k string, v uint32) []byte {
	return binary.LittleEndian.AppendUint32(append(append([]byte{0x10}, k...), 0), v)
}

func bBool(k string, v bool) []byte {
	b := byte(0)
	if v {
		b = 1
	}
	return append(append(append([]byte{0x08}, k...), 0), b)
}

func bString(k, v string) []byte {
	b := binary.LittleEndian.AppendUint32(append(append([]byte{0x02}, k...), 0), uint32(len(v)+1)) //nolint:gosec // a short constant
	return append(append(b, v...), 0)
}

func bDoc(k string, fields ...[]byte) []byte {
	return append(append(append([]byte{0x03}, k...), 0), bson(fields...)...)
}

// httpStatus reads only an answer's status line and headers.
func httpStatus(ctx context.Context, url string) (int, http.Header, []byte, error) {
	tr := &http.Transport{DisableKeepAlives: true, Proxy: nil,
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}} //nolint:gosec // the machine's own port; nothing is sent but the question
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil) //nolint:gosec // the machine's own address and port, never a name
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("User-Agent", "watchlog-agent")
	res, err := client.Do(req) //nolint:gosec // as above; a redirect isn't followed
	if err != nil {
		return 0, nil, nil, err
	}
	defer func() { _ = res.Body.Close() }()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 4<<10))
	return res.StatusCode, res.Header, b, nil
}

// askDocker asks Docker's own "are you there": a daemon that answers it on TCP takes every other
// order too. With TLS it answers only a client that has a certificate, when that is asked for.
func askDocker(ctx context.Context, addr string) (string, error) {
	for _, scheme := range []string{"http", "https"} {
		status, head, _, err := httpStatus(ctx, scheme+"://"+addr+"/_ping")
		if err != nil {
			// A certificate is wanted: the handshake ends in an error.
			if scheme == "https" && strings.Contains(err.Error(), "certificate required") {
				return LoginAsks, nil
			}
			continue
		}
		if head.Get("Api-Version") == "" {
			continue // the "client sent an HTTP request to an HTTPS server" answer, or not Docker
		}
		if status == http.StatusOK {
			return LoginNone, nil
		}
		return LoginAsks, nil
	}
	return "", nil
}

// askElastic asks Elasticsearch or OpenSearch for its greeting: 401 where a login is wanted. Of
// the greeting only that it is one is looked at.
func askElastic(ctx context.Context, addr string) (string, error) {
	for _, scheme := range []string{"http", "https"} {
		status, _, body, err := httpStatus(ctx, scheme+"://"+addr+"/")
		if err != nil {
			continue
		}
		switch {
		case status == http.StatusUnauthorized || status == http.StatusForbidden:
			return LoginAsks, nil
		case status == http.StatusOK && bytes.Contains(body, []byte(`"cluster_name"`)):
			return LoginNone, nil
		}
	}
	return "", nil
}

// askKafka begins a login by a method that doesn't exist and reads what the broker makes of it: a
// listener with logins says that it doesn't know the method, one without says that no login is
// expected here. Nothing about topics is asked.
func askKafka(ctx context.Context, addr string) (string, error) {
	c, err := dial(ctx, addr)
	if err != nil {
		return "", err
	}
	defer func() { _ = c.Close() }()
	const correlation = 0x574c5345
	// SaslHandshake v1: api key 17, version 1, correlation id, client id, the method's name.
	req := []byte{0, 17, 0, 1}
	req = binary.BigEndian.AppendUint32(req, correlation)
	for _, s := range []string{"watchlog-security", "WATCHLOG-ASKS"} {
		req = append(binary.BigEndian.AppendUint16(req, uint16(len(s))), s...) //nolint:gosec // constants
	}
	if _, err := c.Write(append(binary.BigEndian.AppendUint32(nil, uint32(len(req))), req...)); err != nil { //nolint:gosec // about 50 bytes
		return "", err
	}
	var head [10]byte // length, correlation id, error code
	if _, err := io.ReadFull(c, head[:]); err != nil {
		return "", err
	}
	if binary.BigEndian.Uint32(head[4:]) != correlation {
		return "", nil
	}
	switch binary.BigEndian.Uint16(head[8:]) {
	case 34: // ILLEGAL_SASL_STATE: this listener has no logins
		return LoginNone, nil
	case 33: // UNSUPPORTED_SASL_MECHANISM
		return LoginAsks, nil
	}
	return "", nil
}
