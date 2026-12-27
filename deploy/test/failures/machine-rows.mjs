// SPDX-License-Identifier: AGPL-3.0-only
// The failure lab's rows about the machine (ADR-339): a disk with no inode left, one that turns
// read-only or fails, a full connection table, connections nobody accepts, and three leads. Each
// thing runs well first (`warm`), then the machine under it breaks. Every disk here is a small one
// of the lab's own, made in a file: the machine's own disks are never touched.
//
//   lab.mjs warm machine   makes the disks and starts everything; wait a few minutes
//   lab.mjs run machine    breaks them
//
// On Kubernetes the disks are mounted inside the node demo-worker, and the agent has to read the
// nodes' own file systems: helm upgrade … --set agent.nodeMetricsScope=host.

/** One small program, in Python, for all of them: what it does is its first argument. */
const PROGRAM = `import os, socket, sys, time
mode, arg = sys.argv[1], sys.argv[2]
def serve(port, backlog, work):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('0.0.0.0', port)); s.listen(backlog)
    while True:
        c, _ = s.accept()
        try:
            c.recv(65536); work()
            c.sendall(b'HTTP/1.1 200 OK\\r\\ncontent-length: 2\\r\\nconnection: close\\r\\n\\r\\nok')
        except OSError as e:
            if e.errno in (5, 28, 30): raise
        c.close()
if mode == 'files':
    time.sleep(3)
    while True:
        open('%s/%d-%d' % (arg, os.getpid(), time.time_ns()), 'w').close(); time.sleep(0.3)
if mode == 'append':
    while True:
        with open(arg, 'a') as f: f.write('x')
        time.sleep(2)
if mode == 'connect':
    host, port = arg.rsplit(':', 1)
    while True:
        s = socket.socket(); s.setsockopt(socket.IPPROTO_TCP, 7, 1)
        s.connect((host, int(port))); s.close(); time.sleep(2)
if mode == 'busy':
    serve(int(arg), 1, lambda: time.sleep(1.5))
if mode == 'count':
    serve(int(arg), 1, lambda: sum(i * i for i in range(3000000)))
if mode == 'disk':
    port, place = arg.split(':')
    def work():
        for _ in range(3):
            f = os.open(place + '/f', os.O_WRONLY | os.O_CREAT); os.write(f, b'x' * 4096); os.fsync(f); os.close(f)
    serve(int(port), 64, work)
if mode == 'open':
    keep = [open('/etc/hostname') for _ in range(110)]
    serve(int(arg), 64, lambda: time.sleep(1.3))
if mode == 'cache':
    port, place = arg.split(':')
    with open(place + '/big', 'wb') as f:
        for _ in range(256): f.write(os.urandom(1 << 20))
    def work():
        t = time.time()
        while time.time() - t < 1.5:
            with open(place + '/big', 'rb') as f:
                while f.read(1 << 20): pass
    serve(int(port), 64, work)
`;
const DIR = '/opt/failure-lab';
const FILE = `${DIR}/machine.py`;
const IMAGE = 'wl-logs-python';
const NS = 'failure-lab';
const NODE = 'demo-worker';
const b64 = (s) => Buffer.from(s).toString('base64');
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
const inNode = (script) => `docker exec -i ${NODE} sh -s <<'NODE'\n${script}\nNODE`;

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

/** `flab-few` has 48 inodes, `flab-ro` gets an error, `flab-rr` is mounted read-only again. */
const DISKS = [
  ['flab-few', '-N 48'],
  ['flab-ro', ''],
  ['flab-rr', ''],
];
export const MACHINE_SETUP = `
echo ${b64(PROGRAM)} | base64 -d | sudo tee ${FILE} >/dev/null
${DISKS.map(([n, o]) => disk(n, o)).join('\n')}
${inNode(DISKS.map(([n, o]) => disk(n, o, '')).join('\n'))}
# A disk that answers late: every write to it waits 400 ms (dm-delay).
if ! mountpoint -q /mnt/flab-slow; then
sudo modprobe dm_delay
sudo dd if=/dev/zero of=/var/flab-slow.img bs=1M count=32 status=none
sudo mkfs.ext4 -qF -O ^has_journal /var/flab-slow.img
L=$(sudo losetup -f --show /var/flab-slow.img)
echo "0 $(sudo blockdev --getsz $L) delay $L 0 0" | sudo dmsetup create flab-slow
sudo mkdir -p /mnt/flab-slow && sudo mount /dev/mapper/flab-slow /mnt/flab-slow && sudo chmod 777 /mnt/flab-slow
fi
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
  nodeAffinity: { required: { nodeSelectorTerms: [{ matchExpressions: [{ key: kubernetes.io/hostname, operator: In, values: [${NODE}] }] }] } }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: flab-few, namespace: ${NS} }
spec: { storageClassName: flab-few, accessModes: [ReadWriteOnce], resources: { requests: { storage: 16Mi } } }
YAML
${inNode(disk('flab-claim', '-N 48', ''))}`;
export const MACHINE_TEARDOWN = `
sudo sysctl -q -w net.netfilter.nf_conntrack_max=$(cat ${DIR}/table 2>/dev/null || echo 65536)
sudo systemctl stop flab-flood 2>/dev/null
kubectl -n ${NS} delete pvc flab-few --ignore-not-found --wait=false >/dev/null; kubectl delete pv flab-few --ignore-not-found --wait=false >/dev/null
sudo umount -l /mnt/flab-slow 2>/dev/null; sudo dmsetup remove -f flab-slow 2>/dev/null; sudo losetup -j /var/flab-slow.img -O NAME -n | xargs -r sudo losetup -d; sudo rm -rf /var/flab-slow.img /mnt/flab-slow
${DISKS.map(([n]) => noDisk(n)).join('\n')}
${inNode([...DISKS, ['flab-claim']].map(([n]) => noDisk(n, '')).join('\n'))}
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

const service = (id, expect, args, breaks, { unit = '', mend = '', warm = '' } = {}) =>
  row(
    id,
    'service',
    expect,
    `sudo tee /etc/systemd/system/flab-m-${id}.service >/dev/null <<'UNIT'
