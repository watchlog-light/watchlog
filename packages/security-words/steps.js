// SPDX-License-Identifier: AGPL-3.0-only
// "How to fix it": the steps of one finding, each a sentence and, where a command does it, the
// command. Every command here was run in the lab against what it fixes, and the agent then saw
// the change (deploy/test/failures/security-rows.mjs runs them from this file). A name goes into
// a command only as names.js allows; otherwise the step stays words.
import { isPlain, portOf, quoted, quotedAll } from './names.js';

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

const FIXES = {
  docker_api_open(f, side) {
    const port = portOf(f.port);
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
  container_privileged(f, side) {
    if (side === 'servers') return [step('privileged_compose')];
    const containers = f.containers ?? [];
    const cmd =
      containers.length > 0 &&
      containers.every(isPlain) &&
      patchPods(f, {
        containers: containers.map((name) => ({ name, securityContext: { privileged: false } })),
      });
    return cmd ? [kubectl('privileged_cluster', null, cmd)] : [step('privileged_words')];
  },
  container_docker_socket: (_f, side) => [
    step(side === 'servers' ? 'socket_compose' : 'socket_cluster'),
  ],
  container_host_disk: (f, side) => [
    step(side === 'servers' ? 'folders_compose' : 'folders_cluster', {
      folders: (f.folders ?? []).join(', '),
    }),
  ],
  container_root(f, side) {
    const [first, ...rest] = f.workloads ?? [];
    const more =
      rest.length > 0 ? [step('one_at_a_time', { names: rest.map((w) => w.name).join(', ') })] : [];
    if (side === 'servers') return [step('root_compose'), ...more];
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
  pod_host_network: (_f, side) => [
    step(side === 'servers' ? 'network_compose' : 'network_cluster'),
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

/** The steps of one finding (its `code` and `facts`) on a side. */
export function stepsOf(finding, side) {
  return FIXES[finding.code]?.(finding.facts, side) ?? [];
}
