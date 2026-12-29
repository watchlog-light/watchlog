// SPDX-License-Identifier: AGPL-3.0-only
// The page's rows: findings of one kind together ("SSH accepts passwords. On all 3 servers."),
// with their sentences as phrases and their fixes, equal ones once. The dashboard, the messages
// and MCP all read these, so they say the same.
import { byUrgency, CHECKS, LEVELS } from './catalog.js';
import { NODES, stepsOf } from './steps.js';
import { SECURITY_WORDS } from './words.js';

/** A phrase: a template's key and its values; a value can be a phrase itself. */
const p = (key, values) => (values ? { key, values } : { key });
const unique = (all) => [...new Set(all)];
const at = (iso) => ({ at: iso });
const date = (iso) => ({ date: iso });

/** The row a finding belongs to: its check, and which of its two findings it is. */
export function rowId(f) {
  if (f.code === 'postgres_open')
    return `postgres_open:${f.facts.login === 'none' ? 'login' : 'public'}`;
  if (f.code === 'kafka_es_open')
    return `kafka_es_open:${f.facts.what === 'kafka' ? 'kafka' : 'elasticsearch'}`;
  if (f.code === 'cluster_admin_new')
    return `cluster_admin_new:${f.facts.anyone ? 'anyone' : f.facts.namespace ? 'namespace' : 'new'}`;
  if (f.code === 'user_admin') return `user_admin:${f.facts.group === 'uid0' ? 'root' : 'group'}`;
  if (f.code === 'cron_downloads')
    return `cron_downloads:${['runs', 'temp'].includes(f.facts.how) ? f.facts.how : 'saves'}`;
  if (f.code === 'system_file_replaced')
    return `system_file_replaced:${f.facts.before ? 'before' : 'now'}`;
  // Somebody did come in by it, from outside.
  if ((f.code === 'docker_api_open' || f.code === 'container_shell') && f.facts.used)
    return `${f.code}:used`;
  if (f.code === 'reverse_shell' && f.level !== 'break-in') return 'reverse_shell:inside';
  return f.code;
}

/** "a", "a and b", "a, b and c", "a, b and 4 more". */
export function listOf(names) {
  const [a, b, c] = names;
  if (names.length < 2) return a ?? '';
  if (names.length === 2) return p('list.two', { a, b });
  if (names.length === 3) return p('list.three', { a, b, c });
  return p('list.more', { a, b, rest: names.length - 2 });
}

/** "server" or "node". */
const machine = (ctx) => p(`machine.${ctx.side}`);
const nodesOf = (findings) => unique(findings.map((f) => f.facts.node).filter(Boolean)).sort();

/** "On web-1 and web-2", "On all 3 servers"; with `names`, "sudo on web-1". */
function onMachines(findings, ctx, names) {
  const nodes = nodesOf(findings);
  const n = nodes.length;
  const all = n > 1 && n === ctx.machines ? (n === 2 ? 'both' : 'all') : null;
  const values = all
    ? { n, machine: machine(ctx) }
    : names
      ? { node: listOf(nodes) }
      : { names: listOf(nodes) };
  return names
    ? p(all ? `on.on_${all}` : 'on.on', { ...values, names })
    : p(all ? `on.${all}` : 'on.names', values);
}

/** The word for what answers on a port (the agent's `admin:portainer`); null for no such kind. */
export function kindKey(kind) {
  const key = (kind ?? '').replace(':', '_');
  return Object.hasOwn(SECURITY_WORDS.kind, key) ? `kind.${key}` : null;
}

/** What a finding on a thing is called: an application by its name, everything else by its own. */
function nameOf(f) {
  const app = f.code === 'admin_page_open' && kindKey(f.facts.app);
  if (app) return p(app);
  if (f.code === 'login_log_emptied') return logOf(f.facts.file);
  if (f.code === 'server_shell') return inside(f, 'shell', { by: f.facts.by ?? '' });
  if (ITS_PLACE.has(f.code)) return f.facts.name ?? f.facts.node ?? '';
  if (Object.hasOwn(f.facts, 'path'))
    return inside(f, 'program', { path: f.facts.path || p('program.memory') });
  return f.facts.name ?? f.facts.user ?? f.facts.file ?? '';
}
/** Findings about the container or workload, whatever ran in it. */
const ITS_PLACE = new Set(['container_shell', 'cloud_keys', 'container_escape', 'docker_api_open']);
/** "/tmp/.x in relaxed_noyce"; the program alone where its place has no name. */
const inside = (f, key, values) =>
  f.facts.name ? p(`on.${key}`, { ...values, name: f.facts.name }) : Object.values(values)[0];
