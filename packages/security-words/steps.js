// SPDX-License-Identifier: AGPL-3.0-only
// "How to fix it": the steps of one finding, each a sentence and, where a command does it, the
// command. Every command here was run in the lab against what it fixes, and the agent then saw
// the change (deploy/test/failures/security-rows.mjs runs them from this file). A name goes into
// a command only as names.js allows; otherwise the step stays words.
import {
  isPlain,
  portOf,
  quoted,
  quotedAddress,
  quotedAll,
  quotedImage,
  quotedPath,
  quotedPattern,
} from './names.js';

/** The word for a machine of a side, as a phrase. */
const MACHINE = { servers: { key: 'machine.servers' }, kubernetes: { key: 'machine.kubernetes' } };

/** Stands for the servers a step is for: rows.js fills it in once equal steps are put together. */
export const NODES = { nodes: true };

const step = (key, values, cmd, where) => ({
  text: values ? { key: `step.${key}`, values } : { key: `step.${key}` },
  ...(cmd ? { cmd, where: where ?? 'here' } : {}),
});
const kubectl = (key, values, cmd) => step(key, values, cmd, 'kubectl');

const APT = new Set(['ubuntu', 'debian', 'raspbian', 'linuxmint', 'pop']);
const DNF = new Set([
  'rhel',
  'rocky',
  'almalinux',
  'centos',
  'centos-stream',
  'fedora',
  'ol',
  'amzn',
]);
const manager = (os) => (APT.has(os) ? 'apt' : DNF.has(os) ? 'dnf' : '');
const sshUnit = (os) => (manager(os) === 'apt' ? 'ssh' : 'sshd');

/** Workloads whose pods a patch of their template changes. */
const PATCHED = { Deployment: 'deployment', StatefulSet: 'statefulset', DaemonSet: 'daemonset' };

/** `kubectl patch` of a workload's pods; null for other kinds and names that may not stand there. */
function patchPods(f, spec) {
  const kind = PATCHED[f.kind];
  if (!kind || !isPlain(f.namespace) || !isPlain(f.name)) return null;
  const patch = JSON.stringify({ spec: { template: { spec } } });
  return `kubectl -n ${quoted(f.namespace)} patch ${kind} ${quoted(f.name)} -p '${patch}'`;
}

const publishLocal = (f, key = 'publish_local') =>
  step(key, { port: f.port, inside: f.inside ?? f.port });
const others = (f) => step('others', { port: f.port });

/**
 * A port of a cluster's node itself: the agent there sees the port and what answers on it, not
 * the pod or program that holds it. So the steps begin with finding that out.
 */
const onNode = (f, side) => side === 'kubernetes' && !f.namespace;
const nodeWho = (f) =>
  step('node_who', null, portOf(f.port) && `sudo ss -ltnp 'sport = :${f.port}'`);
/** `node_who` first where only the node is known, then the thing's own steps. */
const whoThen = (f, side, ...steps) => (onNode(f, side) ? [nodeWho(f), ...steps] : steps);
/** A database that shouldn't face the network at all, on a node. */
const nodeOnly = (f) => [nodeWho(f), step('node_only'), others(f)];

const redisCli = (name) =>
  /^valkey/.test(name ?? '') ? 'valkey-cli' : /^keydb/.test(name ?? '') ? 'keydb-cli' : 'redis-cli';

const clusterIp = (f) =>
  quoted(f.namespace) && quoted(f.name)
    ? `kubectl -n ${quoted(f.namespace)} patch service ${quoted(f.name)} -p '{"spec":{"type":"ClusterIP"}}'`
    : null;

/** How a way into the cluster is closed, by its kind. */
function closeDoor(f) {
  switch (f.type) {
    case 'LoadBalancer':
    case 'NodePort':
      return [kubectl('service_cluster_ip', null, clusterIp(f)), step('service_source')];
    case 'HostPort':
      return [step('host_port')];
    case 'ExternalIP':
      return [step('external_ip')];
    default:
      return [step('ingress_rule')];
  }
}

/**
 * A change in a container's Compose file, and the command that makes Compose do it. Only where
 * whoever asks knows the container's service in that file (`service`); else in words alone.
 */
function compose(f, what, values = null) {
  const service = quoted(f.service);
  return service
    ? step(`${what}_service`, values, `sudo docker compose up -d ${service}`, 'compose')
    : step(`${what}_compose`, values);
}

/** A restart of a machine: of a cluster's node after its pods moved away. */
function restart(side, f, update, cmd) {
  if (side === 'servers') return [step(update, { names: NODES }, cmd)];
  const node = quoted(f.node);
  return [
    kubectl(
      'kernel_drain',
      null,
      node && `kubectl drain ${node} --ignore-daemonsets --delete-emptydir-data`,
    ),
    step(update === 'restart' ? 'restart_node' : 'kernel_node', null, cmd),
    kubectl('uncordon', null, node && `kubectl uncordon ${node}`),
  ];
}

/** The logins of an account that sshd wrote down; words alone for a name that isn't plain. */
const loginLook = (f) =>
  step(
    'login_look',
    { user: f.user },
    isPlain(f.user) &&
      `sudo journalctl -q -t sshd -t sshd-session --since -2d -g 'for ${f.user} from'`,
  );
