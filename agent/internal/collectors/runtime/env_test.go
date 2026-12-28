// SPDX-License-Identifier: AGPL-3.0-only

package runtime

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/canary"
	"github.com/watchlog-light/watchlog/agent/internal/docker"
	"github.com/watchlog-light/watchlog/agent/internal/sender"
)

// No value of a container's environment is in anything the runtime collector holds, logs or
// sends (ADR-343). Docker's inspect answer carries them (Config.Env) and its API has no way to
// leave them out; there they stay. The daemon here is a real socket behind the agent's own
// client, and its answers are the recorded ones, with the value in
// Config.Env and in the command.
func TestNoEnvironmentFromDocker(t *testing.T) {
	for _, bad := range []string{"", "cut", "wrong type", "error"} {
		t.Run("answer: "+bad, func(t *testing.T) {
			var plain atomic.Int32
			list, err := os.ReadFile(filepath.Join(apiFixtures, "diagnosis", "containers.json"))
			if err != nil {
				t.Fatal(err)
			}
			var summaries []docker.ContainerSummary
			if err := json.Unmarshal(list, &summaries); err != nil {
				t.Fatal(err)
			}
			names := map[string]string{}
			for _, s := range summaries {
				names[s.ID] = s.Name()
			}
			sock := serve(t, func(w http.ResponseWriter, r *http.Request) {
				switch p := r.URL.Path; {
				case strings.HasSuffix(p, "/version"):
					_, _ = w.Write([]byte(`{"Version":"29.9.2","ApiVersion":"1.44","MinAPIVersion":"1.24"}`))
				case strings.HasSuffix(p, "/containers/json"):
					_, _ = w.Write(list)
				case strings.HasSuffix(p, "/events"):
					for id := range names {
						_, _ = w.Write([]byte(`{"Type":"container","Action":"die","Actor":{"ID":"` + id + `","Attributes":{"name":"x","exitCode":"1"}},"time":1,"timeNano":1}` + "\n"))
					}
				default:
					parts := strings.Split(p, "/")
					b := withEnvironment(t, names[parts[len(parts)-2]])
					switch bad {
					case "cut":
						b = b[:bytes.LastIndex(b, []byte(canary.Value))+len(canary.Value)+1]
					case "wrong type":
						b = bytes.Replace(b, []byte(`"State":{`), []byte(`"State":"`+canary.Value+`","Was":{`), 1)
					case "error":
						w.WriteHeader(http.StatusInternalServerError)
					}
					if bytes.Contains(b, []byte(canary.Value)) {
						plain.Add(1)
					}
					_, _ = w.Write(b)
				}
			})

			var book bytes.Buffer
			log := slog.New(slog.NewTextHandler(&book, &slog.HandlerOptions{Level: slog.Level(-10)}))
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			client := docker.New(sock)
			c := New(client, noCgroups{}, log)
			held := map[string]any{}
			samples, err := c.Collect()
			held["the series"], held["Collect's error"] = samples, text(err)
			var events []docker.Event
			err = client.Events(ctx, time.Unix(0, 0), func(e docker.Event) {
				c.handleEvent(e)
				events = append(events, e)
			})
			held["the events"], held["the events' error"] = events, text(err)
			var sent [][]byte
			err = c.FlushEvents(ctx, func(_ context.Context, b []byte) (sender.Outcome, int) {
				sent = append(sent, bytes.Clone(b))
				return sender.Delivered, 204
			}, log)
			held["the events sent"], held["the error of sending them"] = sent, text(err)
			delta, err := c.Delta(ctx)
			held["the change"], held["the change's error"] = delta, text(err)
			inv, _ := c.Inventory()
			held["the inventory"] = inv
			for id := range names {
				st, err := client.Inspect(ctx, id)
				held["the decoded answer of "+id], held["its error, "+id] = st, text(err)
			}
			held["the log"] = book.String()
			// What the collector keeps, without its connection to the daemon: the last bytes read
			// from the socket stay in Go's own buffer until the next answer, as they came.
			c.docker = nil
			held["the collector"] = c

			if int(plain.Load()) < len(names) || len(names) == 0 || len(sent) == 0 {
				t.Fatalf("%d of %d answers held the value, %d bodies of events: this test looks for nothing", plain.Load(), len(names), len(sent))
			}
			if bad == "" && (len(inv.Containers) != len(names) || delta == nil) {
				t.Fatalf("%d of %d containers in the inventory, change %v", len(inv.Containers), len(names), delta)
			}
			for where, v := range held {
				if p := canary.In(v); p != "" {
					t.Errorf("an environment value is in %s: %s", where, p)
				}
				b, err := json.Marshal(v)
				if err == nil && bytes.Contains(b, []byte(canary.Value)) {
					t.Errorf("an environment value would be sent with %s", where)
				}
			}
		})
	}
}

func text(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// withEnvironment is a recorded inspect answer with the value in the container's environment.
func withEnvironment(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(apiFixtures, "diagnosis", "inspect-"+name+".json"))
	if err != nil {
		t.Error(err)
		return nil
	}
	var whole map[string]any
	if err := json.Unmarshal(b, &whole); err != nil {
		t.Error(err)
		return nil
	}
	config, _ := whole["Config"].(map[string]any)
	if config == nil {
		config = map[string]any{}
		whole["Config"] = config
	}
	config["Env"] = []string{"PATH=/bin", "PASSWORD=" + canary.Value}
	config["Cmd"] = []string{"run", "--password=" + canary.Value}
	if b, err = json.Marshal(whole); err != nil {
		t.Error(err)
	}
	return b
}

func serve(t *testing.T, h http.HandlerFunc) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "wl") // t.TempDir's path is too long for a socket
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "d.sock")
	l, err := (&net.ListenConfig{}).Listen(context.Background(), "unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: h, ReadHeaderTimeout: time.Second}
	go func() { _ = srv.Serve(l) }()
	t.Cleanup(func() { _ = srv.Close() })
	return sock
}
