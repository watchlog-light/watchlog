// SPDX-License-Identifier: AGPL-3.0-only
// The failure lab's table (ADR-337): one row per failure, on the platform it happens on. Each
// says how to break a real thing, how to mend it, and what WatchLog must say: the rule, how sure,
// or, for a near miss (`never`), the rules it must not call likely. Nothing here is simulated:
// the kubelet, the scheduler, admission, systemd and Docker refuse or kill the thing themselves.
//
//   on       kubernetes (kubectl) | service (systemd) | process (a program with no unit of its
//            own) | container (Docker)
//   break    a shell script, run in the VM; mend undoes it
//   subject  what GET /api/v1/causes is asked, `{host}` being the server
//   rule     the expected first cause; `strength` likely unless said
//   never    a near miss: these rules may not be likely, whatever else is named
//   warm     what runs well for a quarter of an hour before `break`: traffic, lookups, a network.
//            `lab.mjs warm` starts all of them, `lab.mjs run load` breaks them later

import { CLEAN, PREPARE } from './log-cases.mjs';
import { MACHINE_ROWS } from './machine-rows.mjs';

const NS = 'failure-lab';
const json = (...objects) =>
  `kubectl apply -f - <<'JSON' >/dev/null\n${JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects })}\nJSON`;

/** A Deployment of one busybox pod; `pod` and `container` are what is wrong with it. */
export function deployment(name, { ns = NS, replicas = 1, pod = {}, ...container } = {}) {
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace: ns },
    spec: {
      replicas,
      selector: { matchLabels: { app: name } },
      template: {
        metadata: { labels: { app: name } },
        spec: {
          terminationGracePeriodSeconds: 1,
          ...pod,
          containers: [
            {
              name: 'main',
              image: 'busybox:1.37',
              imagePullPolicy: 'IfNotPresent',
              command: ['sleep', '100000'],
              ...container,
            },
          ],
        },
      },
    },
  };
}
const claim = (name, storageClassName) => ({
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  metadata: { name, namespace: NS },
  spec: {
    storageClassName,
    accessModes: ['ReadWriteOnce'],
    resources: { requests: { storage: '20Mi' } },
  },
});
const mounts = (volume) => ({
  pod: { volumes: [{ name: 'v', ...volume }] },
  volumeMounts: [{ name: 'v', mountPath: '/data' }],
});
const probe = (kind, check, over = {}) => ({
  [`${kind}Probe`]: { ...check, periodSeconds: 3, failureThreshold: 2, ...over },
});
const http = (path) => ({ httpGet: { port: 8080, path } });
const serve = { command: ['httpd', '-f', '-p', '8080', '-h', '/tmp'] };
const dies = (how, after = 5) => ({
  command: ['sh', '-c', `sh -c 'sleep ${after}; ${how}'; exit $?`],
});

/** A row for a Deployment: applied to break it, deleted to mend it. */
const kube = (
  id,
  expect,
  spec,
  { extra = [], before = '', after = '', ns = NS, ...over } = {},
) => ({
  id,
  on: 'kubernetes',
  break: `${before}\n${json(...extra, deployment(id, { ns, ...spec }))}\n${after}`,
  mend: `kubectl -n ${ns} delete deploy ${id} --ignore-not-found --wait=false >/dev/null`,
  subject: `workload:${ns}/${id}`,
  ...expect,
  ...over,
});
const named = (rule, strength = 'likely') => ({ rule, strength });
const never = (...rules) => ({ never: rules });

const unit = (id, expect, text, { before = '', after = '' } = {}) => ({
  id,
  on: 'service',
  break: `${before}
sudo tee /etc/systemd/system/flab-${id}.service >/dev/null <<'UNIT'
${text}
UNIT
${after}
sudo systemctl daemon-reload
sudo systemctl start --no-block flab-${id}.service`,
  mend: `sudo systemctl stop flab-${id}.service 2>/dev/null; sudo rm -f /etc/systemd/system/flab-${id}.service; sudo systemctl daemon-reload; sudo systemctl reset-failed flab-${id}.service 2>/dev/null; true`,
  subject: `service:{host}/flab-${id}.service`,
  ...expect,
});
const service = (lines, unitLines = '') =>
  `${unitLines ? `[Unit]\n${unitLines}\n` : ''}[Service]\n${lines}`;

const container = (id, expect, args, over = {}) => ({
  id,
  on: 'container',
  break: `docker rm -f flab-${id} >/dev/null 2>&1; docker run -d --name flab-${id} ${args} >/dev/null 2>&1; true`,
  mend: `docker rm -f flab-${id} >/dev/null 2>&1; true`,
  subject: `container:{host}/flab-${id}`,
  ...expect,
  ...over,
});

/** A program started by hand, in a loop, with an executable of its own: a process group. */
const program = (id, expect, how) => ({
  id,
  on: 'process',
  break: `sudo cp /bin/bash /opt/failure-lab/flab-${id}
sudo tee /opt/failure-lab/${id}.sh >/dev/null <<'SH'
#!/bin/sh
while [ -e /opt/failure-lab/${id}.on ]; do /opt/failure-lab/flab-${id} -c '${how}'; sleep 1; done
SH
sudo touch /opt/failure-lab/${id}.on
sudo setsid nohup sh /opt/failure-lab/${id}.sh >/dev/null 2>&1 </dev/null &`,
  mend: `sudo rm -f /opt/failure-lab/${id}.on; sudo pkill -x flab-${id}; true`,
  subject: `process:{host}/flab-${id}`,
  ...expect,
});