/** The home's file of keys, for a command. */
const keysOf = (user, file = 'authorized_keys') =>
  `"$(getent passwd ${quoted(user)} | cut -d: -f6)/.ssh/${file}"`;
/** What takes a stolen way in away. */
const wayOut = (f) => {
  if (f.way === 'password') return step('password_new', { user: f.user });
  if (f.way === 'key' && f.key)
    return step(
      'key_stolen',
      { user: f.user, print: f.key },
      isPlain(f.user) && `sudo ssh-keygen -lf ${keysOf(f.user)}`,
    );
  return step('way_stolen', { user: f.user });
};
const leftBehind = (side) => step('left_behind', { machine: MACHINE[side] });

/**
 * Closes a port of the machine at once. On a node the rule stands before the cluster's own ones,
 * which let every pod in first (seen with k3s), and is for the node's own addresses only: a pod
 * that runs a Docker of its own keeps working.
 */
function closeNow(port, side) {
  const rule =
    side === 'kubernetes'
      ? `-t raw -I PREROUTING -p tcp --dport ${port} -m addrtype --dst-type LOCAL -j DROP`
      : `-I INPUT -p tcp --dport ${port} -j DROP`;
  return `sudo iptables ${rule} && sudo ip6tables ${rule}`;
}

// ---------------------------------------------------------------- a program that isn't yours

/** Kills what `list` prints as /proc/<number>/exe; the page never shows a process's number. */
const endAll = (list) => `${list} | cut -d/ -f3 | xargs -r sudo kill -9`;
const running = (...patterns) =>
  `sudo find /proc -maxdepth 2 -name exe \\( ${patterns.join(' -o ')} \\)`;
/** The same among one container's programs: a file of that name may run in another one too. */
const runningIn =
  (box) =>
  (...patterns) =>
    `sudo docker top ${box} -eo pid | xargs -I% sudo find /proc/%/exe \\( ${patterns.join(' -o ')} \\) 2>/dev/null`;
/** Folders of the system: what runs from there is often shared (perl, sh), so not by its file. */
const SHARED = /^\/(usr\/(local\/)?)?(s?bin|lib(exec|32|64|x32)?)\//;

/** What ends every run of a program in its place, by its file; null when words have to do. */
function endProgram(f) {
  const box = f.kind === 'container' && quoted(f.name);
  if (box === null) return null;
  const list = box ? runningIn(box) : running;
  // Copies of a container runtime are in memory for a moment only.
  if (!f.path) return endAll(list("-lname '/memfd:*' ! -lname '/memfd:runc*'"));
  const file = SHARED.test(f.path) ? null : quotedPattern(f.path);
  return file && endAll(list(`-lname ${file}`, `-lname ${file.slice(0, -1)} (deleted)'`));
}

/** Programs that call themselves one of the kernel's threads, which are all the children of 2. */
const FALSE_NAMES =
  "ps -eo pid=,ppid=,comm=,args= | awk '$1 != 2 && $2 != 2 && /(\\[| )(kworker|ksoftirqd|kswapd|kthreadd|migration|rcu_|jbd2|kauditd|khugepaged)/'";

const FALSE_STOP = `${FALSE_NAMES} | awk '{print $1}' | xargs -r sudo kill -9`;
const restartBox = (f) => quoted(f.name) && `sudo docker restart ${quoted(f.name)}`;

const inPod = (f) => f.namespace !== undefined;
/** `kubectl -n ns` with the pod's name; null when one of them may not stand in a command. */
const podOf = (f) =>
  isPlain(f.namespace) && isPlain(f.pod)
    ? { on: `kubectl -n ${quoted(f.namespace)}`, pod: quoted(f.pod) }
    : null;

/** What shows the program, or the pod or container it is in. */
function programLook(f) {
  if (inPod(f)) {
    const p = podOf(f);
    return kubectl('program_pod', null, p && `${p.on} get pod ${p.pod} -o wide`);
  }
  if (f.kind === 'container') {
    const name = quoted(f.name);
    return step('program_container', null, name && `sudo docker top ${name}`);
  }
  if (f.gone) {
    const file = quotedPattern(f.path);
    const its =
      file && `sudo find /proc -maxdepth 2 -name exe -lname ${file.slice(0, -1)} (deleted)'`;
    return step(
      'program_gone',
      null,
      its && `${its} | cut -d/ -f3 | paste -sd, - | xargs -r ps -o user,lstart,args -p`,
    );
  }
  const file = quotedPath(f.path);
  return step('program_file', null, file && `sudo ls -l --time-style=full-iso ${file}`);
}

/** Saves a pod's log and deletes the pod; what it belongs to starts another one from its image. */
const podOut = (key, f) => {
  const p = podOf(f);
  return kubectl(
    key,
    null,
    p && `${p.on} logs ${p.pod} --all-containers > '${f.pod}.log' && ${p.on} delete pod ${p.pod}`,
  );
};

