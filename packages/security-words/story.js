// SPDX-License-Identifier: AGPL-3.0-only
// An attack as one story (SPEC §4.20, ADR-357): what an incident's findings are together. Who came
// in where, what runs, what was left behind, and the steps that end it. The page draws it, the
// message says its headline, MCP answers with it. Everything in it is a stored fact: a line
// stands only between two things that share something (links.js), and where the way in isn't
// known it says so. With `now` it is the story as it was at that moment.
import { isLogin, isOutside, isProgram, KUBELET, placeKey, programKey, theirs } from './links.js';
import { templateOf } from './render.js';
import { kindKey, listOf } from './rows.js';
import { ACTS, takesBack } from './steps.js';

const p = (key, values) => (values ? { key, values } : { key });
const unique = (all) => [...new Set(all)];
const earliest = (all) => all.filter(Boolean).sort()[0];
const latest = (all) => all.filter(Boolean).sort().at(-1);

/** The most circles a drawing has; the others are counted. */
export const CIRCLES = 7;
/** What a program is, the worst first. */
const WORST = [
  'mining',
  'mining_pool',
  'attacking_others',
  'reverse_shell',
  'process_hidden',
  'fake_kernel_name',
  'run_memory_only',
  'run_from_tmp',
  'run_deleted',
  'exec_not_in_image',
  'scan_tool',
  'tor',
];
const IS = {
  mining: 'mines',
  mining_pool: 'mines',
  attacking_others: 'attacks',
  reverse_shell: 'typing',
  process_hidden: 'hides',
  fake_kernel_name: 'pretends',
  run_memory_only: 'memory',
  run_deleted: 'gone',
  exec_not_in_image: 'not_image',
  scan_tool: 'scans',
  tor: 'tor',
};
/** What a program did, rather than what it is: the thing it did it to is what is drawn. */
const ACTIONS = new Set([
  'server_shell',
  'container_shell',
  'secrets_read',
  'logs_wiped',
  'container_escape',
  'cloud_keys',
]);
/** What was changed: how it is drawn, what it is to them, and what it is once it is undone. */
const THINGS = {
  ssh_key_new: { kind: 'key', is: 'back_in', undone: 'deleted' },
  user_new: { kind: 'user', is: 'back_in', undone: 'deleted' },
  user_admin: { kind: 'user', is: 'can_all', undone: 'deleted' },
  cron_downloads: { kind: 'job', is: 'downloads', undone: 'deleted' },
  service_new: { kind: 'service', is: 'starts', undone: 'deleted' },
  ld_preload: { kind: 'file', is: 'loads', undone: 'deleted' },
  kernel_module_new: { kind: 'file', is: 'loads', undone: 'deleted' },
  system_file_replaced: { kind: 'file', is: 'replaced', undone: 'put_back' },
  sshd_config_changed: { kind: 'file', is: 'changed', undone: 'put_back' },
  sudoers_changed: { kind: 'file', is: 'can_all', undone: 'put_back' },
  dns_changed: { kind: 'file', is: 'changed', undone: 'put_back' },
  security_service_stopped: { kind: 'service', is: 'turned_off', undone: 'put_back' },
  login_log_emptied: { kind: 'log', is: 'emptied' },
  logs_wiped: { kind: 'log', is: 'emptied' },
  secrets_read: { kind: 'secret', is: 'read' },
  container_escape: { kind: 'machine', is: 'reached' },
  cloud_keys: { kind: 'secret', is: 'asked' },
  cluster_admin_new: { kind: 'user', is: 'can_all', undone: 'deleted' },
};
const SECRETS = new Set(['shadow', 'ssh-key', 'cloud', 'kube', 'token']);
const secretOf = (f) => (SECRETS.has(f.file) ? f.file : 'other');
const LOGIN_LOG = /^(auth\.log|secure|wtmp|btmp|lastlog|faillog|audit\.log|journal)$/;

/** Only somebody who is root there could do these. */
const NEEDS_ROOT = new Set([
  'user_new',
  'user_admin',
  'service_new',
  'ld_preload',
  'kernel_module_new',
  'system_file_replaced',
  'sshd_config_changed',
  'sudoers_changed',
  'dns_changed',
  'security_service_stopped',
]);

/** A finding as it was at a moment: what came later isn't there yet. */
function asOf(i, now) {
  if (!now) return i;
  const then = (iso) => (iso && iso <= now ? iso : undefined);
  const { to } = i.facts;
  return {
    ...i,
    facts: to ? { ...i.facts, to: to.filter((t) => t.at <= now) } : i.facts,
    over: then(i.over),
    frozen: then(i.frozen),
    away: then(i.away),
    unseen: undefined,
  };
}

const isBreakIn = (i) => i.level === 'break-in';
const runs = (i) => !i.over && !i.frozen;
/** Known to be of the attack, rather than linked to it. */
const isTheirs = (i) => isBreakIn(i) || i.link === 'sign';
/** A break-in by what a program did: a step out of a container, a shell through an open port. */
const isDeed = (i) => isBreakIn(i) && isProgram(i) && ACTIONS.has(i.code);
const boxed = (f) => f.kind === 'container' || f.namespace !== undefined;
const at = (node, w) => {
  const key = placeKey(node, w);
  return key && `place ${key}`;
};
const nameOf = (f) => (f.name ?? '').replace(/\.service$/, '');
/** The name of a program for a title: its file where the whole path is long. */
const short = (path) => (path.length <= 24 ? path : `…/${path.slice(path.lastIndexOf('/') + 1)}`);

// ------------------------------------------------------------------ the drawing

