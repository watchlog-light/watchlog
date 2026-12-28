// SPDX-License-Identifier: AGPL-3.0-only

// Package known holds the fixed lists Security compares with (SPEC §4.20): programs by name, image
// and port, folders of the system, and which addresses are the internet's. Nothing of a machine
// leaves it but entries of these lists.
package known

import (
	"cmp"
	"path"
	"strings"
)

// The kinds of program a port can have (Port.Kind): the only names of programs that are sent.
const (
	KindSSH           = "ssh"
	KindWeb           = "web"
	KindRedis         = "redis"
	KindPostgres      = "postgres"
	KindMySQL         = "mysql"
	KindMongoDB       = "mongodb"
	KindElasticsearch = "elasticsearch"
	KindKafka         = "kafka"
	KindRabbitMQ      = "rabbitmq"
	KindMemcached     = "memcached"
	KindDocker        = "docker"
	KindKubelet       = "kubelet"
	KindKubeAPI       = "kube-api"
	KindEtcd          = "etcd"
)

// programs are the kinds by the program that listens.
var programs = map[string]string{
	"sshd": KindSSH, "sshd-session": KindSSH, "dropbear": KindSSH,
	"nginx": KindWeb, "apache2": KindWeb, "httpd": KindWeb, "caddy": KindWeb, "traefik": KindWeb, "haproxy": KindWeb, "lighttpd": KindWeb, "envoy": KindWeb,
	// Debian's and Ubuntu's redis-server is a link to redis-check-rdb, which is what then runs.
	"redis-server": KindRedis, "redis-check-rdb": KindRedis, "valkey-server": KindRedis, "valkey-check-rdb": KindRedis, "keydb-server": KindRedis,
	"postgres": KindPostgres, "postmaster": KindPostgres,
	"mysqld": KindMySQL, "mariadbd": KindMySQL,
	"mongod": KindMongoDB, "mongos": KindMongoDB,
	"memcached": KindMemcached, "dockerd": KindDocker, "kubelet": KindKubelet, "kube-apiserver": KindKubeAPI, "etcd": KindEtcd,
	"cockpit-ws": "admin:cockpit", "portainer": "admin:portainer", "miniserv.pl": "admin:webmin",
}

// units are the kinds by the service, for programs that run in somebody else's executable (Java,
// Node.js, Perl), and where the executable can't be seen (a docker run agent under AppArmor).
var units = map[string]string{
	"jenkins.service": "admin:jenkins", "kibana.service": "admin:kibana", "opensearch-dashboards.service": "admin:opensearch-dashboards",
	"webmin.service": "admin:webmin", "cockpit.socket": "admin:cockpit", "elasticsearch.service": KindElasticsearch, "opensearch.service": KindElasticsearch,
	"redis.service": KindRedis, "redis-server.service": KindRedis, "valkey.service": KindRedis, "valkey-server.service": KindRedis, "keydb-server.service": KindRedis,
	"mysql.service": KindMySQL, "mysqld.service": KindMySQL, "mariadb.service": KindMySQL, "mongod.service": KindMongoDB, "memcached.service": KindMemcached, "etcd.service": KindEtcd,
	"nginx.service": KindWeb, "apache2.service": KindWeb, "httpd.service": KindWeb, "caddy.service": KindWeb, "haproxy.service": KindWeb, "traefik.service": KindWeb, "lighttpd.service": KindWeb,
}

// kindOfUnit is a service's kind on a port. PostgreSQL's units carry a version ("postgresql@16-main",
// "postgresql-16"); Elasticsearch's also listens for its other nodes (9300).
func kindOfUnit(unit string, port uint16) string {
	switch {
	case strings.HasPrefix(unit, "postgresql") && strings.HasSuffix(unit, ".service"):
		return KindPostgres
	case unit == "rabbitmq-server.service" && port == rabbitAdmin:
		return "admin:rabbitmq"
	case unit == "rabbitmq-server.service":
		return KindRabbitMQ
	case units[unit] == KindElasticsearch && port == 9300:
		return ""
	}
	return units[unit]
}

// rabbitAdmin is the port of RabbitMQ's management page; its other ports carry messages.
const rabbitAdmin = 15672

