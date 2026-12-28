// SPDX-License-Identifier: AGPL-3.0-only
// What the agents say for Security (SPEC §4.20, ADR-349): a server's or node's report
// (`source: "security"`) and a cluster agent's (`source: "security-cluster"`), on the objects
// endpoint. Only what these schemas name is ever stored: a field nobody knows is dropped here,
// so nothing an agent must not send can stay by accident. The names in them (containers, pods,
// services) are the monitored side's to choose: text, never more.
import { Type, type Static } from 'typebox';

const Str = (max: number) => Type.String({ maxLength: max });
/** A word of a fixed list on the agent's side; a newer agent may know more of them. */
const Word = Type.String({ maxLength: 64, pattern: '^[a-z0-9:._-]*$' });
const Port = Type.Integer({ minimum: 1, maximum: 65535 });
/** An entry of the agent's list of system folders. */
const Folder = Type.String({ maxLength: 64, pattern: '^/[A-Za-z0-9/._-]*$' });
const Unix = Type.Integer({ minimum: 0, maximum: 32503680000 });
const Name = Str(253);
const list = <T extends Parameters<typeof Type.Array>[0]>(t: T, max: number) =>
  Type.Optional(Type.Union([Type.Array(t, { maxItems: max }), Type.Null()]));

const PortS = Type.Object({
  port: Port,
  bound: Word,
  v6: Type.Optional(Type.Boolean()),
  kind: Type.Optional(Word),
  // Only the port's number says which kind it is.
  usual: Type.Optional(Type.Boolean()),
  by: Type.Optional(Type.Object({ kind: Word, name: Name })),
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
});

const HoleS = Type.Object({
  package: Type.String({ maxLength: 100, pattern: '^[A-Za-z0-9][A-Za-z0-9+._-]*$' }),
  names: list(Type.String({ maxLength: 100, pattern: '^[A-Za-z0-9][A-Za-z0-9+._-]*$' }), 32),
  installed: Str(128),
  fixed: Str(128),
  cves: Type.Array(Type.String({ pattern: '^CVE-\\d{4}-\\d{4,7}$' }), { maxItems: 200 }),
  kernel: Type.Optional(Type.Boolean()),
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
      id: Word,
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
});
export type MachineReport = Static<typeof MachineReportBody>;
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
});
export type ClusterReport = Static<typeof ClusterReportBody>;
export type ReportedDoor = Static<typeof DoorS>;
export type ReportedWorkload = Static<typeof WorkloadS>;
export type ReportedAdmin = Static<typeof AdminS>;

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

/** What is stored of a report: known fields only, without the ones that say where it is from. */
export function kept<T extends MachineReport | ClusterReport>(body: T): Record<string, unknown> {
  const schema = body.source === 'security' ? MachineReportBody : ClusterReportBody;
  const rest = only(schema as unknown as Schema, body) as Record<string, unknown>;
  delete rest.source;
  delete rest.node;
  return rest;
}