/** The circles and lines of an attack. */
function draw(items, ctx) {
  const circles = new Map();
  const lines = new Map();
  const known = theirs(items);
  const put = (id, make, item) => {
    const c = circles.get(id) ?? { id, items: [], from: null, ...make };
    circles.set(id, c);
    if (item) {
      c.items.push(item);
      c.at = earliest([c.at, item.at]);
    }
    return c;
  };
  const line = (from, to, live = false) => {
    if (!from || !to || from === to) return;
    const id = `${from.id} > ${to.id}`;
    const before = lines.get(id);
    if (before) before.live ||= live;
    else lines.set(id, { from: from.id, to: to.id, live });
  };
  /** Whether one came from the other, itself or through others. */
  const cameFrom = (c, other) => {
    for (let x = c; x; x = x.from) if (x === other) return true;
    return false;
  };
  /**
   * One leads to the other: the first that does is where it stands in the drawing. Programs that
   * start each other in a ring stand behind the one that was seen first.
   */
  const leads = (from, to, live) => {
    if (from && !to.from && !cameFrom(from, to)) to.from = from;
    line(from, to, live);
  };
  const who = (address, item) =>
    isOutside(address)
      ? put(`who ${address}`, { kind: 'who', side: 'left', title: address }, item)
      : null;
  /** The container, pod or service something runs in; none for what belongs to nobody. */
  const place = (f, item) => {
    const id = at(f.node ?? '', f);
    if (!id || (f.kind === 'process' && !item && !circles.has(id))) return null;
    const c = put(id, { kind: boxed(f) ? 'box' : 'app', title: nameOf(f) }, item);
    c.target = { ...c.target, ...f };
    return c;
  };
  const program = (node, w, path) => circles.get(`program ${programKey(node, w, path)}`);
  const login = (node, from) => from?.user && circles.get(`login ${node} ${from.user}`);

  // Who logged in, and which open port somebody used.
  for (const i of items) {
    const f = i.facts;
    if (isLogin(i.code) && f.user) {
      const c = put(
        `login ${f.node} ${f.user}`,
        { kind: 'login', title: p('thing.login'), target: f },
        i,
      );
      leads(who(f.addr, i), c);
    }
    const door =
      i.code === 'docker_api_open' ? 'docker' : i.code === 'container_shell' && 'kubelet';
    if (door && f.used) {
      const port = f.port ?? f.from?.port ?? KUBELET;
      const c = put(
        `port ${f.node} ${port}`,
        { kind: 'door', door, port, title: p(`thing.${door}_port`), target: f },
        i,
      );
      leads(who(f.addr ?? f.from?.addr, i), c);
      const box = place(f, i);
      if (box && door === 'docker') box.made = 'outside';
      if (box) leads(c, box);
    }
  }
  // What runs. A shell that a server started is told where it was started.
  for (const i of items) {
    const its = i.code === 'server_shell' && place(i.facts, i);
    if (its) its.shell = true;
    else if (isProgram(i) && !ACTIONS.has(i.code)) {
      const f = i.facts;
      const c = put(
        `program ${programKey(f.node ?? '', f, f.path)}`,
        { kind: 'program', title: f.path || p('thing.memory') },
        i,
      );
      if (i.code === 'reverse_shell') c.title = p('thing.shell');
      c.target = { ...c.target, ...f, to: addressesOf(c.items) };
    }
  }
  // What each of them came from: another program of theirs, its place, a login, a job or a service.
  const began =
    earliest(items.filter(isBreakIn).map((i) => i.at)) ?? earliest(items.map((i) => i.at));
  for (const c of [...circles.values()].filter((c) => c.kind === 'program')) {
    const f = c.target;
    const node = f.node ?? '';
    const box = place(f);
    if (box && !box.shell && f.made && isNear(f.made, began)) box.made ??= 'then';
    if (box) box.at = earliest([box.at, box.made === 'then' ? f.made : c.at]);
    const first = (f.of !== undefined && program(node, f, f.of)) || box || login(node, f.from);
    if (first) leads(first, c);
    // Whoever sits at the other end of a shell reaches it through its place.
    if (f.tied && known.addresses.has(f.tied.addr)) {
      const live = c.items.some((i) => i.facts.tied && runs(i));
      leads(who(f.tied.addr, c.items[0]), box ?? c, live);
      if (box) line(box, c, live);
    }
    for (const t of f.to ?? [])
      if (known.addresses.has(t.addr) && !(box ?? c).from)
        leads(who(t.addr, c.items[0]), box ?? c, !!t.open && c.items.some(runs));
  }
  // What they changed, read or reached.
  for (const i of items) {
    const thing = THINGS[i.code];
    if (!thing) continue;
    const f = i.facts;
    const node = f.node ?? '';
    const c = put(`thing ${i.id}`, { kind: thing.kind, title: thingName(i, ctx), target: f }, i);
    const by = isProgram(i) ? { path: f.path, where: f, from: f.from } : f.by;
    if (by && typeof by === 'object') {
      const where = { ...by.where, node };
      const first =
        (by.path !== undefined && program(node, by.where, by.path)) ||
        place(where) ||
        login(node, by.from);
      if (first) leads(first, c);
    } else if (f.user) leads(login(node, f), c);
    if (i.code === 'cron_downloads') {
      // It started one of their programs, or will again.
      const id = i.key.slice(node.length + 1);
      c.starts = [...circles.values()].some(
        (x) => x.kind === 'program' && x.target.node === f.node && x.target.from?.job === id,
      );
      for (const x of circles.values())
        if (x.kind === 'program' && x.target.from?.job === id && !x.from) leads(c, x);
    }
    if (i.code === 'service_new')
      for (const x of circles.values())
        if (x.kind === 'program' && x.target.from?.unit === f.name && !x.from) leads(c, x);
  }
  // Whom it talks to.
  for (const c of [...circles.values()].filter((c) => c.kind === 'program')) {
    const moving = c.items.some(runs);
    for (const t of c.target.to ?? []) {
      if (known.addresses.has(t.addr) || t.what === 'cloud') continue;
      const [id, kind, title] =
        t.what === 'pool'
          ? ['pool', 'pool', p('thing.pool')]
          : t.what === 'tor'
            ? ['tor', 'tor', p('thing.tor')]
            : [`address ${t.addr}`, 'address', t.addr];
      if (kind === 'address' && !isOutside(t.addr)) continue;
      const out = put(id, { kind, side: 'right', title });
      out.at = earliest([out.at, t.at]);
      line(c, out, moving && !!t.open);
    }
    const scan = c.items.find((i) => i.code === 'attacking_others');
    if (scan) {
      const out = put('others', { kind: 'others', side: 'right', title: p('thing.others') });
      out.at = earliest([out.at, scan.at]);
      line(c, out, runs(scan));
    }
  }
  for (const i of items)
    if (i.facts.destination) {
      const from = place(i.facts, i);
      const title = i.facts.destination;
      const out = put(`address ${title}`, { kind: 'address', side: 'right', title }, i);
      line(from, out);
    }
  return { circles, lines: [...lines.values()], began };
}

