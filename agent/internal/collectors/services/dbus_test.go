// SPDX-License-Identifier: AGPL-3.0-only

package services

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/godbus/dbus/v5"
)

// envValue is what the stand-in's units set in their environment; it must never leave systemd.
const envValue = "canary-7f3a-value"

// envPath is an environment file's path; the agent doesn't ask for it either.
const envPath = "/etc/canary-7f3a.env"

type command struct {
	Path   string
	Argv   []string
	Ignore bool
	A      uint64
	B      uint64
	C      uint64
	D      uint64
	PID    uint32
	Code   int32
	Status int32
}

type calendar struct {
	Base string
	Spec string
	Next uint64
}

type monotonic struct {
	Base  string
	Value uint64
	Next  uint64
}

type envFile struct {
	Path     string
	Optional bool
}

// systemd stands in for systemd on its bus: it answers as systemd 255 does (Properties.Get, and
// GetAll with everything a unit has, its environment too), and keeps each byte it sends and each
// property it is asked for.
type systemd struct {
	mu    sync.Mutex
	sent  bytes.Buffer
	asked []string
	// old leaves out properties an older systemd doesn't have.
	old map[string]bool
}

func (s *systemd) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sent.Write(p)
}

func (s *systemd) handed(what string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return bytes.Contains(s.sent.Bytes(), []byte(what))
}

func (s *systemd) interfaces(path dbus.ObjectPath) map[string]map[string]any {
	env := []string{"DATABASE_PASSWORD=" + envValue}
	files := []envFile{{envPath, false}}
	service := map[string]any{
		"NRestarts": uint32(4), "ExecMainCode": int32(1), "ExecMainStatus": int32(203),
		"ExecMainStartTimestamp": uint64(1_700_000_000_000_000), "ExecMainExitTimestamp": uint64(1_700_000_001_000_000),
		"ControlGroup": "/system.slice/app.service", "MainPID": uint32(812), "MemoryMax": uint64(256 << 20),
		"CPUQuotaPerSecUSec": uint64(500_000), "Result": "success",
		"WorkingDirectory": "!/srv/app", "User": "app", "Group": "app", "RootDirectory": "", "RootImage": "", "DynamicUser": false,
		"ExecStartPre": []command{}, "ExecStart": []command{{Path: "/opt/app/run", Argv: []string{"/opt/app/run"}}},
		"Environment": env, "EnvironmentFiles": files,
	}
	unit := map[string]any{"ActiveEnterTimestamp": uint64(1_700_000_000_000_000), "NeedDaemonReload": true,
		"UnitFileState": "enabled", "ActiveState": "active"}
	switch path {
	case "/unit/app", "/unit/backup":
	case "/unit/failed":
		service["Result"] = "exit-code"
	case "/unit/timer":
		return map[string]map[string]any{unitIface: unit, timerIface: {
			"Unit": "backup.service", "Persistent": true, "RandomizedDelayUSec": uint64(5), "NextElapseUSecRealtime": uint64(9),
			"LastTriggerUSec": uint64(8), "TimersCalendar": []calendar{{"OnCalendar", "*-*-* 03:00:00", 9}},
			"TimersMonotonic": []monotonic{{"OnUnitActiveUSec", 60_000_000, 7}},
		}}
	default:
		return nil
	}
	return map[string]map[string]any{serviceIface: service, unitIface: unit}
}

