// SPDX-License-Identifier: AGPL-3.0-only
// What the agents say for Security (SPEC §4.20, ADR-349, ADR-353 to ADR-355): a server's or node's
// report (`source: "security"`), who was turned away there (`source: "security-tries"`) and a
// cluster agent's report (`source: "security-cluster"`), on the objects endpoint. Only what these
// schemas name is ever stored: a field nobody knows is dropped here, so nothing an agent must not
// send can stay by accident. The names in them (containers, pods, services) are the monitored
// side's to choose: text, never more.
import { Type, type Static } from 'typebox';

const Str = (max: number) => Type.String({ maxLength: max });
/** A word of a fixed list on the agent's side; a newer agent may know more of them. */
const Word = Type.String({ maxLength: 64, pattern: '^[a-z0-9:._-]*$' });
const Port = Type.Integer({ minimum: 1, maximum: 65535 });
/** An entry of the agent's list of system folders. */
const Folder = Type.String({ maxLength: 64, pattern: '^/[A-Za-z0-9/._-]*$' });
const Unix = Type.Integer({ minimum: 0, maximum: 32503680000 });
const Name = Str(253);
/** An account of the machine: whoever makes one chooses its name. */
const User = Str(256);
const Address = Type.String({ minLength: 2, maxLength: 45, pattern: '^[0-9A-Fa-f:.]+$' });
/** A hash that means something on its machine only. */
const Id = Type.String({ maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' });
const Count = Type.Integer({ minimum: 0, maximum: 1_000_000_000 });
/** The other side's port; 0 where there is none. */
const AnyPort = Type.Integer({ minimum: 0, maximum: 65535 });
/** A program's file, without the name of a home folder: the agent leaves that out. */
const Path = Str(512);
const list = <T extends Parameters<typeof Type.Array>[0]>(t: T, max: number) =>
  Type.Optional(Type.Union([Type.Array(t, { maxItems: max }), Type.Null()]));

/** Where a program runs: a server's service, process group, container or login; a workload. */
const PlaceS = Type.Object({
  kind: Str(64),
  name: Type.Optional(Name),
  project: Type.Optional(Name),
  namespace: Type.Optional(Name),
  pod: Type.Optional(Name),
  container: Type.Optional(Name),
});

/** How a program or a container came to the machine: a login, a job or service, an open port. */
const FromS = Type.Object({
  user: Type.Optional(User),
  addr: Type.Optional(Address),
  job: Type.Optional(Id),
  unit: Type.Optional(Name),
  port: Type.Optional(AnyPort),
});

/** Who wrote a file, when that was seen. */
const by = {
  by: Type.Optional(
    Type.Object({ path: Type.Optional(Path), where: PlaceS, from: Type.Optional(FromS) }),
  ),
};

const PortS = Type.Object({
  port: Port,
  bound: Word,
  v6: Type.Optional(Type.Boolean()),
  kind: Type.Optional(Word),
  // Only the port's number says which kind it is.
  usual: Type.Optional(Type.Boolean()),
  // `as` is its other name: until 1.34 a service's port was told by its program's.
  by: Type.Optional(Type.Object({ kind: Word, name: Name, as: Type.Optional(Name) })),
  inside: Type.Optional(Port),
  login: Type.Optional(Word),
  // The machine's own firewall lets no stranger use it, as its files say.
  shut: Type.Optional(Type.Boolean()),
  publicAt: Type.Optional(Unix),
});

const ContainerS = Type.Object({
  name: Name,
  project: Type.Optional(Name),
  image: Type.Optional(Str(512)),
  privileged: Type.Optional(Type.Boolean()),
  hostNetwork: Type.Optional(Type.Boolean()),
  root: Type.Optional(Type.Boolean()),
  socket: Type.Optional(Word),
  writes: list(Folder, 64),
  // The outside address that was at an open port that takes orders from anyone when it was made
  // (`since`); an agent that started again doesn't know it any more.
  from: Type.Optional(FromS),
  since: Type.Optional(Unix),
  paused: Type.Optional(Type.Boolean()),
});

const HoleS = Type.Object({
  package: Type.String({ maxLength: 100, pattern: '^[A-Za-z0-9][A-Za-z0-9+._-]*$' }),
  names: list(Type.String({ maxLength: 100, pattern: '^[A-Za-z0-9][A-Za-z0-9+._-]*$' }), 32),
  installed: Str(128),
  fixed: Str(128),
  cves: Type.Array(Type.String({ pattern: '^CVE-\\d{4}-\\d{4,7}$' }), { maxItems: 200 }),
  kernel: Type.Optional(Type.Boolean()),
});

const Print = Type.String({ maxLength: 64, pattern: '^SHA256:[A-Za-z0-9+/]+$' });
/** Since when it is new; left out when it was there before the agent. */
const since = { since: Type.Optional(Unix) };

const LoginS = Type.Object({
  user: User,
  addr: Address,
  way: Word,
  key: Type.Optional(Print),
  first: Unix,
  last: Unix,
  wrong: Type.Optional(Count),
});

const CountsS = Type.Object({ n: Count, free: Count });

const ChangesS = Type.Object({
  users: list(
    Type.Object({
      id: Id,
      name: Type.Optional(User),
      ...since,
      pkg: Type.Optional(Type.Boolean()),
      ...by,
    }),
    5000,
  ),
  admins: list(
    Type.Object({ id: Id, group: Word, name: Type.Optional(User), ...since, ...by }),
    5000,
  ),
  keys: list(
    Type.Object({
      id: Id,
      name: Type.Optional(User),
      root: Type.Optional(Type.Boolean()),
      type: Type.String({ maxLength: 32, pattern: '^[A-Z0-9-]*$' }),
      print: Print,
      line: Type.Integer({ minimum: 0, maximum: 10_000_000 }),
      file: Type.Optional(Word),
      ...since,
      ...by,
    }),
    1000,
  ),
  jobs: list(
    Type.Object({ id: Id, name: Name, source: Str(512), how: Word, ...since, ...by }),
    1000,
  ),
  units: list(Type.Object({ name: Name, how: Type.Optional(Word), ...since, ...by }), 1000),
  preload: Type.Optional(
    Type.Object({
      id: Id,
      file: Str(512),
      known: Type.Optional(Type.Boolean()),
      ...since,
    }),
  ),
  modules: list(Type.Object({ name: Name, ...since }), 1000),
  files: list(
    Type.Object({
      id: Id,
      file: Str(512),
      package: Name,
      watched: Type.Optional(Type.Boolean()),
      ...since,
    }),
    200,
  ),
  ssh: Type.Optional(
    Type.Object({
      id: Id,
      ...since,
      pkg: Type.Optional(Type.Boolean()),
      moved: list(Word, 64),
    }),
  ),
  sudo: Type.Optional(
    Type.Object({
      id: Id,
      n: Count,
      free: Count,
      ...since,
      pkg: Type.Optional(Type.Boolean()),
      was: Type.Optional(CountsS),
    }),
  ),
  wiped: list(Type.Object({ file: Word, at: Unix }), 100),
  guards: Type.Optional(
    Type.Object({ n: Count, stopped: list(Type.Object({ name: Str(64), at: Unix }), 64) }),
  ),
  dns: Type.Optional(
    Type.Object({
      id: Id,
      servers: list(Str(64), 16),
      given: Type.Optional(Type.Boolean()),
      ...since,
    }),
  ),
});

/** A program that is out of place, or did what only some may do (the agent's package programs). */
const ProgramS = Type.Object({
  // Empty for one that exists only in memory.
  path: Path,
  is: list(Word, 32),
  where: PlaceS,
  from: Type.Optional(FromS),
  // The file's name of the program that started it, and the path of the told one it belongs to.
  by: Type.Optional(Str(256)),
  of: Type.Optional(Path),
  root: Type.Optional(Type.Boolean()),
  since: Unix,
  ended: Type.Optional(Unix),
  cpu: Type.Optional(Count),
  hot: Type.Optional(Type.Boolean()),
  tied: Type.Optional(
    Type.Object({ addr: Address, port: AnyPort, in: Type.Optional(Type.Boolean()) }),
  ),
  to: list(
    Type.Object({
      addr: Address,
      port: AnyPort,
      name: Type.Optional(Name),
      what: Type.Optional(Word),
      open: Type.Optional(Type.Boolean()),
      at: Unix,
    }),
    50,
  ),
  did: list(
    Type.Object({
      what: Word,
      file: Type.Optional(Word),
      port: Type.Optional(AnyPort),
      n: Type.Optional(Count),
      at: Unix,
    }),
    50,
  ),
});

export const MachineReportBody = Type.Object({
  source: Type.Literal('security'),
  node: Type.String({ minLength: 1, maxLength: 253 }),
  v: Type.Integer({ minimum: 1, maximum: 1000 }),
  off: Type.Optional(Type.Boolean()),
  looked: Type.Optional(Type.Union([Type.Record(Word, Word, { maxProperties: 64 }), Type.Null()])),
  public: Type.Optional(Word),
  ports: list(PortS, 256),
  ssh: Type.Optional(
    Type.Object({
      port: Type.Integer({ minimum: 0, maximum: 65535 }),
      password: Word,
      root: Word,
      include: Type.Boolean(),
    }),
  ),
  firewall: Type.Optional(Type.Object({ on: Type.Boolean(), tool: Type.Optional(Word) })),
  containers: list(ContainerS, 1000),
  roots: list(
    Type.Object({ namespace: Name, kind: Str(64), workload: Name, container: Name }),
    2000,
  ),
  os: Type.Optional(
    Type.Object({
      // What the system calls itself: whoever builds one writes anything there.
      id: Str(64),
      version: Str(64),
      name: Type.Optional(Str(128)),
      extended: Type.Optional(Type.Boolean()),
      kernel: Str(128),
      restart: Type.Optional(Word),
      newKernel: Type.Optional(Str(128)),
    }),
  ),
  holes: list(HoleS, 500),
  kubelet: Type.Optional(Type.Object({ readOnlyPort: Type.Boolean(), anonymous: Type.Boolean() })),
  list: Type.Optional(Type.String({ maxLength: 10 })),
  logins: list(LoginS, 200),
  changes: Type.Optional(ChangesS),
  programs: list(ProgramS, 200),
  // Since when this agent has watched programs without a break, and when the machine started.
  watch: Type.Optional(Type.Object({ since: Unix, boot: Type.Optional(Unix) })),
});
export type MachineReport = Static<typeof MachineReportBody>;
export type Program = Static<typeof ProgramS>;
export type Place = Static<typeof PlaceS>;
export type From = Static<typeof FromS>;
export type ReportedLogin = Static<typeof LoginS>;
export type ReportedChanges = Static<typeof ChangesS>;
export type ReportedPort = Static<typeof PortS>;
export type ReportedContainer = Static<typeof ContainerS>;
export type ReportedHole = Static<typeof HoleS>;

const WorkloadS = Type.Object({
  namespace: Name,
  kind: Str(64),
  name: Name,
  hostNetwork: Type.Optional(Type.Boolean()),
  privileged: list(Name, 64),
  socket: Type.Optional(Word),
  writes: list(Folder, 64),
});

const DoorS = Type.Object({
  namespace: Name,
  name: Name,
  type: Str(32),
  port: Type.Integer({ minimum: 0, maximum: 65535 }),
  nodePort: Type.Optional(Type.Integer({ minimum: 0, maximum: 65535 })),
  // The pods' own port behind it: where its visits are counted.
  inside: Type.Optional(Type.Integer({ minimum: 0, maximum: 65535 })),
  kind: Type.Optional(Word),
  usual: Type.Optional(Type.Boolean()),
  to: list(Type.Object({ kind: Str(64), name: Name }), 32),
  public: Type.Optional(Word),
  limited: Type.Optional(Type.Boolean()),
  guarded: Type.Optional(Type.Boolean()),
});

const AdminS = Type.Object({
  binding: Name,
  namespace: Type.Optional(Name),
  createdAt: Str(40),
  subjects: list(
    Type.Object({ kind: Str(64), name: Str(512), namespace: Type.Optional(Name) }),
    100,
  ),
});

export const ClusterReportBody = Type.Object({
  source: Type.Literal('security-cluster'),
  v: Type.Integer({ minimum: 1, maximum: 1000 }),
  off: Type.Optional(Type.Boolean()),
  looked: Type.Optional(Type.Union([Type.Record(Word, Word, { maxProperties: 64 }), Type.Null()])),
  workloads: list(WorkloadS, 2000),
  doors: list(DoorS, 600),
  admins: list(AdminS, 400),
  // CronJobs whose command downloads something, by one word for what they do with it.
  cronJobs: list(
    Type.Object({
      namespace: Name,
      name: Name,
      how: Word,
      createdAt: Str(40),
      generation: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    1000,
  ),
});
export type ClusterReport = Static<typeof ClusterReportBody>;
export type ReportedDoor = Static<typeof DoorS>;
export type ReportedWorkload = Static<typeof WorkloadS>;
export type ReportedAdmin = Static<typeof AdminS>;

/** The agent keeps as many hours. */
export const TRIES_HOURS = 24;

const WhoS = Type.Object({
  addr: Address,
  n: Count,
  last: Unix,
  names: list(Word, 64),
  other: Type.Optional(Type.Boolean()),
  password: Type.Optional(Type.Boolean()),
});

export const TriesBody = Type.Object({
  source: Type.Literal('security-tries'),
  node: Type.String({ minLength: 1, maxLength: 253 }),
  v: Type.Integer({ minimum: 1, maximum: 1000 }),
  looked: Word,
  hour: Unix,
  hours: Type.Array(Count, { minItems: TRIES_HOURS, maxItems: TRIES_HOURS }),
  who: list(WhoS, 20),
  others: Count,
});
export type Tries = Static<typeof TriesBody>;
export type Tried = Static<typeof WhoS>;

/**
 * The names a guesser is known to have tried, the same list as the agent's (its names.go): the
 * only ones that are ever stored. People type their password where the name goes, so any other is
 * "another name" there, and would be here too.
 */
export const GUESSED_NAMES: ReadonlySet<string> = new Set(
  (
    'root admin administrator user test guest ubuntu debian centos ec2-user azureuser fedora oracle ' +
    'postgres mysql mongodb redis elastic elasticsearch kafka hadoop spark git gitlab jenkins deploy ' +
    'deployer dev developer www www-data web webmaster nginx apache tomcat ftp ftpuser backup support ' +
    'pi vagrant docker ansible nagios zabbix minecraft steam odoo info mail operator service student ' +
    'demo temp server sysadmin bin daemon nobody ubnt sol solana'
  ).split(' '),
);

type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
};

/** The value with only what its schema names, all the way down. */
function only(schema: Schema, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  const array = schema.anyOf?.find((s) => s.type === 'array') ?? schema;
  if (array.type === 'array' && Array.isArray(value))
    return value.map((v) => only(array.items!, v));
  if (schema.properties && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, s] of Object.entries(schema.properties)) {
      const v = only(s, (value as Record<string, unknown>)[key]);
      if (v !== undefined) out[key] = v;
    }
    return out;
  }
  return value;
}

/** What is stored of the tries: known fields, and of the names only those of the list. */
export function keptTries(body: Tries): Record<string, unknown> {
  const rest = only(TriesBody as unknown as Schema, body) as Record<string, unknown> & {
    who?: Tried[];
  };
  delete rest.source;
  delete rest.node;
  rest.who = (rest.who ?? []).map((w) => {
    const names = (w.names ?? []).filter((n) => GUESSED_NAMES.has(n));
    const other = w.other || names.length < (w.names ?? []).length;
    return { ...w, names, ...(other ? { other: true } : {}) };
  });
  return rest;
}

/**
 * The newest version of a report this backend knows all parts of. It is stored with each one: a
 * part an older backend dropped isn't there to look at, though the agent says that it looked.
 */
export const REPORT_VERSION = 3;

/** What is stored of a report: known fields only, without the ones that say where it is from. */
export function kept<T extends MachineReport | ClusterReport>(body: T): Record<string, unknown> {
  const schema = body.source === 'security' ? MachineReportBody : ClusterReportBody;
  const rest = only(schema as unknown as Schema, body) as Record<string, unknown>;
  delete rest.source;
  delete rest.node;
  return { ...rest, kept: REPORT_VERSION };
}