/**
 * Whom a program talks to, by all that was found of it. An agent that started again has forgotten
 * that an address is a pool's: what the finding before knew of it still holds. Whether something is
 * connected is said by what sees it now.
 */
function addressesOf(items) {
  const all = new Map();
  for (const i of [...items].sort((a, b) => Number(!!b.unseen) - Number(!!a.unseen)))
    for (const t of i.facts.to ?? []) {
      const id = `${t.addr} ${t.port}`;
      const before = all.get(id);
      all.set(id, { ...before, ...t, at: earliest([before?.at, t.at]), open: t.open });
    }
  return [...all.values()];
}

const NEAR_MS = 10 * 60_000;
/** Made when the attack began, or since. */
const isNear = (made, began) => Date.parse(made) >= Date.parse(began) - NEAR_MS;

/** What a changed thing is called. */
function thingName(i, ctx) {
  const f = i.facts;
  switch (i.code) {
    case 'system_file_replaced':
      return short(f.file ?? '');
    case 'security_service_stopped':
      return nameOf(f);
    case 'login_log_emptied':
    case 'logs_wiped':
      return p(LOGIN_LOG.test(f.file ?? '') ? 'thing.log' : 'thing.log_other');
    case 'secrets_read':
      return p(`thing.read_${secretOf(f)}`);
    case 'container_escape':
      return p('thing.machine', { machine: p(`machine.${ctx.side}`) });
    case 'cron_downloads':
      return p(f.namespace !== undefined ? 'thing.cronjob' : 'thing.cron_downloads');
    default:
      return p(`thing.${i.code}`);
  }
}

// ------------------------------------------------------------------ the steps