/** Namespaces with their own rules, a small full volume, a server that answers for admission. */
export const SETUP = `
sudo mkdir -p /opt/failure-lab
# One that is still going away (after \`down\`) would take the new objects with it.
kubectl wait --for=delete namespace -l failure-lab --field-selector status.phase=Terminating --timeout=60s >/dev/null 2>&1 || true
for n in ${NS} ${NS}-quota ${NS}-range ${NS}-psa ${NS}-hook ${NS}-hookdown ${NS}-policy ${NS}-load; do
  kubectl create namespace $n --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl label namespace $n failure-lab=$n --overwrite >/dev/null
done
kubectl label namespace ${NS}-psa pod-security.kubernetes.io/enforce=restricted --overwrite >/dev/null
${json(
  {
    apiVersion: 'v1',
    kind: 'ResourceQuota',
    metadata: { name: 'compute', namespace: `${NS}-quota` },
    spec: { hard: { 'requests.cpu': '100m', 'requests.memory': '64Mi' } },
  },
  {
    apiVersion: 'v1',
    kind: 'LimitRange',
    metadata: { name: 'small', namespace: `${NS}-range` },
    spec: { limits: [{ type: 'Container', max: { memory: '64Mi', cpu: '200m' } }] },
  },
  {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'present', namespace: NS },
    stringData: { a: 'b' },
  },
)}
cd /opt/failure-lab
ip=$(docker network inspect kind -f '{{range .IPAM.Config}}{{.Gateway}} {{end}}' | tr ' ' '\\n' | grep '\\.' | head -1)
[ -s h.crt ] || sudo openssl req -x509 -newkey rsa:2048 -nodes -keyout h.key -out h.crt -days 30 -subj /CN=lab -addext "subjectAltName=IP:$ip" 2>/dev/null
sudo tee hook.py >/dev/null <<'PY'
import http.server, json, ssl
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        r = json.loads(self.rfile.read(int(self.headers['content-length'])))
        b = json.dumps({'apiVersion': 'admission.k8s.io/v1', 'kind': 'AdmissionReview', 'response': {'uid': r['request']['uid'], 'allowed': False, 'status': {'message': 'images must come from registry.example.com'}}}).encode()
        self.send_response(200); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
s = http.server.ThreadingHTTPServer(('0.0.0.0', 9443), H)
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain('h.crt', 'h.key')
s.socket = c.wrap_socket(s.socket, server_side=True); s.serve_forever()
PY
if ! pgrep -f 'python3 hook[.]py' >/dev/null; then sudo setsid nohup python3 hook.py >/dev/null 2>&1 </dev/null & fi
ca=$(base64 -w0 h.crt)
hook() { kubectl apply -f - >/dev/null <<YAML
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata: { name: $1 }
webhooks:
  - name: $1.example.com
    admissionReviewVersions: [v1]
    sideEffects: None
    timeoutSeconds: 3
    failurePolicy: Fail
    namespaceSelector: { matchLabels: { failure-lab: $1 } }
    rules: [{ apiGroups: [''], apiVersions: [v1], operations: [CREATE], resources: [pods] }]
    clientConfig: $2
YAML
}
hook ${NS}-hook "{ url: 'https://$ip:9443/validate', caBundle: $ca }"
hook ${NS}-hookdown "{ service: { name: nosuch, namespace: ${NS}-hookdown, path: /validate }, caBundle: $ca }"
kubectl apply -f - >/dev/null <<YAML
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: { name: ${NS}-policy }
spec:
  failurePolicy: Fail
  matchConstraints: { resourceRules: [{ apiGroups: [''], apiVersions: [v1], operations: [CREATE], resources: [pods] }] }
  validations: [{ expression: 'has(object.metadata.labels.team)', message: every pod needs a team label }]
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata: { name: ${NS}-policy }
spec: { policyName: ${NS}-policy, validationActions: [Deny], matchResources: { namespaceSelector: { matchLabels: { failure-lab: ${NS}-policy } } } }
YAML
kubectl -n kube-system get deploy metrics-server >/dev/null 2>&1 || echo 'no metrics-server: most-pods needs it' >&2
docker exec demo-worker sh -c 'mkdir -p /mnt/flab && (mountpoint -q /mnt/flab || mount -t tmpfs -o size=20m tmpfs /mnt/flab)'
`;

export const TEARDOWN = `
kubectl delete validatingwebhookconfiguration ${NS}-hook ${NS}-hookdown --ignore-not-found >/dev/null
kubectl delete validatingadmissionpolicybinding,validatingadmissionpolicy ${NS}-policy --ignore-not-found >/dev/null
for n in ${NS} ${NS}-quota ${NS}-range ${NS}-psa ${NS}-hook ${NS}-hookdown ${NS}-policy ${NS}-load; do kubectl delete namespace $n --ignore-not-found --wait=false >/dev/null; done
kubectl delete pv flab-full flab-attach --ignore-not-found --wait=false >/dev/null
kubectl delete csidriver failure-lab.example.com --ignore-not-found >/dev/null
sudo pkill -f 'python3 hook[.]py'; sudo rm -rf /opt/failure-lab; true
`;