/** What stops it. In a pod that is a new pod; anywhere else the program alone. */
function programStop(f) {
  if (inPod(f)) return podOut('program_stop_pod', f);
  const cmd = endProgram(f);
  if (cmd) return step(f.path ? 'program_stop' : 'program_stop_memory', null, cmd);
  const name = f.kind === 'container' && quoted(f.name);
  return name
    ? step('program_stop_container', null, `sudo docker restart ${name}`)
    : step('program_stop_words', { path: f.path });
}

/** Ends a shell by the connection it is tied to. */
function shellEnd(f) {
  if (inPod(f)) return podOut('program_stop_pod', f);
  const name = f.kind === 'container' && quoted(f.name);
  if (f.kind === 'container')
    return step('program_stop_container', null, name && `sudo docker restart ${name}`);
  const addr = quotedAddress(f.tied?.addr);
  return step(
    'shell_end',
    { addr: f.tied?.addr ?? '' },
    addr &&
      `sudo ss -Htnp dst ${addr} | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u | xargs -r sudo kill -9`,
  );
}

/** What an application wrote in the minutes around a moment. */
function appLog(f) {
  const at = Date.parse(f.at ?? f.since ?? '');
  const time = (minutes) => new Date(at + minutes * 60_000).toISOString().slice(0, 19);
  const name = quoted(f.name);
  const known = Number.isFinite(at);
  if (inPod(f)) {
    const p = podOf(f);
    return kubectl(
      'app_log',
      { name: f.name },
      p && known && `${p.on} logs ${p.pod} --all-containers --since-time='${time(-5)}Z'`,
    );
  }
  const cmds = {
    service: `sudo journalctl -u ${name} --since '${known ? time(-5).replace('T', ' ') : ''} UTC'`,
    container: `sudo docker logs --since '${known ? time(-5) : ''}Z' ${name}`,
  };
  return step('app_log', { name: f.name ?? '' }, name && known && cmds[f.kind]);
}

/** Freezes a container: what is in it stands still, and the traces stay. */
const freeze = (key, f) => {
  const name = quoted(f.name);
  return step(key, null, name && `sudo docker pause ${name}`);
};

/** The steps of a program nobody knows: look, stop, and after a break-in more than that. */
const strange = (f, side, level) => [
  programLook(f),
  programStop(f),
  ...(level === 'break-in' ? [leftBehind(side)] : []),
];

/**
 * The three steps after "No, it isn't ours" on the Egress page (ADR-367): what it says, what
 * stops it, and the keys it could read. `f` is the source: a container, a Compose service, a
 * service, a process group, a workload or the one-offs of an image, by the names the agent sent.
 */
export function strangerSteps(f) {
  const words = (key) => step(`stranger_${key}`);
  // One-offs of an image: each run is gone when somebody looks, so what starts them counts.
  if (f.kind === 'image') {
    const image = quotedImage(f.name);
    const ns = f.namespace && quoted(f.namespace);
    return f.namespace
      ? [
          kubectl('stranger_runs', null, ns && `kubectl -n ${ns} get jobs,pods -o wide`),
          words('starter'),
          words('keys'),
        ]
      : [
          // Kept ones and removed ones. Not by `ancestor=`: without a tag that is only `:latest`.
          step(
            'stranger_runs',
            null,
            image &&
              `(sudo docker ps -a; sudo docker events --since 24h --until 0s --filter event=start) | grep -F ${image}`,
          ),
          step(
            'stranger_starter',
            null,
            image && `sudo grep -rlsF ${image} /etc/cron* /var/spool/cron /etc/systemd/system`,
          ),
          words('keys'),
        ];
  }
  const name = quoted(f.name);
  if (f.kind === 'container')
    return [
      step('stranger_log', null, name && `sudo docker logs --tail 50 ${name}`),
      step('stranger_freeze', null, name && `sudo docker pause ${name}`),
      step('stranger_keys', null, name && `sudo docker inspect ${name}`),
    ];
  if (f.kind === 'compose') {
    const on = name && quoted(f.project) && `sudo docker compose -p ${quoted(f.project)}`;
    return [
      step('stranger_log', null, on && `${on} logs --tail 50 ${name}`),
      step('stranger_freeze', null, on && `${on} pause ${name}`),
      step('stranger_keys', null, on && `${on} ps -q ${name} | xargs -r sudo docker inspect`),
    ];
  }
  if (f.kind === 'service')
    return [
      step('stranger_log', null, name && `sudo journalctl -u ${name} -n 50`),
      step('stranger_stop', null, name && `sudo systemctl stop ${name}`),
      step('stranger_keys', null, name && `systemctl cat ${name}`),
    ];
  // A group's name is made from a program, a script or a class, so it finds the processes and
  // never ends one by itself.
  if (f.kind === 'group')
    return [
      step('stranger_who', null, name && `ps -eo pid,user,lstart,args | grep -F ${name}`),
      words('freeze_group'),
      words('keys'),
    ];
  const kind = KINDS[f.workloadKind];
  const ns = quoted(f.namespace);
  const can = kind && ns && isPlain(f.name);
  const on = can && `kubectl -n ${ns}`;
  const it = can && `'${kind}/${f.name}'`;
  const cron = kind === 'cronjob';
  const keys = kubectl('stranger_keys', null, can && `${on} describe ${it}`);
  // A pod without a controller can only be deleted, and then nothing says any more what it read.
  if (kind === 'pod')
    return [
      kubectl('stranger_log', null, can && `${on} logs ${it} --all-containers --tail=50`),
      keys,
      kubectl('stranger_stop', null, can && `${on} delete ${it}`),
    ];
  const stop = {
    deployment: `${on} scale ${it} --replicas=0`,
    statefulset: `${on} scale ${it} --replicas=0`,
    daemonset: `${on} patch ${it} -p '{"spec":{"template":{"spec":{"nodeSelector":{"stopped":"yes"}}}}}'`,
    job: `${on} patch ${it} -p '{"spec":{"suspend":true}}'`,
    cronjob: `${on} patch ${it} -p '{"spec":{"suspend":true}}'`,
  }[kind];
  return [
    cron
      ? kubectl('stranger_runs', null, can && `${on} get jobs,pods`)
      : kubectl('stranger_log', null, can && `${on} logs ${it} --all-containers --tail=50`),
    kubectl(cron ? 'stranger_suspend' : 'stranger_stop', null, can && stop),
    keys,
  ];
}