/** What ends the attack, in the order to do it. */
function stepsOf(items, around, circles, ctx) {
  const { side, marks = {}, now } = ctx;
  const steps = new Map();
  /** `seen`: when the agent saw that it is done; none for what it can't see. */
  const add = (id, step, seen) => {
    const before = steps.get(id);
    if (before) {
      before.items.push(...step.items);
      before.seen = before.seen && seen ? latest([before.seen, seen]) : undefined;
      return;
    }
    steps.set(id, { id, sees: true, ...step, seen });
  };
  const all = [...circles.values()];
  const over = (its) =>
    its.length > 0 && its.every((i) => i.over || i.frozen)
      ? latest(its.map((i) => earliest([i.over, i.frozen])))
      : undefined;

  // 1. Stop what runs: programs, and what did a thing that is a break-in by itself.
  const running = [
    ...all.filter((c) => c.kind === 'program'),
    ...items.filter(isDeed).map((i) => {
      const thing = circles.get(`thing ${i.id}`)?.id;
      return { id: thing ?? at(i.facts.node ?? '', i.facts), items: [i], target: i.facts };
    }),
  ];
  const inside = (box) => running.filter((c) => at(c.target.node ?? '', c.target) === box.id);
  const covered = new Set();
  for (const box of all.filter((c) => c.kind === 'box' && c.made)) {
    const its = unique([...box.items, ...inside(box).flatMap((c) => c.items)]);
    if (!worthStopping(its)) continue;
    for (const c of inside(box)) covered.add(c);
    const mines = its.some((i) => /^mining/.test(i.code));
    const f = box.target;
    if (f.namespace !== undefined) {
      const act = ACTS.drop(f);
      add(
        `drop ${box.id}`,
        {
          kind: 'stop',
          title: p('do.drop', { name: nameOf(f) }),
          text: [p(act.cmd ? 'how.drop' : 'how.drop_words')],
          ...act,
          node: f.node,
          items: its,
          circle: box.id,
        },
        over(its),
      );
    } else
      add(
        `freeze ${box.id}`,
        {
          kind: 'stop',
          title: p('do.freeze'),
          text: [p(mines ? 'how.freeze_mining' : 'how.freeze')],
          ...ACTS.freeze(f),
          node: f.node,
          items: its,
          circle: box.id,
        },
        over(its),
      );
  }
  // An app they came in through is stopped as a whole, with what they run in it.
  const hijacked = all.filter((c) => c.shell && c.made !== 'outside');
  for (const c of hijacked)
    if (ACTS.offline(c.target).cmd) for (const x of inside(c)) covered.add(x);
  const programs = running.filter((c) => !covered.has(c));
  programs.sort((a, b) => unsure(a) - unsure(b) || worst(a) - worst(b));
  // The pods of a workload that ran one of these: more than one, and it comes with the workload.
  const pods = new Map();
  for (const { target: f } of programs)
    if (f.namespace !== undefined) pods.set(at('', f), new Set(pods.get(at('', f))).add(f.pod));
  for (const c of programs) {
    if (!worthStopping(c.items)) continue;
    const f = c.target;
    const whole = !!f.again || pods.get(at('', f))?.size > 1;
    const { id, text, ...step } = whole ? stopAll(f) : stopOf(c, f);
    add(
      id,
      {
        kind: 'stop',
        ...step,
        // One that only hangs together with theirs may be yours all the same.
        text: unsure(c) ? [p('how.unsure'), ...text] : text,
        node: f.node,
        items: [...c.items],
        circle: c.id,
      },
      over(c.items),
    );
  }

  // 2. Close the way in.
  for (const c of all.filter((c) => c.kind === 'door')) {
    const its = items.filter(
      (i) => i.link === 'door' && i.facts.node === c.target.node && portOf(i) === c.port,
    );
    add(
      `close ${c.id}`,
      {
        kind: 'close',
        title: p(`do.${c.door}_port`),
        text: [p(c.door === 'docker' ? 'how.port' : 'how.kubelet')],
        ...ACTS.close(c.port, side),
        node: c.target.node,
        items: [...its],
        circle: c.id,
        sees: its.length > 0,
      },
      over(its),
    );
  }
  for (const c of all.filter((c) => c.kind === 'login')) {
    const f = c.target;
    const [key, how, values] =
      f.way === 'password'
        ? ['password', 'password']
        : f.way === 'key' && f.key
          ? ['key_stolen', 'key_stolen', { print: f.key }]
          : ['way', 'way', { user: f.user }];
    add(
      `close ${c.id}`,
      {
        kind: 'close',
        title: p(`do.${key}`, { user: f.user }),
        text: [p(`how.${how}`, values)],
        node: f.node,
        items: [...c.items],
        circle: c.id,
        sees: false,
      },
      over(c.items),
    );
  }
  for (const c of hijacked) {
    const act = ACTS.offline(c.target);
    const how = !act.cmd ? 'offline_words' : act.cmd.includes(' logs ') ? 'offline_log' : 'offline';
    add(
      `offline ${c.id}`,
      {
        kind: 'close',
        title: p('do.offline', { name: nameOf(c.target) }),
        text: [p(`how.${how}`)],
        ...act,
        node: c.target.node,
        items: unique([
          ...c.items.filter((i) => i.code === 'server_shell'),
          ...(act.cmd ? inside(c).flatMap((x) => x.items) : []),
        ]),
        circle: c.id,
        sees: boxed(c.target),
      },
      earliest(c.items.map((i) => i.away)),
    );
  }

  // 3. Take back what they left, and change what they read.
  for (const i of [...items].sort((a, b) => cmp(a.at, b.at))) {
    const undo = takesBack(i, side);
    const c = circles.get(`thing ${i.id}`);
    if (undo && c)
      add(
        `undo ${i.id}`,
        {
          kind: 'undo',
          ...undoOf(i, undo),
          ...(undo.cmd ? { cmd: undo.cmd, where: undo.where } : {}),
          node: i.facts.node,
          items: [i],
          circle: c.id,
        },
        i.over,
      );
    if (i.code === 'secrets_read') {
      const what = secretOf(i.facts);
      const { node = '' } = i.facts;
      add(
        `secret ${what} ${at(node, i.facts) ?? node}`,
        {
          kind: 'secret',
          title: p(`do.read_${what}`, { node, name: nameOf(i.facts) || node }),
          text: [p(`how.read_${what}`, { machine: p(`machine.${side}`) })],
          node,
          items: [i],
          circle: `thing ${i.id}`,
          sees: false,
        },
        undefined,
      );
    }
  }

  // 4. What only came at the same time is asked about.
  for (const i of around) {
    const undo = takesBack(i, side);
    if (!undo || !THINGS[i.code]) continue;
    add(
      `maybe ${i.id}`,
      {
        kind: 'maybe',
        title: p('do.maybe', { name: thingName(i, ctx) }),
        text: [p('how.maybe'), undo.text],
        ...(undo.cmd ? { cmd: undo.cmd, where: undo.where } : {}),
        node: i.facts.node,
        items: [i],
      },
      i.over,
    );
  }

  // 5. Leave what can't be trusted again.
  for (const last of lastSteps(items, all, side)) add(last.id, { ...last, sees: false }, undefined);

  /**
   * What the agent still sees isn't done because somebody says so, or said so before it came back.
   * A port is another thing: a firewall outside the machine may keep strangers out of it.
   */
  const there = (i) => runs(i) && !i.unseen && !isLogin(i.code) && i.link !== 'door';
  return [...steps.values()].map(({ seen, items: its, ...s }) => {
    const still = s.sees && its.some(there);
    const mark = marks[s.id];
    const marked = mark && !still && (!now || mark.at <= now) ? mark.at : undefined;
    const done = seen ?? marked;
    // What the agent would see, if it could: then somebody has to say so.
    const hidden = s.sees && done === undefined && !still && its.some((i) => i.unseen && runs(i));
    return {
      ...s,
      text: hidden ? [...s.text, p('how.unseen')] : s.text,
      ...(s.where === 'here' ? { where: p('where.here', { names: s.node ?? '' }) } : {}),
      ...(s.where === 'kubectl' ? { where: p('where.kubectl') } : {}),
      items: unique(its.map((i) => i.id)),
      /** Whether "I did it" can be said of it, and whether "Yes, it's ours" is an answer to it. */
      mark: !still && s.kind !== 'maybe',
      ours: s.kind === 'maybe' || (s.kind === 'stop' && !its.some(isTheirs)),
      done: done !== undefined,
      ...(done === undefined ? {} : { at: done, how: seen ? 'seen' : 'marked' }),
    };
  });
}

const portOf = (i) => (i.code === 'kube_api_open' ? KUBELET : i.facts.port);
const worst = (c) =>
  Math.min(...c.items.map((i) => WORST.indexOf(i.code)).map((n) => (n < 0 ? WORST.length : n)));
