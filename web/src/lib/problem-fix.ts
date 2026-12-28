// SPDX-License-Identifier: AGPL-3.0-only
// "What to do" on a problem's card (ADR-334): one title, one sentence of why, and a command to
// copy when one is certain. Picked by the words' topic (the cause's code, else the rule), with a
// fallback per kind: a crash or a failed unit, read its last lines; an expiring certificate,
// renew it. A command is built only from names WatchLog has, quoted for the shell (ADR-328):
// with one missing there is no command, never a placeholder. When there is nothing certain to
// say, null: the card shows only its buttons. WatchLog itself runs none of it.
import type { CauseObject, Causes, ScenePlace } from '@watchlog/api-types';
import { formatBytes } from '@watchlog/cause-words';
import { BREAK_IN_RULE } from './alerts';
import type { ProblemsItem } from './problem-groups';
import { placeOf, plainName, type ProblemWords, type Speak } from './problem-words';
import { memoryCommands, remedySteps, sh } from './remedy';

export interface ProblemFix {
  /** The catalog's id (`problems.fix.<id>`), or `scene` for the alert page's own step. */
  id: string;
  title: string;
  why: string;
  command: string | null;
}

type Obj = Pick<CauseObject, 'kind' | 'ref' | 'name'> & {
  workload?: string;
  workloadKind?: string;
};
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Where an object of a chain runs, as the commands name it. */
export function placeOfObject(o: Obj, container: string | null): ScenePlace | null {
  const parts = o.ref.split('/');
  // A server's service: the host it runs on, under its own name (ADR-213).
  if (o.kind === 'host' && o.name !== o.ref && /\.service$/.test(o.name))
    return { runtime: 'host', host: o.ref, unit: o.name };
  const [a, b] = parts;
  const rest = parts.slice(2).join('/');
  if (!a || !b) return null;
  const kube = (namespace: string, kind: string, name: string): ScenePlace => ({
    runtime: 'kubernetes',
    namespace,
    kind,
    name,
    container,
  });
  switch (o.kind) {
    case 'pod':
      return kube(a, 'Pod', b);
    case 'workload':
      return rest ? kube(a, b, rest) : null;
    case 'container':
      return { runtime: 'docker', host: a, container: b, project: null, service: null };
    case 'change':
      if (!rest) return null;
      if (a === 'Service') return { runtime: 'host', host: b, unit: rest };
      if (a === 'Container')
        return { runtime: 'docker', host: b, container: rest, project: null, service: null };
      if (a === 'Compose' || a === 'ProcessGroup') return null;
      return kube(b, a, rest);
    default:
      return null;
  }
}

/** Where the problem's own object runs: its labels say so. */
export function placeOfProblem(p: ProblemsItem): ScenePlace | null {
  const l = p.labels;
  if (l.namespace && l.workload)
    return {
      runtime: 'kubernetes',
      namespace: l.namespace,
      kind: l.workload_kind ?? 'Deployment',
      name: l.workload,
      container: l.container ?? str(p.facts.container),
    };
  if (l.namespace && l.pod)
    return {
      runtime: 'kubernetes',
      namespace: l.namespace,
      kind: 'Pod',
      name: l.pod,
      container: l.container ?? str(p.facts.container),
    };
  const host = l.node ?? l.host;
  if (l.container && !l.namespace)
    return {
      runtime: 'docker',
      host: host ?? '',
      container: l.container,
      project: l.compose_project ?? null,
      service: l.compose_service ?? null,
    };
  if (l.unit && host) return { runtime: 'host', host, unit: l.unit };
  return null;
}

/** The pod whose lines to read: the chain's, else the alert's first. */
function podOf(p: ProblemsItem, target: Obj | null): { namespace: string; pod: string } | null {
  const objects: Obj[] = [
    ...(target ? [target] : []),
    ...(p.causeChain ?? []).map((c) => c.object as Obj),
    ...(p.causeAbout ? [p.causeAbout as Obj] : []),
  ];
  const wanted = target && target.kind !== 'pod' ? target.name : null;
  for (const o of objects)
    if (o.kind === 'pod' && (!wanted || o.workload === wanted)) {
      const [namespace, pod] = o.ref.split('/');
      if (namespace && pod) return { namespace, pod };
    }
  if (wanted) return null;
  if (p.labels.namespace && p.labels.pod)
    return { namespace: p.labels.namespace, pod: p.labels.pod };
  const first = Array.isArray(p.facts.pods) ? str(p.facts.pods[0]) : null;
  if (p.labels.namespace && first) return { namespace: p.labels.namespace, pod: first };
  if (p.object?.kind === 'Pod' && p.object.namespace)
    return { namespace: p.object.namespace, pod: p.object.name };
  return null;
}

