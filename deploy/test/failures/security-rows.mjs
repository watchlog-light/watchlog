// SPDX-License-Identifier: AGPL-3.0-only
// The Security lab's rows (SPEC §4.20; security-lab.mjs runs them): for each check one run that
// must find it, and an ordinary twin, much like it, that must stay quiet. What ends a finding is
// what the page says: the commands come from packages/security-words/steps.js; where a step is
// only words, `words` does what they say. Everything here is harmless: our own programs and
// containers on throwaway machines, and nothing connects to somebody else's address.
//
//   check, side   the check's code; 'servers' or 'kubernetes'
//   vm            which machine (security-lab.mjs): ubuntu, debian, rocky, node
//   does, run     what is done, in words and as a script (as root)
//   find          facts its finding must have; of a list, what must be in it
//   twin, twinRun, quiet   the ordinary one, and the facts no finding of this check may have
//   first         the twin comes first, on the same port: the lane that shows it was looked at
//   only          which of the page's steps are run (unset: all that have a command)
//   says          what a step's command must print, by the step's place
//   words         does what the steps without a command say
//   clean         puts everything back
//   turn          rows that share a setting of a machine take turns; the others run together
//   restarts      its command restarts the machine
//   last          it starts something again that the other rows need: after them, as `restarts` rows

const lib = 'public.ecr.aws/docker/library';
const web = `${lib}/nginx:1.29-alpine`;
const plain = `${lib}/alpine:3.22`;

/** A container, made anew. */
const container = (name, flags, image, cmd = '') =>
  `docker rm -f -v ${name} >/dev/null 2>&1 || true
docker run -d --name ${name} ${flags} ${image} ${cmd} >/dev/null`;
const noContainer = (...names) => `docker rm -f -v ${names.join(' ')} >/dev/null 2>&1 || true`;
/** A program as a service of its own. */
const unit = (name, cmd) =>
  `systemctl stop ${name} 2>/dev/null || true; systemctl reset-failed ${name} 2>/dev/null || true
systemd-run --quiet --unit ${name} ${cmd}`;
const noUnit = (...names) => names.map((n) => `systemctl stop ${n} 2>/dev/null || true`).join('\n');
/** Rules a step of the page put in, taken out again. */
const noRule = (port) =>
  `for t in iptables ip6tables; do
while $t -D INPUT -p tcp --dport ${port} -j DROP 2>/dev/null; do :; done
while $t -t raw -D PREROUTING -p tcp --dport ${port} -m addrtype --dst-type LOCAL -j DROP 2>/dev/null; do :; done
done`;

export const NS = 'lab-sec';
/** Objects for the cluster, as JSON: nothing to quote. */
const apply = (...items) => `kubectl apply -f - >/dev/null <<'JSON'
${JSON.stringify({ apiVersion: 'v1', kind: 'List', items })}
JSON`;
/** The cluster's images, fetched by `prepare`: a row doesn't wait for a download. */
const images = new Set();
/** A workload of one container; `pod` and `container` add to their specs. */
const app = (name, image, { container = {}, pod = {} } = {}) => {
  images.add(image);
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace: NS },
    spec: {
      replicas: 1,
      strategy: { type: 'Recreate' },
      selector: { matchLabels: { app: name } },
      template: {
        metadata: { labels: { app: name } },
        spec: {
          terminationGracePeriodSeconds: 1,
          ...pod,
          containers: [{ name: 'main', image, imagePullPolicy: 'IfNotPresent', ...container }],
        },
      },
    },
  };
};
const door = (name, port, type = 'NodePort') => ({
  apiVersion: 'v1',
  kind: 'Service',
  metadata: { name, namespace: NS },
  spec: { type, selector: { app: name }, ports: [{ port }] },
});
const noApp = (...names) =>
  `kubectl -n ${NS} delete deployment,service ${names.join(' ')} --ignore-not-found --wait=false >/dev/null`;
/** One that does nothing but stay, for what is about a container's settings. */
const idle = { command: ['sleep', '1d'] };
const onHost = { pod: { hostNetwork: true } };
const env = (all) => Object.entries(all).map(([name, value]) => ({ name, value: String(value) }));
const hostFolder = (path, more = {}) => ({
  container: { ...idle, volumeMounts: [{ name: 'd', mountPath: '/lab', ...more }] },
  pod: { volumes: [{ name: 'd', hostPath: { path } }] },
});

/** Kafka that takes anybody (PLAINTEXT) or asks for a login (SASL_PLAINTEXT). */
const kafka = (port, protocol) => ({
  KAFKA_NODE_ID: 1,
  KAFKA_PROCESS_ROLES: 'broker,controller',
  KAFKA_LISTENERS: `CLIENT://:${port},CONTROLLER://127.0.0.1:${port + 100}`,
  KAFKA_ADVERTISED_LISTENERS: `CLIENT://127.0.0.1:${port}`,
  KAFKA_CONTROLLER_LISTENER_NAMES: 'CONTROLLER',
  KAFKA_INTER_BROKER_LISTENER_NAME: 'CLIENT',
  KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: `CONTROLLER:PLAINTEXT,CLIENT:${protocol}`,
  KAFKA_CONTROLLER_QUORUM_VOTERS: `1@127.0.0.1:${port + 100}`,
  KAFKA_SASL_ENABLED_MECHANISMS: 'PLAIN',
  KAFKA_SASL_MECHANISM_INTER_BROKER_PROTOCOL: 'PLAIN',
  KAFKA_LISTENER_NAME_CLIENT_PLAIN_SASL_JAAS_CONFIG:
    'org.apache.kafka.common.security.plain.PlainLoginModule required username="lab" password="lab-only" user_lab="lab-only";',
});
const kafkaImage = 'apache/kafka-native:4.1.0';
const flags = (all) =>
  Object.entries(all)
    .map(([k, v]) => `-e '${k}=${v}'`)
    .join(' ');