const logOf = (file) =>
  /^[a-z][a-z.]{2,15}$/.test(file ?? '') && file !== 'journal'
    ? `/var/log/${file}`
    : p('log.journal');

/**
 * "worker on web-1", "api and web in the namespace shop", "4 containers on 2 servers"; `things`
 * is the word for many of them.
 */
function onThings(findings, ctx, things) {
  const inCluster = ctx.side === 'kubernetes' && findings.every((f) => f.facts.namespace);
  const places = unique(findings.map((f) => (inCluster ? f.facts.namespace : f.facts.node)));
  const names = [...new Map(findings.map((f) => [JSON.stringify(nameOf(f)), nameOf(f)])).values()];
  if (places.length === 1 && places[0])
    return inCluster
      ? p('on.in', { names: listOf(names), namespace: places[0] })
      : p('on.on', { names: listOf(names), node: places[0] });
  if (names.length <= 3)
    return things && !inCluster && places.every(Boolean)
      ? p('on.on', { names: listOf(names), node: listOf(places) })
      : p('on.names_only', { names: listOf(names) });
  if (things && !inCluster)
    return p(`on.${things}`, { n: names.length, m: places.length, machine: machine(ctx) });
  return p(inCluster ? 'on.workloads' : 'on.containers', { n: findings.length, m: places.length });
}

/** "Is it yours?" is asked of one thing with its time, of several without. */
const sinceYours = (findings) =>
  findings.length === 1
    ? p('line.since', { since: at(findings[0].facts.since) })
    : p('line.are_yours');
/** What was there when WatchLog looked first has no time. */
const sinceOrBefore = (findings) => {
  const n = findings.length;
  if (findings.every((f) => f.facts.before)) return p('line.before', { n });
  return n === 1 ? p('line.since_only', { since: at(findings[0].facts.since) }) : null;
};
const some = (...phrases) => phrases.filter(Boolean);

/** How somebody logged in: "a key", "a password". */
const wayOf = (f) =>
  p(`way.${Object.hasOwn(SECURITY_WORDS.way, f.facts.way) ? f.facts.way : 'other'}`);
/** The line of logins: one with its address and time, many without. */
const logins = (key, extra) => (findings, ctx) => {
  const f = findings[0];
  return [
    onThings(findings, ctx, 'users'),
    findings.length > 1
      ? p('line.are_yours')
      : p(`line.${key}`, { addr: f.facts.addr ?? '', since: at(f.facts.at), ...extra(f) }),
  ];
};
/** A number as people write it: 4,813. */
const written = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');

/** How far it reaches: a public address did connect, or it listens to every network. */
function reach(findings) {
  const graded = findings.filter((f) => f.facts.grade);
  if (graded.length === 0) return [];
  const reached = graded.filter((f) => f.facts.grade === 'reached');
  if (reached.length === 0) return [p('line.open', { n: findings.length })];
  if (reached.length === graded.length) return [p('line.reached', { n: findings.length })];
  return [p('line.reached_some', { some: reached.length })];
}

/** Where only a port's number says what answers there, the row says that it is a guess. */
function guessed(findings) {
  const some = findings.filter((f) => f.facts.usual).length;
  if (some === 0) return [];
  return [some === findings.length ? p('line.usual', { n: some }) : p('line.usual_some', { some })];
}

/** Every CVE of the findings, each once, the newest first. */
const cves = (findings) =>
  unique(findings.flatMap((f) => f.facts.cves ?? [])).sort((a, b) =>
    b.localeCompare(a, 'en', { numeric: true }),
  );
const cveLine = (findings, many) => {
  const all = cves(findings);
  return all.length === 1
    ? p('line.cve', { cve: all[0] })
    : p(many ? 'line.cves_many' : 'line.cves', { n: all.length, cve: all[0] ?? '' });
};

/** How many different keys. */
const prints = (findings) => unique(findings.map((f) => f.facts.print)).length;

