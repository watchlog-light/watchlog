// SPDX-License-Identifier: AGPL-3.0-only
// The failure lab's rows about the machine (ADR-339): a disk with no inode left, one that turns
// read-only or fails, a full connection table, connections nobody accepts, and three leads. Each
// thing runs well first (`warm`), then the machine under it breaks. Every disk here is a small one
// of the lab's own, made in a file: the machine's own disks are never touched.
//
//   lab.mjs warm machine                        makes the disks and starts everything; a quarter of
//                                               an hour later WatchLog knows what is usual
//   lab.mjs run machine                         breaks them, but for the rows below
//   lab.mjs run machine m-slow-disk m-memory    after those: every row's machine is slow then
//   lab.mjs run machine m-table m-no-answer     by itself: a full table drops every row's calls
//   lab.mjs run machine m-clock                 last: it sets the machine's clock back
//
// On Kubernetes the disks are mounted inside the node demo-worker, and the agent has to read the
// nodes' own file systems: helm upgrade … --set agent.nodeMetricsScope=host.

/**
 * One small program, in Python, for all of them: what it does is its first argument. One that
 * answers requests does so at once, until the file its row makes to break it is there.
 */
const PROGRAM = `import os, socket, sys, threading, time
mode, arg = sys.argv[1], sys.argv[2]
broken = lambda: os.path.exists(sys.argv[3])
def serve(port, backlog, work):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('0.0.0.0', int(port))); s.listen(backlog)
    while True:
        c, _ = s.accept()
        try:
            c.recv(65536); work()
            c.sendall(b'HTTP/1.1 200 OK\\r\\ncontent-length: 2\\r\\nconnection: close\\r\\n\\r\\nok')
        except OSError as e:
            if e.errno in (5, 28, 30): raise
        c.close()
if mode in ('files', 'fill'):
    while mode == 'files' and not os.path.exists(arg + '/go'): time.sleep(1)
    time.sleep(3)
    while True:
        open('%s/%d-%d' % (arg, os.getpid(), time.time_ns()), 'w').close(); time.sleep(0.3)
if mode == 'append':
    time.sleep(3)
    while True:
        with open(arg, 'a') as f: f.write('x')
        time.sleep(2)
if mode == 'connect':
    host, port = arg.rsplit(':', 1)
    while True:
        s = socket.socket(); s.setsockopt(socket.IPPROTO_TCP, 7, 1)
        s.connect((host, int(port))); s.close(); time.sleep(2)
if mode == 'call':
    host, port = arg.rsplit(':', 1)
    def calls():
        while True:
            try:
                with socket.create_connection((host, int(port)), 30) as s:
                    s.sendall(b'GET / HTTP/1.1\\r\\nhost: lab\\r\\nconnection: close\\r\\n\\r\\n')
                    while s.recv(65536): pass
            except OSError: pass
            time.sleep(0.5)
    for _ in range(int(sys.argv[3]) - 1): threading.Thread(target=calls, daemon=True).start()
    calls()
if mode == 'tls':
    import ssl
    while not broken(): time.sleep(1)
    time.sleep(3)
    s = socket.create_connection((arg, 8445), 5)
    ssl.create_default_context(cafile=sys.argv[4]).wrap_socket(s, server_hostname='early.test')
if mode == 'busy':
    serve(arg, 8, lambda: broken() and time.sleep(1.5))
if mode == 'count':
    serve(arg, 8, lambda: broken() and sum(i * i for i in range(3000000)))
if mode == 'disk':
    def work():
        f = os.open(sys.argv[3] + '/f', os.O_WRONLY | os.O_CREAT); os.write(f, b'x' * 4096); os.fsync(f); os.close(f)
    serve(arg, 64, work)
if mode == 'open':
    # A pod can't ask for a limit of its own, so the program takes one, as many do.
    import resource
    resource.setrlimit(resource.RLIMIT_NOFILE, (125, 125))
    keep = []
    def work():
        if not broken(): return
        while len(keep) < 110: keep.append(open('/etc/hostname'))
        time.sleep(1.3)
    serve(arg, 64, work)
if mode == 'swap':
    # A few megabytes of its memory in use, then a little more than it may keep: the rest is swapped.
    import random
    keep = bytearray(64 << 20)
    def work():
        pages = 16000 if broken() else 2000
        for _ in range(20000): keep[random.randrange(pages) * 4096] = 1
    serve(arg, 64, work)
if mode == 'map':
    # Without swap: a file it reads as memory, and then more of it than it may keep.
    import mmap, random
    with open('/tmp/map', 'wb') as f:
        for _ in range(128): f.write(os.urandom(1 << 20))
        f.flush(); os.fsync(f.fileno())
    keep = mmap.mmap(os.open('/tmp/map', os.O_RDONLY), 0, prot=mmap.PROT_READ)
    keep.madvise(mmap.MADV_RANDOM)
    def work():
        pages = 32000 if broken() else 2000
        for _ in range(20000): keep[random.randrange(pages) * 4096]
    serve(arg, 64, work)
`;
const DIR = '/opt/failure-lab';
const FILE = `${DIR}/machine.py`;
const IMAGE = 'wl-logs-python';
const NS = 'failure-lab';
const NODE = 'demo-worker';
/** The claim's volume is on the other node: a pod there has only this disk full. */
const CLAIM_NODE = 'demo-control-plane';
/** What a small cloud disk may do; a laptop's would hide what swapping costs. */
const SWAP_IOPS = 2000;
const ROOT_DISK = '/dev/$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1)';
const b64 = (s) => Buffer.from(s).toString('base64');
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const inNode = (script, node = NODE) => `docker exec -i ${node} sh -s <<'NODE'\n${script}\nNODE`;

