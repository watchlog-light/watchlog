// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/watchlog-light/watchlog/agent/internal/ebpf"
	"github.com/watchlog-light/watchlog/agent/internal/security/changes"
	"github.com/watchlog-light/watchlog/agent/internal/security/who"
)

const (
	// peopleAgain is how often it is read whose homes bear a person's name.
	peopleAgain = 10 * time.Minute
	// renamed is how long after a program began to write the file with new passwords it has taken
	// the old one's place.
	renamed = time.Second / 2
)

// systemSecrets are the machine's own, by kind; homeSecrets those of an account, in its home.
var (
	systemSecrets = map[uint8][]string{
		1: {"/etc/shadow", "/etc/shadow-", "/etc/gshadow", "/etc/gshadow-", "/etc/security/opasswd"},
		4: {"/etc/kubernetes/admin.conf", "/etc/kubernetes/super-admin.conf", "/etc/rancher/k3s/k3s.yaml", "/etc/rancher/rke2/rke2.yaml", "/var/lib/k0s/pki/admin.conf"},
	}
	homeSecrets = map[uint8][]string{
		3: {".aws/credentials", ".azure/msal_token_cache.json", ".azure/accessTokens.json", ".config/gcloud/credentials.db", ".config/gcloud/access_tokens.db",
			".config/gcloud/application_default_credentials.json", ".docker/config.json", ".config/doctl/config.yaml", ".config/rclone/rclone.conf", ".s3cfg", ".git-credentials"},
		4: {".kube/config"},
	}
	// privateKeys are how files with an SSH private key are named. None is opened to see.
	privateKeys = regexp.MustCompile(`^(id_[A-Za-z0-9_.-]+|ssh_host_[a-z0-9]+_key|[A-Za-z0-9_.-]+(\.pem|\.key|_rsa|_ed25519|_ecdsa|_dsa))$`)
)

// homes reads whose home folders bear a person's name, now and then.
func (w *Watch) homes(now time.Time) {
	if w.Root == "" || !w.peopleAt.IsZero() && now.Sub(w.peopleAt) < peopleAgain {
		return
	}
	people := changes.People(os.DirFS(w.Root))
	w.mu.Lock()
	w.people, w.peopleAt = people, now
	w.mu.Unlock()
}

// files tells the kernel which files hold passwords and keys, by number and never by content, and
// learns which are the system's logs.
func (w *Watch) files(looked map[string]string) {
	if w.Kernel == nil || w.Root == "" {
		return
	}
	if !w.Can.Files {
		looked[PartReads] = whyKernel
	}
	if !w.Can.Logs {
		looked[PartWipes] = whyKernel
	}
	if !w.Can.Enter {
		looked[PartEscapes] = whyKernel
	}
	if w.Can.Logs {
		logs := w.systemLogs()
		w.mu.Lock()
		w.logs = logs
		w.mu.Unlock()
	}
	if !w.Can.Files {
		return
	}
	if w.tellSecrets() {
		looked[PartReads] = whyPartly
	}
}

// tellSecrets tells the kernel the numbers that the files with passwords and keys have now: a new
// account or password puts another file in the old one's place.
func (w *Watch) tellSecrets() (partly bool) {
	w.telling.Lock()
	defer w.telling.Unlock()
	found, partly := w.secretFiles()
	err := w.Kernel.SetSecrets(found) // an error: there is no room for all of them
	return partly || err != nil
}

// renews has the kernel told again as soon as somebody writes the machine's passwords, and not at
// the next look: who makes an account may read them all right after it.
func (w *Watch) renews(e ebpf.GuardEvent) {
	if w.renewing || !strings.Contains(e.File, "shadow") {
		return
	}
	if etc, err := fileID(filepath.Join(w.Root, "etc")); err != nil || etc.Ino != e.FileIno {
		return // some container's, or a folder that is only called like it
	}
	w.renewing = true
	later := w.later
	if later == nil {
		later = func(d time.Duration, do func()) { time.AfterFunc(d, do) }
	}
	later(renamed, func() {
		w.mu.Lock()
		w.renewing = false
		w.mu.Unlock()
		w.tellSecrets()
	})
}