/** Who a binding makes admin: its subjects' names. */
const subjects = (findings) =>
  unique(findings.flatMap((f) => (f.facts.subjects ?? []).map((s) => s.name)));

/** The other side of a program's connection: of one kind, else the first one of the internet. */
const peer = (f, what) => {
  const to = f.facts.to ?? [];
  return (what ? to.find((t) => t.what === what) : (to.find((t) => t.open) ?? to[0])) ?? {};
};
/** The pool by the list's own name, else its address. */
const poolOf = (f) => peer(f, 'pool').name ?? peer(f, 'pool').addr ?? '';
/** 734003200 -> "700 MB". */
const sizeOf = (bytes) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log2(Math.max(bytes, 1)) / 10), units.length - 1);
  const n = bytes / 1024 ** i;
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
/**
 * The line of programs: where they are, and of one of them what `about` says; many are asked
 * about together. What is a break-in isn't asked about.
 */
const programs = (about) => (findings, ctx) => {
  const [f] = findings;
  const one = findings.length === 1 && about(f, ctx);
  const ask = findings.every((x) => x.level !== 'break-in');
  return some(
    onThings(findings, ctx, 'programs'),
    one || (findings.length === 1 || !ask ? null : p('line.are_yours')),
  );
};
/** 23, 24 and 30: what it talks to is why it is a break-in. */
const strangeProgram = programs((f) => {
  const { addr } = peer(f);
  const since = at(f.facts.since);
  if (f.facts.before) return p('line.before', { n: 1 });
  if (f.level !== 'break-in') return p('line.since', { since });
  if (!addr) return p('line.since_only', { since });
  return (f.facts.signs ?? []).includes('shell')
    ? p('line.talks_shell', { addr })
    : p('line.talks', { addr, since });
});
const happened = programs((f) => p('line.happened', { since: at(f.facts.at) }));
/** What Egress counted: one with where it goes, many together. */
const talks = (key, more) => (findings, ctx) => {
  const f = findings[0].facts;
  return [
    findings.every((x) => x.facts.node || x.facts.namespace)
      ? onThings(findings, ctx, 'services')
      : p('on.names_only', { names: listOf(unique(findings.map((x) => x.facts.name ?? ''))) }),
    findings.length === 1
      ? p(`line.${key}`, { addr: f.destination, port: f.port, since: at(f.since), ...more(f) })
      : p('line.are_yours'),
  ];
};
const MINES = {
  'hot,pool': 'mines_pool_hot',
  'miner,pool': 'mines_pool_name',
  'hot,miner': 'mines_name_hot',
};