/** What Egress shows of it. */
const onEgress = () => [step('net_look'), step('net_expected')];

const FIXES = {
  run_from_tmp: strange,
  run_deleted: strange,
  run_memory_only: (f, side, level) => strange(f, side, level).slice(inPod(f) ? 0 : 1),
  mining: strange,
  mining_pool: strange,
  attacking_others: strange,
  tor: strange,
  exec_not_in_image: (f, side, level) => [
    programLook(f),
    programStop(f),
    ...(level === 'break-in' ? [leftBehind(side)] : [step('program_image')]),
  ],
  fake_kernel_name: (f, side) => [
    ...(inPod(f)
      ? [programLook(f), programStop(f)]
      : [step('fake_look', null, FALSE_NAMES), step('fake_stop', null, FALSE_STOP)]),
    leftBehind(side),
  ],
  process_hidden: (_f, side) => [
    step('hidden_look', null, "grep -E ' /proc/[0-9]+ ' /proc/mounts"),
    step('hidden_trust', { machine: MACHINE[side] }),
  ],
  server_shell: (f) => [appLog(f), step('app_hole')],
  reverse_shell: (f, side, level) => [
    shellEnd(f),
    ...(level === 'break-in' ? [step('app_hole_after'), leftBehind(side)] : []),
  ],
  container_shell(f, side) {
    if (!f.used) return [step(side === 'servers' ? 'shell_docker' : 'shell_kubectl')];
    const port = portOf(f.from?.port);
    return [
      step('door_now', { port: f.from?.port ?? 0 }, port && closeNow(port, side)),
      programStop(f),
      leftBehind(side),
    ];
  },
  scan_tool: (f) => [step('scan_who'), programStop(f)],
  secrets_read(f, side) {
    const key = ['shadow', 'ssh-key', 'cloud', 'kube', 'token'].includes(f.file) ? f.file : 'other';
    return [programLook(f), step(`read_${key.replace('-', '_')}`, { machine: MACHINE[side] })];
  },
  logs_wiped: () => FIXES.login_log_emptied(),
  raw_ip: onEgress,
  large_upload: onEgress,
  database_calls_out: onEgress,
  cloud_keys: () => [step('cloud_off')],
  container_escape: (f, side) => [
    ...(inPod(f) ? [podOut('program_stop_pod', f)] : [freeze('freeze', f)]),
    leftBehind(side),
  ],
  docker_api_open(f, side) {
    const port = portOf(f.port);
    if (f.used)
      return [
        freeze('freeze_theirs', f),
        step('door_now', { port: f.port }, port && closeNow(port, side)),
        leftBehind(side),
      ];
    return [
      step('docker_block', null, port && closeNow(port, side)),
      ...whoThen(f, side),
      step(
        'docker_settings',
        null,
        "sudo grep -rn 'tcp://' /etc/docker/daemon.json /etc/default/docker /etc/systemd/system/docker.service.d /lib/systemd/system/docker.service 2>/dev/null",
      ),
      step('docker_look', null, 'sudo docker ps -a'),
    ];
  },
  redis_open(f, side) {
    if (side === 'kubernetes') return whoThen(f, side, step('redis_container'));
    if (f.by === 'container') return [step('redis_container'), publishLocal(f)];
    const cli = redisCli(f.name);
    const at = portOf(f.port) && f.port !== 6379 ? ` -p ${f.port}` : '';
    return [
      step(
        'redis_password',
        null,
        `${cli}${at} CONFIG SET requirepass "your-new-password" && ${cli}${at} -a "your-new-password" CONFIG REWRITE`,
      ),
    ];
  },
  postgres_open(f, side) {
    const trust = f.login === 'none';
    if (side === 'kubernetes')
      return trust ? whoThen(f, side, step('postgres_trust_container')) : nodeOnly(f);
    if (f.by === 'container')
      return trust
        ? [step('postgres_trust_container'), publishLocal(f)]
        : [publishLocal(f), others(f)];
    const unit = /^postgresql(-\d+)?\.service$/.test(f.name ?? '')
      ? f.name.replace('.service', '')
      : 'postgresql';
    const local = step(
      'postgres_local',
      null,
      `sudo -u postgres psql -c "ALTER SYSTEM SET listen_addresses = 'localhost'" && sudo systemctl restart ${quoted(unit)}`,
    );
    return trust
      ? [
          step(
            'postgres_trust',
            null,
            `sudo -u postgres psql -c 'SHOW hba_file' -c "SELECT line_number, user_name, address FROM pg_hba_file_rules WHERE auth_method = 'trust'"`,
          ),
          local,
        ]
      : [local, others(f)];
  },
  mysql_open(f, side) {
    if (side === 'kubernetes') return nodeOnly(f);
    if (f.by === 'container') return [publishLocal(f), others(f)];
    return [
      step(
        'mysql_local',
        null,
        "sudo grep -rnE '^ *(bind.address|\\[mysqld)' /etc/my.cnf /etc/my.cnf.d /etc/mysql 2>/dev/null",
      ),
      others(f),
    ];
  },
  mongodb_open(f, side) {
    if (side === 'kubernetes') return whoThen(f, side, step('mongodb_container'));
    return f.by === 'container'
      ? [step('mongodb_container'), publishLocal(f)]
      : [step('mongodb_login'), others(f)];
  },
  kafka_es_open(f, side) {
    const login = step(f.what === 'kafka' ? 'kafka_login' : 'elasticsearch_login');
    if (side === 'kubernetes') return whoThen(f, side, login);
    return [login, f.by === 'container' ? publishLocal(f) : others(f)];
  },
  ssh_password(f) {
    if (f.some)
      return [
        step(
          'ssh_match',
          null,
          "sudo grep -rnA5 '^ *Match' /etc/ssh/sshd_config /etc/ssh/sshd_config.d 2>/dev/null",
        ),
      ];
    const reload = `sudo sshd -t && sudo systemctl reload ${sshUnit(f.os)}`;
    return f.include
      ? [
          step(
            'ssh_keys',
            null,
            `printf 'PasswordAuthentication no\\nKbdInteractiveAuthentication no\\n' | sudo tee /etc/ssh/sshd_config.d/00-keys-only.conf && ${reload}`,
          ),
        ]
      : [step('ssh_main', null, reload)];
  },
  ssh_root(f) {
    if (f.some) return FIXES.ssh_password(f);
    const reload = `sudo sshd -t && sudo systemctl reload ${sshUnit(f.os)}`;
    return f.include
      ? [
          step(
            'root_keys',
            null,
            `echo 'PermitRootLogin prohibit-password' | sudo tee /etc/ssh/sshd_config.d/00-root-keys-only.conf && ${reload}`,
          ),
        ]
      : [step('root_main', null, reload)];
  },
  admin_page_open(f, side) {
    if (onNode(f, side)) return nodeOnly(f);
    if (side === 'kubernetes') {
      const service = f.type !== 'Ingress' && f.type !== 'HostPort' && quoted(f.name);
      const ns = quoted(f.namespace);
      const forward =
        service &&
        ns &&
        portOf(f.port) &&
        `kubectl -n ${ns} port-forward 'service/${f.name}' 8080:${f.port}`;
      return [
        ...(f.type === 'LoadBalancer' || f.type === 'NodePort'
          ? [kubectl('admin_cluster', null, clusterIp(f))]
          : closeDoor(f)),
        ...(forward ? [kubectl('admin_forward', null, forward)] : []),
      ];
    }
    const host = quoted(f.node) ?? 'your-server';
    return [
      f.by === 'container' ? publishLocal(f, 'admin_container') : step('admin_service'),
      step(
        'admin_tunnel',
        { port: f.port },
        portOf(f.port) && `ssh -L ${f.port}:127.0.0.1:${f.port} ${host}`,
        'own',
      ),
    ];
  },
  kube_api_open: () => [step('kubelet')],
  service_db_public: (f) => closeDoor(f),
  port_new(f, side) {
    const port = portOf(f.port);
    if (f.by === 'container')
      return [step('port_who_container', null, port && `sudo docker ps --filter publish=${port}`)];
    if (side === 'kubernetes' && f.type) {
      const kind = f.type === 'Ingress' ? 'ingress' : f.type === 'HostPort' ? 'pods' : 'service';
      const ns = quoted(f.namespace);
      const name = quoted(f.name);
      const cmd =
        ns &&
        (kind === 'pods' || name) &&
        `kubectl -n ${ns} get ${kind}${kind === 'pods' ? '' : ` ${name}`} -o wide`;
      return [kubectl('port_who_cluster', null, cmd)];
    }
    return [step('port_who', null, port && `sudo ss -ltnp 'sport = :${port}'`)];
  },
  firewall_off(f) {
    const keep = (f.keep ?? []).filter(portOf);
    const closes = (f.closes ?? []).filter(portOf);
    const others = closes.slice(0, 5).join(', ');
    const docker = [
      ...(closes.length > 5
        ? [step('firewall_closes_many', { n: closes.length, ports: others })]
        : []),
      ...(closes.length > 0 && closes.length <= 5
        ? [step('firewall_closes', { n: closes.length, ports: others })]
        : []),
      ...(f.docker ? [step('firewall_docker')] : []),
    ];
    if (keep.length === 0) return [step('firewall_words'), ...docker];
    if (manager(f.os) === 'apt') {
      const allow = keep.map((n) => `sudo ufw allow ${n}/tcp`).join(' && ');
      return [
        f.tool === 'ufw'
          ? step('firewall_ufw', null, `${allow} && sudo ufw enable`)
          : step(
              'firewall_ufw_install',
              null,
              `sudo apt install ufw && ${allow} && sudo ufw enable`,
            ),
        ...docker,
      ];
    }
    if (manager(f.os) === 'dnf') {
      const allow = keep.map((n) => `--add-port=${n}/tcp`).join(' ');
      return [
        step(
          'firewall_firewalld',
          null,
          `sudo dnf install firewalld && sudo firewall-offline-cmd ${allow} && sudo systemctl enable --now firewalld`,
        ),
        ...docker,
      ];
    }
    return [step('firewall_words'), ...docker];
  },
  login_guessing: (f) => [...FIXES.ssh_password(f), step('guess_ban')],
  login_after_guessing: (f, side) => [loginLook(f), wayOut(f), leftBehind(side)],
  login_new_network: (f) => [loginLook(f), wayOut(f)],
  login_root: (f) => [loginLook(f), wayOut(f), step('root_own')],
  login_password_unusual: (f) => [loginLook(f), wayOut(f)],
  ssh_key_new(f) {
    const can = isPlain(f.user) && /^authorized_keys2?$/.test(f.file ?? '');
    const line = Number.isInteger(f.line) && f.line > 0 ? f.line : null;
    return [
      step(
        'key_look',
        { user: f.user, print: f.print },
        can && `sudo ssh-keygen -lf ${keysOf(f.user, f.file)}`,
      ),
      can && line
        ? step('key_off', { line }, `sudo sed -i '${line}s/^/# /' ${keysOf(f.user, f.file)}`)
        : step('key_off_words', { line: f.line }),
    ];
  },
  user_new(f) {
    const name = quoted(f.user);
    return [
      step('user_look', null, name && `id ${name}`),
      step('user_lock', null, name && `sudo usermod -s /usr/sbin/nologin -e 1 ${name}`),
    ];
  },
  user_admin(f) {
    const name = quoted(f.user);
    if (f.group === 'uid0')
      return [
        step('root_look', null, "awk -F: '$3 == 0' /etc/passwd"),
        step('root_out', null, name && `sudo userdel -f ${name}`),
      ];
    const group = quoted(f.group);
    return [
      step('user_look', null, name && `id ${name}`),
      step('group_out', { user: f.user }, name && group && `sudo gpasswd -d ${name} ${group}`),
    ];
  },
  cron_downloads(f, side) {
    if (side === 'kubernetes' && f.namespace) {
      const on = quoted(f.namespace) && quoted(f.name) && `kubectl -n ${quoted(f.namespace)}`;
      return [
        kubectl('job_look', null, on && `${on} get cronjob ${quoted(f.name)} -o yaml`),
        kubectl(
          'cronjob_off',
          null,
          on && `${on} patch cronjob ${quoted(f.name)} -p '{"spec":{"suspend":true}}'`,
        ),
        step('service_source'),
      ];
    }
    const [, dir, inside] = /^(\/etc\/cron\.[a-z]+)(?:\/(.+))?$/.exec(f.file ?? '') ?? [];
    if (dir) {
      const file = inside ?? f.name;
      const at = isPlain(file) && `'${dir}/${file}'`;
      return [
        step('job_look', null, at && `sudo cat ${at}`),
        step('job_out', null, at && `sudo mv ${at} '/root/${file}.cron'`),
      ];
    }
    if (f.file === '/etc/crontab')
      return [step('job_look', null, 'cat /etc/crontab'), step('job_line_etc')];
    return [step('job_look', null, 'sudo grep -rn . /var/spool/cron'), step('job_line')];
  },
  service_new(f) {
    const name = quoted(f.name);
    return [
      step('unit_look', null, name && `systemctl cat ${name}`),
      step('unit_off', null, name && `sudo systemctl disable --now ${name}`),
    ];
  },
  ld_preload: () => [
    step('preload_look', null, 'cat /etc/ld.so.preload'),
    step(
      'preload_off',
      null,
      'sudo mv /etc/ld.so.preload /root/ld.so.preload.found && sudo reboot',
    ),
  ],
  kernel_module_new(f) {
    const name = quoted(f.name);
    return [
      step('module_look', null, name && `modinfo ${name}`),
      step('module_off', null, name && `sudo modprobe -r ${name}`),
    ];
  },
  system_file_replaced(f, side) {
    const pm = manager(f.os);
    const name = quoted(f.package);
    const verify = { apt: 'dpkg -V', dnf: 'rpm -V' }[pm];
    const again = { apt: 'sudo apt install --reinstall', dnf: 'sudo dnf reinstall' }[pm];
    return [
      step('file_look', { package: f.package }, name && verify && `sudo ${verify} ${name}`),
      step('file_back', null, name && again && `${again} ${name}`),
      ...(f.before ? [] : [leftBehind(side)]),
    ];
  },
  sshd_config_changed: (f) => [
    step('ssh_files', null, 'sudo ls -lt /etc/ssh/sshd_config /etc/ssh/sshd_config.d'),
    step('ssh_back', null, `sudo sshd -t && sudo systemctl reload ${sshUnit(f.os)}`),
  ],
  sudoers_changed: () => [
    step('sudo_look', null, "sudo grep -rn '^[^#]' /etc/sudoers /etc/sudoers.d"),
    step('sudo_back'),
  ],
  login_log_emptied: () => [
    step('log_left', null, 'sudo journalctl -q -t sshd -t sshd-session -g Accepted | tail -n 50'),
    step('log_who'),
  ],
  security_service_stopped(f) {
    if (f.name === 'ufw')
      return [step('guard_ufw', null, 'sudo ufw show added && sudo ufw enable')];
    if (f.name === 'SELinux') return [step('guard_on', null, 'sudo setenforce 1')];
    const name = quoted(f.name);
    return [
      step('guard_look', null, name && `sudo systemctl status ${name}`),
      step('guard_on', null, name && `sudo systemctl enable --now ${name}`),
    ];
  },
  dns_changed: (_f, side) => [
    step('dns_look', null, 'grep -hs nameserver /etc/resolv.conf /run/systemd/resolve/resolv.conf'),
    step('dns_back', { machine: MACHINE[side] }),
  ],
  container_privileged(f, side) {
    if (side === 'servers') return [compose(f, 'privileged')];
    const containers = f.containers ?? [];
    const cmd =
      containers.length > 0 &&
      containers.every(isPlain) &&
      patchPods(f, {
        containers: containers.map((name) => ({ name, securityContext: { privileged: false } })),
      });
    return cmd ? [kubectl('privileged_cluster', null, cmd)] : [step('privileged_words')];
  },
  container_docker_socket: (f, side) => [
    side === 'servers' ? compose(f, 'socket') : step('socket_cluster'),
  ],
  container_host_disk(f, side) {
    const values = { folders: (f.folders ?? []).join(', ') };
    return [side === 'servers' ? compose(f, 'folders', values) : step('folders_cluster', values)];
  },
  container_root(f, side) {
    const [first, ...rest] = f.workloads ?? [];
    const more =
      rest.length > 0 ? [step('one_at_a_time', { names: rest.map((w) => w.name).join(', ') })] : [];
    if (side === 'servers') return [compose(f, 'root'), ...more];
    const cmd =
      first &&
      patchPods(
        { ...first, namespace: f.namespace },
        { securityContext: { runAsNonRoot: true, runAsUser: 1000 } },
      );
    return [cmd ? kubectl('root_cluster', null, cmd) : step('root_cluster_words'), ...more];
  },
  cluster_admin_new(f) {
    const ns = f.namespace ? quoted(f.namespace) : '';
    const name = quoted(f.binding);
    const on = f.namespace ? `-n ${ns} ` : '';
    const kind = f.namespace ? 'rolebinding' : 'clusterrolebinding';
    const can = name && ns !== null;
    return [
      kubectl(
        'admin_look',
        null,
        can
          ? `kubectl ${on}get ${kind} ${name} -o yaml`
          : 'kubectl get clusterrolebindings -o wide',
      ),
      kubectl(
        f.anyone ? 'admin_anyone' : 'admin_delete',
        null,
        can && `kubectl ${on}delete ${kind} ${name}`,
      ),
    ];
  },
  image_unknown_source(f, side) {
    const name = quoted(f.name);
    if (side === 'servers')
      return [
        step('image_look', null, name && `sudo docker ps -a --no-trunc --filter name=${name}`),
        step('image_stop', null, name && `sudo docker stop ${name}`),
      ];
    const kind = { ...PATCHED, CronJob: 'cronjob', Job: 'job', Pod: 'pod' }[f.kind];
    const ns = quoted(f.namespace);
    const can = kind && ns && name;
    const scales = can && (kind === 'deployment' || kind === 'statefulset');
    return [
      kubectl('image_look', null, can && `kubectl -n ${ns} get ${kind} ${name} -o wide`),
      // Two commands: one that never started has no log, and has to be stopped all the same.
      ...(scales
        ? [
            kubectl(
              'image_log',
              null,
              `kubectl -n ${ns} logs '${kind}/${f.name}' > '${f.name}.log'`,
            ),
            kubectl('image_scale', null, `kubectl -n ${ns} scale ${kind} ${name} --replicas=0`),
          ]
        : []),
    ];
  },
  pod_host_network: (f, side) => [
    side === 'servers' ? compose(f, 'network') : step('network_cluster'),
  ],
  kernel_exploited(f, side) {
    const pm = manager(f.os);
    const cmd =
      pm === 'apt'
        ? 'sudo apt update && sudo apt upgrade && sudo reboot'
        : pm === 'dnf'
          ? "sudo dnf upgrade 'kernel*' && sudo reboot"
          : null;
    return [
      ...(f.pro ? [step('ubuntu_pro', null, 'sudo pro attach')] : []),
      ...restart(side, f, 'kernel_update', cmd),
    ];
  },
  package_exploited(f, side) {
    const pm = manager(f.os);
    const names = quotedAll(f.names);
    const cmd =
      pm === 'apt'
        ? `sudo apt update && sudo apt ${names ? `install --only-upgrade ${names}` : 'upgrade'}`
        : pm === 'dnf'
          ? `sudo dnf upgrade${names ? ` ${names}` : ''}`
          : null;
    return [
      ...(f.pro ? [step('ubuntu_pro', null, 'sudo pro attach')] : []),
      step(side === 'kubernetes' ? 'update_node' : 'other_update', null, cmd),
      step('package_update'),
    ];
  },
  reboot_pending: (f, side) => restart(side, f, 'restart', 'sudo reboot'),
  os_end_of_life(f, side) {
    if (side === 'kubernetes') return [step('release_node')];
    return f.id === 'ubuntu'
      ? [step('release_ubuntu', null, 'sudo do-release-upgrade')]
      : [step('release_other')];
  },
};