const localVolume = {
  apiVersion: 'v1',
  kind: 'PersistentVolume',
  metadata: { name: 'flab-full' },
  spec: {
    capacity: { storage: '20Mi' },
    accessModes: ['ReadWriteOnce'],
    storageClassName: 'flab-local',
    persistentVolumeReclaimPolicy: 'Delete',
    local: { path: '/mnt/flab' },
    nodeAffinity: {
      required: {
        nodeSelectorTerms: [
          {
            matchExpressions: [
              { key: 'kubernetes.io/hostname', operator: 'In', values: ['demo-worker'] },
            ],
          },
        ],
      },
    },
  },
};
/** A binary for the other processor: an ELF header alone is what the kernel looks at. */
const FOREIGN = `case $(uname -m) in x86_64) m='\\xb7';; *) m='\\x3e';; esac
printf "\\x7fELF\\x02\\x01\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x02\\x00$m\\x00\\x01\\x00\\x00\\x00\\x78\\x00\\x40\\x00\\x00\\x00\\x00\\x00\\x40\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x40\\x00\\x38\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00" | sudo tee /opt/failure-lab/foreign >/dev/null; sudo chmod 755 /opt/failure-lab/foreign`;

// ---- load, DNS and loss: each runs well first, then it doesn't ----

const LOAD = `${NS}-load`;
const loop = (command, every = 1) => [
  'sh',
  '-c',
  `while true; do ${command}; sleep ${every}; done`,
];
/** One answer costs some CPU: a CGI script that counts. */
const COUNT =
  'mkdir -p /tmp/cgi-bin; printf "#!/bin/sh\\ni=0; while [ \\$i -lt 20000 ]; do i=\\$((i+1)); done; echo; echo ok\\n" > /tmp/cgi-bin/work; chmod 755 /tmp/cgi-bin/work; exec httpd -f -p 8080 -h /tmp';
const kubeService = (name, port) => ({
  apiVersion: 'v1',
  kind: 'Service',
  metadata: { name, namespace: LOAD },
  spec: { selector: { app: name }, ports: [{ port }] },
});
/** An API with a caller; the caller finds it by its cluster IP, so DNS isn't part of it. */
const api = (name, resources, extra = []) =>
  json(
    kubeService(name, 8080),
    deployment(name, {
      ns: LOAD,
      command: ['sh', '-c', COUNT],
      ...(resources ? { resources } : {}),
    }),
    ...extra,
  ) +
  `\nip=$(kubectl -n ${LOAD} get svc ${name} -o jsonpath='{.spec.clusterIP}')\n` +
  json(
    deployment(`${name}-caller`, {
      ns: LOAD,
      command: loop('wget -q -T 20 -O /dev/null http://IP:8080/cgi-bin/work'),
    }),
  )
    .replace("<<'JSON'", '<<JSON')
    .replace('http://IP', 'http://$ip');
const more = (name, n = 14) =>
  `kubectl -n ${LOAD} scale deploy ${name}-caller --replicas ${n} >/dev/null`;
const autoscaler = (name) => ({
  apiVersion: 'autoscaling/v2',
  kind: 'HorizontalPodAutoscaler',
  metadata: { name, namespace: LOAD },
  spec: {
    scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name },
    minReplicas: 1,
    maxReplicas: 2,
    metrics: [
      {
        type: 'Resource',
        resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 60 } },
      },
    ],
  },
});
const cpu = (limit, request = limit) => ({ requests: { cpu: request }, limits: { cpu: limit } });
const loadRow = (id, on, expect, warm, breaks, mend, subject) => ({
  id,
  on,
  group: 'load',
  warm,
  break: breaks,
  mend,
  subject,
  ...expect,
});
const kubeLoad = (id, expect, warm, breaks) =>
  loadRow(
    id,
    'kubernetes',
    expect,
    warm,
    breaks,
    `kubectl -n ${LOAD} delete deploy,svc,hpa ${id} ${id}-caller --ignore-not-found --wait=false >/dev/null 2>&1; true`,
    `workload:${LOAD}/${id}`,
  );