const LINES = {
  run_from_tmp: strangeProgram,
  run_deleted: strangeProgram,
  exec_not_in_image: strangeProgram,
  run_memory_only: programs((f) =>
    p(f.level === 'break-in' ? 'line.since_only' : 'line.since', { since: at(f.facts.since) }),
  ),
  mining: programs((f) => {
    const signs = [...(f.facts.signs ?? [])].sort();
    const key = MINES[signs.join()] ?? 'mines_pool_hot';
    return p(`line.${key}`, { pool: poolOf(f) });
  }),
  mining_pool: programs((f) => {
    const { port = 0, at: since } = peer(f, 'pool');
    return p('line.pool', { pool: poolOf(f), port, since: at(since ?? f.facts.since) });
  }),
  fake_kernel_name: programs(() => p('line.fake')),
  process_hidden: programs(() => p('line.hidden')),
  tor: programs((f) => p('line.since', { since: at(peer(f, 'tor').at ?? f.facts.since) })),
  server_shell: happened,
  scan_tool: happened,
  container_shell(findings, ctx) {
    const f = findings[0].facts;
    const where = onThings(findings, ctx, 'containers');
    if (findings.length > 1) return some(where, f.used ? null : p('line.are_yours'));
    return [
      where,
      f.used
        ? p('line.through', { addr: f.from?.addr ?? '', port: f.from?.port ?? 0, since: at(f.at) })
        : p('line.happened', { since: at(f.at) }),
    ];
  },
  reverse_shell: programs((f) => {
    const values = { addr: f.facts.tied?.addr ?? '', since: at(f.facts.at) };
    if (f.level !== 'break-in') return p('line.tied_yours', values);
    return p(f.facts.ended ? 'line.tied_over' : 'line.tied', values);
  }),
  secrets_read: programs((f, ctx) => {
    const key = Object.hasOwn(SECURITY_WORDS.secret, f.facts.file) ? f.facts.file : 'other';
    const what =
      key === 'shadow' ? p('secret.shadow', { machine: machine(ctx) }) : p(`secret.${key}`);
    return p('line.read', { what, since: at(f.facts.at) });
  }),
  logs_wiped: programs((f) =>
    p('line.wiped', { file: logOf(f.facts.file), since: at(f.facts.at) }),
  ),
  attacking_others: programs((f) =>
    p('line.attacks', {
      n: f.facts.n ?? 0,
      tries: written(f.facts.n ?? 0),
      port: f.facts.port ?? 0,
    }),
  ),
  raw_ip: talks('talks_yours', () => ({})),
  database_calls_out: talks('talks_yours', () => ({})),
  large_upload: talks('sent', (f) => ({ size: sizeOf(f.bytes ?? 0) })),
  cloud_keys: (findings, ctx) => [
    onThings(findings, ctx, 'containers'),
    p(findings.length === 1 ? 'line.never_before' : 'line.are_yours'),
  ],
  container_escape(findings, ctx) {
    const f = findings[0];
    const values = { machine: machine(ctx), since: at(f.facts.at) };
    const key = f.level === 'break-in' ? 'stepped_out' : 'stepped_out_yours';
    return some(
      onThings(findings, ctx, 'containers'),
      findings.length === 1 && p(`line.${key}`, values),
    );
  },
  docker_api_open(findings, ctx) {
    if (findings[0].facts.used) {
      const f = findings[0].facts;
      return some(
        onThings(findings, ctx, 'containers'),
        findings.length === 1 &&
          p('line.through', { addr: f.addr, port: f.port, since: at(f.since) }),
      );
    }
    const ports = unique(findings.map((f) => f.facts.port));
    const reached = findings.every((f) => f.facts.grade === 'reached');
    return ports.length === 1 && (reached || findings.every((f) => f.facts.grade === 'open'))
      ? [
          onMachines(findings, ctx),
          p(reached ? 'line.reached_port' : 'line.open_port', { port: ports[0] }),
        ]
      : [onMachines(findings, ctx), ...reach(findings)];
  },
  ssh_password: (findings, ctx) => [
    onMachines(findings, ctx),
    p(findings.every((f) => f.facts.some) ? 'line.ssh_some' : 'line.keys_only'),
  ],
  ssh_root: (findings, ctx) => [onMachines(findings, ctx), p('line.root')],
  kube_api_open: (findings, ctx) => [
    onMachines(findings, ctx),
    p(findings.some((f) => f.facts.anonymous) ? 'line.kubelet_anonymous' : 'line.kubelet_readonly'),
  ],
  service_db_public(findings, ctx) {
    const one = findings.length === 1 ? findings[0].facts : null;
    const some = findings.filter((f) => f.facts.public === 'yes').length;
    const way = () => {
      if (some === findings.length) return p('line.service_yes', { n: some });
      if (some > 0) return p('line.service_some', { some });
      if (one?.type === 'Ingress') return p('line.service_ingress');
      if (one?.nodePort) return p('line.service_nodeport', { nodePort: one.nodePort });
      return one ? p('line.open', { n: 1 }) : p('line.service_open');
    };
    return [onThings(findings, ctx), way(), ...guessed(findings)];
  },
  port_new(findings, ctx) {
    const f = findings[0].facts;
    if (findings.length > 1)
      return [
        findings.every((x) => x.facts.node) ? onMachines(findings, ctx) : onThings(findings, ctx),
        p('line.ports_new'),
      ];
    const where = f.node ? onMachines(findings, ctx) : onThings(findings, ctx);
    return [
      where,
      f.node && f.name
        ? p('line.port_new_by', { port: f.port, name: f.name, since: at(f.since) })
        : p('line.port_new', { port: f.port, since: at(f.since) }),
    ];
  },
  firewall_off: (findings, ctx) => [onMachines(findings, ctx), p('line.firewall')],
  login_guessing(findings, ctx) {
    const n = findings.reduce((sum, f) => sum + (f.facts.n ?? 0), 0);
    return some(
      onMachines(findings, ctx),
      p('line.tries', { n, tries: written(n) }),
      findings.every((f) => f.facts.none) && p('line.tries_none'),
    );
  },
  login_after_guessing: logins('after_guessing', (f) => ({
    n: f.facts.wrong ?? 0,
    wrong: written(f.facts.wrong ?? 0),
  })),
  login_new_network: logins('login', (f) => ({ way: wayOf(f) })),
  login_root: logins('login', (f) => ({ way: wayOf(f) })),
  login_password_unusual: logins('password_unusual', () => ({})),
  ssh_key_new(findings, ctx) {
    const users = unique(findings.map((f) => f.facts.user).filter(Boolean)).sort();
    const times = unique(findings.map((f) => f.facts.since));
    const user = { n: users.length, user: listOf(users) };
    return [
      onMachines(findings, ctx),
      times.length === 1
        ? p('line.key_since', { ...user, since: at(times[0]) })
        : p('line.key_users', user),
      p(prints(findings) === 1 ? 'line.is_yours' : 'line.are_yours'),
    ];
  },
  user_new: (findings, ctx) => [onThings(findings, ctx, 'users'), sinceYours(findings)],
  user_admin(findings, ctx) {
    const where = onThings(findings, ctx, 'users');
    if (findings[0].facts.group === 'uid0')
      return some(where, p('line.uid0', { n: findings.length }), sinceOrBefore(findings));
    return [
      where,
      findings.length === 1
        ? p('line.admin_group', {
            group: findings[0].facts.group,
            since: at(findings[0].facts.since),
          })
        : p('line.are_yours'),
    ];
  },
  cron_downloads(findings, ctx) {
    const { before } = findings[0].facts;
    return [
      onThings(findings, ctx, 'jobs'),
      findings.length === 1 && before ? p('line.before', { n: 1 }) : sinceYours(findings),
    ];
  },
  service_new(findings, ctx) {
    const { how } = findings[0].facts;
    return some(
      onThings(findings, ctx, 'services'),
      findings.length === 1 && (how === 'runs' || how === 'temp') && p(`line.unit_${how}`),
      sinceYours(findings),
    );
  },
  ld_preload: (findings, ctx) =>
    some(
      onThings(findings, ctx, 'files'),
      findings.every((f) => f.facts.known) && p('line.preload_known', { n: findings.length }),
      sinceOrBefore(findings),
    ),
  kernel_module_new: (findings, ctx) => [onThings(findings, ctx, 'modules'), sinceYours(findings)],
  system_file_replaced(findings, ctx) {
    const n = findings.length;
    const where = onThings(findings, ctx, 'files');
    if (findings[0].facts.before) return [where, p('line.file_before', { n })];
    return [
      where,
      n === 1
        ? p('line.file_replaced', { since: at(findings[0].facts.since) })
        : p('line.files_replaced'),
    ];
  },
  sshd_config_changed(findings, ctx) {
    const moved = findings.length === 1 ? (findings[0].facts.moved ?? []) : [];
    const names = moved.map((k) =>
      Object.hasOwn(SECURITY_WORDS.setting, k) ? SECURITY_WORDS.setting[k] : k,
    );
    return [
      onMachines(findings, ctx),
      names.length > 0
        ? p('line.settings', { names: listOf(names), since: at(findings[0].facts.since) })
        : sinceYours(findings),
    ];
  },
  sudoers_changed(findings, ctx) {
    const f = findings[0].facts;
    const free = findings.length === 1 && f.was && f.free > f.was.free;
    return [
      onMachines(findings, ctx),
      free ? p('line.sudo_free', { since: at(f.since) }) : sinceYours(findings),
    ];
  },
  login_log_emptied: (findings, ctx) => [
    onThings(findings, ctx, 'files'),
    findings.length === 1
      ? p('line.log_gone', { since: at(findings[0].facts.at) })
      : p('line.logs_gone'),
  ],
  security_service_stopped: (findings, ctx) => [
    onThings(findings, ctx, 'services'),
    findings.length === 1 ? p('line.guard', { since: at(findings[0].facts.at) }) : p('line.guards'),
  ],
  dns_changed(findings, ctx) {
    const f = findings[0].facts;
    return [
      onMachines(findings, ctx),
      findings.length === 1 && f.servers?.length
        ? p('line.dns', { servers: listOf(f.servers), since: at(f.since) })
        : sinceYours(findings),
    ];
  },
  container_privileged: (findings, ctx) => [
    onThings(findings, ctx),
    p('line.whole_machine', { n: findings.length, machine: machine(ctx) }),
  ],
  container_docker_socket: (findings, ctx) => LINES.container_privileged(findings, ctx),
  container_host_disk: (findings, ctx) => [
    onThings(findings, ctx),
    findings.length === 1
      ? p('line.folders', { folders: listOf(findings[0].facts.folders ?? []) })
      : p('line.folders_many', { machine: machine(ctx) }),
  ],
  container_root(findings, ctx) {
    const all = findings.flatMap((f) => f.facts.workloads ?? []);
    const places = unique(
      findings.map((f) => f.facts.namespace ?? f.facts.project ?? '').filter(Boolean),
    ).sort();
    if (findings.length === 1 && all.length <= 3) {
      const names = listOf(unique(all.map((w) => w.name)));
      const f = findings[0].facts;
      return [
        f.namespace
          ? p('on.in', { names, namespace: f.namespace })
          : p('on.on', { names, node: f.node ?? '' }),
      ];
    }
    return ctx.side === 'kubernetes'
      ? [p('on.namespaces', { names: listOf(places), n: places.length })]
      : [p('on.projects', { names: listOf(places), n: places.length })];
  },
  cluster_admin_new(findings) {
    const names = listOf(subjects(findings));
    const f = findings[0].facts;
    if (f.anyone)
      return [
        p(
          findings.some((x) => x.facts.anyone === 'none')
            ? 'line.admin_anyone'
            : 'line.admin_anyone_login',
          { names },
        ),
      ];
    const since = at(f.createdAt);
    if (f.namespace) {
      const namespaces = unique(findings.map((x) => x.facts.namespace)).sort();
      return [
        findings.length === 1
          ? p('line.admin_new_in', { names, since, namespace: f.namespace })
          : p('line.admins_new_in', {
              names,
              namespaces: listOf(namespaces),
              n: namespaces.length,
            }),
      ];
    }
    return [
      findings.length === 1
        ? p('line.admin_new', { names, since })
        : p('line.admins_new', { names }),
    ];
  },
  image_unknown_source: (findings, ctx) => [
    onThings(findings, ctx),
    findings.length === 1
      ? p('line.image_new', { source: findings[0].facts.source })
      : p('line.images_new'),
  ],
  pod_host_network: (findings, ctx) => [
    onThings(findings, ctx),
    p('line.host_network', { n: findings.length, machine: machine(ctx) }),
  ],
  kernel_exploited: (findings, ctx) => [onMachines(findings, ctx), cveLine(findings)],
  package_exploited(findings, ctx) {
    const names = unique(findings.map((f) => f.facts.package)).sort();
    return [onMachines(findings, ctx, listOf(names)), cveLine(findings, names.length > 1)];
  },
  reboot_pending: (findings, ctx) => [
    onMachines(findings, ctx),
    p(
      findings.some((f) => f.facts.reason === 'kernel')
        ? 'line.restart_kernel'
        : 'line.restart_asked',
    ),
  ],
  os_end_of_life(findings, ctx) {
    const names = unique(findings.map((f) => f.facts.name));
    return [
      onMachines(findings, ctx),
      names.length === 1 && unique(findings.map((f) => f.facts.ended)).length === 1
        ? p(findings[0].facts.paid ? 'line.os_ended_paid' : 'line.os_ended', {
            os: names[0],
            date: date(findings[0].facts.ended),
          })
        : p('line.os_ended_many', { names: listOf(names) }),
    ];
  },
};