func (s *systemd) answer(m *dbus.Message) ([]any, *dbus.Error) {
	path, _ := m.Headers[dbus.FieldPath].Value().(dbus.ObjectPath)
	member, _ := m.Headers[dbus.FieldMember].Value().(string)
	switch member {
	case "Hello":
		return []any{":1.1"}, nil
	case "ListUnits":
		type row struct {
			Name, Description, Load, Active, Sub, Following string
			Path                                            dbus.ObjectPath
			Job                                             uint32
			JobType                                         string
			JobPath                                         dbus.ObjectPath
		}
		return []any{[]row{
			{"app.service", "App", "loaded", "active", "running", "", "/unit/app", 0, "", "/"},
			{"failed.service", "Failed", "loaded", "failed", "failed", "", "/unit/failed", 0, "", "/"},
			{"backup.timer", "Backup", "loaded", "active", "waiting", "", "/unit/timer", 0, "", "/"},
		}}, nil
	case "ListUnitFilesByPatterns":
		return []any{[][]string{}}, nil
	case "LoadUnit":
		return []any{dbus.ObjectPath("/unit/backup")}, nil
	}
	iface, _ := m.Body[0].(string)
	all := s.interfaces(path)[iface]
	if member == "GetAll" {
		out := map[string]dbus.Variant{}
		for k, v := range all {
			out[k] = dbus.MakeVariant(v)
		}
		s.ask("GetAll")
		return []any{out}, nil
	}
	name, _ := m.Body[1].(string)
	s.ask(name)
	v, ok := all[name]
	if !ok || s.old[name] {
		return nil, dbus.NewError("org.freedesktop.DBus.Error.UnknownProperty", []any{"Unknown property"})
	}
	return []any{dbus.MakeVariant(v)}, nil
}

func (s *systemd) ask(name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, name)
}

// serve speaks the bus's side of the connection: the login lines, then messages.
func (s *systemd) serve(c net.Conn) {
	defer func() { _ = c.Close() }()
	r := bufio.NewReader(c)
	w := io.MultiWriter(s, c) // noted before it is sent: a test may ask as soon as it has its answer
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		switch f := strings.Fields(strings.TrimLeft(line, "\x00")); {
		case len(f) == 0:
		case f[0] == "AUTH" && len(f) == 1:
			_, _ = io.WriteString(w, "REJECTED EXTERNAL\r\n")
		case f[0] == "AUTH":
			_, _ = io.WriteString(w, "OK 0123456789abcdef0123456789abcdef\r\n")
		case f[0] == "BEGIN":
			s.messages(r, w)
			return
		default:
			_, _ = io.WriteString(w, "ERROR\r\n")
		}
	}
}

func (s *systemd) messages(r io.Reader, w io.Writer) {
	for serial := uint32(1); ; serial++ {
		m, err := dbus.DecodeMessage(r)
		if err != nil {
			return
		}
		if m.Type != dbus.TypeMethodCall {
			continue
		}
		body, fail := s.answer(m)
		reply := &dbus.Message{Type: dbus.TypeMethodReply, Headers: map[dbus.HeaderField]dbus.Variant{
			dbus.FieldReplySerial: dbus.MakeVariant(m.Serial()), dbus.FieldSender: dbus.MakeVariant(dest)}}
		if fail != nil {
			reply.Type, body = dbus.TypeError, fail.Body
			reply.Headers[dbus.FieldErrorName] = dbus.MakeVariant(fail.Name)
		}
		reply.Body = body
		reply.Headers[dbus.FieldSignature] = dbus.MakeVariant(dbus.SignatureOf(body...))
		if err := send(w, reply, serial); err != nil {
			return
		}
	}
}

// send encodes a reply with its serial, which the library sets only on its own connections.
func send(w io.Writer, m *dbus.Message, serial uint32) error {
	var b bytes.Buffer
	if err := m.EncodeTo(&b, binary.LittleEndian); err != nil {
		return err
	}
	out := b.Bytes()
	binary.LittleEndian.PutUint32(out[8:], serial)
	_, err := w.Write(out)
	return err
}

func startSystemd(t testing.TB) (*systemd, *DBus) {
	t.Helper()
	// A unix socket's path is short: not under t.TempDir.
	dir, err := os.MkdirTemp("", "bus")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	socket := filepath.Join(dir, "s")
	l, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	s := &systemd{old: map[string]bool{}}
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go s.serve(c)
		}
	}()
	b := NewDBus(socket)
	t.Cleanup(b.reset)
	return s, b
}

