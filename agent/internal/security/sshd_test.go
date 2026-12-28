// SPDX-License-Identifier: AGPL-3.0-only

package security

import (
	"errors"
	"fmt"
	"io/fs"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func files(m map[string]string) fstest.MapFS {
	out := fstest.MapFS{}
	for k, v := range m {
		out[k] = &fstest.MapFile{Data: []byte(v)}
	}
	return out
}

func TestReadSSH(t *testing.T) {
	const include = "Include /etc/ssh/sshd_config.d/*.conf\n"
	for _, c := range []struct {
		name  string
		files map[string]string
		want  SSH
	}{
		{"nothing set: a password works, root needs a key", map[string]string{"etc/ssh/sshd_config": "# a comment\n\n"},
			SSH{22, Yes, Keys, false}},
		{"Ubuntu's file with its cloud image's", map[string]string{
			"etc/ssh/sshd_config":                             include + "KbdInteractiveAuthentication no\nUsePAM yes\n",
			"etc/ssh/sshd_config.d/60-cloudimg-settings.conf": "PasswordAuthentication no\n"},
			SSH{22, No, Keys, true}},
		{"the first file wins", map[string]string{
			"etc/ssh/sshd_config":                      include + "KbdInteractiveAuthentication no\nPasswordAuthentication no\nUsePAM yes\n",
			"etc/ssh/sshd_config.d/50-cloud-init.conf": "PasswordAuthentication yes\n",
			"etc/ssh/sshd_config.d/99-hardening.conf":  "PasswordAuthentication no\n"},
			SSH{22, Yes, Keys, true}},
		{"what stands before the Include wins", map[string]string{
			"etc/ssh/sshd_config":                 "PasswordAuthentication no\nKbdInteractiveAuthentication no\n" + include,
			"etc/ssh/sshd_config.d/50-cloud.conf": "PasswordAuthentication yes\n"},
			SSH{22, No, Keys, true}},
		{"PAM still asks for a password", map[string]string{"etc/ssh/sshd_config": "PasswordAuthentication no\nUsePAM yes\n"},
			SSH{22, Yes, Keys, false}},
		{"the old name of that setting", map[string]string{"etc/ssh/sshd_config": "PasswordAuthentication no\nUsePAM yes\nChallengeResponseAuthentication no\n"},
			SSH{22, No, Keys, false}},
		{"root with a password", map[string]string{"etc/ssh/sshd_config": "Port 2222\nPermitRootLogin yes\n"},
			SSH{2222, Yes, Yes, false}},
		{"root may, but no password works", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n"},
			SSH{22, No, Keys, false}},
		{"some users only", map[string]string{"etc/ssh/sshd_config": "PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nMatch User backup\n  PasswordAuthentication yes\nMatch Address 10.0.0.0/8\n\tPermitRootLogin yes\n"},
			SSH{22, Some, Some, false}},
		{"Match all ends the blocks", map[string]string{"etc/ssh/sshd_config": "Match User backup\n  X11Forwarding no\nMatch all\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n"},
			SSH{22, No, No, false}},
		{"Match all wins over what stands above it", map[string]string{"etc/ssh/sshd_config": "PasswordAuthentication yes\nKbdInteractiveAuthentication no\nMatch all\nPasswordAuthentication no\nMatch User backup\nPasswordAuthentication yes\n"},
			SSH{22, No, Keys, false}},
		{"a Match block in an included file ends with it", map[string]string{
			"etc/ssh/sshd_config":                include + "PasswordAuthentication no\nKbdInteractiveAuthentication no\n",
			"etc/ssh/sshd_config.d/10-sftp.conf": "Match Group sftp\nX11Forwarding no\n"},
			SSH{22, No, Keys, true}},
		{"quotes, an equals sign and capitals", map[string]string{"etc/ssh/sshd_config": "PASSWORDAUTHENTICATION=\"no\"\nkbdinteractiveauthentication = no # why\nPermitRootLogin forced-commands-only\n"},
			SSH{22, No, Keys, false}},
		{"a key and a password", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nAuthenticationMethods publickey,password publickey,keyboard-interactive:pam\n"},
			SSH{22, No, Keys, false}},
		{"a key, or a password", map[string]string{"etc/ssh/sshd_config": "AuthenticationMethods publickey password\n"}, SSH{22, Yes, Keys, false}},
		{"only ana may log in", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nAllowUsers ana\n"}, SSH{22, Yes, No, false}},
		{"root only from one address", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nAllowUsers ana\nAllowUsers root@10.0.0.1\n"}, SSH{22, Yes, Some, false}},
		{"root isn't in the group", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nAllowGroups ssh-users\n", "etc/group": "ssh-users:x:1001:ana,bob\n"}, SSH{22, Yes, No, false}},
		{"root is in the group", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nAllowGroups ssh-users\n", "etc/group": "ssh-users:x:1001:ana,root\n"}, SSH{22, Yes, Yes, false}},
		{"root is refused by name", map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nDenyUsers root\n"}, SSH{22, Yes, No, false}},
		{"the vendor's file", map[string]string{"usr/etc/ssh/sshd_config": "PasswordAuthentication no\nKbdInteractiveAuthentication no\n"},
			SSH{22, No, Keys, false}},
	} {
		got, err := ReadSSH(files(c.files))
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if *got != c.want {
			t.Errorf("%s: got %+v, want %+v", c.name, *got, c.want)
		}
	}
	if _, err := ReadSSH(files(nil)); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("without an SSH server: %v", err)
	}
	loop := files(map[string]string{"etc/ssh/sshd_config": "Include /etc/ssh/sshd_config\nPasswordAuthentication no\n"})
	if _, err := ReadSSH(loop); err != nil {
		t.Errorf("a file that includes itself: %v", err)
	}
}

// TestReadSSHAgainstSSHD writes random configurations and compares each keyword with what sshd
// itself makes of it (`sshd -T`): deploy/test/security/sshd.sh runs it on a server.
func TestReadSSHAgainstSSHD(t *testing.T) {
	if os.Getenv("WATCHLOG_TEST_SSHD") == "" {
		t.Skip("needs an SSH server (WATCHLOG_TEST_SSHD=1)")
	}
	sshdPath, err := exec.LookPath("sshd")
	if err != nil {
		sshdPath = "/usr/sbin/sshd"
	}
	lines := []string{"PasswordAuthentication yes", "PasswordAuthentication no", "passwordauthentication=no", "PasswordAuthentication \"yes\"", "  PasswordAuthentication\tno",
		"KbdInteractiveAuthentication no", "KbdInteractiveAuthentication yes", "ChallengeResponseAuthentication no", "UsePAM yes", "UsePAM no",
		"PermitRootLogin yes", "PermitRootLogin no", "PermitRootLogin prohibit-password", "PermitRootLogin without-password", "PermitRootLogin = yes",
		"PermitRootLogin forced-commands-only", "Port 2222", "Port 22", "# PasswordAuthentication yes", "", "X11Forwarding no # not needed", "INCLUDE",
		"AuthenticationMethods publickey", "AuthenticationMethods publickey,password password", "Match User backup", "Match all", "Match Address 10.0.0.0/8"}
	rnd := rand.New(rand.NewPCG(1, 2)) //nolint:gosec // the same configurations every time
	some := func(n int) []string {
		var out []string
		for range rnd.IntN(n) {
			out = append(out, lines[rnd.IntN(len(lines))])
		}
		return out
	}
	compared := 0
	for i := range 400 {
		root := filepath.Join(t.TempDir(), fmt.Sprint(i))
		dir := filepath.Join(root, "etc/ssh/sshd_config.d")
		if err := os.MkdirAll(dir, 0o755); err != nil { //nolint:gosec // a test's folder
			t.Fatal(err)
		}
		write := func(name string, l []string) {
			// Our own reader sees the machine's paths, sshd the folder's.
			text := strings.ReplaceAll(strings.Join(l, "\n")+"\n", "INCLUDE", "Include /etc/ssh/sshd_config.d/*.conf")
			if err := os.WriteFile(filepath.Join(root, "etc/ssh", name), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
			_ = os.MkdirAll(filepath.Join(root, "for-sshd/sshd_config.d"), 0o755) //nolint:gosec // a test's folder
			text = strings.ReplaceAll(text, "/etc/ssh/", root+"/for-sshd/")
			if err := os.WriteFile(filepath.Join(root, "for-sshd", name), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		drop := func(l []string) []string { // an included file that includes itself is an error
			var out []string
			for _, x := range l {
				if x != "INCLUDE" {
					out = append(out, x)
				}
			}
			return out
		}
		main := some(9)
		write("sshd_config", main)
		write("sshd_config.d/10-a.conf", drop(some(5)))
		write("sshd_config.d/50-b.conf", drop(some(5)))
		out, err := exec.Command(sshdPath, "-T", "-f", filepath.Join(root, "for-sshd/sshd_config")).CombinedOutput() //nolint:gosec // a test's own files
		if err != nil {
			continue // a combination sshd refuses, as a Match before a Port
		}
		theirs := map[string]string{}
		for _, l := range strings.Split(string(out), "\n") {
			k, v, _ := strings.Cut(l, " ")
			if _, there := theirs[k]; !there {
				theirs[k] = v
			}
		}
		s := newSSHD(os.DirFS(root))
		if err := s.read("etc/ssh/sshd_config", 0); err != nil {
			t.Fatal(err)
		}
		methods := "any"
		if len(s.methods) > 0 {
			methods = strings.Join(s.methods, " ")
		}
		ours := map[string]string{"passwordauthentication": s.value("passwordauthentication", Yes), "kbdinteractiveauthentication": s.value("kbdinteractiveauthentication", Yes),
			"usepam": s.value("usepam", No), "port": s.value("port", "22"), "authenticationmethods": methods,
			"permitrootlogin": strings.Replace(s.value("permitrootlogin", "without-password"), "prohibit-password", "without-password", 1)}
		for k, v := range ours {
			if theirs[k] != v {
				t.Errorf("configuration %d: %s is %q, sshd says %q\n%s", i, k, v, theirs[k], strings.Join(main, "\n"))
			}
		}
		compared++
	}
	t.Logf("%d configurations compared", compared)
	if compared < 100 {
		t.Error("too few configurations were valid")
	}
}