/** Where a row's findings are, for one fix of several. */
function placeOf(findings, ctx) {
  const f = findings[0].facts;
  if (findings[0].code === 'container_root') return LINES.container_root(findings, ctx)[0];
  if (findings[0].code === 'cluster_admin_new')
    return p('on.names_only', { names: listOf(subjects(findings)) });
  if (findings[0].code === 'package_exploited') return onMachines(findings, ctx, f.package);
  if (nameOf(findings[0]) && findings[0].code !== 'os_end_of_life') return onThings(findings, ctx);
  return onMachines(findings, ctx);
}

/** NODES in a step's values, by the servers it is for. */
function named(value, nodes) {
  if (value === NODES) return listOf(nodes);
  return value;
}

function whereOf(where, nodes, side) {
  if (where === 'kubectl' || where === 'own') return p(`where.${where}`);
  if (where === 'compose') return p('where.compose', { names: nodes[0] ?? '' });
  if (nodes.length <= 1) return p('where.here', { names: nodes[0] ?? '' });
  return p('where.each', { machine: machine({ side }) });
}

/** The ways to fix a row, each with the findings it is for: equal steps come once. */
function fixesOf(findings, ctx) {
  const groups = new Map();
  for (const f of findings) {
    const steps = stepsOf(f, ctx.side);
    const key = JSON.stringify(steps);
    if (!groups.has(key)) groups.set(key, { steps, findings: [] });
    groups.get(key).findings.push(f);
  }
  return [...groups.values()].map(({ steps, findings: its }) => {
    const nodes = unique(its.map((f) => f.facts.node).filter(Boolean)).sort();
    return {
      place: placeOf(its, ctx),
      findings: its,
      steps: steps.map((s) => ({
        text:
          s.text.key === 'step.restart' && nodes.length > 1
            ? p('step.restart_many', { machine: machine(ctx) })
            : s.text.values
              ? p(
                  s.text.key,
                  Object.fromEntries(
                    Object.entries(s.text.values).map(([k, v]) => [k, named(v, nodes)]),
                  ),
                )
              : s.text,
        ...(s.cmd ? { cmd: s.cmd, where: whereOf(s.where, nodes, ctx.side) } : {}),
      })),
    };
  });
}