/** Answers "are you there" as Docker does, on a node that has no Docker. */
const dockerStandIn = `cat > /opt/lab/docker.py <<'PY'
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok = self.path.endswith('/_ping')
        self.send_response(200 if ok else 404)
        for k, v in (('Api-Version', '1.52'), ('Ostype', 'linux'), ('Server', 'Docker/29.1.2 (linux)'), ('Content-Length', '2')):
            self.send_header(k, v)
        self.end_headers(); self.wfile.write(b'OK')
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(('0.0.0.0', 2375), H).serve_forever()
PY
${unit('lab-docker-api', '/usr/bin/python3 /opt/lab/docker.py')}`;

/** What cloud-init writes when a server is ordered with a password, and the reload. */
const sshd = (vm, lines) =>
  `printf '${lines}' > /etc/ssh/sshd_config.d/50-cloud-init.conf && sshd -t && systemctl reload ${vm === 'rocky' ? 'sshd' : 'ssh'}`;
const sshdBack = (vm) =>
  `rm -f /etc/ssh/sshd_config.d/00-keys-only.conf /etc/ssh/sshd_config.d/00-root-keys-only.conf
[ -f /opt/lab/50-cloud-init.conf ] && cp /opt/lab/50-cloud-init.conf /etc/ssh/sshd_config.d/50-cloud-init.conf || rm -f /etc/ssh/sshd_config.d/50-cloud-init.conf
sshd -t && systemctl reload ${vm === 'rocky' ? 'sshd' : 'ssh'}`;

const ssh = (side, vm, twinVm) => [
  {
    check: 'ssh_password',
    side,
    vm,
    turn: vm,
    does: 'SSH takes passwords, as cloud-init sets it',
    run: sshd(vm, 'PasswordAuthentication yes\\n'),
    find: { port: 22, node: vm },
    twin: `${twinVm}: SSH open too, keys only`,
    quiet: { node: twinVm },
    clean: sshdBack(vm),
  },
  {
    check: 'ssh_root',
    side,
    vm,
    turn: vm,
    does: 'SSH lets root in with a password',
    run: sshd(vm, 'PermitRootLogin yes\\nPasswordAuthentication yes\\n'),
    find: { port: 22, node: vm },
    twin: `${twinVm}: root with a key only`,
    quiet: { node: twinVm },
    clean: sshdBack(vm),
  },
];

/** A system whose time is over: its name card says so, the programs stay. */
const oldSystem = `cp --remove-destination /usr/lib/os-release /etc/os-release
sed -i -e 's/^VERSION_ID=.*/VERSION_ID="10"/' -e 's/^VERSION=.*/VERSION="10 (buster)"/' -e 's/^ID=.*/ID=debian/' -e 's/^PRETTY_NAME=.*/PRETTY_NAME="Debian GNU\\/Linux 10 (buster)"/' /etc/os-release`;
const systemBack = 'ln -sf ../usr/lib/os-release /etc/os-release';

const firewallOn = `if command -v ufw >/dev/null; then ufw allow 22/tcp >/dev/null; ufw --force enable >/dev/null
else systemctl enable -q --now firewalld; fi`;