const unsure = (c) => !c.items.some(isTheirs);
/** Not what had ended by itself before anybody could stop it. */
const worthStopping = (its) => its.some((i) => !i.over || i.over > i.found);

/** A program that a workload brings with each of its pods: only the whole of it can be stopped. */
function stopAll(f) {
  const act = ACTS.offline(f);
  const name = nameOf(f);
  return {
    id: `offline ${at('', f)}`,
    title: p('do.offline', { name }),
    text: [p(act.cmd ? 'how.again' : 'how.again_words', { name })],
    ...act,
  };
}

/** How one program is ended, and what the step is called. */
function stopOf(c, f) {
  const has = (code) => c.items.some((i) => i.code === code);
  if (f.namespace !== undefined) {
    const act = ACTS.end(f);
    return {
      id: `pod ${f.namespace}/${f.pod ?? f.name}`,
      title: p('do.end_pod', { name: nameOf(f) }),
      text: [p('how.end_pod')],
      ...act,
    };
  }
  if (has('reverse_shell') && f.tied) {
    const act = ACTS.endShell(f);
    return {
      id: f.kind === 'container' ? `box ${f.node} ${f.name}` : `shell ${f.node} ${f.tied.addr}`,
      title: p('do.end_shell'),
      text: [f.kind === 'container' ? p('how.end_box') : p('how.end_shell', { addr: f.tied.addr })],
      ...act,
    };
  }
  const its = f.kind === 'container' ? `${f.node} ${f.name}` : f.node;
  if (!f.path)
    return {
      id: `memory ${its}`,
      title: p('do.end_memory'),
      text: [p('how.end_memory')],
      ...ACTS.end(f),
    };
  const act = has('fake_kernel_name') ? ACTS.endFalseName() : ACTS.end(f);
  const box = f.kind === 'container' && act.cmd?.includes('docker restart');
  return {
    id: box ? `box ${its}` : `end ${its} ${f.path}`,
    title: p('do.end', { name: short(f.path) }),
    text: [p(!act.cmd ? 'how.end_words' : box ? 'how.end_box' : 'how.end', { path: f.path })],
    ...act,
  };
}

/** The words of a step that takes something back. */
function undoOf(i, undo) {
  const f = i.facts;
  const name = f.namespace !== undefined ? `${f.namespace}/${f.name}` : (f.name ?? '');
  switch (i.code) {
    case 'ssh_key_new':
      return {
        title: p('do.ssh_key_new'),
        text: [
          p(undo.cmd ? 'how.ssh_key_new' : 'how.ssh_key_words', { line: f.line, user: f.user }),
        ],
      };
    case 'user_new':
      return { title: p('do.user_new'), text: [p('how.user_new', { user: f.user })] };
    case 'user_admin': {
      const key = f.group === 'uid0' ? 'user_admin_root' : 'user_admin';
      return { title: p(`do.${key}`), text: [p(`how.${key}`, { user: f.user, group: f.group })] };
    }
    case 'cron_downloads':
      if (f.namespace !== undefined)
        return { title: p('do.cronjob'), text: [p('how.cronjob', { name })] };
      return {
        title: p('do.cron_downloads'),
        text: [
          undo.cmd
            ? p('how.cron_downloads', { name })
            : p('how.cron_words', { name: f.file ?? name }),
        ],
      };
    case 'service_new':
      return { title: p('do.service_new'), text: [p('how.service_new', { name })] };
    default:
      return {
        title: p(`do.${i.code}`, { file: short(f.file ?? ''), name: nameOf(f) }),
        text: [undo.text],
      };
  }
}

/** The machine or app they were in: what to do with it in the end. */
function lastSteps(items, circles, side) {
  const root = unique(items.filter(wasRoot).map((i) => i.facts.node)).filter(Boolean);
  const on = root.length > 0 ? root : unique(items.map((i) => i.facts.node).filter(Boolean));
  const step = (id, title, text, nodes) => ({
    id,
    kind: 'move',
    title,
    text: [text],
    items: [],
    ...(nodes ? { nodes } : {}),
  });
  if (side === 'kubernetes' && root.length > 0)
    return root.map((node) =>
      step(`replace ${node}`, p('do.replace', { node }), p('how.replace', { node }), [node]),
    );
  const boxes = circles.filter((c) => c.kind === 'box' && !c.made);
  const outside = items.some((i) => isBreakIn(i) && i.facts.node && !boxed(i.facts));
  if (root.length === 0 && boxes.length > 0 && !outside)
    return boxes.map((c) =>
      step(`secrets ${c.id}`, p('do.secrets', { name: nameOf(c.target) }), p('how.secrets')),
    );
  if (side === 'kubernetes')
    return on.map((node) =>
      step(`replace ${node}`, p('do.replace', { node }), p('how.move_unsure', { node }), [node]),
    );
  const node = listOf(on);
  return [
    step(
      `move ${on.join(' ')}`,
      p('do.move'),
      p(root.length > 0 ? 'how.move' : 'how.move_unsure', { node }),
      on,
    ),
  ];
}

/** Whether somebody was root on the machine itself: they did what only root can. */
function wasRoot(i) {
  const f = i.facts;
  if (i.link === 'time' || i.link === 'door') return false;
  if (i.code === 'docker_api_open') return !!f.used;
  if (i.code === 'container_escape') return isBreakIn(i);
  if (i.code === 'cron_downloads') return /^\/etc\//.test(f.file ?? '');
  if (i.code === 'ssh_key_new') return !!f.root;
  if (isLogin(i.code)) return f.user === 'root';
  if (NEEDS_ROOT.has(i.code)) return true;
  // In a container with the machine's full power, root there is root here.
  return isBreakIn(i) && (boxed(f) ? !!f.power : !!f.root);
}

// ------------------------------------------------------------------ the story