/** A small ext4 disk in a file, mounted at `at`. */
const disk = (name, options = '', sudo = 'sudo ') => `
if ! mountpoint -q /mnt/${name}; then
${sudo}dd if=/dev/zero of=/var/${name}.img bs=1M count=16 status=none
${sudo}mkfs.ext4 -qF ${options} /var/${name}.img
${sudo}mkdir -p /mnt/${name}
${sudo}mount -o loop,errors=remount-ro /var/${name}.img /mnt/${name}
${sudo}chmod 777 /mnt/${name}
fi`;
const noDisk = (name, sudo = 'sudo ') =>
  `${sudo}umount -l /mnt/${name} 2>/dev/null; ${sudo}rm -rf /var/${name}.img /mnt/${name}`;
/** The kernel finds an error on it, as it does when a disk goes bad. */
const fails = (name, sudo = 'sudo ') =>
  `echo lab | ${sudo}tee /sys/fs/ext4/$(basename $(findmnt -no SOURCE /mnt/${name}))/trigger_fs_error >/dev/null`;

/** `flab-few` has 48 inodes, `flab-ro` gets an error, the node's `flab-rr` turns read-only. */
const DISKS = [
  ['flab-few', '-N 48'],
  ['flab-ro', ''],
];
const NODE_DISKS = [
  ['flab-few', '-N 48'],
  ['flab-rr', ''],
];
export const MACHINE_SETUP = `
echo ${b64(PROGRAM)} | base64 -d | sudo tee ${FILE} >/dev/null
${DISKS.map(([n, o]) => disk(n, o)).join('\n')}
# The node knows only the loop devices that were there when it was made.
${inNode(`for i in $(seq 0 31); do [ -e /dev/loop$i ] || mknod /dev/loop$i b 7 $i; done
${NODE_DISKS.map(([n, o]) => disk(n, o, '')).join('\n')}`)}
# A SCSI disk of the kernel's own test driver, whose answers can be made to wait.
if ! mountpoint -q /mnt/flab-slow; then
sudo modprobe scsi_debug dev_size_mb=64 delay=0
for i in $(seq 20); do SD=$(lsblk -dno NAME,MODEL | awk '/scsi_debug/{print $1}'); [ -n "$SD" ] && break; sleep 0.5; done
sudo mkfs.ext4 -qF -O ^has_journal /dev/$SD
sudo mkdir -p /mnt/flab-slow && sudo mount /dev/$SD /mnt/flab-slow && sudo chmod 777 /mnt/flab-slow
fi
docker exec ${NODE} mountpoint -q /mnt/flab-slow || docker exec ${NODE} sh -c "rm -f /dev/flab-slow; mknod /dev/flab-slow b $(mountpoint -d /mnt/flab-slow | tr : ' ') && mkdir -p /mnt/flab-slow && mount /dev/flab-slow /mnt/flab-slow"
docker exec ${NODE} crictl images | grep -q '${IMAGE} ' || kind load docker-image --name demo ${IMAGE}:latest >/dev/null 2>&1
kubectl apply -f - >/dev/null <<'YAML'
apiVersion: v1
kind: PersistentVolume
metadata: { name: flab-few }
spec:
  capacity: { storage: 16Mi }
  accessModes: [ReadWriteOnce]
  storageClassName: flab-few
  persistentVolumeReclaimPolicy: Delete
  local: { path: /mnt/flab-claim }
  nodeAffinity: { required: { nodeSelectorTerms: [{ matchExpressions: [{ key: kubernetes.io/hostname, operator: In, values: [${CLAIM_NODE}] }] }] } }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: flab-few, namespace: ${NS} }
spec: { storageClassName: flab-few, accessModes: [ReadWriteOnce], resources: { requests: { storage: 16Mi } } }
YAML
# The volume has been almost full for a while, as they are: the kubelet measures it once a minute,
# and no more once its pod has crashed.
${inNode(
  `for i in $(seq 0 31); do [ -e /dev/loop$i ] || mknod /dev/loop$i b 7 $i; done