const SERVERS = [
  {
    check: 'docker_api_open',
    vm: 'ubuntu',
    does: 'Docker takes orders on port 2375',
    run: `mkdir -p /etc/systemd/system/docker.service.d
printf '# the lab: -H tcp://0.0.0.0:2375\\n' > /etc/systemd/system/docker.service.d/lab.conf
${unit('lab-docker-api', 'socat TCP6-LISTEN:2375,ipv6only=0,fork,reuseaddr UNIX-CONNECT:/var/run/docker.sock')}`,
    find: { port: 2375 },
    twin: 'on port 2376, only with a client certificate',
    twinRun: `[ -f /opt/lab/tls.pem ] || { openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=lab -keyout /opt/lab/tls.key -out /opt/lab/tls.crt 2>/dev/null && cat /opt/lab/tls.key /opt/lab/tls.crt > /opt/lab/tls.pem; }
${unit('lab-docker-tls', 'socat OPENSSL-LISTEN:2376,fork,reuseaddr,cert=/opt/lab/tls.pem,cafile=/opt/lab/tls.crt,verify=1 UNIX-CONNECT:/var/run/docker.sock')}`,
    quiet: { port: 2376 },
    says: { 1: /lab\.conf/, 2: /CONTAINER ID/ },
    clean: `${noUnit('lab-docker-api', 'lab-docker-tls')}
${noRule(2375)}
rm -f /etc/systemd/system/docker.service.d/lab.conf`,
  },
  {
    check: 'redis_open',
    vm: 'ubuntu',
    does: 'Redis in a container, no password; somebody outside connects',
    run: `${container('lab-redis', '-p 16379:6379', `${lib}/redis:7-alpine`)}
sleep 2; ip netns exec away bash -c 'exec 3<>/dev/tcp/198.51.100.1/16379; sleep 1' || true`,
    find: { port: 16379, by: 'container', name: 'lab-redis', grade: 'reached' },
    twin: 'the same with a password',
    twinRun: container(
      'lab-redis-pw',
      '-p 16380:6379',
      `${lib}/redis:7-alpine`,
      'redis-server --requirepass lab-only',
    ),
    quiet: { port: 16380 },
    words: container(
      'lab-redis',
      '-p 127.0.0.1:16379:6379',
      `${lib}/redis:7-alpine`,
      'redis-server --requirepass lab-only',
    ),
    clean: noContainer('lab-redis', 'lab-redis-pw'),
  },
  {
    check: 'redis_open',
    vm: 'debian',
    turn: 'debian',
    does: 'Redis from its package, opened, no password',
    run: `command -v redis-server >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq redis-server >/dev/null
sed -i -e 's/^bind .*/bind 0.0.0.0/' -e 's/^protected-mode .*/protected-mode no/' -e '/^requirepass/d' -e '/^user default/d' /etc/redis/redis.conf
systemctl restart redis-server; ufw allow 6379/tcp >/dev/null`,
    find: { port: 6379, by: 'service', name: 'redis-server.service' },
    twin: 'ubuntu: Redis from its package, open, with a password',
    quiet: { node: 'ubuntu', port: 6379 },
    clean: 'systemctl stop redis-server; ufw delete allow 6379/tcp >/dev/null',
  },
  {
    check: 'postgres_open',
    vm: 'ubuntu',
    does: 'PostgreSQL in a container that trusts everybody',
    run: container(
      'lab-pg',
      '-p 15432:5432 -e POSTGRES_HOST_AUTH_METHOD=trust',
      `${lib}/postgres:17-alpine`,
    ),
    find: { port: 15432, login: 'none' },
    twin: 'one with a password, on the server itself only',
    twinRun: container(
      'lab-pg-local',
      '-p 127.0.0.1:15433:5432 -e POSTGRES_PASSWORD=lab-only',
      `${lib}/postgres:17-alpine`,
    ),
    quiet: { port: 15433 },
    words: container(
      'lab-pg',
      '-p 127.0.0.1:15432:5432 -e POSTGRES_PASSWORD=lab-only',
      `${lib}/postgres:17-alpine`,
    ),
    clean: noContainer('lab-pg', 'lab-pg-local'),
  },
  {
    check: 'postgres_open',
    vm: 'ubuntu',
    does: 'PostgreSQL from its package listens on every address',
    run: `sudo -u postgres psql -qc "ALTER SYSTEM SET listen_addresses = '*'" && systemctl restart postgresql`,
    find: { port: 5432, by: 'service' },
    twin: 'as the package sets it: on the server itself only',
    quiet: { port: 15433 },
    clean: `sudo -u postgres psql -qc "ALTER SYSTEM RESET listen_addresses" && systemctl restart postgresql`,
  },
  {
    check: 'mysql_open',
    vm: 'rocky',
    turn: 'rocky',
    does: 'MariaDB as Red Hat’s package sets it, let through the firewall',
    run: `rpm -q mariadb-server >/dev/null || dnf install -y -q mariadb-server >/dev/null 2>&1
rm -f /etc/my.cnf.d/lab.cnf; systemctl restart mariadb; firewall-cmd -q --permanent --add-port=3306/tcp; firewall-cmd -q --reload`,
    find: { port: 3306 },
    twin: 'ubuntu: MariaDB as Ubuntu’s package sets it',
    quiet: { node: 'ubuntu', port: 3306 },
    says: { 0: /my\.cnf\.d\/mariadb-server\.cnf:\d+:\[mysqld/ },
    words: `sed -i 's/^\\[mysqld\\]$/[mysqld]\\nbind-address = 127.0.0.1/' /etc/my.cnf.d/mariadb-server.cnf; systemctl restart mariadb`,
    clean: `sed -i '/^bind-address = 127.0.0.1$/d' /etc/my.cnf.d/mariadb-server.cnf; systemctl stop mariadb; firewall-cmd -q --permanent --remove-port=3306/tcp; firewall-cmd -q --reload`,
  },
  {
    check: 'mongodb_open',
    vm: 'ubuntu',
    does: 'MongoDB in a container, no login',
    run: container('lab-mongo', '-p 17017:27017', `${lib}/mongo:8`),
    find: { port: 17017 },
    twin: 'the same with a login',
    twinRun: container(
      'lab-mongo-pw',
      '-p 17018:27017 -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=lab-only',
      `${lib}/mongo:8`,
    ),
    quiet: { port: 17018 },
    words: container(
      'lab-mongo',
      '-p 127.0.0.1:17017:27017 -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=lab-only',
      `${lib}/mongo:8`,
    ),
    clean: noContainer('lab-mongo', 'lab-mongo-pw'),
  },
  {
    check: 'kafka_es_open',
    vm: 'ubuntu',
    does: 'Kafka in a container that takes anybody',
    run: container('lab-kafka', `-p 19092:19092 ${flags(kafka(19092, 'PLAINTEXT'))}`, kafkaImage),
    find: { port: 19092, what: 'kafka' },
    twin: 'the same with SASL',
    twinRun: container(
      'lab-kafka-pw',
      `-p 19093:19093 ${flags(kafka(19093, 'SASL_PLAINTEXT'))}`,
      kafkaImage,
    ),
    quiet: { port: 19093 },
    words: container(
      'lab-kafka',
      `-p 19092:19092 ${flags(kafka(19092, 'SASL_PLAINTEXT'))}`,
      kafkaImage,
    ),
    clean: noContainer('lab-kafka', 'lab-kafka-pw'),
  },
  ...ssh('servers', 'debian', 'ubuntu'),
  ...ssh('servers', 'rocky', 'ubuntu'),
  {
    check: 'admin_page_open',
    vm: 'ubuntu',
    does: 'Adminer in a container, on every address',
    run: container('lab-adminer', '-p 18088:8080', `${lib}/adminer:5`),
    find: { port: 18088, app: 'admin:adminer' },
    twin: 'an ordinary website next to it',
    twinRun: container('lab-site', '-p 18089:80', web),
    quiet: { port: 18089 },
    words: container('lab-adminer', '-p 127.0.0.1:18088:8080', `${lib}/adminer:5`),
    clean: noContainer('lab-adminer', 'lab-site'),
  },
  {
    check: 'port_new',
    vm: 'ubuntu',
    does: 'a program starts listening on a port nobody used before',
    run: unit('lab-listener', '/usr/bin/python3 -m http.server 18099'),
    find: { port: 18099, by: 'process', name: 'http.server' },
    twin: 'the same on 127.0.0.1',
    twinRun: unit('lab-listener-local', '/usr/bin/python3 -m http.server 18098 --bind 127.0.0.1'),
    quiet: { port: 18098 },
    says: { 0: /:18099 .*python3/ },
    words: noUnit('lab-listener'),
    clean: noUnit('lab-listener', 'lab-listener-local'),
  },
  {
    check: 'port_new',
    vm: 'ubuntu',
    does: 'a new container opens a port',
    run: container('lab-new', '-p 18097:80', web),
    find: { port: 18097, by: 'container' },
    twin: 'a deploy: a container that was there gets a new version and a new port',
    twinRun: `docker inspect lab-shop >/dev/null 2>&1 || { echo 'run "prepare" first'; exit 1; }
${container('lab-shop', '-p 18096:80', `${lib}/nginx:1.28-alpine`)}`,
    quiet: { port: 18096 },
    says: { 0: /lab-new/ },
    words: noContainer('lab-new'),
    clean: noContainer('lab-new'),
  },
  ...[
    { vm: 'debian', twinVm: 'rocky', off: 'ufw disable >/dev/null' },
    { vm: 'rocky', twinVm: 'debian', off: 'systemctl disable -q --now firewalld' },
  ].map(({ vm, twinVm, off }) => ({
    check: 'firewall_off',
    vm,
    turn: 'debian', // both: each one is the other's twin
    does: 'the firewall is off, and a program listens on port 9000',
    run: `${unit('lab-app', '/usr/bin/python3 -m http.server 9000')}\n${off}`,
    find: { node: vm, closes: [9000] },
    twin: `${twinVm}: the same program behind its firewall`,
    twinRun: unit('lab-app', '/usr/bin/python3 -m http.server 9000'),
    twinVm,
    quiet: { node: twinVm },
    clean: `${noUnit('lab-app')}\n${firewallOn}`,
  })),
  {
    check: 'container_privileged',
    vm: 'ubuntu',
    does: 'a container with every right',
    run: container('lab-priv', '--privileged', plain, 'sleep 1d'),
    find: { name: 'lab-priv' },
    twin: 'one with a single right more',
    twinRun: container('lab-cap', '--cap-add NET_ADMIN', plain, 'sleep 1d'),
    quiet: { name: 'lab-cap' },
    words: container('lab-priv', '', plain, 'sleep 1d'),
    clean: noContainer('lab-priv', 'lab-cap'),
  },
  {
    check: 'container_docker_socket',
    vm: 'ubuntu',
    does: 'a container holds Docker’s socket, read-only',
    run: container(
      'lab-sock',
      '-v /var/run/docker.sock:/var/run/docker.sock:ro',
      plain,
      'sleep 1d',
    ),
    find: { name: 'lab-sock' },
    twin: 'one with another program’s socket',
    twinRun: `[ -S /opt/lab/app.sock ] || ${'{'} ${unit('lab-app-sock', 'socat UNIX-LISTEN:/opt/lab/app.sock,fork /dev/null')}; sleep 1; }
${container('lab-sock-other', '-v /opt/lab/app.sock:/run/app.sock', plain, 'sleep 1d')}`,
    quiet: { name: 'lab-sock-other' },
    words: container('lab-sock', '', plain, 'sleep 1d'),
    clean: `${noContainer('lab-sock', 'lab-sock-other')}\n${noUnit('lab-app-sock')}\nrm -f /opt/lab/app.sock`,
  },
  {
    check: 'container_host_disk',
    vm: 'ubuntu',
    does: 'a container can write in the server’s /etc',
    run: container('lab-etc', '-v /etc:/host-etc', plain, 'sleep 1d'),
    find: { name: 'lab-etc', folders: ['/etc'] },
    twin: 'one with the clock’s file, /etc read-only and a folder of its own',
    twinRun: `mkdir -p /opt/lab/data; ${container('lab-etc-ro', '-v /etc/localtime:/etc/localtime:ro -v /etc:/host-etc:ro -v /opt/lab/data:/data', plain, 'sleep 1d')}`,
    quiet: { name: 'lab-etc-ro' },
    words: container('lab-etc', '-v /etc:/host-etc:ro', plain, 'sleep 1d'),
    clean: noContainer('lab-etc', 'lab-etc-ro'),
  },
  {
    check: 'container_root',
    vm: 'ubuntu',
    does: 'a container’s program runs as root',
    run: container('lab-root', '', plain, 'sleep 1d'),
    find: { project: 'lab-root' },
    twin: 'the same as another user',
    twinRun: container('lab-user', '--user 1000:1000', plain, 'sleep 1d'),
    quiet: { project: 'lab-user' },
    words: container('lab-root', '--user 1000:1000', plain, 'sleep 1d'),
    clean: noContainer('lab-root', 'lab-user'),
  },
  {
    check: 'image_unknown_source',
    vm: 'ubuntu',
    does: 'a container from a place nothing here came from',
    run: `docker tag ${plain} registry.lab.example/tools/job:1
${container('lab-foreign', '', 'registry.lab.example/tools/job:1', 'sleep 1d')}`,
    find: { name: 'lab-foreign', source: 'registry.lab.example' },
    twin: 'an official image nobody used here before',
    twinRun: container('lab-official', '', `${lib}/busybox:1.37`, 'sleep 1d'),
    quiet: { name: 'lab-official' },
    says: { 0: /registry\.lab\.example/ },
    clean: noContainer('lab-foreign', 'lab-official'),
  },
  {
    check: 'pod_host_network',
    vm: 'ubuntu',
    does: 'a container uses the server’s own network',
    run: container('lab-hostnet', '--network host', plain, 'sleep 1d'),
    find: { name: 'lab-hostnet' },
    twin: 'one with a published port',
    twinRun: container('lab-port', '-p 127.0.0.1:18095:80', plain, 'sleep 1d'),
    quiet: { name: 'lab-port' },
    words: container('lab-hostnet', '', plain, 'sleep 1d'),
    clean: noContainer('lab-hostnet', 'lab-port'),
  },
  {
    check: 'package_exploited',
    vm: 'ubuntu',
    does: 'a package with a hole that is used in attacks, as the system’s image came with',
    run: ':',
    find: { package: 'brotli' },
    twin: 'rocky: the same package, already updated',
    quiet: { node: 'rocky' },
    clean: ':',
  },
  {
    check: 'os_end_of_life',
    vm: 'debian',
    turn: 'debian',
    does: 'a system that gets no updates any more (Debian 10’s name card)',
    run: oldSystem,
    find: { id: 'debian' },
    twin: 'rocky: 9.9, with updates for years',
    quiet: { node: 'rocky' },
    words: systemBack,
    clean: systemBack,
  },
  {
    check: 'reboot_pending',
    vm: 'debian',
    turn: 'debian',
    does: 'an update waits for a restart',
    run: 'touch /run/reboot-required',
    find: { os: 'debian' },
    twin: 'ubuntu: a package updated that needs none',
    twinRun: 'apt-get install -y -qq --reinstall tzdata >/dev/null 2>&1',
    twinVm: 'ubuntu',
    quiet: { node: 'ubuntu' },
    restarts: true,
    clean: ':',
  },
  {
    check: 'kernel_exploited',
    vm: 'rocky',
    turn: 'rocky',
    does: 'a kernel with a hole that is used in attacks, as the image came with',
    run: ':',
    find: { os: 'rocky' },
    twin: 'debian: a kernel with the fix',
    quiet: { node: 'debian' },
    restarts: true,
    clean: ':',
  },
];

const KUBERNETES = [
  {
    check: 'docker_api_open',
    does: 'something on the node takes Docker’s orders on port 2375',
    run: dockerStandIn,
    find: { port: 2375 },
    twin: 'a website of the node’s own on port 2374',
    twinRun: unit('lab-web', '/usr/bin/python3 -m http.server 2374'),
    quiet: { port: 2374 },
    only: [0, 1],
    says: { 1: /:2375 .*python3/ },
    clean: `${noUnit('lab-docker-api', 'lab-web')}\n${noRule(2375)}`,
  },
  ...[
    {
      check: 'redis_open',
      what: 'Redis',
      open: 'no password',
      twin: 'with a password',
      port: 6379,
      state: 'login',
      image: `${lib}/redis:7-alpine`,
      bad: { args: ['redis-server', '--protected-mode', 'no'] },
      good: { args: ['redis-server', '--requirepass', 'lab-only'] },
    },
    {
      check: 'postgres_open',
      what: 'PostgreSQL',
      open: 'trusts everybody',
      twin: 'on the node itself only',
      port: 5432,
      state: 'closed',
      image: `${lib}/postgres:17-alpine`,
      bad: { env: env({ POSTGRES_HOST_AUTH_METHOD: 'trust' }) },
      good: {
        args: ['-c', 'listen_addresses=127.0.0.1'],
        env: env({ POSTGRES_PASSWORD: 'lab-only' }),
      },
    },
    {
      check: 'mysql_open',
      what: 'MariaDB',
      open: 'open to outside',
      twin: 'on the node itself only',
      port: 3306,
      state: 'closed',
      image: `${lib}/mariadb:11.8`,
      bad: { env: env({ MARIADB_ROOT_PASSWORD: 'lab-only' }) },
      good: {
        args: ['--bind-address=127.0.0.1'],
        env: env({ MARIADB_ROOT_PASSWORD: 'lab-only' }),
      },
    },
    {
      check: 'mongodb_open',
      what: 'MongoDB',
      open: 'no login',
      twin: 'with a login',
      port: 27017,
      state: 'login',
      image: `${lib}/mongo:8`,
      bad: { args: ['--bind_ip_all'] },
      good: {
        args: ['--bind_ip_all'],
        env: env({ MONGO_INITDB_ROOT_USERNAME: 'root', MONGO_INITDB_ROOT_PASSWORD: 'lab-only' }),
      },
    },
    {
      check: 'kafka_es_open',
      what: 'Kafka',
      open: 'takes anybody',
      twin: 'with SASL',
      port: 9092,
      state: 'login',
      image: kafkaImage,
      bad: { env: env(kafka(9092, 'PLAINTEXT')) },
      good: { env: env(kafka(9092, 'SASL_PLAINTEXT')) },
    },
  ].map(({ check, what, open, twin, port, state, image, bad, good }) => ({
    check,
    does: `${what} on the node’s own network, ${open}`,
    run: apply(app(`lab-${port}`, image, { container: bad, ...onHost })),
    find: { port },
    twin: `the same ${twin}, before it and after`,
    twinRun: apply(app(`lab-${port}`, image, { container: good, ...onHost })),
    // A port that is open to others is new as well.
    first: { port, state: state === 'closed' ? state : [state, 'new'] },
    quiet: null,
    words: apply(app(`lab-${port}`, image, { container: good, ...onHost })),
    says: { 0: new RegExp(`:${port} .*users:`) },
    clean: noApp(`lab-${port}`),
  })),
  ...ssh('kubernetes', 'node', null).map((row) => ({
    ...row,
    twin: 'before it, and after its fix: SSH open, keys only',
    quiet: null,
  })),
  {
    check: 'admin_page_open',
    does: 'Adminer behind a node port',
    run: apply(app('lab-adminer', `${lib}/adminer:5`), door('lab-adminer', 8080)),
    find: { name: 'lab-adminer', app: 'admin:adminer' },
    twin: 'an ordinary website behind one',
    twinRun: apply(app('lab-site', web), door('lab-site', 80)),
    quiet: { name: 'lab-site' },
    says: { 1: /Forwarding from 127\.0\.0\.1:8080/ },
    clean: noApp('lab-adminer', 'lab-site'),
  },
  {
    check: 'service_db_public',
    does: 'PostgreSQL behind a node port',
    run: apply(
      app('lab-db', `${lib}/postgres:17-alpine`, {
        container: { env: env({ POSTGRES_PASSWORD: 'lab-only' }) },
      }),
      door('lab-db', 5432),
    ),
    find: { name: 'lab-db', db: 'postgres' },
    twin: 'one inside the cluster only',
    twinRun: apply(
      app('lab-db-in', `${lib}/postgres:17-alpine`, {
        container: { env: env({ POSTGRES_PASSWORD: 'lab-only' }) },
      }),
      door('lab-db-in', 5432, 'ClusterIP'),
    ),
    quiet: { name: 'lab-db-in' },
    clean: noApp('lab-db', 'lab-db-in'),
  },
  {
    check: 'port_new',
    does: 'a new service opens a node port',
    run: apply(app('lab-new', web), door('lab-new', 80)),
    find: { name: 'lab-new', type: 'NodePort' },
    twin: 'a deploy: a workload that was there gets a new version and a node port',
    twinRun: apply(app('lab-shop', `${lib}/nginx:1.28-alpine`), door('lab-shop', 80)),
    quiet: { name: 'lab-shop' },
    says: { 0: /lab-new +NodePort/ },
    words: `kubectl -n ${NS} delete service lab-new >/dev/null`,
    clean: noApp('lab-new'),
  },
  {
    check: 'container_privileged',
    does: 'a pod with every right',
    run: apply(
      app('lab-priv', plain, {
        container: { ...idle, securityContext: { privileged: true } },
      }),
    ),
    find: { name: 'lab-priv', containers: ['main'] },
    twin: 'one with a single right more',
    twinRun: apply(
      app('lab-cap', plain, {
        container: { ...idle, securityContext: { capabilities: { add: ['NET_ADMIN'] } } },
      }),
    ),
    quiet: { name: 'lab-cap' },
    clean: noApp('lab-priv', 'lab-cap'),
  },
  {
    check: 'container_docker_socket',
    does: 'a pod holds containerd’s socket',
    run: apply(app('lab-sock', plain, hostFolder('/run/k3s/containerd/containerd.sock'))),
    find: { name: 'lab-sock', runtime: 'containerd' },
    twin: 'one with a folder of its own on the node',
    twinRun: `mkdir -p /opt/lab/data; ${apply(app('lab-own', plain, hostFolder('/opt/lab/data')))}`,
    quiet: { name: 'lab-own' },
    words: `kubectl -n ${NS} delete deployment lab-sock >/dev/null; ${apply(app('lab-sock', plain, { container: idle }))}`,
    clean: noApp('lab-sock', 'lab-own'),
  },
  {
    check: 'container_host_disk',
    does: 'a pod can write in the node’s /etc',
    run: apply(app('lab-etc', plain, hostFolder('/etc'))),
    find: { name: 'lab-etc', folders: ['/etc'] },
    twin: 'one that only reads there',
    twinRun: apply(app('lab-etc-ro', plain, hostFolder('/etc', { readOnly: true }))),
    quiet: { name: 'lab-etc-ro' },
    words: apply(app('lab-etc', plain, hostFolder('/etc', { readOnly: true }))),
    clean: noApp('lab-etc', 'lab-etc-ro'),
  },
  {
    check: 'container_root',
    does: 'a pod’s program runs as root, in a namespace of its own',
    run: `kubectl create namespace ${NS}-root >/dev/null 2>&1 || true
${apply({ ...app('lab-root', plain, { container: idle }), metadata: { name: 'lab-root', namespace: `${NS}-root` } })}`,
    find: { namespace: `${NS}-root` },
    twin: 'the same as another user',
    twinRun: `kubectl create namespace ${NS}-user >/dev/null 2>&1 || true
${apply({
  ...app('lab-user', plain, {
    container: { ...idle, securityContext: { runAsUser: 1000 } },
  }),
  metadata: { name: 'lab-user', namespace: `${NS}-user` },
})}`,
    quiet: { namespace: `${NS}-user` },
    clean: `kubectl delete namespace ${NS}-root ${NS}-user --ignore-not-found --wait=false >/dev/null`,
  },
  {
    check: 'cluster_admin_new',
    does: 'an account of an application becomes an admin',
    run: `kubectl -n ${NS} create serviceaccount lab-robot >/dev/null 2>&1 || true
kubectl create clusterrolebinding lab-robot --clusterrole=cluster-admin --serviceaccount=${NS}:lab-robot >/dev/null`,
    find: { binding: 'lab-robot' },
    twin: 'one that may only look',
    twinRun: `kubectl create clusterrolebinding lab-viewer --clusterrole=view --serviceaccount=${NS}:default >/dev/null`,
    quiet: { binding: 'lab-viewer' },
    says: { 0: /cluster-admin/ },
    clean: `kubectl delete clusterrolebinding lab-robot lab-viewer --ignore-not-found >/dev/null`,
  },
  {
    check: 'cluster_admin_new',
    does: 'everybody is an admin, without a login',
    run: `kubectl create clusterrolebinding lab-anyone --clusterrole=cluster-admin --user=system:anonymous >/dev/null`,
    find: { binding: 'lab-anyone', anyone: 'none' },
    twin: 'everybody may ask for the version',
    twinRun: `kubectl create clusterrolebinding lab-version --clusterrole=system:public-info-viewer --user=system:anonymous >/dev/null`,
    quiet: { binding: 'lab-version' },
    clean: `kubectl delete clusterrolebinding lab-anyone lab-version --ignore-not-found >/dev/null`,
  },
  {
    check: 'image_unknown_source',
    does: 'a workload from a place nothing here came from',
    run: apply(
      app('lab-foreign', 'quay.io/prometheus/busybox:latest', {
        container: { args: ['sleep', '1d'] },
      }),
    ),
    find: { name: 'lab-foreign', source: 'quay.io/prometheus' },
    twin: 'an official image nobody used here before',
    twinRun: apply(app('lab-official', `${lib}/busybox:1.37`, { container: idle })),
    quiet: { name: 'lab-official' },
    says: { 0: /quay\.io\/prometheus/ },
    clean: `${noApp('lab-foreign', 'lab-official')}; rm -f ~/lab-foreign.log`,
  },
  {
    check: 'pod_host_network',
    does: 'a pod uses the node’s own network',
    run: apply(app('lab-hostnet', plain, { container: idle, ...onHost })),
    find: { name: 'lab-hostnet' },
    twin: 'one with a port of the node only',
    twinRun: apply(
      app('lab-hostport', web, { container: { ports: [{ containerPort: 80, hostPort: 18095 }] } }),
    ),
    quiet: { name: 'lab-hostport' },
    words: `kubectl -n ${NS} delete deployment lab-hostnet >/dev/null; ${apply(app('lab-hostnet', plain, { container: idle }))}`,
    clean: noApp('lab-hostnet', 'lab-hostport'),
  },
  {
    check: 'kube_api_open',
    turn: 'node',
    last: true,
    does: 'the kubelet answers anybody, and has its read-only port',
    run: `mkdir -p /etc/rancher/k3s; printf 'kubelet-arg:\\n  - anonymous-auth=true\\n  - authorization-mode=AlwaysAllow\\n  - read-only-port=10255\\n' > /etc/rancher/k3s/config.yaml
systemctl restart k3s`,
    find: { anonymous: true },
    twin: 'after its fix: the kubelet as k3s sets it',
    quiet: null,
    words: 'rm -f /etc/rancher/k3s/config.yaml; systemctl restart k3s',
    clean:
      '[ ! -f /etc/rancher/k3s/config.yaml ] || { rm -f /etc/rancher/k3s/config.yaml; systemctl restart k3s; }',
  },
  {
    check: 'os_end_of_life',
    turn: 'node',
    does: 'a node whose system gets no updates any more',
    run: oldSystem,
    find: { id: 'debian' },
    twin: 'after it: Ubuntu 24.04',
    quiet: null,
    words: systemBack,
    clean: systemBack,
  },
  {
    check: 'package_exploited',
    turn: 'node',
    does: 'a package with a hole that is used in attacks, as the system’s image came with',
    run: ':',
    find: { package: 'brotli' },
    twin: 'after its fix',
    quiet: null,
    clean: ':',
  },
  {
    check: 'reboot_pending',
    turn: 'node',
    does: 'an update of the node waits for a restart',
    run: 'touch /run/reboot-required',
    find: { os: 'ubuntu' },
    twin: 'after it',
    quiet: null,
    restarts: true,
    clean: ':',
  },
  {
    check: 'kernel_exploited',
    turn: 'node',
    does: 'a kernel with holes that are used in attacks, as the image came with',
    run: ':',
    find: { os: 'ubuntu' },
    twin: 'after its fix',
    quiet: null,
    restarts: true,
    clean: ':',
  },
];

export const ROWS = [
  ...SERVERS.map((r) => ({ side: 'servers', ...r })),
  ...KUBERNETES.map((r) => ({ side: 'kubernetes', vm: 'node', ...r })),
];

/**
 * An ordinary day, which must leave the page as it was: what machines and people do all the time
 * and what looks a little like an attack from afar.
 */
export const ORDINARY = [
  {
    vm: 'debian',
    does: 'packages are updated',
    run: 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --reinstall curl openssl >/dev/null 2>&1',
  },
  {
    vm: 'debian',
    does: 'logrotate runs',
    run: 'logrotate -f /etc/logrotate.conf >/dev/null 2>&1 || true',
  },
  {
    vm: 'debian',
    does: 'cloud-init or Ansible adds a user, a package and a setting',
    run: 'id lab-deploy >/dev/null 2>&1 || useradd -m lab-deploy; mkdir -p /etc/lab; echo "a=1" > /etc/lab/app.conf; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq jq >/dev/null 2>&1',
  },
  {
    vm: 'ubuntu',
    does: 'an installer runs from /tmp',
    run: `printf '#!/bin/sh\\nsleep 5\\n' > /tmp/lab-installer.sh; chmod +x /tmp/lab-installer.sh; /tmp/lab-installer.sh; rm -f /tmp/lab-installer.sh`,
  },
  {
    vm: 'ubuntu',
    does: 'a CI runner builds an image and runs it once',
    run: `d=$(mktemp -d); printf 'FROM ${plain}\\nRUN echo built > /built\\n' > "$d/Dockerfile"; docker build -q -t lab-ci "$d" >/dev/null; docker run --rm --user 1000 lab-ci sleep 45; rm -rf "$d"`,
  },
  {
    vm: 'ubuntu',
    does: 'somebody runs apt in a container',
    run: `docker exec lab-day sh -c 'apt-get update -qq && apt-get install -y -qq curl' >/dev/null 2>&1`,
  },
];

/** What a machine needs before its rows: folders, tools, a public address, an application that is known. */
export const PREPARE = {
  ubuntu: `mkdir -p /opt/lab
command -v socat >/dev/null || apt-get install -y -qq socat >/dev/null
ip netns list | grep -q '^away' || { ip netns add away; ip link add lab-out type veth peer name eth0 netns away
ip addr add 198.51.100.1/24 dev lab-out; ip link set lab-out up; ip -n away addr add 198.51.100.9/24 dev eth0; ip -n away link set eth0 up; ip -n away link set lo up; }
docker inspect lab-shop >/dev/null 2>&1 || docker run -d --name lab-shop ${web} >/dev/null
docker inspect lab-day >/dev/null 2>&1 || docker run -d --name lab-day ${lib}/debian:12-slim sleep 30d >/dev/null`,
  debian: firewallOn,
  rocky: firewallOn,
  node: `kubectl create namespace ${NS} >/dev/null 2>&1 || true
${apply(app('lab-shop', web))}
for i in ${[...images].join(' ')}; do k3s crictl pull $i >/dev/null || echo "not fetched: $i"; done`,
};

/** A card with an address of the documentation's range, so that the machine counts as public; it survives a restart. */
export const PUBLIC_CARD = (last) => `mkdir -p /opt/lab
[ -f /etc/ssh/sshd_config.d/50-cloud-init.conf ] && [ ! -f /opt/lab/50-cloud-init.conf ] && cp /etc/ssh/sshd_config.d/50-cloud-init.conf /opt/lab/ || true
cat > /etc/systemd/system/lab-card.service <<'UNIT'
[Unit]
After=network.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'ip link add lab-pub type dummy 2>/dev/null; ip addr replace 203.0.113.${last}/24 dev lab-pub; ip link set lab-pub up'
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload; systemctl enable -q --now lab-card.service`;