/** A row's title; its noun follows how many things it is about, not on how many servers. */
function titleOf(id, findings, ctx) {
  const count = {
    package_exploited: () => unique(findings.map((f) => f.facts.package)).length,
    container_root: () => findings.reduce((n, f) => n + (f.facts.workloads ?? []).length, 0),
    ssh_key_new: () => prints(findings),
    user_new: () => unique(findings.map((f) => f.facts.user)).length,
    'user_admin:group': () => unique(findings.map((f) => f.facts.user)).length,
    'user_admin:root': () => unique(findings.map((f) => f.facts.user)).length,
    service_new: () => unique(findings.map((f) => f.facts.name)).length,
    kernel_module_new: () => unique(findings.map((f) => f.facts.name)).length,
    security_service_stopped: () => unique(findings.map((f) => f.facts.name)).length,
  }[id];
  const runtimes = unique(findings.map((f) => f.facts.runtime).filter(Boolean));
  const runtime =
    runtimes.length === 1 && Object.hasOwn(SECURITY_WORDS.runtime, runtimes[0])
      ? runtimes[0]
      : 'docker';
  return p(`title.${id.replace(':', '_')}`, {
    n: count ? count() : findings.length,
    machine: machine(ctx),
    ...(id === 'container_docker_socket' ? { runtime: p(`runtime.${runtime}`) } : {}),
  });
}