${disk('flab-claim', '-N 48', '')}
for i in $(seq 35); do touch /mnt/flab-claim/p$i; done`,
  CLAIM_NODE,
)}
# Swap, on the machine's own disk.
swapon --show | grep -q /var/flab.swap || { sudo fallocate -l 512M /var/flab.swap && sudo chmod 600 /var/flab.swap && sudo mkswap /var/flab.swap >/dev/null && sudo swapon /var/flab.swap; }
docker exec -i ${NODE} sh -c 'mkdir -p /var/flab-clock; rm -f /var/flab-clock/go; cat > /var/flab-clock/early.crt' < /tmp/wl-tls/early.crt
kubectl -n ${NS} patch service wl-log-tls --type merge -p '{"spec":{"ports":[{"name":"a","port":8444},{"name":"b","port":8445}]}}' >/dev/null
kubectl -n ${NS} patch endpointslice wl-log-tls --type merge -p '{"ports":[{"name":"a","port":8444},{"name":"b","port":8445}]}' >/dev/null
for d in ${DISKS.map(([n]) => n).join(' ')} flab-slow; do mountpoint -q /mnt/$d || { echo "no disk $d" >&2; exit 1; }; done
for d in ${NODE_DISKS.map(([n]) => n).join(' ')}; do docker exec ${NODE} mountpoint -q /mnt/$d || { echo "no disk $d in the node" >&2; exit 1; }; done
docker exec ${CLAIM_NODE} mountpoint -q /mnt/flab-claim || { echo "no disk for the claim" >&2; exit 1; }`;
export const MACHINE_TEARDOWN = `
sudo sysctl -q -w net.netfilter.nf_conntrack_max=$(cat ${DIR}/table 2>/dev/null || echo 65536)
sudo systemctl stop flab-flood 2>/dev/null
kubectl -n ${NS} delete pvc flab-few --ignore-not-found --wait=false >/dev/null; kubectl delete pv flab-few --ignore-not-found --wait=false >/dev/null
docker exec ${NODE} sh -c 'umount /mnt/flab-slow && rmdir /mnt/flab-slow; rm -f /dev/flab-slow' 2>/dev/null
sudo umount /mnt/flab-slow 2>/dev/null; sudo rmdir /mnt/flab-slow 2>/dev/null; sudo modprobe -r scsi_debug 2>/dev/null
${DISKS.map(([n]) => noDisk(n)).join('\n')}
${inNode(NODE_DISKS.map(([n]) => noDisk(n, '')).join('\n') + '\nrm -rf /var/flab-clock')}
${inNode(noDisk('flab-claim', ''), CLAIM_NODE)}
sudo swapoff /var/flab.swap 2>/dev/null; sudo rm -f /var/flab.swap
true`;

const likely = (rule) => ({ rule, strength: 'likely' });
const lead = (rule) => ({ rule, strength: 'possible' });
const never = (...rules) => ({ never: rules });
const row = (id, on, expect, warm, breaks, mend, subject) => ({
  id: `m-${id}`,
  on,
  group: 'machine',
  warm,
  break: breaks,
  mend,
  subject,
  ...expect,
});