const kubectl = (namespace: string, rest: string) => `kubectl -n ${sh(namespace)} ${rest}`;
const ROLLS = new Set(['Deployment', 'StatefulSet', 'DaemonSet']);
const kindName = (pl: Extract<ScenePlace, { runtime: 'kubernetes' }>) =>
  sh(`${pl.kind.toLowerCase()}/${pl.name}`);

/** The last lines a crashed thing wrote. */
export function logsCommand(
  pl: ScenePlace | null,
  pod: { namespace: string; pod: string } | null,
  previous: boolean,
): string | null {
  if (pod) {
    const c = pl?.runtime === 'kubernetes' && pl.container ? ` -c ${sh(pl.container)}` : '';
    return kubectl(
      pod.namespace,
      `logs ${sh(pod.pod)}${c}${previous ? ' --previous' : ''} --tail=50`,
    );
  }
  if (pl?.runtime === 'docker' && pl.container) return `docker logs --tail 50 ${sh(pl.container)}`;
  if (pl?.runtime === 'host' && pl.unit) return `journalctl -u ${sh(pl.unit)} -n 50`;
  return null;
}

/** Twice the CPU it may use, for where it runs. */
export function cpuCommand(pl: ScenePlace | null, cores: number | null): string | null {
  if (!pl || !cores) return null;
  const twice = cores * 2;
  if (pl.runtime === 'kubernetes') {
    if (!pl.container || !ROLLS.has(pl.kind)) return null;
    const cpu = Number.isInteger(twice) ? String(twice) : `${Math.round(twice * 1000)}m`;
    return kubectl(
      pl.namespace,
      `set resources ${kindName(pl)} -c ${sh(pl.container)} --limits=cpu=${cpu}`,
    );
  }
  if (pl.runtime === 'docker')
    return pl.container ? `docker update --cpus ${+twice.toFixed(2)} ${sh(pl.container)}` : null;
  return pl.unit
    ? `sudo systemctl set-property ${sh(pl.unit)} CPUQuota=${Math.round(twice * 100)}%`
    : null;
}

/** Starts a stopped or switched-off thing again. */
export function startCommand(pl: ScenePlace | null, replicas: number | null): string | null {
  if (!pl) return null;
  if (pl.runtime === 'kubernetes')
    return replicas && ['Deployment', 'StatefulSet'].includes(pl.kind)
      ? kubectl(pl.namespace, `scale ${kindName(pl)} --replicas=${replicas}`)
      : null;
  if (pl.runtime === 'docker') return pl.container ? `docker start ${sh(pl.container)}` : null;
  return pl.unit ? `sudo systemctl start ${sh(pl.unit)}` : null;
}

/** The pod that waits, described: its events say what stops it. */
const describePod = (pod: { namespace: string; pod: string } | null) =>
  pod ? kubectl(pod.namespace, `describe pod ${sh(pod.pod)}`) : null;