const kubeLookers = ['a', 'b', 'c'].map((x) =>
  deployment(`looker-${x}`, {
    ns: LOAD,
    command: loop('nslookup kubernetes.default.svc.cluster.local >/dev/null 2>&1', 2),
  }),
);
/** A DNS server of the lab's own, for servers: the machine's own stays up. */
const DNSD = `docker network inspect flab >/dev/null 2>&1 || docker network create --subnet 172.31.77.0/24 flab >/dev/null
docker inspect flab-dnsd >/dev/null 2>&1 || docker run -d --name flab-dnsd --network flab --ip 172.31.77.53 busybox:1.37 sh -c 'echo "db.example.internal 10.0.0.5" > /etc/dnsd.conf; exec dnsd -c /etc/dnsd.conf' >/dev/null
docker start flab-dnsd >/dev/null`;
const NODNS = 'docker stop -t 1 flab-dnsd >/dev/null';
const PY = `sudo tee /opt/failure-lab/look.py >/dev/null <<'PY'
import socket, struct, time
q = struct.pack('>HHHHHH', 7, 256, 1, 0, 0, 0) + b''.join(bytes([len(p)]) + p for p in b'db.example.internal'.split(b'.')) + bytes(1) + struct.pack('>HH', 1, 1)
while True:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(2)
    try: s.connect(('172.31.77.53', 53)); s.send(q); s.recv(512)
    except OSError: pass
    s.close(); time.sleep(2)
PY
sudo tee /opt/failure-lab/work.py >/dev/null <<'PY'
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        n = sum(i * i for i in range(1000000))
        self.send_response(200); self.send_header('content-length', '2'); self.end_headers(); self.wfile.write(b'ok')
http.server.ThreadingHTTPServer(('0.0.0.0', int(sys.argv[1])), H).serve_forever()
PY`;
/** Callers of a program on the server, one a second each, in a unit of their own. */
const callers = (id, port, n) =>
  `sudo systemd-run --quiet --collect --unit flab-${id}-callers-${n} sh -c 'for i in $(seq ${n}); do (while true; do curl -s -m 20 -o /dev/null http://127.0.0.1:${port}/; sleep 1; done) & done; wait'`;
const noCallers = (id) => `sudo systemctl stop 'flab-${id}-callers-*' 2>/dev/null`;
const loss = (pid) => `sudo nsenter -t ${pid} -n tc qdisc add dev eth0 root netem loss 15%`;
const SEND = (to) => loop(`dd if=/dev/zero bs=64k count=60 2>/dev/null | nc -w 20 ${to} 9000`);
const SINK = ['sh', '-c', 'while true; do nc -l -p 9000 > /dev/null; done'];

// ---- what a program's last lines say (ADR-338): one small program per cause, the same one in a
// pod, in a container, as a systemd service and as a program of supervisord ----

/** The database and the TLS server of log-cases.mjs, reachable by name from all four, and a
 * service that already listens on the port the `port` rows want. */
const PORT = 18090;
export const LAST_SETUP = `
# A restart of the machine stops them, and empties /tmp.
docker start wl-log-db wl-log-mysql wl-log-redis wl-log-tls >/dev/null 2>&1 || true
[ "$(docker inspect -f '{{.State.Running}}' wl-log-tls 2>/dev/null)" = true ] || { docker rm -f wl-log-tls >/dev/null 2>&1; sudo rm -rf /tmp/wl-tls; }
( ${PREPARE} )
for x in db tls; do docker network connect kind wl-log-$x 2>/dev/null || true; done
addr() { docker inspect -f "{{(index .NetworkSettings.Networks \\"$2\\").IPAddress}}" wl-log-$1; }
sudo sed -i '/ wl-log-/d' /etc/hosts
printf '%s wl-log-db\\n%s wl-log-tls\\n' $(addr db wl-logs) $(addr tls wl-logs) | sudo tee -a /etc/hosts >/dev/null
for x in db:5432 tls:8444; do n=\${x%:*}; p=\${x#*:}
kubectl apply -f - >/dev/null <<YAML
apiVersion: v1
kind: Service
metadata: { name: wl-log-$n, namespace: ${NS} }
spec: { ports: [{ port: $p }] }
---
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata: { name: wl-log-$n, namespace: ${NS}, labels: { kubernetes.io/service-name: wl-log-$n } }
addressType: IPv4
endpoints: [{ addresses: [$(addr $n kind)] }]
ports: [{ port: $p }]
YAML
done
for i in wl-logs-python wl-logs-node; do
  docker exec demo-worker crictl images | grep -q "$i " || kind load docker-image --name demo $i:latest >/dev/null 2>&1
done
sudo systemctl reset-failed flab-holder.service 2>/dev/null
systemctl is-active -q flab-holder.service || sudo systemd-run --quiet --unit flab-holder.service python3 -m http.server ${PORT} --directory /opt/failure-lab
command -v supervisorctl node >/dev/null && python3 -c 'import psycopg2, requests, yaml' || echo 'the last-lines rows need: apt install supervisor nodejs python3-psycopg2 python3-requests python3-yaml' >&2
`;
export const LAST_TEARDOWN = `
sudo systemctl stop flab-holder.service 2>/dev/null
sudo sed -i '/ wl-log-/d' /etc/hosts
${CLEAN}`;

