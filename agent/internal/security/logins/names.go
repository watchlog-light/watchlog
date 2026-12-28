// SPDX-License-Identifier: AGPL-3.0-only

package logins

import "slices"

// Names are the account names that password guessers try everywhere, and the only ones of a login
// that didn't work that leave the machine: any other is "another name", because people type their
// password there (ADR-353). At most 64, so that a set of them is a number.
var Names = []string{
	"root", "admin", "administrator", "user", "test", "guest", "ubuntu", "debian", "centos", "ec2-user",
	"azureuser", "fedora", "oracle", "postgres", "mysql", "mongodb", "redis", "elastic", "elasticsearch", "kafka",
	"hadoop", "spark", "git", "gitlab", "jenkins", "deploy", "deployer", "dev", "developer", "www",
	"www-data", "web", "webmaster", "nginx", "apache", "tomcat", "ftp", "ftpuser", "backup", "support",
	"pi", "vagrant", "docker", "ansible", "nagios", "zabbix", "minecraft", "steam", "odoo", "info",
	"mail", "operator", "service", "student", "demo", "temp", "server", "sysadmin", "bin", "daemon",
	"nobody", "ubnt", "sol", "solana",
}

// nameBit is a name's place in Names as a bit; 0 when it isn't there.
func nameBit(name string) uint64 {
	if i := slices.Index(Names, name); i >= 0 {
		return 1 << i
	}
	return 0
}

func namesOf(bits uint64) []string {
	out := []string{}
	for i, n := range Names {
		if bits&(1<<i) != 0 {
			out = append(out, n)
		}
	}
	return out
}