/** What a check is called in a list. */
export const checkName = (code, side) => p(`check.${code}`, { machine: p(`machine.${side}`) });

/** What a port check's row adds when it has no line of its own. */
const portLine = (findings, ctx) => [
  findings.every((f) => f.facts.node) && findings[0].code !== 'admin_page_open'
    ? onMachines(findings, ctx)
    : onThings(findings, ctx),
  ...reach(findings),
  ...guessed(findings),
];

/**
 * The rows of a cluster's findings, the most urgent first. `ctx`: `side`, and `machines`, how
 * many servers or nodes there are ("On all 3 servers").
 */
export function rowsOf(findings, ctx) {
  const rows = new Map();
  for (const f of findings) {
    if (!CHECKS[f.code]) continue;
    const id = rowId(f);
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id).push(f);
  }
  return [...rows]
    .map(([id, its]) => {
      const { area, level } = CHECKS[its[0].code];
      const worst = LEVELS.find((l) => its.some((f) => f.level === l));
      return {
        id,
        code: its[0].code,
        area,
        level: worst ?? level,
        findings: its,
        title: titleOf(id, its, ctx),
        line: (LINES[its[0].code] ?? portLine)(its, ctx),
        fixes: fixesOf(its, ctx),
      };
    })
    .sort(byUrgency);
}

/** How many rows are to fix in each area: the tiles' numbers. */
export function toFix(rows) {
  const out = {};
  for (const r of rows) out[r.area] = (out[r.area] ?? 0) + 1;
  return out;
}