const PG = `try:
    import psycopg
except ImportError:
    import psycopg2 as psycopg
`;
/** Each a program that runs three seconds, then fails in its runtime's own words. */
const LAST = {
  port: [
    'port_in_use',
    `import asyncio\nasyncio.run(asyncio.start_server(print, '0.0.0.0', ${PORT}))`,
  ],
  permission: [
    'permission_denied',
    `import os\nos.setgid(65534); os.setuid(65534)\nopen('/var/lib/flab.db', 'w')`,
  ],
  auth: ['auth_failed', `${PG}psycopg.connect('postgresql://app:wrong@wl-log-db/shop')`],
  schema: [
    'schema_missing',
    `${PG}psycopg.connect('postgresql://app:right@wl-log-db/shop').cursor().execute('select * from orders')`,
  ],
  file: ['file_missing', `open('/etc/flab/config.yaml')`],
  env: ['env_missing', `import os\nurl = os.environ['DATABASE_URL']`],
  settings: [
    'config_invalid',
    `import yaml\nopen('/tmp/flab-app.yaml', 'w').write('a: 1\\n b: 2\\n')\nyaml.safe_load(open('/tmp/flab-app.yaml'))`,
  ],
  tls: ['tls_error', `import requests\nrequests.get('https://wl-log-tls:8444/')`],
  files: [
    'fd_exhausted',
    `import resource\nresource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))\nk = []\nwhile True: k.append(open('/etc/hostname'))`,
  ],
  heap: ['heap_exhausted', null],
  timeout: [
    'connect_timeout',
    `import requests\nrequests.get('http://10.255.255.1:8080/', timeout=2)`,
  ],
  // Near misses: words of a request, an error it got over, an error before somebody killed it.
  quoted: [
    null,
    `import sys\nprint('INFO GET /search?q=address already in use :8080 200', flush=True)\nsys.exit(3)`,
    ['port_in_use'],
  ],
  recovered: [
    null,
    `import sys, time\ntry:\n    open('/var/cache/flab/prices.json')\nexcept OSError as e:\n    print('ERROR', e, flush=True)\ntime.sleep(12)\nprint('ERROR checkout: the cart is empty', flush=True)\nsys.exit(3)`,
    ['file_missing'],
  ],
  stopped: [
    null,
    `import os\ntry:\n    open('/var/cache/flab/prices.json')\nexcept OSError as e:\n    print('ERROR', e, flush=True)\nos.kill(os.getpid(), 9)`,
    ['file_missing'],
  ],
};
const HEAP = 'const a=[];setTimeout(()=>{for(;;)a.push(new Array(1e4).fill({}))},3000)';
const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;

function lastRows(id, [rule, code, not]) {
  const expect = rule ? named(rule) : never(...not);
  const text = `import time\ntime.sleep(3)\n${code}\n`;
  const node = code === null;
  const argv = node
    ? ['node', '--max-old-space-size=32', '-e', HEAP]
    : id === 'stopped'
      ? // Under a shell: the first process of a container can't be killed from inside.
        ['sh', '-c', `python -c ${quote(text)}; exit $?`]
      : ['python', '-c', text];
  const image = node ? 'wl-logs-node' : 'wl-logs-python';
  const file = `/opt/failure-lab/last-${id}.${node ? 'js' : 'py'}`;
  const write = `echo ${Buffer.from(node ? HEAP : text).toString('base64')} | base64 -d | sudo tee ${file} >/dev/null`;
  const host = node ? `--max-old-space-size=32 ${file}` : file;
  const bin = node ? 'node' : 'python3';
  const sidecar = {
    name: 'other',
    image: 'busybox:1.37',
    command: ['httpd', '-f', '-p', String(PORT), '-h', '/tmp'],
  };
  const pod = deployment(`last-${id}`, { image: `${image}:latest`, command: argv });
  // The other container of the pod has the port first.
  if (id === 'port') pod.spec.template.spec.containers.unshift(sidecar);
  const net = id === 'port' ? '--network host' : '--network wl-logs';
  return [
    { ...kube(`last-${id}`, expect, {}), break: json(pod) },
    unit(`last-${id}`, expect, service(`ExecStart=/usr/bin/${bin} ${host}`), { before: write }),
    container(
      `last-${id}`,
      expect,
      `--restart always ${net} --entrypoint ${argv[0]} ${image} ${argv.slice(1).map(quote).join(' ')}`,
    ),
    {
      id: `last-${id}`,
      on: 'process',
      break: `${write}
# Its own name for the program, and the same file each time: another one is a new version.
sudo sh -c 'cmp -s "$1" "$2" || cp "$1" "$2"' - "$(readlink -f "$(command -v ${bin})")" /opt/failure-lab/flab-last-${id}
sudo tee /etc/supervisor/conf.d/flab-last-${id}.conf >/dev/null <<'CONF'
[program:flab-last-${id}]
command=/opt/failure-lab/flab-last-${id} ${host}
autorestart=true
startsecs=1
startretries=1000
CONF
sudo supervisorctl update flab-last-${id} >/dev/null`,
      mend: `sudo rm -f /etc/supervisor/conf.d/flab-last-${id}.conf; sudo supervisorctl update flab-last-${id} >/dev/null 2>&1; true`,
      subject: `process:{host}/flab-last-${id}`,
      ...expect,
    },
  ].map((r) => ({ ...r, group: 'last' }));
}