/** How a circle looks now, and the word under it. */
function look(c, ctx, { left, doneSteps }) {
  const its = c.items;
  const over = its.length > 0 && its.every((i) => i.over);
  const frozen = !over && its.length > 0 && its.every((i) => i.over || i.frozen);
  const done = doneSteps.has(c.id);
  switch (c.kind) {
    case 'who':
      return left ? ['gone', 'locked_out'] : ['bad', 'stranger'];
    case 'door':
      if (done) return ['fixed', 'closed'];
      return ['bad', c.door === 'docker' ? 'no_password' : 'answers'];
    case 'login':
      return done || over ? ['fixed', 'closed'] : ['bad', 'as', { user: c.target.user }];
    case 'box':
    case 'app':
      if (c.made) {
        if (over || done) return frozen ? ['frozen', 'frozen'] : ['fixed', 'stopped'];
        return ['bad', c.made === 'outside' ? 'their_container' : 'new_then'];
      }
      if (c.items.some((i) => i.away)) return ['fixed', 'offline'];
      if (done) return ['fixed', c.shell ? 'offline' : 'stopped'];
      if (c.shell) return ['bad', 'shell'];
      return [
        left && its.every((i) => i.over) ? 'fixed' : 'odd',
        c.target.kind === 'container' ? 'your_container' : 'your_app',
      ];
    case 'program': {
      if (over) return ['fixed', 'stopped'];
      if (frozen) return ['frozen', 'frozen'];
      return [its.some(isBreakIn) ? 'bad' : 'odd', programIs(c)];
    }
    case 'pool':
      return c.live ? ['bad', 'gets_coins'] : ['gone', 'gets_nothing'];
    case 'tor':
      return c.live ? ['bad', 'hides_way'] : ['gone', 'gets_nothing'];
    case 'others':
      return c.live ? ['bad', 'attacked'] : ['gone', 'left_alone'];
    case 'address':
      return c.live ? ['odd', 'talks_to'] : ['gone', 'talked_to'];
    default: {
      const [i] = its;
      const thing = THINGS[i.code];
      if (thing.undone && (over || done)) return ['fixed', thing.undone];
      const is =
        i.code !== 'cron_downloads'
          ? thing.is
          : c.starts
            ? 'restarts'
            : i.facts.how === 'temp'
              ? 'runs_temp'
              : thing.is;
      return [i.link === 'sign' || i.link === 'linked' ? 'bad' : 'odd', is];
    }
  }
}

/** What a program is; that it mines is seen from the pool beside it. */
function programIs(c) {
  const codes = c.items.map((i) => i.code).sort((a, b) => WORST.indexOf(a) - WORST.indexOf(b));
  const pool = (c.target.to ?? []).some((t) => t.what === 'pool');
  const code = (pool && codes.find((x) => !/^mining/.test(x))) || codes[0];
  if (code === 'run_from_tmp' || code === 'exec_not_in_image') {
    const file = c.target.path.slice(c.target.path.lastIndexOf('/') + 1);
    if (file.startsWith('.') || c.items.some((i) => i.facts.signs?.includes('dot'))) return 'dot';
    if (code === 'run_from_tmp') return 'temp';
  }
  return IS[code] ?? 'program';
}

/** Which circles are drawn when there are too many. */
const RANK = { who: 0, door: 1, login: 1, box: 2, app: 2, program: 3, pool: 4, others: 4 };
const rank = (c) =>
  (RANK[c.kind] ?? (c.side === 'right' ? 6 : 5)) + (c.kind === 'program' ? worst(c) / 100 : 0);

/**
 * The story of `all`, an incident's findings. `ctx`: `side`; `name`, the cluster's or fleet's;
 * `marks`, the steps somebody said are done; `told`, when WatchLog said it; `ended`; `silent`,
 * the machines that stopped sending (the story says it of its own); and `now` for the story at a
 * moment of its past.
 */