/** Each service runs a file of its own name, as programs do; the callers share theirs. */
const service = (id, expect, args, breaks, { unit = '', mend = '', warm = '' } = {}) =>
  row(
    id,
    'service',
    expect,
    `sudo cp ${FILE} ${DIR}/flab-m-${id}.py
sudo tee /etc/systemd/system/flab-m-${id}.service >/dev/null <<'UNIT'
[Service]
ExecStart=/usr/bin/python3 ${DIR}/flab-m-${id}.py ${args}
Restart=always
RestartSec=5
${unit}
UNIT
sudo systemctl daemon-reload; sudo systemctl start --no-block flab-m-${id}.service
${warm}`,
    breaks,
    `sudo systemctl stop flab-m-${id}.service 'flab-m-${id}-callers-*' 2>/dev/null; sudo rm -f /etc/systemd/system/flab-m-${id}.service ${DIR}/flab-m-${id}.py; sudo systemctl daemon-reload; sudo systemctl reset-failed flab-m-${id}.service 2>/dev/null; ${mend} true`,
    `service:{host}/flab-m-${id}.service`,
  );
const process = (id, expect, args, breaks, { under = '', mend = '', warm = '' } = {}) =>
  row(
    id,
    'process',
    expect,
    `sudo sh -c 'cmp -s "$1" "$2" || cp "$1" "$2"' - "$(readlink -f /usr/bin/python3)" ${DIR}/flab-m-${id}
sudo tee /etc/supervisor/conf.d/flab-m-${id}.conf >/dev/null <<'CONF'
[program:flab-m-${id}]
command=${under}${DIR}/flab-m-${id} ${FILE} ${args}
autorestart=true
startsecs=1
startretries=1000
CONF
sudo supervisorctl update flab-m-${id} >/dev/null
${warm}`,
    breaks,
    `sudo rm -f /etc/supervisor/conf.d/flab-m-${id}.conf; sudo supervisorctl update flab-m-${id} >/dev/null 2>&1; sudo systemctl stop 'flab-m-${id}-callers-*' 2>/dev/null; ${mend} true`,
    `process:{host}/flab-m-${id}`,
  );
const container = (id, expect, args, breaks, { docker = '', mend = '', warm = '' } = {}) =>
  row(
    id,
    'container',
    expect,
    `docker rm -f flab-m-${id} >/dev/null 2>&1
docker run -d --name flab-m-${id} --restart always --network wl-logs ${docker} ${IMAGE} python -c ${quote(PROGRAM)} ${args} >/dev/null
${warm}`,
    breaks,
    `docker rm -f flab-m-${id} flab-m-${id}-callers >/dev/null 2>&1; ${mend} true`,
    `container:{host}/flab-m-${id}`,
  );
const deployment = (name, args, { pod = {}, main = {} }) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: { name, namespace: NS },
  spec: {
    replicas: 1,
    selector: { matchLabels: { app: name } },
    template: {
      metadata: { labels: { app: name } },
      spec: {
        nodeName: NODE,
        terminationGracePeriodSeconds: 1,
        ...pod,
        containers: [
          {
            name: 'main',
            image: `${IMAGE}:latest`,
            imagePullPolicy: 'IfNotPresent',
            command: ['python', '-c', PROGRAM, ...args.split(' ')],
            ...main,
          },
        ],
      },
    },
  },
});
const kube = (
  id,
  expect,
  args,
  breaks,
  { pod = {}, main = {}, port = null, callers: n = 0 } = {},
) =>
  row(
    id,
    'kubernetes',
    expect,
    `kubectl apply -f - >/dev/null <<'JSON'
${JSON.stringify({
  apiVersion: 'v1',
  kind: 'List',
  items: [
    ...(port
      ? [
          {
            apiVersion: 'v1',
            kind: 'Service',
            metadata: { name: `m-${id}`, namespace: NS },
            spec: { selector: { app: `m-${id}` }, ports: [{ port }] },
          },
        ]
      : []),
    deployment(`m-${id}`, args, { pod, main }),
    ...(n
      ? [deployment(`m-${id}-callers`, `call m-${id}.${NS}.svc.cluster.local:${port} ${n}`, {})]
      : []),
  ],
})}
JSON`,
    breaks,
    `kubectl -n ${NS} delete deploy,svc m-${id} m-${id}-callers --ignore-not-found --wait=false >/dev/null 2>&1; true`,
    `workload:${NS}/m-${id}`,
  );
const hostPath = (path) => ({
  pod: { volumes: [{ name: 'v', hostPath: { path } }] },
  main: { volumeMounts: [{ name: 'v', mountPath: '/data' }] },
});