[Service]
ExecStart=/usr/bin/python3 ${FILE} ${args}
Restart=always
RestartSec=5
${unit}
UNIT
sudo systemctl daemon-reload; sudo systemctl start --no-block flab-m-${id}.service
${warm}`,
    breaks,
    `sudo systemctl stop flab-m-${id}.service 'flab-m-${id}-callers-*' 2>/dev/null; sudo rm -f /etc/systemd/system/flab-m-${id}.service; sudo systemctl daemon-reload; sudo systemctl reset-failed flab-m-${id}.service 2>/dev/null; ${mend} true`,
    `service:{host}/flab-m-${id}.service`,
  );
const process = (id, expect, args, breaks, { mend = '', warm = '' } = {}) =>
  row(
    id,
    'process',
    expect,
    `sudo sh -c 'cmp -s "$1" "$2" || cp "$1" "$2"' - "$(readlink -f /usr/bin/python3)" ${DIR}/flab-m-${id}
sudo tee /etc/supervisor/conf.d/flab-m-${id}.conf >/dev/null <<'CONF'
[program:flab-m-${id}]
command=${DIR}/flab-m-${id} ${FILE} ${args}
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
const kube = (id, expect, args, breaks, { pod = {}, main = {}, warm = '', port = null } = {}) =>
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
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: `m-${id}`, namespace: NS },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: `m-${id}` } },
        template: {
          metadata: { labels: { app: `m-${id}` } },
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
    },
  ],
})}
JSON
${warm}`,
    breaks,
    `kubectl -n ${NS} delete deploy,svc m-${id} m-${id}-callers --ignore-not-found --wait=false >/dev/null 2>&1; true`,
    `workload:${NS}/m-${id}`,
  );
const hostPath = (path) => ({
  pod: { volumes: [{ name: 'v', hostPath: { path } }] },
  main: { volumeMounts: [{ name: 'v', mountPath: '/data' }] },
});

/** Callers on the server, in a unit of their own. */
const callers = (id, port, n) =>
  `sudo systemd-run --quiet --collect --unit flab-m-${id}-callers-${n} sh -c 'for i in $(seq ${n}); do (while true; do curl -s -m 5 -o /dev/null http://127.0.0.1:${port}/; sleep 0.5; done) & done; wait'`;
const CALL = (to, n) =>
  `for i in $(seq ${n}); do (while true; do wget -q -T 5 -O /dev/null http://${to}/; sleep 0.5; done) & done; wait`;
const dockerCallers = (id, port, n) =>
  `docker rm -f flab-m-${id}-callers >/dev/null 2>&1; docker run -d --name flab-m-${id}-callers --network wl-logs busybox:1.37 sh -c ${quote(CALL(`flab-m-${id}:${port}`, n))} >/dev/null`;
const kubeCallers = (id, port, n) =>
  `kubectl -n ${NS} delete deploy m-${id}-callers --ignore-not-found >/dev/null; kubectl -n ${NS} create deploy m-${id}-callers --image=busybox:1.37 -- sh -c ${quote(CALL(`m-${id}.${NS}.svc.cluster.local:${port}`, n))} >/dev/null`;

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
const SLOW = `L=$(sudo losetup -j /var/flab-slow.img -O NAME -n | head -1)
sudo dmsetup suspend flab-slow; echo "0 $(sudo blockdev --getsz $L) delay $L 0 0 $L 0 400" | sudo dmsetup reload flab-slow; sudo dmsetup resume flab-slow`;

const TLS =
  '$(docker inspect -f \'{{(index .NetworkSettings.Networks "wl-logs").IPAddress}}\' wl-log-tls)';

export const MACHINE_ROWS = [
  // ---- no inode left ----
  service('inodes', likely('inodes_full'), 'files /mnt/flab-few', 'true'),
  process('inodes', likely('inodes_full'), 'files /mnt/flab-few', 'true'),
  container('inodes', likely('inodes_full'), 'files /data', 'true', {
    docker: '-v /mnt/flab-few:/data',
  }),
  kube('inodes', likely('inodes_full'), 'files /data', 'true', hostPath('/mnt/flab-few')),
  kube('inodes-claim', likely('inodes_full'), 'files /data', 'true', {
    pod: { volumes: [{ name: 'v', persistentVolumeClaim: { claimName: 'flab-few' } }] },
    main: { volumeMounts: [{ name: 'v', mountPath: '/data' }] },
  }),
  // ---- a disk that stops writing ----
  service('disk', likely('disk_read_only'), 'append /mnt/flab-ro/a', fails('flab-ro')),
  container('disk', likely('disk_read_only'), 'append /data/b', 'true', {
    docker: '-v /mnt/flab-ro:/data',
  }),
  process(
    'disk',
    likely('disk_read_only'),
    'append /mnt/flab-rr/a',
    'sudo mount -o remount,ro /mnt/flab-rr',
  ),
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
  container('own-space', never('inodes_full'), 'files /tmpfs', 'true', {
    docker: '--tmpfs /tmpfs:nr_inodes=4',
  }),
  // ---- the connection table ----
  service('table', likely('conntrack_full'), `connect ${'TLS'}`, TABLE),
  process('table', likely('conntrack_full'), `connect ${'TLS'}`, 'true'),
  // It called what never answers, since before the table was full.
  service('no-answer', never('conntrack_full'), 'connect 10.255.255.1:5432', 'true'),
  // ---- connections nobody accepts ----
  service('queue', likely('accept_queue_full'), 'busy 18201', callers('queue', 18201, 30)),
  process('queue', likely('accept_queue_full'), 'busy 18202', callers('queue', 18202, 31)),
  container('queue', likely('accept_queue_full'), 'busy 8080', dockerCallers('queue', 8080, 30), {
    docker: `--health-cmd ${quote('python -c "import urllib.request as u; u.urlopen(\'http://127.0.0.1:8080/\', timeout=3)"')} --health-interval 5s --health-timeout 4s --health-retries 2`,
  }),
  kube('queue', likely('accept_queue_full'), 'busy 8080', kubeCallers('queue', 8080, 30), {
    port: 8080,
    main: {
      readinessProbe: {
        httpGet: { port: 8080, path: '/' },
        timeoutSeconds: 3,
        periodSeconds: 5,
        failureThreshold: 2,
      },
    },
  }),
  // Its CPU limit is why it can't keep up.
  container(
    'queue-cpu',
    never('accept_queue_full'),
    'count 8080',
    dockerCallers('queue-cpu', 8080, 30),
    {
      docker: '--cpus 0.1',
    },
  ),
  // ---- leads ----
  service(
    'slow-disk',
    lead('disk_slow'),
    'disk 18203:/mnt/flab-slow',
    `${SLOW}\n${callers('slow-disk', 18203, 1)}`,
  ),
  container(
    'slow-disk',
    lead('disk_slow'),
    'disk 8080:/data',
    dockerCallers('slow-disk', 8080, 1),
    {
      docker: '-v /mnt/flab-slow:/data',
    },
  ),
  service('near-files', lead('fd_limit_near'), 'open 18204', callers('near-files', 18204, 1), {
    unit: 'LimitNOFILE=125',
  }),
  container(
    'near-files',
    lead('fd_limit_near'),
    'open 8080',
    dockerCallers('near-files', 8080, 1),
    {
      docker: '--ulimit nofile=125:125',
    },
  ),
  service('memory', lead('memory_thrash'), 'cache 18205:/var/tmp', callers('memory', 18205, 2), {
    unit: 'MemoryMax=60M',
    mend: 'sudo rm -f /var/tmp/big;',
  }),
  container('memory', lead('memory_thrash'), 'cache 8080:/tmp', dockerCallers('memory', 8080, 2), {
    docker: '--memory 60m',
  }),
].map((r) => ({
  ...r,
  warm: r.warm
    .replace(/connect TLS/g, `connect ${TLS}:8444`)
    .replace(/<<'(UNIT|CONF)'(?=[^]*wl-log-tls)/g, '<<$1'),
}));