export function storyOf(all, ctx) {
  const { side, now } = ctx;
  const seen = all.filter((i) => !now || i.at <= now).map((i) => asOf(i, now));
  const items = seen.filter((i) => i.link !== 'time');
  const around = seen.filter((i) => i.link === 'time');
  const { circles, lines, began } = draw(
    items.filter((i) => i.link !== 'door'),
    ctx,
  );
  const steps = stepsOf(items, around, circles, ctx);
  const signs = items.filter((i) => i.link !== 'door');
  const boxes = [...circles.values()].filter((c) => c.kind === 'box' && c.made);
  // What nobody can look at any more is over when somebody says that it is.
  const dealt = new Set(steps.filter((s) => s.how === 'marked').flatMap((s) => s.items));
  const goes = (i) => runs(i) && !dealt.has(i.id);
  const running =
    signs.some((i) => isBreakIn(i) && isProgram(i) && goes(i)) ||
    boxes.some((c) => c.items.some(goes));
  const open = steps.filter((s) => !s.done && s.kind !== 'move' && s.kind !== 'maybe');
  const wayKnown = [...circles.values()].some(
    (c) => c.kind === 'door' || c.kind === 'login' || c.shell,
  );
  const inIt =
    signs.some(isDeed) ||
    [...circles.values()].some((c) => c.kind === 'program' || c.kind === 'door' || c.made);
  const someone = inIt || [...circles.values()].some((c) => c.kind === 'login');
  const state =
    signs.length === 0
      ? 'before'
      : running
        ? 'inside'
        : open.length > 0
          ? inIt
            ? 'was'
            : someone
              ? 'got_in'
              : 'signs'
          : wayKnown
            ? 'out'
            : 'stopped';

  const { nodes, where, on } = whereOf(signs, ctx);
  const silent = (ctx.silent ?? []).filter((n) => nodes.includes(n));
  const last = steps.findLast((s) => s.kind === 'move');
  const machine = p(`machine.${side}`);

  // What is drawn: seven at most, each beside the nearest one that is drawn too.
  const live = new Set(lines.filter((l) => l.live).flatMap((l) => [l.from, l.to]));
  // Somebody outside is still talked to while what talks to them runs, connected this minute or not.
  const goesOn = (id) => circles.get(id).items.some(goes);
  for (const c of circles.values())
    c.live =
      live.has(c.id) ||
      (c.side === 'right' && (goesOn(c.id) || lines.some((l) => l.to === c.id && goesOn(l.from))));
  const doneSteps = new Set();
  for (const c of circles.values()) {
    const its = steps.filter((s) => s.circle === c.id);
    if (its.length > 0 && its.every((s) => s.done)) doneSteps.add(c.id);
  }
  const left = !running && open.length === 0;
  // While something of theirs runs, what ended before gives way to it.
  const past = (c) => {
    if (!running || RANK[c.kind] === undefined) return 0;
    const inIt = [...circles.values()].filter((x) => x.from === c).flatMap((x) => x.items);
    const its = c.items.length > 0 ? c.items : inIt;
    return its.length > 0 && its.every((i) => i.over) ? 1 : 0;
  };
  const order = [...circles.values()].sort(
    (a, b) => past(a) - past(b) || rank(a) - rank(b) || cmp(a.at, b.at),
  );
  const shown = new Set(order.slice(0, CIRCLES).map((c) => c.id));
  const finish = (c) => {
    const [as, is, values] = look(c, ctx, { left, doneSteps });
    return {
      id: c.id,
      kind: c.kind,
      side: c.side ?? 'inside',
      depth: depthOf(c),
      state: as,
      title: c.title,
      sub: p(`is.${is}`, { machine, ...values }),
      at: c.at,
      items: unique(c.items.map((i) => i.id)),
      steps: steps.filter((s) => s.circle === c.id).map((s) => s.id),
    };
  };
  const visible = (id) => {
    let c = circles.get(id);
    while (c && !shown.has(c.id)) c = c.from;
    return c?.id;
  };
  const drawn = new Map();
  for (const l of lines) {
    const from = visible(l.from);
    if (!from || !shown.has(l.to) || from === l.to) continue;
    const key = `${from} > ${l.to}`;
    drawn.set(key, { from, to: l.to, live: l.live || !!drawn.get(key)?.live });
  }

  return {
    state,
    began: earliest([began, ...signs.map((i) => i.at)]),
    title: p(`story.${state}`, { where, on }),
    text: textOf(),
    /** Said when nobody knows how they came in. */
    way: !wayKnown && (someone || state === 'stopped') ? wayText() : null,
    ...(silent.length > 0
      ? { silent: p('story.silent', { names: listOf(silent), n: silent.length }) }
      : {}),
    frame: {
      title: where,
      sub:
        side === 'kubernetes'
          ? p('story.your_kubernetes')
          : p('story.your_servers', { n: Math.max(nodes.length, 1) }),
    },
    nodes,
    circles: order.filter((c) => shown.has(c.id)).map(finish),
    more: order.filter((c) => !shown.has(c.id)).map(finish),
    lines: [...drawn.values()],
    around: around.map((i) => ({ id: i.id, title: thingNameOr(i, ctx), at: i.at })),
    steps,
    done: steps.filter((s) => s.done).length,
    moments: momentsOf(signs, circles, steps, ctx),
  };

  function textOf() {
    if (state === 'before') return p('story.nothing_yet');
    if (state === 'inside') return p(`story.${doing(signs.filter(goes), boxes)}`, { machine });
    if (state === 'was') {
      const linked = open.some((s) => s.kind === 'stop' && s.ours);
      return p(linked ? 'story.linked' : 'story.back', { n: open.length });
    }
    if (state === 'got_in') {
      const f = signs.find((i) => isLogin(i.code)).facts;
      return signs.some((i) => i.code === 'login_after_guessing')
        ? p('story.guessed', { user: f.user })
        : p('story.left');
    }
    if (state === 'signs') return p('story.left');
    // The headline says already that nothing of theirs is running.
    const then = state === 'stopped' ? 'story.now' : 'story.then';
    if (last?.id.startsWith('secrets')) return p(`${then}_secrets`);
    return side === 'kubernetes'
      ? p(`${then}_replace`, { node: listOf(nodes) })
      : p(`${then}_move`, { machine });
  }
  function wayText() {
    const doors = unique(items.filter((i) => i.link === 'door' && !i.over).map(doorName));
    return doors.length > 0
      ? p('story.unknown_doors', { doors: listOf(doors) })
      : p('story.unknown_way');
  }
}

const cmp = (a = '', b = '') => (a < b ? -1 : a > b ? 1 : 0);
/** What stands open there, for whoever wonders how they came in. */
const DOORS = {
  docker_api_open: 'docker',
  kube_api_open: 'kubelet',
  redis_open: 'redis',
  postgres_open: 'postgres',
  mysql_open: 'mysql',
  mongodb_open: 'mongodb',
};
function doorName(i) {
  if (i.code === 'ssh_password') return templateOf('check.ssh_password');
  const key = kindKey(DOORS[i.code] ?? i.facts.app ?? i.facts.what);
  return key ? templateOf(key) : `port ${i.facts.port}`;
}
/** How far inside it is: what they came in through is first. */
function depthOf(c) {
  if (c.side) return c.side === 'left' ? 0 : 4;
  let n = 1;
  for (let x = c.from; x && !x.side && n < 3; x = x.from) n++;
  // What was changed without anybody seeing by whom stands behind what they came in through.
  return n === 1 && THING_KINDS.has(c.kind) ? 2 : n;
}
const THING_KINDS = new Set(Object.values(THINGS).map((t) => t.kind));
const thingNameOr = (i, ctx) =>
  THINGS[i.code] ? thingName(i, ctx) : p(`check.${i.code}`, { machine: p(`machine.${ctx.side}`) });