func readAll(t testing.TB, b *DBus) map[string]Props {
	t.Helper()
	units, err := b.Units()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]Props{}
	for _, u := range units {
		if Wanted(u) {
			p, err := b.Props(u)
			if err != nil {
				t.Fatal(err)
			}
			out[u.Name] = p
		}
	}
	return out
}

// No value of a unit's environment, and no environment file's path, reaches the agent (ADR-340):
// neither is in any byte systemd sends it, for a running service, a failed one, and a timer's.
func TestNoEnvironmentFromSystemd(t *testing.T) {
	s, b := startSystemd(t)
	props := readAll(t, b)
	timers, err := b.Timers()
	if err != nil {
		t.Fatal(err)
	}

	if s.handed(envValue) || s.handed(envPath) {
		t.Error("systemd handed the agent a unit's environment")
	}
	for _, name := range s.asked {
		if name == "GetAll" || strings.HasPrefix(name, "Environment") || name == "PassEnvironment" {
			t.Errorf("the agent asked systemd for %s", name)
		}
	}

	// And what it does need still arrives.
	p := props["app.service"]
	if p.NRestarts != 4 || p.MainPID != 812 || p.ControlGroup != "/system.slice/app.service" || !p.NeedReload ||
		p.MemoryMax == nil || *p.MemoryMax != 256<<20 || p.CPUQuotaCores == nil || *p.CPUQuotaCores != 0.5 || p.ActiveEnterUsec == 0 {
		t.Errorf("app.service: %+v", p)
	}
	if len(p.Setup.Execs) != 0 {
		t.Errorf("a healthy unit's setup was read: %+v", p.Setup)
	}
	f := props["failed.service"]
	if f.Result != "exit-code" || !slices.Equal(f.Setup.Execs, []string{"/opt/app/run"}) || f.Setup.WorkingDirectory != "/srv/app" || f.Setup.User != "app" {
		t.Errorf("failed.service: %+v", f)
	}
	if len(timers) != 1 || timers[0].Unit != "backup.service" || !timers[0].Enabled || timers[0].IntervalUsec != 60_000_000 ||
		!slices.Equal(timers[0].Calendar, []string{"*-*-* 03:00:00"}) || timers[0].Run.Status != 203 || timers[0].Run.Active != "active" {
		t.Errorf("timers: %+v", timers)
	}
}

// The test above would see it: asked for everything, systemd does hand the environment over.
func TestSystemdHandsEnvironmentWithGetAll(t *testing.T) {
	s, b := startSystemd(t)
	conn, err := b.connection()
	if err != nil {
		t.Fatal(err)
	}
	var all map[string]dbus.Variant
	if err := conn.Object(dest, "/unit/app").Call("org.freedesktop.DBus.Properties.GetAll", 0, serviceIface).Store(&all); err != nil {
		t.Fatal(err)
	}
	if !s.handed(envValue) || !s.handed(envPath) {
		t.Fatal("the stand-in doesn't answer as systemd does")
	}
}

// A property an older systemd doesn't have is left out; a unit that is gone is an error.
func TestPropertiesMissing(t *testing.T) {
	s, b := startSystemd(t)
	s.old["NRestarts"] = true // before systemd 235
	if p := readAll(t, b)["app.service"]; p.NRestarts != 0 || p.MainPID != 812 {
		t.Errorf("without NRestarts: %+v", p)
	}
	if _, err := b.Props(UnitStatus{Name: "gone.service", Path: "/unit/gone"}); err == nil {
		t.Error("a unit that is gone gave properties")
	}
}

func BenchmarkProps(b *testing.B) {
	_, bus := startSystemd(b)
	b.ReportAllocs()
	for b.Loop() {
		if _, err := bus.Props(UnitStatus{Name: "app.service", Path: "/unit/app"}); err != nil {
			b.Fatal(err)
		}
	}
}