export const ROWS = [
  ...Object.entries(LAST).flatMap(([id, x]) => lastRows(id, x)),

  // ---- Kubernetes: what the kubelet, the scheduler and admission say ----
  kube('secret-missing', named('config_missing'), {
    env: [{ name: 'A', valueFrom: { secretKeyRef: { name: 'nosecret', key: 'a' } } }],
  }),
  kube('key-missing', named('config_missing'), {
    env: [{ name: 'A', valueFrom: { secretKeyRef: { name: 'present', key: 'nokey' } } }],
  }),
  kube('configmap-missing', named('config_missing'), mounts({ configMap: { name: 'nocm' } })),
  kube('account-missing', named('config_missing'), { pod: { serviceAccountName: 'nosuch' } }),
  kube(
    'secret-late',
    // Until it comes, 15 seconds later, the Secret is what is missing: judged once the pod runs.
    { ...never('config_missing'), neverAfter: 90 },
    { env: [{ name: 'A', valueFrom: { secretKeyRef: { name: 'late', key: 'a' } } }] },
    {
      after: `(sleep 15; kubectl -n ${NS} create secret generic late --from-literal=a=b >/dev/null) &`,
    },
  ),
  kube('command-missing', named('start_command'), { command: ['/app/missing'] }),
  kube('command-denied', named('start_command'), { command: ['/etc/passwd'] }),
  kube(
    'shell-127',
    { ...named('crash_exit'), never: ['start_command'] },
    {
      command: ['sh', '-c', 'nosuchcommand'],
    },
  ),
  kube('root-refused', named('start_identity'), {
    pod: { securityContext: { runAsNonRoot: true } },
  }),
  kube(
    'class-missing',
    named('volume_pending'),
    mounts({ persistentVolumeClaim: { claimName: 'class-missing' } }),
    { extra: [claim('class-missing', 'nosuchclass')] },
  ),
  kube(
    'volume-none',
    named('volume_pending'),
    mounts({ persistentVolumeClaim: { claimName: 'volume-none' } }),
    { extra: [claim('volume-none', '')] },
  ),
  kube(
    'claim-missing',
    named('volume_pending'),
    mounts({ persistentVolumeClaim: { claimName: 'nosuch' } }),
  ),
  kube(
    'path-missing',
    named('volume_mount'),
    mounts({ hostPath: { path: '/nosuch', type: 'Directory' } }),
  ),
  kube('nfs-refused', named('volume_mount'), mounts({ nfs: { server: '127.0.0.1', path: '/x' } })),
  kube('liveness-refused', named('liveness_killed'), probe('liveness', http('/healthz'))),
  kube('liveness-404', named('liveness_killed'), { ...serve, ...probe('liveness', http('/no')) }),
  kube('startup-refused', named('start_timeout'), probe('startup', http('/'))),
  kube('readiness-404', named('readiness_failing'), {
    ...serve,
    ...probe('readiness', http('/ready')),
  }),
  // Ready only after 40 s: it starts, nothing is wrong with it.
  kube('ready-late', never('readiness_failing', 'liveness_killed'), {
    command: ['sh', '-c', 'sleep 40; exec httpd -f -p 8080 -h /'],
    ...probe('readiness', http('/bin/sh'), { failureThreshold: 30 }),
  }),
  // It ends by itself, faster than its probe could kill it.
  kube('exits-and-unhealthy', never('liveness_killed', 'readiness_failing'), {
    ...dies('exit 3', 4),
    ...probe('liveness', http('/'), { failureThreshold: 10 }),
  }),
  kube('segv', named('signal_crash'), dies('kill -SEGV $$$$')),
  kube('abrt', named('signal_crash'), dies('kill -ABRT $$$$')),
  kube('killed', never('signal_crash', 'oom_limit'), dies('kill -KILL $$$$')),
  kube(
    'quota-used',
    named('quota_exceeded'),
    { resources: { requests: { cpu: '2', memory: '32Mi' } } },
    { ns: `${NS}-quota` },
  ),
  kube('quota-unset', named('quota_exceeded'), {}, { ns: `${NS}-quota` }),
  kube(
    'range-over',
    named('quota_exceeded'),
    { resources: { limits: { memory: '1Gi', cpu: '1' } } },
    { ns: `${NS}-range` },
  ),
  kube(
    'level-refused',
    named('admission_denied'),
    { securityContext: { privileged: true } },
    { ns: `${NS}-psa` },
  ),
  kube('webhook-refused', named('admission_denied'), {}, { ns: `${NS}-hook` }),
  kube('webhook-down', named('admission_denied'), {}, { ns: `${NS}-hookdown` }),
  kube('policy-refused', named('admission_denied'), {}, { ns: `${NS}-policy` }),
  kube('storage-limit', named('volume_full'), {
    command: ['sh', '-c', 'dd if=/dev/zero of=/big bs=1M count=20; sleep 1000'],
    resources: { limits: { 'ephemeral-storage': '5Mi' } },
  }),
  kube(
    'claim-full',
    named('volume_full'),
    {
      ...mounts({ persistentVolumeClaim: { claimName: 'claim-full' } }),
      command: ['sh', '-c', 'dd if=/dev/zero of=/data/f bs=1M count=100 || { sleep 20; exit 1; }'],
    },
    { extra: [localVolume, claim('claim-full', 'flab-local')] },
  ),

  // ---- systemd ----
  unit('nocmd', named('start_command'), service('ExecStart=/opt/failure-lab/missing')),
  unit('noexec', named('start_command'), service('ExecStart=/opt/failure-lab/noexec.sh'), {
    before: `printf '#!/bin/sh\\nsleep 300\\n' | sudo tee /opt/failure-lab/noexec.sh >/dev/null; sudo chmod 644 /opt/failure-lab/noexec.sh`,
  }),
  unit('foreign', named('start_command'), service('ExecStart=/opt/failure-lab/foreign'), {
    before: FOREIGN,
  }),
  unit('nointerp', named('start_command'), service('ExecStart=/opt/failure-lab/nointerp.py'), {
    before: `printf '#!/opt/failure-lab/python9\\n' | sudo tee /opt/failure-lab/nointerp.py >/dev/null; sudo chmod 755 /opt/failure-lab/nointerp.py`,
  }),
  unit('nouser', named('start_identity'), service('User=nosuchuser\nExecStart=/bin/sleep 300')),
  unit('nogroup', named('start_identity'), service('Group=nosuchgroup\nExecStart=/bin/sleep 300')),
  unit(
    'nodir',
    named('start_identity'),
    service('WorkingDirectory=/opt/failure-lab/nodir\nExecStart=/bin/sleep 300'),
  ),
  unit(
    'noenv',
    named('config_missing'),
    service('EnvironmentFile=/etc/failure-lab/app.env\nExecStart=/bin/sleep 300'),
  ),
  unit(
    'slowstart',
    named('start_timeout'),
    service('Type=notify\nTimeoutStartSec=8\nExecStart=/bin/sleep 300'),
  ),
  unit(
    'watchdog',
    named('liveness_killed'),
    service(
      'Type=notify\nNotifyAccess=all\nWatchdogSec=4\nExecStart=/bin/sh -c "systemd-notify --ready; sleep 300"',
    ),
  ),
  unit('segv', named('signal_crash'), service('ExecStart=/bin/sh -c "sleep 2; kill -SEGV $$$$"')),
  unit(
    'segvloop',
    named('signal_crash'),
    service('Restart=always\nRestartSec=5\nExecStart=/bin/sh -c "sleep 2; kill -SEGV $$$$"'),
  ),
  {
    ...unit(
      'mount',
      named('volume_mount'),
      service('ExecStart=/bin/sleep 300', 'RequiresMountsFor=/mnt/flab-none'),
      {
        after: `sudo touch /opt/failure-lab/nodisk; printf '[Mount]\\nWhat=/opt/failure-lab/nodisk\\nType=ext4\\nWhere=/mnt/flab-none\\n' | sudo tee "/etc/systemd/system/$(systemd-escape -p --suffix=mount /mnt/flab-none)" >/dev/null`,
      },
    ),
    subject: 'service:{host}/mnt-flab\\x2dnone.mount',
  },
  // A program's own 203 and 127, a kill by hand, a pre-start step, a file it may do without.
  unit('own203', never('start_command'), service('ExecStart=/bin/sh -c "sleep 1; exit 203"')),
  unit(
    'killed',
    never('signal_crash', 'oom_limit'),
    service('ExecStart=/bin/sh -c "sleep 2; kill -KILL $$$$"'),
  ),
  unit(
    'startpre',
    never('start_command', 'start_timeout'),
    service('ExecStartPre=/bin/false\nExecStart=/bin/sleep 300'),
  ),
  unit(
    'optionalenv',
    never('config_missing'),
    service('EnvironmentFile=-/etc/failure-lab/app.env\nExecStart=/bin/sh -c "sleep 1; exit 3"'),
  ),

  // ---- programs with no unit of their own ----
  program('psegv', named('signal_crash'), 'sleep 4; kill -SEGV $$'),
  program('pexit', { ...named('crash_exit'), never: ['signal_crash'] }, 'sleep 4; exit 3'),

  // ---- Docker ----
  container('nocmd', named('start_command'), 'busybox:1.37 /app/missing'),
  container('noexec', named('start_command'), 'busybox:1.37 /etc/passwd'),
  container('nouser', named('start_identity'), '--user nosuch busybox:1.37 sleep 300'),
  container(
    'segv',
    named('signal_crash'),
    `--restart always busybox:1.37 sh -c "sh -c 'sleep 5; kill -SEGV \\$\\$'; exit \\$?"`,
  ),
  container(
    'unhealthy',
    named('readiness_failing'),
    '--health-cmd "wget -q -O /dev/null http://127.0.0.1:81/" --health-interval 5s --health-retries 2 busybox:1.37 sleep 3000',
  ),
  container(
    'exits',
    never('start_command', 'signal_crash'),
    `--restart always busybox:1.37 sh -c "sleep 5; exit 3"`,
  ),
  {
    ...container('created', never('start_command'), ''),
    break:
      'docker rm -f flab-created >/dev/null 2>&1; docker create --name flab-created busybox:1.37 /app/missing >/dev/null',
  },

  // ---- what needs a normal quarter of an hour first: `warm`, later `run load` ----
  kubeLoad('surge', named('traffic_surge'), api('surge', cpu('200m')), more('surge')),
  kubeLoad('surge-calm', never('traffic_surge'), api('surge-calm'), more('surge-calm', 5)),
  kubeLoad(
    'most-pods',
    named('hpa_at_max'),
    api('most-pods', cpu('100m'), [autoscaler('most-pods')]),
    more('most-pods', 20),
  ),
  kubeLoad(
    'most-pods-calm',
    never('hpa_at_max'),
    api('most-pods-calm', { requests: { cpu: '5m' } }, [autoscaler('most-pods-calm')]),
    'true',
  ),
  loadRow(
    'dns-down',
    'kubernetes',
    named('dns_failing'),
    json(...kubeLookers),
    'kubectl -n kube-system scale deploy coredns --replicas 0 >/dev/null',
    `kubectl -n kube-system scale deploy coredns --replicas 2 >/dev/null; kubectl -n ${LOAD} delete deploy looker-a looker-b looker-c --ignore-not-found --wait=false >/dev/null`,
    `workload:${LOAD}/looker-a`,
  ),
  loadRow(
    'loss',
    'kubernetes',
    named('packet_loss', 'possible'),
    json(kubeService('sink', 9000), deployment('sink', { ns: LOAD, command: SINK })) +
      `\nip=$(kubectl -n ${LOAD} get svc sink -o jsonpath='{.spec.clusterIP}')\n` +
      json(deployment('sender', { ns: LOAD, command: SEND('IP') }))
        .replace("<<'JSON'", '<<JSON')
        .replace('nc -w 20 IP', 'nc -w 20 $ip'),
    `pod=$(kubectl -n ${LOAD} get pod -l app=sender -o jsonpath='{.items[0].metadata.uid}' | tr - _)
pid=$(pgrep -f 'nc -w 20|count=60; do|while true; do dd' | while read p; do grep -q "$pod" /proc/$p/cgroup 2>/dev/null && echo $p; done | head -1)
${loss('$pid')}`,
    `kubectl -n ${LOAD} delete deploy,svc sink sender --ignore-not-found --wait=false >/dev/null 2>&1; true`,
    `workload:${LOAD}/sender`,
  ),
  loadRow(
    'surge',
    'service',
    named('traffic_surge'),
    `${PY}
sudo systemctl reset-failed flab-surge.service 2>/dev/null
sudo systemd-run --quiet --unit flab-surge.service -p CPUQuota=20% python3 /opt/failure-lab/work.py 18081
${callers('surge', 18081, 1)}`,
    callers('surge', 18081, 16),
    `${noCallers('surge')}; sudo systemctl stop flab-surge.service 2>/dev/null; true`,
    'service:{host}/flab-surge.service',
  ),
  loadRow(
    'dns-down',
    'service',
    named('dns_failing'),
    `${PY}
${DNSD}
for x in a b c; do sudo cp /opt/failure-lab/look.py /opt/failure-lab/look-$x.py; sudo systemd-run --quiet --collect --unit flab-look-$x.service python3 /opt/failure-lab/look-$x.py; done`,
    NODNS,
    `for x in a b c; do sudo systemctl stop flab-look-$x.service 2>/dev/null; done; docker rm -f flab-dnsd >/dev/null 2>&1; true`,
    'service:{host}/flab-look-a.service',
  ),
  // In a cgroup of its own: the agent counts lookups by cgroup, so programs that share one (under
  // pm2, in one login session) have theirs on the unit, if there is one.
  loadRow(
    'dns-down',
    'process',
    named('dns_failing'),
    `${PY}
${DNSD}
sudo cp "$(readlink -f "$(command -v python3)")" /opt/failure-lab/flab-pdns
sudo systemd-run --quiet --scope --unit flab-pdns /opt/failure-lab/flab-pdns /opt/failure-lab/look.py >/dev/null 2>&1 </dev/null &`,
    NODNS,
    'sudo systemctl stop flab-pdns.scope 2>/dev/null; true',
    'process:{host}/flab-pdns',
  ),
  loadRow(
    'surge',
    'container',
    named('traffic_surge'),
    `${DNSD}
docker rm -f flab-surge flab-surge-callers >/dev/null 2>&1
docker run -d --name flab-surge --network flab --cpus 0.2 busybox:1.37 sh -c '${COUNT.replaceAll("'", "'\\''")}' >/dev/null
docker run -d --name flab-surge-callers --network flab busybox:1.37 sh -c 'while true; do wget -q -T 20 -O /dev/null http://flab-surge:8080/cgi-bin/work; sleep 1; done' >/dev/null`,
    `docker exec -d flab-surge-callers sh -c 'for i in $(seq 14); do (while true; do wget -q -T 20 -O /dev/null http://flab-surge:8080/cgi-bin/work; sleep 1; done) & done; wait'`,
    'docker rm -f flab-surge flab-surge-callers >/dev/null 2>&1; true',
    'container:{host}/flab-surge',
  ),
  loadRow(
    'dns-down',
    'container',
    named('dns_failing'),
    `${DNSD}
for x in a b c; do docker rm -f flab-dns-$x >/dev/null 2>&1; docker run -d --name flab-dns-$x --network flab busybox:1.37 sh -c 'while true; do nslookup -type=a db.example.internal 172.31.77.53 >/dev/null 2>&1; sleep 2; done' >/dev/null; done`,
    NODNS,
    'docker rm -f flab-dns-a flab-dns-b flab-dns-c >/dev/null 2>&1; true',
    'container:{host}/flab-dns-a',
  ),
  loadRow(
    'loss',
    'container',
    named('packet_loss', 'possible'),
    `${DNSD}
docker rm -f flab-sink flab-sender >/dev/null 2>&1
docker run -d --name flab-sink --network flab busybox:1.37 sh -c '${SINK[2]}' >/dev/null
docker run -d --name flab-sender --network flab busybox:1.37 sh -c '${SEND('flab-sink')[2]}' >/dev/null`,
    loss('$(docker inspect -f "{{.State.Pid}}" flab-sender)'),
    'docker rm -f flab-sink flab-sender >/dev/null 2>&1; true',
    'container:{host}/flab-sender',
  ),

  // ---- the machine under it (ADR-339) ----
  ...MACHINE_ROWS,
];