/** Which of a finding's steps takes back what they did; the others only look. */
const TAKES_BACK = {
  ssh_key_new: 1,
  user_new: 1,
  user_admin: 1,
  cron_downloads: 1,
  service_new: 1,
  ld_preload: 1,
  kernel_module_new: 1,
  system_file_replaced: 1,
  sshd_config_changed: 1,
  sudoers_changed: 1,
  dns_changed: 1,
  security_service_stopped: -1,
  cluster_admin_new: 1,
};
/** The step that takes back what a finding is about; undefined when nothing can. */
export function takesBack(finding, side) {
  const at = TAKES_BACK[finding.code];
  return at === undefined ? undefined : stepsOf(finding, side).at(at);
}

const here = (cmd) => (cmd ? { cmd, where: 'here' } : {});
const withKubectl = (cmd) => (cmd ? { cmd, where: 'kubectl' } : {});
/** Kinds `kubectl logs` and `kubectl delete` take, and those that can be scaled to nothing. */
const KINDS = { ...PATCHED, Job: 'job', CronJob: 'cronjob', Pod: 'pod' };
const SCALES = new Set(['Deployment', 'StatefulSet']);

/** The commands of an attack's steps (story.js), by what each of them does. */
export const ACTS = {
  freeze: (f) => here(quoted(f.name) && `sudo docker pause ${quoted(f.name)}`),
  /** Ends a program by its file; in a pod with the pod, else with its container. */
  end(f) {
    if (inPod(f)) return withKubectl(podOut('', f).cmd);
    return here(endProgram(f) ?? (f.kind === 'container' ? restartBox(f) : null));
  },
  endShell(f) {
    if (inPod(f)) return withKubectl(podOut('', f).cmd);
    return here(f.kind === 'container' ? restartBox(f) : shellEnd(f).cmd);
  },
  endFalseName: () => here(FALSE_STOP),
  /** Saves the log of a workload that is theirs, and deletes it. */
  drop(f) {
    const kind = KINDS[f.kind];
    const ns = quoted(f.namespace);
    const can = kind && ns && isPlain(f.name) && f.kind !== 'CronJob';
    return withKubectl(
      can &&
        `kubectl -n ${ns} logs '${kind}/${f.name}' --all-containers > '${f.name}.log' && kubectl -n ${ns} delete ${kind} ${quoted(f.name)}`,
    );
  },
  close: (port, side) => here(portOf(port) && closeNow(port, side)),
  /** Keeps the app they came in through from running. */
  offline(f) {
    const name = quoted(f.name);
    if (inPod(f)) {
      const ns = quoted(f.namespace);
      const can = ns && name && SCALES.has(f.kind);
      const log = isPlain(f.pod)
        ? `kubectl -n ${ns} logs ${quoted(f.pod)} --all-containers > '${f.pod}.log' && `
        : '';
      return withKubectl(
        can && `${log}kubectl -n ${ns} scale ${KINDS[f.kind]} ${name} --replicas=0`,
      );
    }
    if (f.kind === 'container') return here(name && `sudo docker stop ${name}`);
    return here(f.kind === 'service' && name && `sudo systemctl stop ${name}`);
  },
};

/**
 * The first thing about a login that somebody says wasn't theirs (ADR-360): the account's sessions
 * end and it can't log in again. Not for root, whom nobody should lock out like this: then the way
 * it came in is what goes.
 */
export function lockOut(f) {
  const name = f.user === 'root' ? null : quoted(f.user);
  return name
    ? step(
        'login_lock',
        { user: f.user },
        `sudo usermod -e 1 ${name} && sudo pkill -KILL -u ${name}`,
      )
    : wayOut(f);
}

/** The steps of one finding (its `code`, `facts` and `level`) on a side. */
export function stepsOf(finding, side) {
  return FIXES[finding.code]?.(finding.facts, side, finding.level) ?? [];
}