/** What they are doing there, the worst of what goes on. */
function doing(now, boxes) {
  const has = (...codes) => now.some((i) => codes.includes(i.code) && isBreakIn(i));
  if (has('mining', 'mining_pool')) return 'mining';
  if (has('attacking_others')) return 'attacking';
  if (has('reverse_shell')) return 'typing';
  if (has('container_escape')) return 'escaped';
  if (now.some((i) => isBreakIn(i) && isProgram(i))) return 'program';
  return boxes.length > 0 ? 'container' : 'program';
}

// ------------------------------------------------------------------ its moments

/** What happened when: the timeline's marks and the sentences of a replay. */
function momentsOf(items, circles, steps, ctx) {
  const { now, told, ended } = ctx;
  const out = [];
  const add = (iso, kind, text, tone = 'bad', id = '') => {
    if (iso && (!now || iso <= now)) out.push({ at: iso, kind, tone, text, id });
  };
  for (const i of items) {
    const f = i.facts;
    const moment = MOMENTS[i.code]?.(f);
    if (moment && !(isProgram(i) && !ACTIONS.has(i.code)))
      add(i.at, moment[0], p(`moment.${moment[1]}`, moment[2]), 'bad', i.id);
  }
  for (const c of circles.values()) {
    if (c.kind === 'program') {
      const f = c.target;
      const file = f.path.slice(f.path.lastIndexOf('/') + 1);
      const tied = c.items.find((i) => i.code === 'reverse_shell');
      const [key, values] = tied
        ? ['typing', { addr: f.tied?.addr ?? '' }]
        : !f.path
          ? ['memory']
          : file.startsWith('.')
            ? ['dot']
            : ['program', { path: f.path }];
      add(tied ? tied.at : (f.since ?? c.at), 'program', p(`moment.${key}`, values), 'bad', c.id);
    }
    if (c.kind === 'pool' || c.kind === 'tor' || c.kind === 'others')
      add(c.at, c.kind, p(`moment.${c.kind === 'others' ? 'attacks' : c.kind}`), 'bad', c.id);
  }
  add(told, 'told', p('moment.told'), 'told');
  for (const s of steps)
    if (s.done) add(s.at, 'done', doneText(s, circles.get(s.circle)), 'good', s.id);
  add(ended, 'over', p('moment.over'), 'good');
  return out.sort((a, b) => cmp(a.at, b.at));
}

const changed = (name) => (f) => ['file', 'changed', { name: name(f) }];
const MOMENTS = {
  login_after_guessing: (f) => ['who', 'login', { user: f.user }],
  login_new_network: (f) => ['who', 'login', { user: f.user }],
  login_root: (f) => ['who', 'login', { user: f.user }],
  login_password_unusual: (f) => ['who', 'login', { user: f.user }],
  docker_api_open: () => ['box', 'container'],
  container_shell: (f) => (f.used ? ['door', 'kubelet'] : null),
  server_shell: (f) => ['app', 'shell', { name: nameOf(f) }],
  container_escape: () => ['machine', 'escape'],
  secrets_read: (f) => ['secret', f.file === 'shadow' ? 'read_shadow' : 'read'],
  logs_wiped: (f) => ['log', 'emptied', { file: logName(f) }],
  login_log_emptied: (f) => ['log', 'emptied', { file: logName(f) }],
  ssh_key_new: () => ['key', 'key'],
  user_new: () => ['user', 'user'],
  user_admin: () => ['user', 'admin'],
  cluster_admin_new: () => ['user', 'cluster_admin'],
  cron_downloads: (f) => ['job', f.namespace !== undefined ? 'cronjob' : 'job'],
  service_new: () => ['service', 'service'],
  ld_preload: changed(() => p('thing.ld_preload')),
  kernel_module_new: changed((f) => f.name),
  system_file_replaced: changed((f) => f.file),
  sshd_config_changed: changed(() => p('thing.sshd_config_changed')),
  sudoers_changed: changed(() => p('thing.sudoers_changed')),
  dns_changed: changed(() => p('thing.dns_changed')),
  security_service_stopped: changed((f) => nameOf(f)),
};
const logName = (f) => (f.file === 'journal' ? p('log.journal') : `/var/log/${f.file}`);

/** What a step that is done says of it. */
function doneText(s, c) {
  if (s.how === 'marked') return p('moment.marked', { step: s.title });
  const name = c?.title ?? s.title;
  if (s.kind === 'close') return p('moment.closed', { name });
  if (s.kind === 'undo' || s.kind === 'maybe') return p('moment.gone', { name });
  return p(s.id.startsWith('freeze') ? 'moment.frozen' : 'moment.stopped', { name });
}

/** What an attack that is over is called: what they did there. */
export function pastTitle(all, ctx) {
  const items = all.filter((i) => i.link !== 'time' && i.link !== 'door');
  const has = (...codes) => items.some((i) => codes.includes(i.code) && isBreakIn(i));
  const { where, on } = whereOf(items, ctx);
  const key = has('mining', 'mining_pool')
    ? 'mining'
    : has('attacking_others')
      ? 'attacking'
      : has('docker_api_open')
        ? 'docker'
        : has('container_shell')
          ? 'kubelet'
          : has('login_after_guessing')
            ? 'guessed'
            : has('reverse_shell')
              ? 'typing'
              : items.some((i) => isBreakIn(i) && isProgram(i))
                ? 'program'
                : 'signs';
  return p(`past.${key}`, { where, on });
}

/** The servers it is about; a cluster is one thing, whichever of its nodes. */
function whereOf(items, ctx) {
  const nodes = unique(items.map((i) => i.facts.node).filter(Boolean)).sort();
  const where = ctx.side === 'kubernetes' || nodes.length === 0 ? (ctx.name ?? '') : listOf(nodes);
  return { nodes, where, on: p(`story.on_${ctx.side}`, { where }) };
}
