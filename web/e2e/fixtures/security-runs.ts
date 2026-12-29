// SPDX-License-Identifier: AGPL-3.0-only
// What runs where on the Security page's Containers tab (ADR-360): the answers of
// /security/containers, /clusters/:id/pods, /clusters/:id/docker/containers and
// /clusters/:id/service-map, made from a page's findings with ordinary ones beside them.

type Any = Record<string, unknown>;
interface Answer {
  side: 'servers' | 'kubernetes';
  machines: { node: string; blind?: string }[];
  findings: { id: string; code: string; facts: Any }[];
}
export type Power = 'privileged' | 'socket' | 'disk' | 'network' | 'root';
export interface Runs {
  containers: {
    machines: { node: string; blind?: string; controls?: true }[];
    blind?: string;
    items: (Any & { name: string; powers: Power[] })[];
  };
  pods: Any[];
  docker: Any[];
  map: { mode: string; agents: Any[]; nodes: Any[]; edges: Any[]; dns: Any[]; proxies: Any[] };
}
export const POWER: Record<string, Power> = {
  container_privileged: 'privileged',
  container_docker_socket: 'socket',
  container_host_disk: 'disk',
  pod_host_network: 'network',
  container_root: 'root',
};
/** Names of ordinary programs, enough for a busy machine. */
export const NAMES = (
  'shop-web checkout search mailer redis reports images orders cart users sessions prices stock ' +
  'feeds labels metrics queue gateway invoices returns payments coupons reviews wishlist shipping ' +
  'tracking tax fraud notify webhooks exports imports thumbs geo rates catalog bundle legal audit ' +
  'backfill'
).split(' ');

/** One machine and what runs on it, by name, with what each may do. */
export interface Machine {
  node: string;
  runs: (
    | string
    | {
        name: string;
        powers: Power[];
        namespace?: string;
        kind?: string;
        /** Servers: what it was started from, and its service in a Compose file. */
        image?: string;
        service?: string;
      }
  )[];
  controls?: true;
  blind?: string;
}
export function runsOn(
  side: Answer['side'],
  machines: Machine[],
  talks: [string, string][] = [],
): Runs {
  const kube = side === 'kubernetes';
  const its = machines.flatMap((m) =>
    m.runs.map((r) => ({
      node: m.node,
      blind: !!m.blind,
      kind: 'Deployment',
      namespace: 'shop',
      powers: [] as Power[],
      image: undefined as string | undefined,
      service: undefined as string | undefined,
      ...(typeof r === 'string' ? { name: r } : r),
    })),
  );
  const items = new Map<string, Runs['containers']['items'][number]>();
  for (const { node, blind, kind, namespace, name, powers } of its) {
    if (kube) {
      const key = `${namespace}/${kind}/${name}`;
      const was = items.get(key)?.powers ?? [];
      items.set(key, {
        namespace,
        kind,
        name,
        powers: [...new Set([...was, ...powers])],
        ...(namespace === 'kube-system' ? { skipped: 'cluster' } : {}),
      });
    } else if (!blind) items.set(`${node}/${name}`, { node, name, powers });
  }
  const id = (name: string) => {
    const x = its.find((i) => i.name === name)!;
    return kube ? `w:${x.namespace}/${x.kind}/${name}` : `c:${name}`;
  };
  return {
    containers: {
      machines: machines.map(({ node, controls, blind }) => ({
        node,
        ...(controls ? { controls } : {}),
        ...(blind ? { blind } : {}),
      })),
      items: [...items.values()],
    },
    pods: kube
      ? its.map((x, i) => ({
          namespace: x.namespace,
          name: `${x.name}-${(0x5d7c + i * 7919).toString(36)}-${(i * 37 + 4096).toString(36)}`,
          node: x.node,
          phase: 'Running',
          status: 'Running',
          workloadKind: x.kind,
          workload: x.name,
        }))
      : [],
    docker: kube
      ? []
      : its.map((x) => ({
          name: x.name,
          host: x.node,
          state: 'running',
          image: x.image ?? `registry.example.com/shop/${x.name}:1.4`,
          composeProject: x.service ? 'shop' : null,
          composeService: x.service ?? null,
        })),
    map: {
      mode: 'flows',
      agents: [],
      nodes: [],
      edges: talks.map(([a, b]) => ({
        id: `${id(a)}>${id(b)}:80`,
        source: id(a),
        target: id(b),
        port: 80,
      })),
      dns: [],
      proxies: [],
    },
  };
}

/** What the findings of a page are about, and six ordinary ones on each machine. */
export function runsOf(answer: Answer): Runs {
  const kube = answer.side === 'kubernetes';
  const machines = answer.machines.map(({ node, blind }, i): Machine => ({
    node,
    ...(blind ? { blind } : {}),
    ...(node.includes('control-plane') ? { controls: true as const } : {}),
    runs: NAMES.slice(i * 6, i * 6 + 6),
  }));
  const add = (node: unknown, run: Exclude<Machine['runs'][number], string>) => {
    const m = machines.find((x) => x.node === node) ?? machines.at(-1);
    const was = m?.runs.find((r) => typeof r !== 'string' && r.name === run.name);
    if (was) (was as typeof run).powers.push(...run.powers);
    else m?.runs.unshift(run);
  };
  for (const { code, facts } of answer.findings) {
    const power = POWER[code];
    if (!power) continue;
    const of = (facts.workloads ?? [{ name: facts.name, kind: facts.kind }]) as {
      name: string;
      kind?: string;
    }[];
    for (const w of of)
      add(facts.node, {
        name: w.name,
        powers: [power],
        ...(kube ? { namespace: String(facts.namespace), kind: w.kind ?? 'Pod' } : {}),
      });
  }
  return runsOn(answer.side, machines);
}