/** A pod with a Service, callers and a readiness check that waits a second. */
const checked = (callers, { pod, main } = {}) => ({
  port: 8080,
  callers,
  pod,
  main: {
    ...main,
    readinessProbe: {
      httpGet: { port: 8080, path: '/' },
      timeoutSeconds: 1,
      periodSeconds: 5,
      failureThreshold: 2,
    },
  },
});

/** Callers that run from the start, so that WatchLog knows how it usually answers. */
const callers = (id, port, n) =>
  `sudo systemctl stop flab-m-${id}-callers-${n} 2>/dev/null; sudo systemd-run --quiet --collect --unit flab-m-${id}-callers-${n} python3 ${FILE} call 127.0.0.1:${port} ${n}`;
const dockerCallers = (id, n) =>
  `docker rm -f flab-m-${id}-callers >/dev/null 2>&1; docker run -d --name flab-m-${id}-callers --network wl-logs ${IMAGE} python -c ${quote(PROGRAM)} call flab-m-${id}:8080 ${n} >/dev/null`;
/** The files that break a program: on the server, and in a container or a pod of its own. */
const GO = (id) => `/tmp/flab-go-${id}`;
const inside = (id) => `docker exec flab-m-${id} touch /tmp/go`;

/**
 * More connections than the table may have: the lab's own flood of UDP, one entry each, and a
 * table a little smaller than that. The kind nodes count their own, far fewer.
 */
const TABLE = `[ -s ${DIR}/table ] || sysctl -n net.netfilter.nf_conntrack_max | sudo tee ${DIR}/table >/dev/null
sudo tee ${DIR}/flood.py >/dev/null <<'PY'
import socket, time
while True:
    for i in range(6000):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try: s.sendto(b'x', ('172.17.0.1', 20000 + i))
        except OSError: pass
        s.close()
    time.sleep(1)
PY
systemctl is-active -q flab-flood || sudo systemd-run --quiet --collect --unit flab-flood python3 ${DIR}/flood.py
sleep 3
sudo sysctl -q -w net.netfilter.nf_conntrack_max=4000`;
/**
 * The machine's clock three minutes back, for every program on it, the kind nodes and the agents
 * too, and a certificate that begins to be valid in 2040: a wrong clock would look the same.
 * Lima's guest agent would set the clock right again within seconds, so it rests meanwhile.
 */
const CLOCK = `mkdir /tmp/flab-clock 2>/dev/null && { sudo timedatectl set-ntp false; sudo systemctl stop lima-guestagent; sudo date -s '3 minutes ago' >/dev/null; } || true`;
const CLOCK_BACK =
  'rmdir /tmp/flab-clock 2>/dev/null && { sudo systemctl start lima-guestagent; sudo timedatectl set-ntp true; };';
const early = (id) => `tls EARLY ${GO(id)} /tmp/wl-tls/early.crt`;
const clock = { ...lead('clock_wrong'), ...never('clock_wrong', 'tls_error') };
/** Every request to it waits 40 ticks (160 ms). The driver refuses while one is on its way. */
const SLOW = `for i in $(seq 200); do echo 40 | sudo tee /sys/bus/pseudo/drivers/scsi_debug/delay >/dev/null 2>&1 && break; sleep 0.1; done
grep -qx 40 /sys/bus/pseudo/drivers/scsi_debug/delay`;

/** The programs on `flab-few` start making files. */
const FILL = 'touch /mnt/flab-few/go';

const TLS =
  '$(docker inspect -f \'{{(index .NetworkSettings.Networks "wl-logs").IPAddress}}\' wl-log-tls)';