/** The program behind a monitor, tried by hand. */
export function tryCommand(target: string | null): string | null {
  if (!target) return null;
  if (/^https?:\/\//.test(target)) return `curl -I ${sh(target)}`;
  return null;
}

/** What to do about a job, by how it is started and how it went wrong. */
function jobFix(p: ProblemsItem, key: string): [string, string | null, Record<string, unknown>?] {
  const f = p.facts;
  const l = p.labels;
  const kind = str(f.jobKind);
  const name = p.about.name;
  const code = num(f.exitCode);
  const unit = str(f.unit) ?? (/\.timer$/.test(name) ? name.replace(/\.timer$/, '.service') : null);
  // A user crontab's second job of the same name reads "backup.sh (2)".
  const plain = name.replace(/ \(\d+\)$/, '');
  if (l.namespace && l.workload) {
    if (key === 'job.missed')
      return ['cronJob', kubectl(l.namespace, `get cronjob ${sh(l.workload)}`)];
    if (key === 'job.failed')
      return ['cronFailed', kubectl(l.namespace, `describe cronjob ${sh(l.workload)}`)];
    return ['jobSlow', null];
  }
  if (key === 'job.failed' && /certbot/.test(name) && kind !== 'cronjob')
    return ['certbotTry', 'sudo certbot renew --dry-run'];
  if (kind === 'timer' || unit) {
    if (key === 'job.missed') return ['timer', `systemctl list-timers --all ${sh(name)}`];
    const read = unit ? `journalctl -u ${sh(unit)} -n 50` : null;
    if (key === 'job.slow') return ['jobSlow', read];
    return code ? ['jobLogs', read, { exitCode: code }] : ['logs', read];
  }
  if (key === 'job.missed') {
    // The schedule's own file isn't in the problem's facts, so only a user crontab's line is certain.
    return ['cronTab', `crontab -l | grep ${sh(plain)}`];
  }
  return ['', null];
}

const CERTBOT = /certbot/;
const ACME = /^acme\.sh/;

/** The SQL a database's rule asks for: the same for each of its problems. */
const PG_LONG = `SELECT pid, usename, state, now() - xact_start AS open_for, left(query, 60) AS query
FROM pg_stat_activity
WHERE xact_start IS NOT NULL
ORDER BY xact_start LIMIT 5;`;
const SERVICE_FIX: Record<string, [string, string | null]> = {
  redis_memory_high: ['ttl', null],
  redis_evicting: ['ttl', null],
  redis_evicting_new: ['ttl', null],
  redis_save_failed: ['redisSave', 'redis-cli INFO persistence'],
  redis_replica_down: ['redisReplica', 'redis-cli INFO replication'],
  postgres_connections_high: [
    'pgWho',
    `SELECT usename, application_name, state, count(*)
FROM pg_stat_activity
GROUP BY 1, 2, 3 ORDER BY 4 DESC;`,
  ],
  postgres_blocking: [
    'pgLocks',
    `SELECT pid AS waits, pg_blocking_pids(pid) AS blocked_by, left(query, 60) AS query
FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0;`,
  ],
  postgres_long_query: ['pgLong', PG_LONG],
  postgres_long_transaction: ['pgLong', PG_LONG],
  postgres_slot_fills_disk: [
    'pgSlots',
    `SELECT slot_name, active,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS kept
FROM pg_replication_slots;`,
  ],
  postgres_xid_age: [
    'pgAge',
    'SELECT datname, age(datfrozenxid) FROM pg_database ORDER BY 2 DESC;',
  ],
  mysql_connections_high: ['mysqlWho', 'SHOW FULL PROCESSLIST;'],
  mysql_long_query: ['mysqlWho', 'SHOW FULL PROCESSLIST;'],
  mysql_blocking: ['mysqlWho', 'SHOW FULL PROCESSLIST;'],
  mysql_long_transaction: ['mysqlWho', 'SHOW FULL PROCESSLIST;'],
  mysql_binlog_fills_disk: ['mysqlLogs', 'SHOW BINARY LOGS;'],
  mongodb_no_primary: ['mongoStatus', 'rs.status()'],
  mongodb_member_down: ['mongoStatus', 'rs.status()'],
  mongodb_member_unhealthy: ['mongoStatus', 'rs.status()'],
  nginx_reload_failed: ['nginxTest', 'sudo nginx -t'],
  rabbitmq_alarm: ['rabbitAlarm', 'rabbitmq-diagnostics alarms'],
  rabbitmq_node_down: ['rabbitStatus', 'rabbitmqctl cluster_status'],
  rabbitmq_queue_unconsumed: ['rabbitReaders', 'rabbitmqctl list_queues name messages consumers'],
  phpfpm_max_children_reached: ['workers', null],
  phpfpm_listen_queue: ['workers', null],
  phpfpm_busy: ['workers', null],
};

type Step = [id: string, command: string | null, values?: Record<string, unknown>] | null;

/** The step for a likely cause, by its topic. */
function causeStep(p: ProblemsItem, w: ProblemWords): Step {
  const chain = p.causeChain ?? [];
  const root = chain.at(-1);
  const obj = (root?.object as Obj | undefined) ?? null;
  const f: Record<string, unknown> = {
    ...(root?.facts ?? {}),
    ...(p.causeHeadline?.facts ?? p.likelyCause?.headline.facts ?? {}),
  };
  const container = str(root?.facts.container) ?? p.labels.container ?? str(p.facts.container);
  const own = placeOfProblem(p);
  const at = obj ? placeOfObject(obj, container) : null;
  // A pod is changed through its workload: the labels name it when it is the problem's own.
  const place =
    at && at.runtime === 'kubernetes' && at.kind === 'Pod'
      ? obj?.workload && obj.workloadKind
        ? { ...at, kind: obj.workloadKind, name: obj.workload }
        : own?.runtime === 'kubernetes' && (!obj?.workload || own.name === obj.workload)
          ? { ...own, container: own.container ?? container }
          : at
      : (at ?? own);
  const pod = podOf(p, obj);
  const t = w.topic;
  const limit = num(f.limitBytes);
  const memory = (): Step => {
    const command = place && limit ? (memoryCommands(place, limit)[0]?.code ?? null) : null;
    return limit ? ['memory', command, { mem: formatBytes(limit * 2) }] : ['memoryUnset', null];
  };
  const logs = (): Step => {
    const command = logsCommand(place, pod, true);
    return command ? ['logs', command] : null;
  };
  const rollback = (): Step =>
    place?.runtime === 'kubernetes' && ROLLS.has(place.kind)
      ? ['rollback', kubectl(place.namespace, `rollout undo ${kindName(place)}`)]
      : place?.runtime === 'docker'
        ? ['rollbackImage', null]
        : logs();
  if (/^(memLimit|memLimitOnce|jobRunOom|memRelease|depOom|queueOom|groupOom)$/.test(t))
    return memory();
  if (t.startsWith('memServer') || t === 'hostMemory')
    return place?.runtime === 'kubernetes' || w.values.node
      ? ['memoryNodes', 'kubectl top pods -A --sort-by=memory']
      : ['memoryHost', 'ps aux --sort=-%mem | head'];
  if (/^(crash|crashEvery|crashOnce|depCrash|queueCrash|groupCrash|queueEnded|groupEnded)$/.test(t))
    return logs();
  if (/^(releaseCrash|releaseBad|depChange|queueChange|groupChange)$/.test(t)) return rollback();
  if (/^release(Slow|Errors)$/.test(t)) return rollback();
  if (/^image/.test(t) || t === 'depPull') {
    const image = str(f.image);
    return image && !/^image(Unreachable)$/.test(t) ? ['image', `docker pull ${sh(image)}`] : null;
  }
  if (/^(noRoom|noNode)/.test(t) || t.startsWith('nodeHeld')) {
    const command = describePod(pod);
    return command ? ['describe', command] : null;
  }
  if (t === 'nodeCordoned' && str(f.node))
    return ['uncordon', `kubectl uncordon ${sh(str(f.node)!)}`];
  if (/^(nodeNotReady|nodeEvicted|nodePressure|depNode)$/.test(t) && str(f.node)) {
    const node = str(f.node)!;
    return obj?.kind === 'host' ? null : ['node', `kubectl describe node ${sh(node)}`, { node }];
  }
  if (t === 'hostDisk') return ['disk', DISK('/')];
  if (/^cpu/.test(t)) return ['cpu', cpuCommand(place, num(f.limitCores))];
  if (t === 'depScaled' || t === 'noServerScaled') {
    const scaled = chain.find((c) => c.code === 'scaled');
    const target = scaled ? placeOfObject(scaled.object as Obj, null) : place;
    return [
      'scaleUp',
      startCommand(target, num(scaled?.facts.from)),
      {
        target: w.values.target ?? w.values.backend,
      },
    ];
  }
  if (t === 'depStopped') return ['start', startCommand(place, null)];
  if (t === 'depWas') return null;
  if (t === 'dep' || t === 'findingCaller')
    return ['callee', null, { target: w.values.target ?? w.values.app }];
  if (t === 'noServer') return ['callee', null, { target: w.values.backend }];
  if (t === 'collscan') return ['index', null];
  if (/^redis/.test(t)) return ['ttl', null];
  if (t === 'pgHeld') return SERVICE_FIX.postgres_connections_high!;
  if (t === 'jobRun' || t === 'jobRunExit') {
    const command = logsCommand(null, pod, false);
    return command ? ['logs', command] : null;
  }
  if (NEW_STEPS[t]) return NEW_STEPS[t]({ place, pod, f, logs });
  if (t.startsWith('jobTimer')) {
    const job = str(f.job);
    const unit = job && /\.timer$/.test(job) ? job.replace(/\.timer$/, '.service') : null;
    return unit ? ['logs', `journalctl -u ${sh(unit)} -n 50`] : null;
  }
  return null;
}

interface At {
  place: ScenePlace | null;
  pod: { namespace: string; pod: string } | null;
  f: Record<string, unknown>;
  logs: () => Step;
}
const inNamespace = (a: At, rest: string) => {
  const ns = a.place?.runtime === 'kubernetes' ? a.place.namespace : a.pod?.namespace;
  return ns ? kubectl(ns, rest) : null;
};
/** The unit's own file: its ExecStart, User, EnvironmentFile and mounts. */
const unitFile = (a: At) =>
  a.place?.runtime === 'host' && a.place.unit ? `systemctl cat ${sh(a.place.unit)}` : null;
const RESOURCE: Record<string, string> = {
  Secret: 'secret',
  ConfigMap: 'configmap',
  ServiceAccount: 'serviceaccount',
};
const claimStep = (a: At): Step => [
  'claim',
  str(a.f.claim) ? inNamespace(a, `describe pvc ${sh(str(a.f.claim)!)}`) : null,
];
const user = (a: At): Step => (unitFile(a) ? ['userUnit', unitFile(a)] : ['user', null]);
const program = (a: At): Step =>
  unitFile(a)
    ? ['startCommandUnit', unitFile(a)]
    : [
        'startCommand',
        a.place?.runtime === 'docker' && a.place.container
          ? `docker inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}}' ${sh(a.place.container)}`
          : (describePod(a.pod) ?? null),
      ];
/** The service it is, on a server; null in a container or a pod, whose files are its own. */
const onHost = (a: At) => (a.place?.runtime === 'host' ? (a.place.unit ?? null) : null);
/** Who listens: on a server a command shows it; a pod's and a container's ports are their own. */
const portStep = (a: At): Step => {
  const port = num(a.f.port);
  if (a.place?.runtime === 'kubernetes') return ['portPod', null];
  if (a.place?.runtime === 'docker') return ['portContainer', null];
  return port ? ['port', `sudo ss -ltnp 'sport = :${port}'`] : a.logs();
};
const writable = (a: At): Step => (unitFile(a) ? ['writable', unitFile(a)] : ['writableAny', null]);
const settings = (a: At): Step => {
  const lines = a.logs();
  return ['settings', lines?.[1] ?? null];
};
const HEAP_FIX: Record<string, string> = {
  'Node.js': 'heapNode',
  Java: 'heapJava',
  PHP: 'heapPhp',
};
const REFUSED = 'get events --field-selector reason=FailedCreate';

/** 1.28's causes (ADR-337). Each command only reads, and was run in the failure lab. */
const NEW_STEPS: Record<string, (a: At) => Step> = {
  needRef: (a) => {
    const kind = RESOURCE[str(a.f.kind) ?? ''];
    return ['needRef', kind ? inNamespace(a, `get ${kind}`) : null];
  },
  needKey: (a) => {
    const kind = RESOURCE[str(a.f.kind) ?? ''];
    const ref = str(a.f.ref);
    // `describe` prints a ConfigMap's values; its keys alone are asked for.
    return [
      'needKey',
      kind && ref
        ? inNamespace(
            a,
            `get ${kind} ${sh(ref)} -o go-template='{{range $k, $v := .data}}{{$k}}{{"\\n"}}{{end}}'`,
          )
        : null,
    ];
  },
  needItem: (a) => (describePod(a.pod) ? ['describe', describePod(a.pod)] : null),
  needFile: (a) => ['needFile', unitFile(a)],
  needFileAny: (a) => ['needFileAny', unitFile(a)],
  storageClass: () => ['storageClass', 'kubectl get storageclass'],
  storageNone: claimStep,
  storageFailed: claimStep,
  storageMissing: (a) => ['claimMissing', inNamespace(a, 'get pvc')],
  volumeTaken: (a) => ['volumeTaken', inNamespace(a, 'get pods -o wide')],
  volumeMount: (a) => (describePod(a.pod) ? ['describe', describePod(a.pod)] : null),
  mountUnit: (a) => ['mountUnit', str(a.f.path) ? `systemctl status ${sh(str(a.f.path)!)}` : null],
  storageLimit: () => ['storageLimit', null],
  volumeFull: (a) => [
    'volume',
    str(a.f.claim) ? inNamespace(a, `describe pvc ${sh(str(a.f.claim)!)}`) : null,
  ],
  startMissing: program,
  startInterpreter: program,
  startRefused: program,
  startArch: () => ['startArch', null],
  startDenied: (a) =>
    a.place?.runtime === 'host' && str(a.f.command)
      ? ['startDenied', `ls -l ${sh(str(a.f.command)!)}`]
      : ['startDeniedImage', null],
  userRoot: user,
  userNamed: user,
  userMissing: user,
  groupMissing: user,
  folderMissing: user,
  codeCrash: (a) => a.logs(),
  codeCrashOnce: (a) => a.logs(),
  codeMemory: (a) => a.logs(),
  codeMemoryOnce: (a) => a.logs(),
  watchdog: (a) => a.logs(),
  healthKilled: (a) => ['check', describePod(a.pod)],
  notReady: (a) => ['check', describePod(a.pod)],
  startSlow: (a) => ['startSlow', logsCommand(a.place, a.pod, true)],
  startSlowUnit: (a) => ['startSlow', logsCommand(a.place, a.pod, true)],
  unhealthy: (a) => [
    'health',
    a.place?.runtime === 'docker' && a.place.container
      ? `docker inspect --format '{{json .State.Health.Log}}' ${sh(a.place.container)}`
      : null,
  ],
  quota: (a) => [
    'quota',
    str(a.f.quota) ? inNamespace(a, `describe quota ${sh(str(a.f.quota)!)}`) : null,
  ],
  quotaUnset: (a) => [
    'quota',
    str(a.f.quota) ? inNamespace(a, `describe quota ${sh(str(a.f.quota)!)}`) : null,
  ],
  limitRange: (a) => ['limitRange', inNamespace(a, 'describe limitrange')],
  ruleLevel: (a) => ['rule', inNamespace(a, REFUSED)],
  rulePolicy: (a) => ['rule', inNamespace(a, REFUSED)],
  ruleWebhook: (a) => ['rule', inNamespace(a, REFUSED)],
  ruleDown: () => [
    'ruleDown',
    'kubectl get validatingwebhookconfigurations,mutatingwebhookconfigurations',
  ],
  // 1.29 (ADR-338): what its last log lines said.
  portTaken: portStep,
  port: portStep,
  portAny: portStep,
  denied: (a) => {
    const path = str(a.f.path);
    return onHost(a) && path ? ['allow', `namei -l ${sh(path)}`] : ['allowAny', null];
  },
  deniedAny: () => ['allowAny', null],
  readOnly: writable,
  readOnlyAny: writable,
  deniedPort: () => ['openPort', null],
  login: () => ['login', null],
  noTable: () => ['migrate', null],
  noColumn: () => ['migrate', null],
  noDatabase: () => ['migrate', null],
  noSchema: () => ['migrate', null],
  noFile: (a) => ['file', onHost(a) ? `namei -l ${sh(str(a.f.path)!)}` : null],
  noFileAny: () => ['fileAny', null],
  noModule: () => ['module', null],
  noVariable: (a) => {
    const unit = onHost(a);
    return unit
      ? ['variableUnit', `systemctl show -p FragmentPath,DropInPaths,EnvironmentFiles ${sh(unit)}`]
      : ['variable', null];
  },
  noVariableAny: (a) => a.logs(),
  badConfig: (a) =>
    onHost(a) && /^\/etc\/nginx\//.test(str(a.f.path) ?? '')
      ? ['nginxSettings', 'sudo nginx -t']
      : settings(a),
  badConfigLine: settings,
  badConfigAny: settings,
  tlsExpired: (a) => {
    const [, host, port] = /^([\w.-]+):(\d+)$/.exec(str(a.f.host) ?? '') ?? [];
    return [
      'certRenew',
      host && port
        ? `echo | openssl s_client -connect ${host}:${port} -servername ${host} | openssl x509 -noout -subject -dates`
        : null,
    ];
  },
  tlsExpiredAny: (a) => a.logs(),
  tlsAuthority: () => ['certTrust', null],
  tlsAuthorityAny: () => ['certTrust', null],
  tlsName: () => ['certName', null],
  tlsNameAny: () => ['certName', null],
  files: (a) => {
    const unit = onHost(a);
    return unit ? ['files', `systemctl show -p LimitNOFILE ${sh(unit)}`] : ['filesAny', null];
  },
  heap: (a) => [HEAP_FIX[str(a.f.runtime) ?? ''] ?? 'memoryUnset', null],
  heapLimit: () => ['heapPhp', null],
  noAnswer: () => ['noAnswer', null],
  noAnswerAny: (a) => a.logs(),
  hostFull: () => ['disk', DISK('/')],
  tlsEarly: () => ['clock', 'timedatectl status'],
  tlsEarlyAny: () => ['clock', 'timedatectl status'],
  noInodes: (a) => ['inodes', INODES(str(a.f.mount) ?? '/')],
  noInodesClaim: () => ['inodesClaim', null],
  diskReadOnly: () => ['readOnly', KERNEL_DISK],
  tableFull: () => ['conntrack', CONNTRACK],
  notAccepting: (a) => a.logs(),
  clockAhead: () => ['clock', 'timedatectl status'],
  clockBehind: () => ['clock', 'timedatectl status'],
  dnsServer: (a) =>
    a.place?.runtime === 'kubernetes'
      ? ['dnsKube', 'kubectl -n kube-system get pods -l k8s-app=kube-dns']
      : ['dnsHost', 'cat /etc/resolv.conf'],
  atMax: (a) => ['maxPods', inNamespace(a, 'get hpa')],
  atMaxTraffic: (a) => ['maxPods', inNamespace(a, 'get hpa')],
  traffic: () => ['traffic', null],
  trafficConns: () => ['traffic', null],
};

const INODES = (mount: string) =>
  `sudo du --inodes -x --max-depth=2 ${sh(mount)} | sort -n | tail -20`;
/** What the kernel says about its disks: why ext4 or XFS stopped writing. */
const KERNEL_DISK = `sudo dmesg -T | grep -iE 'ext4|xfs|btrfs|i/o error' | tail -20`;
const CONNTRACK = 'sudo sysctl net.netfilter.nf_conntrack_count net.netfilter.nf_conntrack_max';
const DISK = (mount: string) => `sudo du -xh --max-depth=2 ${sh(mount)} | sort -h | tail -20`;

/** The step for a rule's problem, when no cause is likely. */
function ruleStep(p: ProblemsItem): Step {
  const key = p.rule?.key ?? null;
  const f = p.facts;
  const place = placeOfProblem(p);
  const pod = podOf(p, null);
  if (!key) return null;
  if (SERVICE_FIX[key]) return SERVICE_FIX[key]!;
  if (key.startsWith('job.')) {
    const [id, command, values] = jobFix(p, key);
    return id ? [id, command, values] : null;
  }
  const logs = (previous: boolean): Step => {
    const command = logsCommand(place, pod, previous);
    return command ? ['logs', command] : null;
  };
  const host = p.labels.node ?? p.labels.host ?? null;
  const cluster = p.about.where;
  switch (key) {
    case 'k8s.pod.crashloop':
      return logs(true);
    case 'docker.container.exited':
    case 'docker.container.restarting':
    case 'docker.container.restarts':
    case 'server.unit.failed':
    case 'server.unit.crashloop':
    case 'server.process.crashloop':
      return logs(false);
    case 'server.process.gone':
      return place?.runtime === 'host' && place.unit
        ? ['logs', `journalctl -u ${sh(place.unit)} -n 50`]
        : null;
    case 'k8s.container.oomkilled':
    case 'docker.container.oom':
    case 'server.unit.oom':
    case 'server.process.oom':
    case 'server.unit.memory':
      return ['memoryUnset', null];
    case 'k8s.container.throttling':
    case 'docker.container.throttling':
    case 'server.unit.throttling':
      return ['cpu', null];
    case 'k8s.pod.not_ready':
      return describePod(pod) ? ['check', describePod(pod)] : null;
    case 'k8s.workload.refused':
      return place?.runtime === 'kubernetes' ? ['rule', kubectl(place.namespace, REFUSED)] : null;
    case 'docker.container.not_started':
      return place?.runtime === 'docker' && place.container
        ? ['notStarted', `docker inspect --format '{{.State.Error}}' ${sh(place.container)}`]
        : null;
    case 'k8s.pod.pending':
    case 'k8s.pod.imagepull':
    case 'k8s.deployment.unavailable': {
      const command =
        describePod(pod) ??
        (place?.runtime === 'kubernetes'
          ? kubectl(place.namespace, `describe ${kindName(place)}`)
          : null);
      return command ? ['describe', command] : null;
    }
    case 'k8s.node.notready':
    case 'k8s.node.pressure':
      return host ? ['node', `kubectl describe node ${sh(host)}`, { node: host }] : null;
    case 'docker.container.unhealthy':
      return place?.runtime === 'docker' && place.container
        ? ['health', `docker inspect --format '{{json .State.Health.Log}}' ${sh(place.container)}`]
        : null;
    case 'agent.not_reporting':
      // The agent on a server is one systemd service; in a cluster it is a pod nobody can name here.
      return p.kind === 'server' || p.labels.agent === 'docker'
        ? ['agent', 'systemctl status watchlog-agent']
        : null;
    case 'server.memory.high':
      return ['memoryHost', 'ps aux --sort=-%mem | head', { host }];
    case 'node.cpu.high':
      return p.kind === 'server'
        ? ['cpuHost', 'ps aux --sort=-%cpu | head', { host }]
        : ['cpuNodes', 'kubectl top pods -A --sort-by=cpu'];
    case 'node.disk.usage':
      return ['disk', DISK(p.labels.mount ?? '/')];
    case 'node.inodes.usage':
      return ['inodes', INODES(p.labels.mount ?? '/')];
    case 'node.disk.readonly':
      return ['readOnly', KERNEL_DISK];
    case 'node.conntrack.usage':
      return ['conntrack', CONNTRACK];
    case BREAK_IN_RULE:
      return ['breakIn', null];
    case 'node.clock.wrong':
      return ['clock', 'timedatectl status'];
    case 'k8s.pvc.usage':
      return p.labels.namespace && p.labels.pvc
        ? ['volume', kubectl(p.labels.namespace, `describe pvc ${sh(p.labels.pvc)}`)]
        : null;
    case 'uptime.down': {
      const command = tryCommand(str(f.target));
      return command ? ['curl', command] : null;
    }
    case 'cert.expiring': {
      const by = str(f.renewedBy);
      const command = !by
        ? null
        : CERTBOT.test(by)
          ? 'sudo certbot renew'
          : ACME.test(by)
            ? 'acme.sh --cron'
            : null;
      return by
        ? ['renew', command, { job: by }]
        : ['renewAny', null, { host: host ?? cluster ?? p.about.name }];
    }
    case 'uptime.cert_expiring':
    case 'nginx_certificate_expiring':
    case 'traefik_certificate_expiring':
      return ['renewAny', null, { host: placeOf(p) ?? p.about.name }];
    case 'cert.problem': {
      const asked = Array.isArray(f.mismatch) ? str(f.mismatch[0]) : null;
      return p.labels.problem === 'name' && asked
        ? ['certNames', null, { asked }]
        : ['certChain', null];
    }
    default:
      return null;
  }
}

/** Causes whose first step comes from the full answer: who holds a lock, by its session. */
export const needsScene = (w: ProblemWords) => /^(lock|lockAny|queueOom)$/.test(w.topic);

/** The alert page's own first step (ADR-328), for a cause it has a scene for. */
export function sceneFix(s: Speak, a: Causes): ProblemFix | null {
  const step = remedySteps(a)[0];
  if (!step) return null;
  return {
    id: 'scene',
    title: s.t(step.title.key, step.title.values),
    why: s.t(step.why.key, step.why.values, step.why.plural),
    command: step.commands[0]?.code ?? null,
  };
}

/** What to do about a problem; null when WatchLog can't say. */
export function problemFix(s: Speak, p: ProblemsItem, w: ProblemWords): ProblemFix | null {
  if (p.class === 'question') return null;
  const step = p.causeState === 'likely' && w.topic !== 'own' ? causeStep(p, w) : null;
  // A cause with no step of its own falls back to what its rule's problems always need.
  const [id, command, values] = step ?? ruleStep(p) ?? [];
  if (!id) return null;
  const v = { name: plainName(p.about.name), ...w.values, ...(values ?? {}) };
  const text = (part: string) => s.t(`problems.fix.${id}.${part}`, v);
  return { id, title: text('title'), why: text('why'), command: command ?? null };
}

/** Whether it wrote something before it failed: its last error line is read when it is shown. */
export const wroteLines = (p: Pick<ProblemsItem, 'rule' | 'alertId'>): boolean =>
  !!p.alertId && FAILED_RULE.test(p.rule?.key ?? '');
/** As the route that reads it (GET /alerts/:id/last-error) has it. */
export const FAILED_RULE =
  /crashloop$|^server\.unit\.failed$|^docker\.container\.(exited|restart)|^job\.failed$/;