// images are the kinds by the last part of an image's name, without tag, or by its last two.
var images = map[string]string{
	"nginx": KindWeb, "httpd": KindWeb, "caddy": KindWeb, "traefik": KindWeb, "haproxy": KindWeb,
	"redis": KindRedis, "valkey": KindRedis, "keydb": KindRedis, "redis-stack-server": KindRedis,
	"postgres": KindPostgres, "postgresql": KindPostgres, "timescaledb": KindPostgres, "postgis": KindPostgres, "pgvector": KindPostgres,
	"mysql": KindMySQL, "mysql-server": KindMySQL, "mariadb": KindMySQL, "percona": KindMySQL,
	"mongo": KindMongoDB, "mongodb": KindMongoDB, "mongodb-community-server": KindMongoDB,
	"elasticsearch": KindElasticsearch, "opensearch": KindElasticsearch, "elasticsearch-oss": KindElasticsearch,
	"kafka": KindKafka, "cp-kafka": KindKafka, "kafka-native": KindKafka, "redpanda": KindKafka,
	"memcached": KindMemcached, "etcd": KindEtcd,
	"portainer-ce": "admin:portainer", "portainer-ee": "admin:portainer", "portainer": "admin:portainer",
	"phpmyadmin": "admin:phpmyadmin", "adminer": "admin:adminer", "pgadmin4": "admin:pgadmin", "mongo-express": "admin:mongo-express",
	"redis-commander": "admin:redis-commander", "redisinsight": "admin:redisinsight", "kibana": "admin:kibana",
	"opensearch-dashboards": "admin:opensearch-dashboards", "jenkins": "admin:jenkins", "kafka-ui": "admin:kafka-ui",
	"kubernetesui/dashboard": "admin:kubernetes-dashboard", "kubernetesui/dashboard-web": "admin:kubernetes-dashboard", "kubernetesui/dashboard-api": "admin:kubernetes-dashboard",
}

// ports are the kinds by their usual port, where neither program nor image says more. Only
// numbers that hardly anything else uses.
var ports = map[uint16]string{
	22: KindSSH, 80: KindWeb, 443: KindWeb,
	2375: KindDocker, 2376: KindDocker, 2379: KindEtcd, 2380: KindEtcd,
	3306: KindMySQL, 5432: KindPostgres, 6379: KindRedis, 6443: KindKubeAPI, 9092: KindKafka,
	9200: KindElasticsearch, 10250: KindKubelet, 10255: KindKubelet, 11211: KindMemcached,
	rabbitAdmin: "admin:rabbitmq", 27017: KindMongoDB, 5601: "admin:kibana",
}

// hosts are programs that run somebody else's: they say nothing about what answers.
var hosts = map[string]bool{"": true, "docker-proxy": true, "systemd": true, "java": true, "beam.smp": true, "node": true, "MainThread": true}

// KindOfImage is the kind an image's containers are, for the port they serve.
func KindOfImage(image string, inside uint16) string {
	repo := ImageSource(image)
	name := path.Base(repo)
	if name == "rabbitmq" {
		if inside == rabbitAdmin {
			return "admin:rabbitmq"
		}
		return KindRabbitMQ
	}
	return cmp.Or(images[name], images[path.Join(path.Base(path.Dir(repo)), name)])
}

// Database says whether a kind keeps data that nobody outside should reach.
func Database(kind string) bool {
	switch kind {
	case KindRedis, KindPostgres, KindMySQL, KindMongoDB, KindElasticsearch, KindKafka, KindRabbitMQ, KindMemcached, KindEtcd:
		return true
	}
	return false
}

// KindOf is what answers on a port: by the container's image, by the program, by its service, by
// the port's number. usual is true when nothing but the number says it: a guess, until the
// program is asked.
func KindOf(exe, unit, image string, port, inside uint16) (kind string, usual bool) {
	if image != "" {
		if k := KindOfImage(image, inside); k != "" {
			return k, false
		}
		if inside != 0 {
			return ports[inside], ports[inside] != ""
		}
	}
	if k := programs[exe]; k != "" {
		return k, false
	}
	// A program that is known to be another one isn't what usually has this port.
	if !hosts[exe] {
		return "", false
	}
	if k := kindOfUnit(unit, port); k != "" {
		return k, false
	}
	return ports[port], ports[port] != ""
}

// KindOfPort is the kind that usually answers on a port, whoever holds it here; "" for most.
func KindOfPort(port uint16) string { return ports[port] }

// ImageSource is an image's name without its tag and digest.
func ImageSource(image string) string {
	image, _, _ = strings.Cut(image, "@")
	if i := strings.LastIndexByte(image, ':'); i > strings.LastIndexByte(image, '/') {
		image = image[:i]
	}
	return image
}