export const MACHINE_ROWS = [
  // ---- no inode left ----
  service('inodes', likely('inodes_full'), 'files /mnt/flab-few', FILL),
  process('inodes', likely('inodes_full'), 'files /mnt/flab-few', FILL),
  container('inodes', likely('inodes_full'), 'files /data', FILL, {
    docker: '-v /mnt/flab-few:/data',
  }),
  kube('inodes', likely('inodes_full'), 'files /data', inNode(FILL), hostPath('/mnt/flab-few')),
  kube(
    'inodes-claim',
    likely('inodes_full'),
    'files /data',
    `kubectl -n ${NS} exec deploy/m-inodes-claim -- touch /data/go`,
    {
      pod: {
        nodeName: CLAIM_NODE,
        volumes: [{ name: 'v', persistentVolumeClaim: { claimName: 'flab-few' } }],
      },
      main: { volumeMounts: [{ name: 'v', mountPath: '/data' }] },
    },
  ),
  // ---- a disk that stops writing ----
  service('disk', likely('disk_read_only'), 'append /mnt/flab-ro/a', fails('flab-ro')),
  container('disk', likely('disk_read_only'), 'append /data/b', 'true', {
    docker: '-v /mnt/flab-ro:/data',
  }),
  process('disk', likely('disk_read_only'), 'append /mnt/flab-ro/c', 'true'),
  kube(
    'disk',
    likely('disk_read_only'),
    'append /data/a',
    inNode('mount -o remount,ro /mnt/flab-rr'),
    hostPath('/mnt/flab-rr'),
  ),
  // Near misses: a place that is read-only for this one alone, since before the disk failed.
  container('own-read-only', never('disk_read_only'), 'append /out', 'true', {
    docker: '--read-only',
  }),
  service('own-read-only', never('disk_read_only'), `append ${DIR}/out`, 'true', {
    unit: `ReadOnlyPaths=${DIR}`,
  }),
  // Its own small space is full, since before the disk had no inode left.
  container('own-space', never('inodes_full'), 'fill /tmpfs', 'true', {
    docker: '--tmpfs /tmpfs:nr_inodes=4',
  }),
  // ---- the connection table ----
  service('table', likely('conntrack_full'), `connect ${'TLS'}`, TABLE),
  process('table', likely('conntrack_full'), `connect ${'TLS'}`, 'true'),
  // Through the server: containers of one network may reach each other without its table.
  container('table', likely('conntrack_full'), 'connect 172.17.0.1:18090', 'true'),
  // It called what never answers, since before the table was full.
  service('no-answer', never('conntrack_full'), 'connect 10.255.255.1:5432', 'true'),
  // ---- connections nobody accepts ----
  service(
    'queue',
    likely('accept_queue_full'),
    `busy 18201 ${GO('queue')}`,
    `touch ${GO('queue')}`,
    {
      warm: callers('queue', 18201, 16),
      mend: `rm -f ${GO('queue')};`,
    },
  ),
  process(
    'queue',
    likely('accept_queue_full'),
    `busy 18202 ${GO('queue-p')}`,
    `touch ${GO('queue-p')}`,
    { warm: callers('queue', 18202, 17), mend: `rm -f ${GO('queue-p')};` },
  ),
  container('queue', likely('accept_queue_full'), 'busy 8080 /tmp/go', inside('queue'), {
    warm: dockerCallers('queue', 16),
    docker: `--health-cmd ${quote('python -c "import urllib.request as u; u.urlopen(\'http://127.0.0.1:8080/\', timeout=3)"')} --health-interval 5s --health-timeout 4s --health-retries 2`,
  }),
  kube(
    'queue',
    likely('accept_queue_full'),
    'busy 8080 /tmp/go',
    `kubectl -n ${NS} exec deploy/m-queue -- touch /tmp/go`,
    {
      port: 8080,
      callers: 16,
      main: {
        readinessProbe: {
          httpGet: { port: 8080, path: '/' },
          timeoutSeconds: 3,
          periodSeconds: 5,
          failureThreshold: 2,
        },
      },
    },
  ),
  // Its CPU limit is why it can't keep up.
  container('queue-cpu', never('accept_queue_full'), 'count 8080 /tmp/go', inside('queue-cpu'), {
    warm: dockerCallers('queue-cpu', 12),
    docker: '--cpus 0.1',
  }),
  // ---- leads ----
  service(
    'slow-disk',
    { ...lead('disk_slow'), ...never('accept_queue_full') },
    'disk 18203 /mnt/flab-slow',
    SLOW,
    {
      warm: callers('slow-disk', 18203, 2),
    },
  ),
  container(
    'slow-disk',
    { ...lead('disk_slow'), ...never('accept_queue_full') },
    'disk 8080 /data',
    'true',
    {
      warm: dockerCallers('slow-disk', 2),
      docker: '-v /mnt/flab-slow:/data',
    },
  ),
  process(
    'slow-disk',
    { ...lead('disk_slow'), ...never('accept_queue_full') },
    'disk 18206 /mnt/flab-slow',
    'true',
    { warm: callers('slow-disk', 18206, 3) },
  ),
  kube(
    'slow-disk',
    { ...lead('disk_slow'), ...never('accept_queue_full') },
    'disk 8080 /data',
    'true',
    checked(12, hostPath('/mnt/flab-slow')),
  ),
  service(
    'near-files',
    lead('fd_limit_near'),
    `open 18204 ${GO('files')}`,
    `touch ${GO('files')}`,
    {
      warm: callers('near-files', 18204, 2),
      unit: 'LimitNOFILE=125',
      mend: `rm -f ${GO('files')};`,
    },
  ),
  container('near-files', lead('fd_limit_near'), 'open 8080 /tmp/go', inside('near-files'), {
    warm: dockerCallers('near-files', 2),
    docker: '--ulimit nofile=125:125',
  }),
  process(
    'near-files',
    lead('fd_limit_near'),
    `open 18207 ${GO('files-p')}`,
    `touch ${GO('files-p')}`,
    { warm: callers('near-files', 18207, 3), mend: `rm -f ${GO('files-p')};` },
  ),
  kube(
    'near-files',
    lead('fd_limit_near'),
    'open 8080 /tmp/go',
    `kubectl -n ${NS} exec deploy/m-near-files -- touch /tmp/go`,
    checked(2),
  ),
  service(
    'memory',
    { ...lead('memory_thrash'), ...never('accept_queue_full') },
    `swap 18205 ${GO('memory')}`,
    `touch ${GO('memory')}`,
    {
      warm: callers('memory', 18205, 2),
      unit: `MemoryMax=60M\nIOReadIOPSMax=ROOT_DISK ${SWAP_IOPS}`,
      mend: `sudo rm -f ${GO('memory')};`,
    },
  ),
  container(
    'memory',
    { ...lead('memory_thrash'), ...never('accept_queue_full') },
    'swap 8080 /tmp/go',
    inside('memory'),
    {
      warm: dockerCallers('memory', 2),
      docker: `--memory 60m --memory-swap 200m --device-read-iops ${ROOT_DISK}:${SWAP_IOPS}`,
    },
  ),
  process(
    'memory',
    { ...lead('memory_thrash'), ...never('accept_queue_full') },
    `swap 18208 ${GO('memory-p')}`,
    `touch ${GO('memory-p')}`,
    {
      under: `systemd-run --scope --quiet --collect --unit flab-m-memory-p -p MemoryMax=60M -p "IOReadIOPSMax=ROOT_DISK ${SWAP_IOPS}" `,
      warm: callers('memory', 18208, 3),
      mend: `sudo rm -f ${GO('memory-p')};`,
    },
  ),
  kube(
    'memory',
    { ...lead('memory_thrash'), ...never('accept_queue_full') },
    'map 8080 /tmp/go',
    `kubectl -n ${NS} exec deploy/m-memory -- touch /tmp/go`,
    checked(4, { main: { resources: { limits: { memory: '60Mi' } } } }),
  ),
  // ---- a clock that is wrong: always a lead ----
  service('clock', clock, early('clock'), `${CLOCK}; touch ${GO('clock')}`, {
    mend: `rm -f ${GO('clock')}; ${CLOCK_BACK}`,
  }),
  process('clock', clock, early('clock-p'), `${CLOCK}; touch ${GO('clock-p')}`, {
    mend: `rm -f ${GO('clock-p')};`,
  }),
  container('clock', clock, 'tls wl-log-tls /tmp/go /t/early.crt', `${CLOCK}; ${inside('clock')}`, {
    docker: '-v /tmp/wl-tls:/t:ro',
  }),
  kube(
    'clock',
    clock,
    `tls wl-log-tls.${NS}.svc.cluster.local /data/go /data/early.crt`,
    `${CLOCK}; docker exec ${NODE} touch /var/flab-clock/go`,
    hostPath('/var/flab-clock'),
  ),
].map((r) => ({
  ...r,
  alone: ['m-slow-disk', 'm-memory', 'm-table', 'm-no-answer', 'm-clock'].includes(r.id),
  warm: r.warm
    .replace(/connect TLS/g, `connect ${TLS}:8444`)
    .replace(/tls EARLY/g, `tls ${TLS}`)
    .replace(/<<'(UNIT|CONF)'(?=[^]*(wl-log-tls|ROOT_DISK))/g, '<<$1')
    .replace(/ROOT_DISK/g, ROOT_DISK),
}));
