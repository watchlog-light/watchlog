// SPDX-License-Identifier: AGPL-3.0-only

package programs

import (
	"errors"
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

// secretsAgain is how often the files with passwords and keys are looked for.
const secretsAgain = 10 * time.Minute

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
	now := w.now()
	if w.secretsAt.IsZero() || now.Sub(w.secretsAt) >= secretsAgain {
		found, partly := w.secretFiles()
		if err := w.Kernel.SetSecrets(found); err == nil {
			w.secretsAt, w.partly = now, partly
		}
	}
	if w.partly {
		looked[PartReads] = whyPartly
	}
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
		machines, _ := os.ReadDir(filepath.Join(w.Root, dir))
		for _, m := range machines {
			list, _ := os.ReadDir(filepath.Join(w.Root, dir, m.Name()))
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
		list, err := os.ReadDir(filepath.Join(w.Root, dir))
		partly = partly || errors.Is(err, fs.ErrPermission)
		for _, f := range list {
			if privateKeys.MatchString(f.Name()) && !strings.HasSuffix(f.Name(), ".pub") && f.Type().IsRegular() {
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

// fileID is a file's number and name. A link leads to what is behind it on the machine's disk
// only when it is a relative one; the rest of the links are left out.
func fileID(file string) (ebpf.FileID, error) {
	var st syscall.Stat_t
	if err := syscall.Stat(file, &st); err != nil {
		return ebpf.FileID{}, err
	}
	return ebpf.FileID{Ino: st.Ino, Name: filepath.Base(file)}, nil
}

// WroteFile is Wrote for a file of the machine by its path.
func (w *Watch) WroteFile(file string, found time.Time) *who.By {
	at := changes.Resolve(os.DirFS(w.Root), strings.TrimPrefix(file, "/"))
	id, err := fileID(filepath.Join(w.Root, path.Dir(at)))
	if err != nil {
		return nil
	}
	return w.Wrote(path.Base(at), id.Ino, found)
}