// systemLogs are the logs of the machine itself, by their numbers.
func (w *Watch) systemLogs() map[uint64]string {
	out := map[uint64]string{}
	add := func(file string) {
		if id, err := fileID(filepath.Join(w.Root, file)); err == nil {
			out[id.Ino] = path.Base(file)
		}
	}
	for _, n := range systemLogs {
		add("/var/log/" + n)
	}
	add("/var/log/audit/audit.log")
	for _, dir := range []string{"/var/log/journal", "/run/log/journal"} {
		machines, _ := list(filepath.Join(w.Root, dir), 100)
		for _, m := range machines {
			list, _ := list(filepath.Join(w.Root, dir, m.Name()), 5000)
			for _, f := range list {
				if strings.HasSuffix(f.Name(), ".journal") {
					add(path.Join(dir, m.Name(), f.Name()))
				}
			}
		}
	}
	return out
}

func (w *Watch) secretFiles() (found map[ebpf.FileID]uint8, partly bool) {
	found = map[ebpf.FileID]uint8{}
	add := func(kind uint8, file string) {
		id, err := fileID(filepath.Join(w.Root, file))
		partly = partly || errors.Is(err, fs.ErrPermission)
		if err == nil {
			found[id] = kind
		}
	}
	keys := func(dir string) {
		list, err := list(filepath.Join(w.Root, dir), maxNames)
		partly = partly || errors.Is(err, fs.ErrPermission) || errors.Is(err, errMany)
		n := 0
		for _, f := range list {
			if privateKeys.MatchString(f.Name()) && !strings.HasSuffix(f.Name(), ".pub") && f.Type().IsRegular() {
				if n++; n > maxKeys {
					partly = true
					return
				}
				add(2, path.Join(dir, f.Name()))
			}
		}
	}
	for kind, list := range systemSecrets {
		for _, f := range list {
			add(kind, f)
		}
	}
	keys("/etc/ssh")
	for _, h := range changes.Homes(os.DirFS(w.Root), os.DirFS(w.Proc)) {
		for kind, list := range homeSecrets {
			for _, f := range list {
				add(kind, path.Join(h, f))
			}
		}
		keys(path.Join(h, ".ssh"))
	}
	return found, partly
}

// maxNames is how many names of a folder are read, and maxKeys how many private keys of one count:
// who may write there could make a million.
const (
	maxNames = 1000
	maxKeys  = 64
)

var errMany = errors.New("a folder with more names than are read")

// list is a folder's content, at most so many names of it.
func list(dir string, most int) ([]fs.DirEntry, error) {
	d, err := os.Open(dir) //nolint:gosec // the agent's own list of folders; only names are read
	if err != nil {
		return nil, err
	}
	defer func() { _ = d.Close() }()
	all, err := d.ReadDir(most)
	if errors.Is(err, io.EOF) {
		return all, nil
	}
	if err == nil && len(all) == most {
		err = errMany
	}
	return all, err
}

// fileID is a file's number and name. A link leads to what is behind it on the machine's disk
// only when it is a relative one; the rest of the links are left out.
func fileID(file string) (ebpf.FileID, error) {
	var st syscall.Stat_t
	if err := syscall.Stat(file, &st); err != nil {
		return ebpf.FileID{}, err
	}
	return ebpf.FileID{Ino: st.Ino, Name: filepath.Base(file)}, nil
}

// Wrote answers who wrote a file of the machine, by its path, shortly before it was found.
func (w *Watch) Wrote(file string, found time.Time) *who.By {
	at := changes.Resolve(os.DirFS(w.Root), strings.TrimPrefix(file, "/"))
	folder := filepath.Join(w.Root, path.Dir(at))
	id, err := fileID(folder)
	if err != nil {
		return nil
	}
	return w.wrote(path.Base(at), id.Ino, func(name string) bool { return !exists(filepath.Join(folder, name)) }, found)
}
